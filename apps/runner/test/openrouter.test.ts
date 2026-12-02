import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AccountRef } from '@brigade/contracts'

// OpenRouter accounts (openrouter.ts): an API key pasted at the account's sign-in, checked with
// OpenRouter, kept in the account's folder for the runner alone, and read by Pi for each request.

const home = await mkdtemp(join(tmpdir(), 'brigade-openrouter-'))
process.env.BRIGADE_HOME = home
process.env.BRIGADE_ACCOUNTS_DIR = join(home, 'accounts')
const { Accounts } = await import('../src/accounts.js')
const { checkKey, keyLimits, readKey, OPENROUTER_KEY_FILE, OPENROUTER_KEYS_URL } =
  await import('../src/openrouter.js')
const { loginCredentials, PiLoginError, piModel } = await import('../src/harness/pi.js')
const { readLogin, writeLogin } = await import('../src/account-backups.js')
const { EventMapper } = await import('../src/harness/events.js')

test.after(() => rm(home, { recursive: true, force: true }))

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef'
const account = (id: string): AccountRef => ({ id, provider: 'openrouter', source: 'brigade' })
const dirOf = (id: string) => join(home, 'accounts', id)

/** OpenRouter's GET /key as a stand-in: the key it accepts, and what it says of it. */
function openRouter(data: Record<string, unknown> = { label: 'sk-or-v1-012...def' }) {
  const calls: { url: string; auth: string | null }[] = []
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization')
    calls.push({ url: String(input), auth })
    if (auth !== `Bearer ${KEY}`)
      return new Response(
        JSON.stringify({ error: { code: 401, message: 'No auth credentials found' } }),
        {
          status: 401,
        },
      )
    return new Response(JSON.stringify({ data }), { status: 200 })
  }) as typeof fetch
  return { fetcher, calls }
}

/** A sign-in through Accounts, as the runner runs one: its prompt, then what it ended with. */
function signIn(id: string, fetcher: typeof fetch) {
  const prompts: { url: string; flow: string }[] = []
  let resolve!: (done: { ok: boolean; error?: string; email?: string }) => void
  const done = new Promise<{ ok: boolean; error?: string; email?: string }>((r) => (resolve = r))
  const accounts = new Accounts(
    { prompt: (_loginId, prompt) => prompts.push(prompt), done: (_loginId, d) => resolve(d) },
    async () => {
      throw new Error('An OpenRouter sign-in runs no CLI')
    },
    fetcher,
  )
  return { accounts, prompts, done }
}

test('the sign-in asks for a key at once, checks it with OpenRouter, and keeps it for the runner alone', async () => {
  const { fetcher, calls } = openRouter()
  const { accounts, prompts, done } = signIn('or-1', fetcher)
  await accounts.start('login-1', account('or-1'))
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(prompts, [{ url: OPENROUTER_KEYS_URL, flow: 'paste' }])
  accounts.submit('login-1', `  ${KEY}\n`)
  const result = await done
  // Its masked label names it: never the key.
  assert.deepEqual(result, { ok: true, email: 'Key ending def' })
  assert.deepEqual(calls, [{ url: 'https://openrouter.ai/api/v1/key', auth: `Bearer ${KEY}` }])
  assert.equal(await readKey(dirOf('or-1')), KEY)
  assert.equal((await stat(join(dirOf('or-1'), OPENROUTER_KEY_FILE))).mode & 0o777, 0o600)
  assert.equal((await stat(dirOf('or-1'))).mode & 0o777, 0o700)
  assert.equal(accounts.busy, false)
})

test('a key OpenRouter refuses fails the sign-in, says why without the key, and keeps the one before', async () => {
  await mkdir(dirOf('or-2'), { recursive: true })
  await writeFile(join(dirOf('or-2'), OPENROUTER_KEY_FILE), `${KEY}\n`)
  const { fetcher } = openRouter()
  const { accounts, done } = signIn('or-2', fetcher)
  await accounts.start('login-2', account('or-2'))
  const wrong = 'sk-or-v1-ffffffffffffffffffffffffffffffff'
  accounts.submit('login-2', wrong)
  const result = await done
  assert.equal(result.ok, false)
  assert.match(result.error!, /OpenRouter refused this key/)
  assert.ok(!result.error!.includes(wrong))
  assert.equal(await readKey(dirOf('or-2')), KEY)
})

test('what is not an OpenRouter key is refused before it goes anywhere', async () => {
  const { fetcher, calls } = openRouter()
  const { accounts, done } = signIn('or-3', fetcher)
  await accounts.start('login-3', account('or-3'))
  accounts.submit('login-3', 'sk-ant-oat01-not-an-openrouter-key')
  const result = await done
  assert.equal(result.ok, false)
  assert.match(result.error!, /not an OpenRouter API key/)
  assert.equal(calls.length, 0)
  assert.equal(await readKey(dirOf('or-3')), undefined)
})

test('removing the account deletes its key', async () => {
  await mkdir(dirOf('or-4'), { recursive: true })
  await writeFile(join(dirOf('or-4'), OPENROUTER_KEY_FILE), `${KEY}\n`)
  const { accounts } = signIn('or-4', openRouter().fetcher)
  await accounts.remove(account('or-4'))
  await assert.rejects(stat(dirOf('or-4')), { code: 'ENOENT' })
})

test('Pi reads the key for each request, and says what to do without one', async () => {
  await mkdir(dirOf('or-5'), { recursive: true })
  const store = loginCredentials(account('or-5'))
  await assert.rejects(store.read('openrouter'), PiLoginError)
  assert.deepEqual(await store.list(), [])
  await writeFile(join(dirOf('or-5'), OPENROUTER_KEY_FILE), `${KEY}\n`)
  assert.deepEqual(await store.read('openrouter'), { type: 'api_key', key: KEY })
  // Never another provider's.
  assert.equal(await store.read('anthropic'), undefined)
  assert.deepEqual(await store.list(), [{ providerId: 'openrouter', type: 'api_key' }])
  // A key is never refreshed.
  assert.deepEqual(await store.modify('openrouter', async () => undefined as never), {
    type: 'api_key',
    key: KEY,
  })
})

test("Pi's model for an OpenRouter account is OpenRouter's own id under its provider", () => {
  assert.equal(
    piModel(account('or-6'), 'openrouter/moonshotai/kimi-k3.1-pro'),
    'openrouter/moonshotai/kimi-k3.1-pro',
  )
})

test('the key is backed up with the other logins, and comes back to a folder no teammate reaches', async () => {
  await mkdir(dirOf('or-7'), { recursive: true })
  await writeFile(join(dirOf('or-7'), OPENROUTER_KEY_FILE), `${KEY}\n`, { mode: 0o600 })
  const login = await readLogin(dirOf('or-7'))
  assert.deepEqual(
    login?.files.map((f) => f.name),
    [OPENROUTER_KEY_FILE],
  )
  const restored = join(home, 'restored', 'or-7')
  await writeLogin(restored, 'or-7', login!)
  assert.equal(await readFile(join(restored, OPENROUTER_KEY_FILE), 'utf8'), `${KEY}\n`)
  assert.equal((await stat(join(restored, OPENROUTER_KEY_FILE))).mode & 0o777, 0o600)
  assert.equal((await stat(restored)).mode & 0o777, 0o700)
})

test("a key's spending limit is read as a usage limit; none without a limit", async () => {
  await mkdir(dirOf('or-8'), { recursive: true })
  await writeFile(join(dirOf('or-8'), OPENROUTER_KEY_FILE), `${KEY}\n`)
  const limited = openRouter({ label: 'Team', limit: 20, limit_remaining: 5, usage: 15 })
  assert.deepEqual(await keyLimits(account('or-8'), dirOf('or-8'), limited.fetcher), [
    { window: 'key_limit', utilization: 0.75, resetsAt: null },
  ])
  const unlimited = openRouter({ label: 'Team', limit: null, usage: 3 })
  assert.deepEqual(await keyLimits(account('or-8'), dirOf('or-8'), unlimited.fetcher), [])
  // OpenRouter down: nothing, never a failure.
  const down = (async () => {
    throw new Error('getaddrinfo ENOTFOUND openrouter.ai')
  }) as typeof fetch
  assert.deepEqual(await keyLimits(account('or-8'), dirOf('or-8'), down), [])
})

test('a key with a name of its own keeps it; OpenRouter unreachable is said, without the key', async () => {
  assert.deepEqual(await checkKey(KEY, openRouter({ label: 'Brigade teammates' }).fetcher), {
    label: 'Brigade teammates',
  })
  const down = (async () => {
    throw new Error(`fetch failed for ${KEY}`)
  }) as typeof fetch
  await assert.rejects(checkKey(KEY, down), (error: Error) => {
    assert.match(error.message, /Could not reach OpenRouter/)
    assert.ok(!error.message.includes(KEY))
    return true
  })
})

test("OpenRouter's out-of-credit errors count as out of usage", () => {
  for (const message of [
    'Insufficient credits. Add more using https://openrouter.ai/settings/credits',
    'This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 1234.',
    'Key limit exceeded (total limit). Manage it using https://openrouter.ai/settings/keys',
  ])
    assert.deepEqual(EventMapper.exhaustedBy(message), { resetsAt: null }, message)
})
