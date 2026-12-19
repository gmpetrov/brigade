import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'

// Operators' alert on teammates' turns failing (src/ops/checks.ts, kind `turn`) counts a failed
// turn only once the runner no longer tries it again on its own: a rate-limited turn whose later
// try succeeds never failed for anyone (failureCounted). Through the runner's own path
// (src/hub/runner-messages.ts), against a real database: the local one of apps/api/.env, in an
// organization of its own that it removes at the end. Without a database to reach, skipped.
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

async function reachable() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2_000,
  })
  try {
    await client.connect()
    await client.query('select 1 from "Session" limit 1')
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => {})
  }
}
const skip = (await reachable()) ? false : 'no database answers (apps/api/.env DATABASE_URL)'

const { prisma } = await import('../src/db.js')
const { clearFailures, failuresOf } = await import('../src/ops/failures.js')
const { failureCounted } = await import('../src/hub/thread-events.js')

const id = randomUUID().slice(0, 8)
const ids = {
  organization: `org-turnfail-${id}`,
  user: `user-turnfail-${id}`,
  member: `mem-turnfail-${id}`,
}
let scope: { organizationId: string; workspaceId: string }
let teammateId: string
let computerId: string

before(async () => {
  if (skip) return
  await prisma.organization.create({
    data: { id: ids.organization, name: 'Turn failures test', slug: ids.organization },
  })
  await prisma.user.create({
    data: { id: ids.user, name: 'Member', email: `${ids.user}@example.com` },
  })
  await prisma.member.create({
    data: { id: ids.member, organizationId: ids.organization, userId: ids.user, role: 'owner' },
  })
  const workspace = await prisma.workspace.create({
    data: { organizationId: ids.organization, name: 'Turn failures test' },
  })
  scope = { organizationId: ids.organization, workspaceId: workspace.id }
  teammateId = (await prisma.teammate.create({ data: { ...scope, name: 'Riley' } })).id
  computerId = (
    await prisma.computer.create({
      data: { ...scope, kind: 'member_machine', memberId: ids.member, name: 'Mac mini' },
    })
  ).id
  started = { type: 'turn.started', teammateId, accountId: 'acc-mac-mini' }
  completed = { type: 'turn.completed', teammateId, finishReason: 'stop' }
})

after(async () => {
  if (skip) return
  await prisma.organization.deleteMany({ where: { id: ids.organization } })
  await prisma.user.deleteMany({ where: { id: ids.user } })
  await prisma.$disconnect()
})

beforeEach(() => clearFailures())

type Event = Record<string, unknown> & { type: string }

// The provider's words as production saw them, each morning, from a third-party endpoint behind
// Claude Code.
const LIMITED =
  "Rate limited by the account's provider: API Error: Request rejected (429) · usage allocated quota exceeded. please try again later."
let started: Event
let completed: Event
const limited = (retrying: boolean): Event => ({
  type: 'error',
  message: LIMITED,
  ...(retrying ? { retrying: true } : {}),
})

async function newThread() {
  return (
    await prisma.session.create({
      data: {
        ...scope,
        teammateId,
        startedByMemberId: ids.member,
        computerId,
        title: 'Morning run',
        status: 'running',
        origin: 'member',
      },
    })
  ).id
}

/** Send these events as the thread's runner does, from `first` on, and wait until stored. */
async function send(sessionId: string, events: Event[], first: number) {
  const { fakeRunner } = await import('./in-hub.js')
  const { localHub } = await import('../src/hub/memory-host.js')
  const { onRunnerMessage } = await import('../src/hub/runner-messages.js')
  const runner = await fakeRunner(scope, computerId)
  const conn = localHub(scope.workspaceId).runners.get(computerId)!
  try {
    const sequenced = events.map((event, i) => ({
      sessionId,
      seq: first + i,
      event: { at: new Date().toISOString(), ...event },
    }))
    await runner.run(() =>
      onRunnerMessage(
        localHub(scope.workspaceId),
        conn,
        JSON.stringify({ type: 'events', events: sequenced }),
      ),
    )
    await conn.queue
  } finally {
    for (const timer of conn.retries.values()) clearTimeout(timer)
    runner.close()
  }
}

const status = async (sessionId: string) =>
  (await prisma.session.findUniqueOrThrow({ where: { id: sessionId }, select: { status: true } }))
    .status
const counted = () =>
  failuresOf('turn', 60 * 60_000).filter((f) => f.workspaceId === scope.workspaceId)

test('what a failed turn counts, from its events', () => {
  const at = new Date().toISOString()
  assert.equal(failureCounted([{ at, type: 'error', message: LIMITED, retrying: true }]), null)
  assert.equal(failureCounted([{ at, type: 'error', message: LIMITED }]), LIMITED)
  assert.equal(failureCounted([{ at, type: 'error', message: '' }]), 'failed')
  assert.equal(failureCounted([]), 'failed', 'failed with no error said: counted as before')
})

test('a rate-limited turn whose own retry succeeds counts nothing', { skip }, async () => {
  const sessionId = await newThread()
  await send(sessionId, [started, limited(true)], 1)
  assert.equal(await status(sessionId), 'failed')
  await send(sessionId, [started, limited(true)], 3)
  assert.equal(await status(sessionId), 'failed')
  await send(sessionId, [started, completed], 5)
  assert.equal(await status(sessionId), 'idle')
  assert.deepEqual(counted(), [])
})

test('a turn whose tries are over counts once, on its last error', { skip }, async () => {
  // Each event in its own batch, as the runner sent them in production: each try failing again
  // moved the thread from running to failed, and counted.
  const sessionId = await newThread()
  const events = [started, limited(true), started, limited(true), started]
  for (const [i, event] of events.entries()) await send(sessionId, [event], i + 1)
  assert.deepEqual(counted(), [], 'not while the runner still tries it again')
  await send(sessionId, [limited(false)], 6)
  assert.equal(await status(sessionId), 'failed')
  assert.deepEqual(
    counted().map((f) => f.message),
    [LIMITED],
  )
})

test('its last try counts also when it comes in one batch with its start', { skip }, async () => {
  // The thread is still failed from the try before: no move into failed, yet its last error counts.
  const sessionId = await newThread()
  await send(sessionId, [started, limited(true)], 1)
  await send(sessionId, [started, limited(false)], 3)
  assert.deepEqual(
    counted().map((f) => f.message),
    [LIMITED],
  )
})

test('an error the runner does not try again counts at once', { skip }, async () => {
  const sessionId = await newThread()
  await send(
    sessionId,
    [started, { type: 'error', message: 'Not logged in · Please run /login' }],
    1,
  )
  assert.deepEqual(
    counted().map((f) => f.message),
    ['Not logged in · Please run /login'],
  )
})
