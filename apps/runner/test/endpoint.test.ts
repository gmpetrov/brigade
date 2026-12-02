import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { HarnessAgent } from '@ai-sdk/harness/agent'
import { type AccountRef, type AgentEvent, endpointModel } from '@brigade/contracts'

// OpenAI-compatible endpoints (endpoint.ts): an address and an API key, checked by listing the
// endpoint's models, kept in the account's folder for the runner alone, and run by Pi under a
// provider of the account's own. Here the endpoint is a local stand-in for one (its /models and its
// streamed /chat/completions), which keeps what it was sent.

const home = await mkdtemp(join(tmpdir(), 'brigade-endpoint-'))
process.env.BRIGADE_HOME = home
process.env.BRIGADE_ACCOUNTS_DIR = join(home, 'accounts')
const { Accounts } = await import('../src/accounts.js')
const { ENDPOINT_FILE, listModels, readEndpoint, reachable } = await import('../src/endpoint.js')
const { keyId } = await import('../src/openrouter.js')
const { createPiHarness, endpointOf, loginCredentials, piModel } =
  await import('../src/harness/pi.js')
const { readLogin, writeLogin } = await import('../src/account-backups.js')
const { EventMapper } = await import('../src/harness/events.js')
const { createLocalSandboxSession, freePort } = await import('../src/harness/local-sandbox.js')
const { loadPi } = await import('../src/pi-package.js')

const pi = await loadPi(
  process.env.PI_TEST_INSTALL_ROOT
    ? { fromPackage: false, root: process.env.PI_TEST_INSTALL_ROOT }
    : {},
)

const KEY = 'tgp_v1_0123456789abcdef'
/** File modes are POSIX: Windows has none to check (Windows CI runs this file too). */
const assertMode = async (path: string, mode: number) => {
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, mode)
}
const account = (id: string): AccountRef => ({ id, provider: 'endpoint', source: 'brigade' })
const dirOf = (id: string) => join(home, 'accounts', id)

type Sent = { url: string; method: string; auth: string | undefined; body: any }
let server: Server
let baseUrl: string
const sent: Sent[] = []
/** The key the stand-in takes: none to take any request. */
let wanted: string | undefined = KEY

const read = async (request: IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

before(async () => {
  server = createServer(async (request, response) => {
    const text = await read(request)
    const auth = request.headers.authorization
    sent.push({
      url: request.url ?? '',
      method: request.method ?? '',
      auth,
      body: text ? JSON.parse(text) : undefined,
    })
    if (wanted && auth !== `Bearer ${wanted}`) {
      response.writeHead(401, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ error: { message: 'Invalid API key' } }))
    }
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'meta-llama/Llama-4-Maverick', object: 'model' },
            { id: 'Qwen/Qwen3.8-Coder', object: 'model' },
            { id: 'Qwen/Qwen3.8-Coder', object: 'model' },
          ],
        }),
      )
    }
    const body = JSON.parse(text)
    const chunk = (choice: object, extra: object = {}) =>
      `data: ${JSON.stringify({ id: 'c-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [choice], ...extra })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      chunk({
        index: 0,
        delta: { role: 'assistant', content: 'Hi from Llama.' },
        finish_reason: null,
      }) +
        chunk(
          { index: 0, delta: {}, finish_reason: 'stop' },
          { usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } },
        ) +
        'data: [DONE]\n\n',
    )
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/v1`
})

after(async () => {
  await new Promise<void>((done) => server.close(() => done()))
  await rm(home, { recursive: true, force: true })
})

/** A sign-in through Accounts, as the runner runs one. */
function signIn() {
  const prompts: { url: string; flow: string }[] = []
  type Done = { ok: boolean; error?: string; email?: string; org?: string; models?: string[] }
  let resolve!: (done: Done) => void
  const done = new Promise<Done>((r) => (resolve = r))
  const accounts = new Accounts(
    { prompt: (_id, prompt) => prompts.push(prompt), done: (_id, d) => resolve(d) },
    async () => {
      throw new Error('An endpoint’s sign-in runs no CLI')
    },
  )
  return { accounts, prompts, done }
}

test('the sign-in lists the endpoint’s models with the key, and keeps address, key and models for the runner alone', async () => {
  sent.length = 0
  const { accounts, prompts, done } = signIn()
  await accounts.start('l-1', account('ep-1'), baseUrl)
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(prompts, [{ url: baseUrl, flow: 'paste' }])
  accounts.submit('l-1', ` ${KEY} `)
  const result = await done
  assert.deepEqual(result, {
    ok: true,
    email: new URL(baseUrl).host,
    org: keyId(`${baseUrl}\n${KEY}`),
    models: ['Qwen/Qwen3.8-Coder', 'meta-llama/Llama-4-Maverick'],
  })
  assert.deepEqual(
    sent.map((s) => [s.method, s.url, s.auth]),
    [['GET', '/v1/models', `Bearer ${KEY}`]],
  )
  assert.deepEqual(await readEndpoint(dirOf('ep-1')), {
    baseUrl,
    key: KEY,
    models: ['Qwen/Qwen3.8-Coder', 'meta-llama/Llama-4-Maverick'],
  })
  await assertMode(join(dirOf('ep-1'), ENDPOINT_FILE), 0o600)
  await assertMode(dirOf('ep-1'), 0o700)
})

test('a key the endpoint refuses fails the sign-in without saying the key, and keeps what it had', async () => {
  const { accounts, done } = signIn()
  await accounts.start('l-2', account('ep-1'), baseUrl)
  accounts.submit('l-2', 'wrong-key-123')
  const result = await done
  assert.equal(result.ok, false)
  assert.match(result.error!, /refused this key/)
  assert.equal((await readEndpoint(dirOf('ep-1')))?.key, KEY)
})

test('an endpoint without an address is refused at once', async () => {
  const { accounts } = signIn()
  await assert.rejects(accounts.start('l-3', account('ep-3')), /no address/)
})

test('an endpoint that takes no key is called without one', async () => {
  wanted = undefined
  sent.length = 0
  try {
    assert.deepEqual(await listModels(baseUrl, 'none'), [
      'Qwen/Qwen3.8-Coder',
      'meta-llama/Llama-4-Maverick',
    ])
    assert.equal(sent[0]!.auth, undefined)
  } finally {
    wanted = KEY
  }
})

test('on a cloud computer, the computer itself and private networks are not called', () => {
  for (const url of [
    'http://localhost:11434/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.5/v1',
    'https://169.254.169.254/latest',
    'https://192.168.1.10/v1',
    'https://[::1]/v1',
    'https://metadata.google.internal/v1',
  ])
    assert.equal(reachable(url, true), false, url)
  assert.equal(reachable('https://api.together.xyz/v1', true), true)
  // A member's own machine: its localhost is theirs (a local Ollama).
  assert.equal(reachable('http://localhost:11434/v1', false), true)
  // Never plain http elsewhere.
  assert.equal(reachable('http://api.together.xyz/v1', false), false)
})

test('the endpoint is backed up with the other logins, and comes back to a folder no teammate reaches', async () => {
  const login = await readLogin(dirOf('ep-1'))
  assert.deepEqual(
    login?.files.map((f) => f.name),
    [ENDPOINT_FILE],
  )
  const restored = join(home, 'restored', 'ep-1')
  await writeLogin(restored, 'ep-1', login!)
  assert.deepEqual(await readEndpoint(restored), await readEndpoint(dirOf('ep-1')))
  await assertMode(join(restored, ENDPOINT_FILE), 0o600)
})

test('Pi reads the key under the account’s own provider, and names its models there', async () => {
  const store = loginCredentials(account('ep-1'))
  assert.deepEqual(await store.read('endpoint-ep-1'), { type: 'api_key', key: KEY })
  assert.equal(await store.read('openrouter'), undefined)
  assert.equal(await store.read('endpoint-other'), undefined)
  assert.equal(
    piModel(account('ep-1'), endpointModel('ep-1', 'meta-llama/Llama-4-Maverick')),
    'endpoint-ep-1/meta-llama/Llama-4-Maverick',
  )
  await mkdir(dirOf('ep-empty'), { recursive: true })
  await assert.rejects(endpointOf(account('ep-empty')), /sign in to this endpoint again/)
})

test('a turn on an endpoint’s model goes to the endpoint, with its key, under its own id', async () => {
  sent.length = 0
  const workDir = await mkdtemp(join(tmpdir(), 'endpoint-turn-'))
  const agent = new HarnessAgent({
    harness: createPiHarness({
      pi,
      account: account('ep-1'),
      effort: undefined,
      mcpServers: {},
      skills: [],
      endpoint: (await endpointOf(account('ep-1')))!,
    }),
    tools: {},
    model: piModel(account('ep-1'), endpointModel('ep-1', 'meta-llama/Llama-4-Maverick')),
    instructions: 'You are Riley, a teammate in Brigade.',
    permissionMode: 'allow-all',
    sandboxConfig: { workDir: '.' },
  })
  const sandbox = createLocalSandboxSession({
    id: `ep-${Date.now()}`,
    workingDirectory: workDir,
    port: await freePort(),
    env: { PATH: process.env.PATH ?? '', HOME: workDir },
    shell: 'bash',
  })
  const session = await agent.createSession({
    sessionId: `ep-${Date.now()}`,
    sandboxSession: sandbox,
  })
  const events: AgentEvent[] = []
  try {
    const mapper = new EventMapper((event) => events.push({ ...event, at: '' } as AgentEvent))
    const result = await agent.stream({ session, prompt: 'Say hi.' })
    for await (const part of result.fullStream) mapper.map(part)
    assert.equal(mapper.error, undefined)
  } finally {
    await session.destroy().catch(() => undefined)
    await sandbox.destroy()
    await rm(workDir, { recursive: true, force: true })
  }
  const call = sent.find((s) => s.url === '/v1/chat/completions')
  assert.ok(call, `no chat completion: ${sent.map((s) => s.url).join(', ')}`)
  assert.equal(call.auth, `Bearer ${KEY}`)
  assert.equal(call.body.model, 'meta-llama/Llama-4-Maverick')
  const done = events.find((e) => e.type === 'message.done') as { text: string } | undefined
  assert.equal(done?.text, 'Hi from Llama.')
})
