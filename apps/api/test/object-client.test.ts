import assert from 'node:assert/strict'
import { test } from 'node:test'

// A workspace's hub object makes a database client each time it wakes (src/hub-object.ts). A
// connected client keeps its query compiler in the isolate's WebAssembly memory until it is
// disconnected: hubs waking every minute or so ran their isolate past 128 MB (Nov 25 to 29,
// 2026). A hub's client is disconnected once idle, and the one of its instance before when it
// wakes again.
process.env.DATABASE_URL ??= 'postgresql://test@localhost/test'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
const { objectPrismaClient } = await import('../src/db.js')

// Nothing listens there: each query fails at once, after the client has made its compiler.
const NOWHERE = 'postgresql://nobody@127.0.0.1:1/none'
const POOL = { max: 3, idleTimeoutMillis: 5_000 }
const IDLE_MS = 5
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function external() {
  await sleep(50)
  global.gc?.()
  global.gc?.()
  return process.memoryUsage().external
}

/** One wake of an object: its client made, one query run through it. */
async function wake(objectId: string, idleMs = IDLE_MS) {
  const made = objectPrismaClient(objectId, NOWHERE, POOL, idleMs)
  await made.use(() => made.client.$queryRawUnsafe('select 1').catch(() => undefined))
  return made
}

/** Its message, once it failed: the database out of reach, or a client that cannot query. */
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => String((error as Error).message),
  )

test('an object woken again and again does not keep the memory of its clients before', async () => {
  assert.ok(global.gc, 'run with --expose-gc')
  await wake('warm-up')
  const before = await external()
  // Never idle long enough: each wake's client is closed by the next one.
  for (let i = 0; i < 60; i++) await wake('hub-a', 3_000)
  const grown = (await external()) - before
  // Each client left connected kept about 1 to 2.5 MB (130 MB for 50 of them, measured).
  assert.ok(grown < 20e6, `external memory grew by ${Math.round(grown / 1e6)} MB over 60 wakes`)
})

test('objects that wake once each and go idle do not keep the memory of their clients', async () => {
  await wake('warm-up-2')
  const before = await external()
  for (let i = 0; i < 60; i++) await wake(`hub-once-${i}`)
  await sleep(IDLE_MS * 4)
  const grown = (await external()) - before
  assert.ok(grown < 20e6, `external memory grew by ${Math.round(grown / 1e6)} MB over 60 objects`)
})

test('a client closed once idle queries again; none is closed while something runs', async () => {
  const { client, use } = objectPrismaClient('hub-b', NOWHERE, POOL, IDLE_MS)
  let closes = 0
  const disconnect = client.$disconnect.bind(client)
  client.$disconnect = async () => {
    closes++
    return disconnect()
  }
  let finish!: () => void
  const long = use(() => new Promise<void>((resolve) => (finish = resolve)))
  await sleep(IDLE_MS * 4)
  assert.equal(closes, 0, 'closed while something ran')
  finish()
  await long
  await sleep(IDLE_MS * 4)
  assert.equal(closes, 1, 'not closed once idle')
  // Connects again: the database out of reach, not a client that is done.
  assert.match(await failure(client.$queryRawUnsafe('select 1')), /can't reach database server/i)
  // A run that throws counts as finished too.
  assert.throws(() =>
    use(() => {
      throw new Error('boom')
    }),
  )
  await sleep(IDLE_MS * 4)
  assert.equal(closes, 2)
})

test("a wake closes only its own object's client before, not another's", async () => {
  const a = objectPrismaClient('object-a', NOWHERE, POOL, 3_000).client
  const b = objectPrismaClient('object-b', NOWHERE, POOL, 3_000).client
  const closed: string[] = []
  for (const [name, client] of [
    ['a', a],
    ['b', b],
  ] as const) {
    const disconnect = client.$disconnect.bind(client)
    client.$disconnect = async () => {
      closed.push(name)
      return disconnect()
    }
  }
  objectPrismaClient('object-a', NOWHERE, POOL, 3_000)
  objectPrismaClient('object-c', NOWHERE, POOL, 3_000)
  assert.deepEqual(closed, ['a'])
})
