import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import pg from 'pg'
import { sweepAlone } from './sweep-alone.js'

// The hourly sweep of uploads (src/uploads.ts) when the bucket is slow or does not answer: R2's
// client, with a fetch of the test's own in place of R2. The sweep goes over every workspace,
// against the local database of apps/api/.env; skipped without one.
const fromEnvFile = () => {
  try {
    const line = readFileSync(new URL('../.env', import.meta.url), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('DATABASE_URL='))
    return line?.slice('DATABASE_URL='.length).replace(/^"|"$/g, '') || undefined
  } catch {
    return undefined
  }
}
process.env.DATABASE_URL ??= fromEnvFile() ?? 'postgresql://test@localhost/test'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
process.env.R2_ACCOUNT_ID = 'test-account'
process.env.R2_ACCESS_KEY_ID = 'test-key'
process.env.R2_SECRET_ACCESS_KEY = 'test-secret'
process.env.R2_BUCKET = 'test-bucket'

async function reachable() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2_000,
  })
  try {
    await client.connect()
    await client.query('select 1 from "SweepCursor" limit 1')
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => {})
  }
}
const skip = (await reachable()) ? false : 'no database answers (apps/api/.env DATABASE_URL)'

const { deleteObject, listObjects, uploadKey } = await import('../src/bucket.js')
const { SWEEP_BUDGET_MS, sweepFileUploads, sweepOrphanUploads } = await import('../src/uploads.js')
const { JOB_DEADLINE_MS } = await import('../src/jobs.js')
const { prisma } = await import('../src/db.js')

/** What the bucket answers: the test's. */
type Call = { method: string; folder: string; key: string }
let answer: (call: Call) => Promise<Response>
const objects = new Set<string>()
const never = () => new Promise<Response>(() => {})

const listing = (prefix: string) =>
  new Response(
    [...objects]
      .filter((key) => key.startsWith(prefix))
      .map((key) => `<Key>${key}</Key>`)
      .join(''),
  )
const bucket = async ({ method, folder, key }: Call) => {
  if (method === 'GET') return listing(folder)
  objects.delete(key)
  return new Response(null, { status: 204 })
}

const realFetch = globalThis.fetch
before(() => {
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    assert.equal(url.host, 'test-account.r2.cloudflarestorage.com')
    return answer({
      method: request.method,
      folder: url.searchParams.get('prefix') ?? '',
      key: url.pathname.slice('/test-bucket/'.length),
    })
  }
})
beforeEach(() => {
  objects.clear()
  answer = bucket
})
after(async () => {
  globalThis.fetch = realFetch
  await prisma.$disconnect()
})

// Long enough for the test to fail by itself, not hang, should the call wait for its answer.
const LIMIT = { timeout: 20_000 }

test('a bucket call that never answers is given up', LIMIT, async () => {
  answer = never
  await assert.rejects(listObjects('org/ws/uploads/', { timeoutMs: 50 }), /list not answered/)
  await assert.rejects(deleteObject('org/ws/uploads/a', { timeoutMs: 50 }), /delete not answered/)
  // One whose answer starts, then stops.
  answer = async () => new Response(new ReadableStream({ start() {} }))
  await assert.rejects(listObjects('org/ws/uploads/', { timeoutMs: 50 }), /list not answered/)
  // One refused again and again: the client's tries count as one call.
  answer = async () => new Response('', { status: 503 })
  await assert.rejects(listObjects('org/ws/uploads/', { timeoutMs: 200 }), /list not answered/)
  // None is started past the end of a sweep.
  answer = async () => assert.fail('called')
  await assert.rejects(listObjects('org/ws/uploads/', { until: Date.now() - 1 }), /out of time/)
})

test('a sweep ends before its job counts as failed', () => {
  assert.ok(SWEEP_BUDGET_MS + 30_000 <= JOB_DEADLINE_MS)
})

describe('the round of every workspace', { skip }, () => {
  const suffix = randomUUID().slice(0, 8)
  const organizationId = `org-sweep-${suffix}`
  // A place in the round of the test's own: other test files sweep the same database.
  const cursor = `test-${suffix}`
  const ids = Array.from({ length: 9 }, (_, i) => `ws-sweep-${suffix}-${i}`)
  const orphan = (workspaceId: string) => uploadKey({ organizationId, workspaceId }, 'gone')
  const left = () => ids.filter((id) => objects.has(orphan(id)))
  const isOurs = (call: Call) => call.folder.startsWith(`${organizationId}/`)

  before(async () => {
    await prisma.organization.create({
      data: { id: organizationId, name: 'Sweep', slug: organizationId },
    })
    await prisma.workspace.createMany({ data: ids.map((id) => ({ id, organizationId, name: id })) })
  })
  beforeEach(async () => {
    for (const id of ids) objects.add(orphan(id))
    await prisma.sweepCursor.deleteMany({ where: { name: cursor } })
  })
  after(async () => {
    await prisma.sweepCursor.deleteMany({ where: { name: cursor } })
    await prisma.organization.delete({ where: { id: organizationId } })
  })

  test('a folder that never answers holds back no other workspace', LIMIT, async () => {
    answer = (call) => (call.folder.includes(`/${ids[4]}/`) ? never() : bucket(call))
    await sweepOrphanUploads({ cursor, timeoutMs: 100 })
    assert.deepEqual(left(), [ids[4]])
    // Answering again: the next round has it.
    answer = bucket
    await sweepOrphanUploads({ cursor })
    assert.deepEqual(left(), [])
  })

  test('a run out of time stops cleanly, and the next goes on from there', LIMIT, async () => {
    // The round starts at the test's workspaces; each listing of theirs is slow.
    await prisma.sweepCursor.create({ data: { name: cursor, after: `ws-sweep-${suffix}-` } })
    const listed: string[] = []
    let slowFrom = 3
    answer = (call) => {
      if (!isOurs(call)) return bucket(call)
      const id = call.folder.split('/')[1]!
      listed.push(id)
      return ids.indexOf(id) >= slowFrom ? never() : bucket(call)
    }
    const startedAt = Date.now()
    await sweepOrphanUploads({ cursor, until: startedAt + 1_500, timeoutMs: 60_000 })
    assert.ok(Date.now() - startedAt < 5_000)
    // The first three done; the three it was cut short at left whole, for the next run.
    assert.deepEqual(left(), ids.slice(3))
    listed.length = 0
    slowFrom = ids.length
    await sweepOrphanUploads({ cursor })
    assert.equal(listed[0], ids[3])
    assert.deepEqual(left(), [])
  })

  test('a group that takes a whole run is passed over by the next', LIMIT, async () => {
    await prisma.sweepCursor.create({ data: { name: cursor, after: `ws-sweep-${suffix}-` } })
    // One of the group answers, so the bucket is not down; another never does.
    answer = (call) => (call.folder.includes(`/${ids[0]}/`) ? never() : bucket(call))
    await sweepOrphanUploads({ cursor, until: Date.now() + 500, timeoutMs: 60_000 })
    const place = await prisma.sweepCursor.findUniqueOrThrow({ where: { name: cursor } })
    assert.equal(place.after, ids[2])
  })

  test('a bucket that answers nothing fails the run, and keeps its place', LIMIT, async () => {
    answer = never
    await assert.rejects(
      sweepOrphanUploads({ cursor, until: Date.now() + 500, timeoutMs: 100 }),
      /none of \d+ workspace\(s\) could be listed/,
    )
    assert.equal(await prisma.sweepCursor.findUnique({ where: { name: cursor } }), null)
    assert.deepEqual(left(), ids)
  })

  test('uploads whose delete keeps failing hold back no later one', LIMIT, async () => {
    await sweepAlone(async () => {
      // Older than the time any upload is kept, and first in the round: three that fail, slowly.
      const workspaceId = ids[0]!
      const uploads = ['a', 'b', 'c', 'd'].map((name) => `0-sweep-${suffix}-${name}`)
      await prisma.upload.createMany({
        data: uploads.map((id) => ({
          id,
          organizationId,
          workspaceId,
          purpose: 'library',
          name: id,
          contentType: 'text/plain',
          size: 1,
          createdAt: new Date(Date.now() - 48 * 3600_000),
        })),
      })
      const names = { cursor: `${cursor}-rows`, orphanCursor: cursor }
      const last = uploads[3]!
      answer = (call) =>
        uploads.slice(0, 3).some((id) => call.key.endsWith(`/${id}`)) ? never() : bucket(call)
      try {
        await prisma.sweepCursor.create({
          data: { name: names.cursor, after: `0-sweep-${suffix}-` },
        })
        // Half of each run's time goes to these: not enough for the three that fail.
        const there = () => prisma.upload.count({ where: { id: last } })
        await sweepFileUploads({ ...names, budgetMs: 800, timeoutMs: 250 })
        assert.equal(await there(), 1)
        for (let run = 0; run < 3 && (await there()); run++)
          await sweepFileUploads({ ...names, budgetMs: 800, timeoutMs: 250 })
        assert.equal(await there(), 0)
        // Those that failed are still there to try again, once round.
        assert.equal(await prisma.upload.count({ where: { id: { in: uploads } } }), 3)
        answer = bucket
        await sweepFileUploads(names)
        assert.equal(await prisma.upload.count({ where: { id: { in: uploads } } }), 0)
      } finally {
        await prisma.sweepCursor.deleteMany({ where: { name: names.cursor } })
        await prisma.upload.deleteMany({ where: { id: { in: uploads } } })
      }
    })
  })
})
