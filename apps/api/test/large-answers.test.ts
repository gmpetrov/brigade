import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { ANSWER_PART_CHARS, outputOfStored, type StoredAnswer } from '@brigade/contracts'
import pg from 'pg'

// A connected App's answer too large for its hub goes through storage (src/large-answers.ts): the
// MCP client keeps it in parts as it comes, the runner whose call it is fetches them, and a runner
// from before gets it whole. The call's own path runs against a real database: the local one of
// apps/api/.env, in an organization of its own that it removes at the end; without one, skipped.
// No R2 here: the parts are files of the stand-in's folder.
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
const bucket = mkdtempSync(join(tmpdir(), 'large-answers-'))
process.env.BUCKET_DIR = bucket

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

const { callMcpTool } = await import('../src/connectors/mcp.js')
const { KeptApart } = await import('../src/connectors/types.js')
const { storeAnswerOf } = await import('../src/large-answers.js')
const { answerPartKey, getObject, listObjects, threadFilesPrefix } =
  await import('../src/bucket.js')
const { prisma } = await import('../src/db.js')
const { hashToken } = await import('../src/hub.js')
const { runnerAnswers } = await import('../src/routes/runner-answers.js')

const id = randomUUID().slice(0, 8)
const ids = {
  organization: `org-answers-${id}`,
  user: `user-answers-${id}`,
  member: `mem-answers-${id}`,
}
const token = `runner-token-${id}`
const otherToken = `other-runner-token-${id}`
let scope = { organizationId: 'o1', workspaceId: 'w1' }
let computerId: string
let sessionId = 's1'
let connectionId: string

/** Over two parts, with characters of two code units where a part may end. */
const LISTINGS = {
  items: Array.from({ length: 2_600 }, (_, i) => ({ i, text: `é日😀`.repeat(250) })),
}
const small = { items: [1, 2, 3] }

/** How the server answers its tool, by the tool's name. */
const results: Record<string, unknown> = {
  listings: { structuredContent: LISTINGS },
  few: { structuredContent: small },
  export: { structuredContent: LISTINGS },
  refuses: { isError: true, content: [{ type: 'text', text: 'no '.repeat(500_000) }] },
}

type Mode = 'json' | 'stream' | 'cut'
let mode: Mode = 'stream'
/** Runs as the server gets a call of its tool. */
let called = () => {}
/** The older transport's one stream, which every answer comes on. */
let stream: ServerResponse | undefined

const server = createServer((req, res) => {
  if (req.method === 'GET') {
    stream = res.writeHead(200, { 'content-type': 'text/event-stream' })
    return stream.write('event: endpoint\ndata: /messages\n\n')
  }
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => void respond(JSON.parse(body), res))
})
async function respond(
  message: { id?: number; method: string; params: { name: string } },
  res: ServerResponse,
) {
  if (message.id === undefined) return res.writeHead(202).end()
  if (message.method === 'tools/call') called()
  const result =
    message.method === 'initialize'
      ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'listings' } }
      : message.method === 'tools/list'
        ? {
            tools: Object.keys(results).map((name) => ({
              name,
              annotations: { readOnlyHint: name !== 'export' },
            })),
          }
        : results[message.params.name]
  const text = JSON.stringify({ jsonrpc: '2.0', id: message.id, result })
  if (stream) {
    res.writeHead(202).end()
    return stream.write(`event: message\ndata: ${text}\n\n`)
  }
  if (mode === 'json') {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(text)
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const at = text.indexOf(',') + 1
  const bytes = Buffer.from(
    `: hello\r\n\r\nevent: message\r\nid: 1\r\ndata: ${text.slice(0, at)}\r\ndata: ${text.slice(at)}\r\n\r\n`,
  )
  const until = mode === 'cut' && message.method === 'tools/call' ? bytes.length / 2 : bytes.length
  for (let from = 0; from < until; from += 7001) res.write(bytes.subarray(from, from + 7001))
  // A server may hold its stream open after the answer: only one cut short ends here.
  if (mode === 'cut') res.end()
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  if (skip) return
  await prisma.organization.create({
    data: { id: ids.organization, name: 'Large answers test', slug: ids.organization },
  })
  await prisma.user.create({
    data: { id: ids.user, name: 'Member', email: `${ids.user}@example.com` },
  })
  await prisma.member.create({
    data: { id: ids.member, organizationId: ids.organization, userId: ids.user, role: 'owner' },
  })
  const workspace = await prisma.workspace.create({
    data: { organizationId: ids.organization, name: 'Large answers test' },
  })
  scope = { organizationId: ids.organization, workspaceId: workspace.id }
  const teammate = await prisma.teammate.create({ data: { ...scope, name: 'Riley' } })
  const computers = []
  for (const t of [token, otherToken]) {
    const computer = await prisma.computer.create({
      data: { ...scope, kind: 'member_machine', memberId: ids.member, name: t },
    })
    await prisma.runner.create({
      data: { ...scope, computerId: computer.id, tokenHash: hashToken(t) },
    })
    computers.push(computer.id)
  }
  computerId = computers[0]!
  sessionId = (
    await prisma.session.create({
      data: {
        ...scope,
        teammateId: teammate.id,
        startedByMemberId: ids.member,
        computerId,
        title: 'Listings',
        status: 'running',
        origin: 'member',
      },
    })
  ).id
  const app = await prisma.app.create({
    data: {
      ...scope,
      key: 'mcp:listings',
      name: 'Listings',
      createdByMemberId: ids.member,
      mcp: { url: url(), prefix: 'listings', auth: 'none', transport: 'streamable', tools: {} },
    } as never,
  })
  connectionId = (
    await prisma.connection.create({
      data: {
        ...scope,
        appId: app.id,
        kind: 'mcp',
        label: 'Listings',
        createdByMemberId: ids.member,
      } as never,
    })
  ).id
  await prisma.grant.create({
    data: { ...scope, teammateId: teammate.id, connectionId, scope: 'read_write' } as never,
  })
})

after(async () => {
  server.closeAllConnections()
  server.close()
  rmSync(bucket, { recursive: true, force: true })
  if (skip) return
  await prisma.organization.deleteMany({ where: { id: ids.organization } })
  await prisma.user.deleteMany({ where: { id: ids.user } })
  await prisma.$disconnect()
})

const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`

/** A stored answer's text, from the bucket. */
async function textOf(stored: StoredAnswer) {
  const parts = []
  for (let i = 0; i < stored.parts; i++)
    parts.push(Buffer.from((await getObject(answerPartKey(scope, sessionId, stored.id, i)))!))
  return parts
}
const kept = async () => listObjects(threadFilesPrefix(scope, sessionId))

const ask = (name: string, store = storeAnswerOf(scope, sessionId)) =>
  callMcpTool((u, init) => fetch(u, init), { url: url() }, name, {}, store)

test('a large answer goes to storage in parts, a small one comes as it is', async () => {
  for (mode of ['json', 'stream'] as const) {
    assert.deepEqual(await ask('few'), small)
    const large = await ask('listings')
    assert.ok(large instanceof KeptApart, mode)
    const parts = await textOf(large.stored)
    assert.ok(parts.length > 1)
    // Each part is whole text of its own, none larger than a part.
    for (const part of parts) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(part)
      assert.ok(text.length <= ANSWER_PART_CHARS)
    }
    const text = Buffer.concat(parts).toString()
    assert.equal(text.length, large.stored.size)
    assert.deepEqual(outputOfStored(text, large.stored.kind), LISTINGS)
  }
})

test('the older transport sends its large answers to storage too', async () => {
  try {
    const large = await callMcpTool(
      (u, init) => fetch(u, init),
      { url: url(), transport: 'sse' },
      'listings',
      {},
      storeAnswerOf(scope, sessionId),
    )
    assert.ok(large instanceof KeptApart)
    const text = Buffer.concat(await textOf(large.stored)).toString()
    assert.deepEqual(outputOfStored(text, large.stored.kind), LISTINGS)
  } finally {
    stream = undefined
  }
})

test("a tool's large error is the error its runner throws, cut short", async () => {
  mode = 'stream'
  const large = await ask('refuses')
  assert.ok(large instanceof KeptApart)
  const text = Buffer.concat(await textOf(large.stored)).toString()
  assert.throws(
    () => outputOfStored(text, 'rpc'),
    (error: Error) => error.message.startsWith('no no') && error.message.length <= 10_000,
  )
})

test('an answer cut short leaves nothing in storage, and says the call was made', async () => {
  mode = 'cut'
  const before = await kept()
  await assert.rejects(ask('listings'), /The call was made .* closed the stream mid-answer/)
  assert.deepEqual(await kept(), before)
})

test('without storage, an answer is read whole up to a limit', async () => {
  mode = 'json'
  const whole = (size: number) =>
    callMcpTool(
      async (_url, init) => {
        const message = JSON.parse(init!.body as string)
        return message.id === undefined
          ? new Response(null, { status: 202 })
          : Response.json({
              id: message.id,
              result:
                message.method === 'tools/call' ? { structuredContent: 'x'.repeat(size) } : {},
            })
      },
      { url: 'https://mcp.example.com/mcp' },
      'any',
      {},
    )
  assert.equal(((await whole(3_000_000)) as string).length, 3_000_000)
  await assert.rejects(whole(17 * 1024 * 1024), /over 16 MB, too large to read here/)
})

/** A call as a runner of this protocol makes it, through its hub; what it heard. */
async function call(operation: string, protocolVersion?: number) {
  const { handleConnectorCall } = await import('../src/connector-calls.js')
  const { fakeRunner } = await import('./in-hub.js')
  const { localHub } = await import('../src/hub/memory-host.js')
  const runner = await fakeRunner(scope, computerId)
  if (protocolVersion)
    localHub(scope.workspaceId).runners.get(computerId)!.protocolVersion = protocolVersion
  const callId = randomUUID()
  await runner.run(() =>
    handleConnectorCall(
      { computerId, ...scope },
      { type: 'connector.call', callId, sessionId, connectionId, operation, input: {} },
      runner.reply,
      { live: runner.live },
    ),
  )
  runner.close()
  return runner.sent.find((m) => m.callId === callId) as unknown as {
    ok: boolean
    error?: string
    output?: unknown
    stored?: StoredAnswer
  }
}

const as = (path: string, method = 'GET', bearer = token) =>
  runnerAnswers.request(path, { method, headers: { authorization: `Bearer ${bearer}` } })

test('the runner gets where a large answer is, fetches it, and removes it', { skip }, async () => {
  mode = 'stream'
  const answer = await call('listings_listings')
  assert.equal(answer.ok, true, answer.error)
  assert.equal(answer.output, undefined)
  const { stored } = answer
  assert.ok(stored)
  const path = `/${sessionId}/${stored.id}`
  const parts = []
  for (let i = 0; i < stored.parts; i++) {
    const response = await as(`${path}/${i}`)
    assert.equal(response.status, 200)
    parts.push(Buffer.from(await response.arrayBuffer()))
  }
  assert.deepEqual(outputOfStored(Buffer.concat(parts).toString(), stored.kind), LISTINGS)

  // Only the thread's own computer, and only an answer's parts.
  assert.equal((await as(`${path}/0`, 'GET', otherToken)).status, 404)
  assert.equal((await as(`${path}?parts=3`, 'DELETE', otherToken)).status, 404)
  assert.equal((await as(`${path}/0`, 'GET', 'nobody')).status, 401)
  assert.equal((await as(`/${sessionId}/..%2F..%2Fx/0`)).status, 400)
  assert.equal((await as(`${path}/64`)).status, 400)

  assert.equal((await as(`${path}?parts=${stored.parts}`, 'DELETE')).status, 200)
  assert.equal((await as(`${path}/0`)).status, 404)
})

test('a small answer, or any to a runner from before, comes in the message', { skip }, async () => {
  mode = 'stream'
  assert.deepEqual((await call('listings_few')).output, small)
  const old = await call('listings_listings', 71)
  assert.equal(old.stored, undefined)
  assert.deepEqual(old.output, LISTINGS)
})

test(
  'an approved call answers from storage, or quotes its start once its tool left',
  { skip },
  async () => {
    mode = 'stream'
    const { handleConnectorCall, decideTicket } = await import('../src/connector-calls.js')
    const { fakeRunner } = await import('./in-hub.js')
    await prisma.teammate.updateMany({
      where: scope,
      data: { permissionPolicy: { connectorWrites: 'ask' } },
    })
    for (const leaves of [false, true]) {
      const runner = await fakeRunner(scope, computerId)
      const callId = randomUUID()
      await runner.run(() =>
        handleConnectorCall(
          { computerId, ...scope },
          {
            type: 'connector.call',
            callId,
            sessionId,
            connectionId,
            operation: 'listings_export',
            input: { leaves },
          },
          runner.reply,
          { live: runner.live },
        ),
      )
      const ticketId = runner.sent.find((m) => m.type === 'connector.pending')!.ticketId!
      called = () => leaves && runner.close()
      await decideTicket({ ...scope, memberId: ids.member }, ticketId, { approved: true })
      let done = null
      for (let i = 0; i < 200 && !done; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        done = await prisma.heldCall.findFirst({ where: { ticketId, status: 'done' } })
      }
      assert.ok(done, 'made once decided')
      called = () => {}
      const heard = runner.sent.find((m) => m.type === 'connector.result')
      const note = await prisma.wakeup.findFirst({ where: { sourceId: `held:${ticketId}` } })
      runner.close()
      if (leaves) {
        assert.equal(heard, undefined)
        assert.match(note!.note!, /"items":\[\{"i":0,/)
        assert.match(note!.note!, /… cut/)
        assert.ok(note!.note!.length < 10_000)
      } else {
        assert.ok(heard?.stored)
        assert.equal(heard.output, undefined)
      }
    }
  },
)
