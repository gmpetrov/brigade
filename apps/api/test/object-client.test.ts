import assert from 'node:assert/strict'
import { test } from 'node:test'

// A workspace's hub object makes a database client each time it wakes (src/hub-object.ts). A
// client never disconnected keeps its query compiler in the isolate's WebAssembly memory for
// good: hubs waking every minute or so ran their isolate past 128 MB (Nov 25 to 29, 2026). The
// client of the object's instance before is closed when it wakes again.
process.env.DATABASE_URL ??= 'postgresql://test@localhost/test'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
const { objectPrismaClient } = await import('../src/db.js')

// Nothing listens there: each query fails at once, after the client has made its compiler.
const NOWHERE = 'postgresql://nobody@127.0.0.1:1/none'
const POOL = { max: 3, idleTimeoutMillis: 5_000 }

async function external() {
  await new Promise((resolve) => setTimeout(resolve, 20))
  global.gc?.()
  global.gc?.()
  return process.memoryUsage().external
}

/** An object waking `times` times, each making its client and running one query. */
async function wakes(objectId: string, times: number) {
  for (let i = 0; i < times; i++) {
    const client = objectPrismaClient(objectId, NOWHERE, POOL)
    await client.$queryRawUnsafe('select 1').catch(() => undefined)
  }
}

test("an object's client made again on each wake does not keep the memory of the one before", async () => {
  assert.ok(global.gc, 'run with --expose-gc')
  await wakes('warm-up', 3)
  const before = await external()
  await wakes('hub-a', 60)
  const grown = (await external()) - before
  // Each client left open kept about 1 to 2.5 MB (130 MB for 50 of them, measured).
  assert.ok(grown < 20e6, `external memory grew by ${Math.round(grown / 1e6)} MB over 60 wakes`)
})

test("a wake closes only its own object's client, not another's", async () => {
  const a = objectPrismaClient('object-a', NOWHERE, POOL)
  const b = objectPrismaClient('object-b', NOWHERE, POOL)
  let closed: string[] = []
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
  objectPrismaClient('object-a', NOWHERE, POOL)
  assert.deepEqual(closed, ['a'])
  closed = []
  objectPrismaClient('object-c', NOWHERE, POOL)
  assert.deepEqual(closed, [])
})
