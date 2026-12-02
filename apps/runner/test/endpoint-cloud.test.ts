import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AccountRef } from '@brigade/contracts'

// On a cloud computer, no OpenAI-compatible endpoint signs in or runs, for now (endpoint.ts
// ON_CLOUD): Pi's requests to one follow redirects the runner cannot hold to its address rules.

const home = await mkdtemp(join(tmpdir(), 'brigade-endpoint-cloud-'))
process.env.BRIGADE_HOME = home
process.env.BRIGADE_ACCOUNTS_DIR = join(home, 'accounts')
process.env.BRIGADE_CLOUD = '1'
const { Accounts } = await import('../src/accounts.js')
const { ENDPOINT_FILE, ON_CLOUD } = await import('../src/endpoint.js')
const { endpointOf } = await import('../src/harness/pi.js')

test.after(() => rm(home, { recursive: true, force: true }))

const account: AccountRef = { id: 'ep-cloud', provider: 'endpoint', source: 'brigade' }

test('an endpoint neither signs in nor runs on a cloud computer, and is never called', async () => {
  let called = false
  const fetcher = (async () => {
    called = true
    return new Response('{}')
  }) as unknown as typeof fetch
  let resolve!: (done: { ok: boolean; error?: string }) => void
  const done = new Promise<{ ok: boolean; error?: string }>((r) => (resolve = r))
  const accounts = new Accounts(
    { prompt: () => undefined, done: (_id, d) => resolve(d) },
    async () => {
      throw new Error('An endpoint’s sign-in runs no CLI')
    },
    fetcher,
  )
  await accounts.start('l', account, 'https://api.together.xyz/v1')
  accounts.submit('l', 'a-key-123')
  assert.deepEqual(await done, { ok: false, error: ON_CLOUD })
  assert.equal(called, false)
  // One whose file is there (restored from a member's machine's backup, say) does not run either.
  await mkdir(join(home, 'accounts', account.id), { recursive: true })
  await writeFile(
    join(home, 'accounts', account.id, ENDPOINT_FILE),
    JSON.stringify({ baseUrl: 'https://api.together.xyz/v1', key: 'k', models: ['m'] }),
  )
  await assert.rejects(endpointOf(account), (error: Error) => error.message === ON_CLOUD)
})
