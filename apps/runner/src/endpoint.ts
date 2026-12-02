// OpenAI-compatible endpoints (docs/harnesses.md, behind the pi_harness feature): an API the person
// chooses (Together, Groq, DeepInfra, their own vLLM or Ollama…), by its address and an API key,
// which Pi runs that API's models on. Its "sign-in" is the key pasted for the address the account
// was added with: the runner lists the endpoint's models with it (GET <address>/models), then keeps
// the address, the key and the models in the account's folder, readable by the runner alone, and
// backed up like the other logins (account-backups.ts). Pi runs inside the runner and reads it there
// (harness/pi.ts): the key never reaches a teammate's environment, its commands or its files.
import { lookup } from 'node:dns/promises'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { type AccountRef, EndpointModels, EndpointUrl } from '@brigade/contracts'
import { CLOUD } from './config.js'
import { commitLoginFile, keyId } from './openrouter.js'

/** The account's file in its folder (ACCOUNT_LOGIN_FILES): its address, key and models. */
export const ENDPOINT_FILE = 'endpoint.json'
/** What the dashboard sends for an endpoint that takes no key (a local Ollama). */
export const NO_KEY = 'none'
/** How long listing the endpoint's models waits for it. */
const LIST_MS = 15_000
/** The most of a `/models` answer read: an endpoint answering more is refused, unread past it. */
const LIST_BYTES = 2 * 1024 * 1024
/**
 * The most an endpoint's file may weigh, under the backups' 64 KiB a file (account-backups.ts): a
 * catalog that would go past it keeps its first models only, so the key is always backed up.
 */
export const ENDPOINT_FILE_MAX = 60_000

export type Endpoint = { baseUrl: string; key: string; models: string[] }

/**
 * Why an endpoint does not run on a cloud computer, for now: Pi's requests to it go through an
 * OpenAI client that follows redirects, which the runner cannot hold to its address rules
 * (reachableNow covers the address it is given, not where it is sent on).
 */
export const ON_CLOUD =
  'OpenAI-compatible endpoints run on your own computer for now, not on the cloud computer.'

/** Never let a key reach a message. */
const redact = (text: string, key: string) =>
  key && key !== NO_KEY ? text.split(key).join('[key]') : text

/** Whether an IP address is the computer itself, a private network's, or link-local (metadata). */
export function privateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(ip) === 6) {
    // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is that IPv4 address.
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1]
    if (mapped) return privateAddress(mapped)
    return ip === '::' || ip === '::1' || /^(fc|fd|fe[89ab])/.test(ip)
  }
  const v4 = ip
    .match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
    ?.slice(1)
    .map(Number)
  if (!v4) return false
  const [a, b] = v4 as [number, number]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/**
 * Whether the runner may call this address, by its text alone. On a cloud computer, never the
 * computer itself nor a private or link-local address: the runner reaches what its teammates may
 * not (its own services, the provider's metadata). On a member's own machine, their localhost too
 * (a local Ollama). `reachableNow` also resolves the name.
 */
export function reachable(baseUrl: string, cloud = CLOUD): boolean {
  if (!EndpointUrl.safeParse(baseUrl).success) return false
  if (!cloud) return true
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal'))
    return false
  return !isIP(host) || !privateAddress(host)
}

/**
 * Whether the runner may call this address now: by its text, and on a cloud computer by every
 * address its name resolves to, none of them private (a public name pointing inside). Asked before
 * each call the runner makes to it (the models list) and before each Pi session on it; https on a
 * cloud computer keeps a name that resolves elsewhere since from completing a handshake with the
 * computer's plain-http services (its metadata).
 */
export async function reachableNow(
  baseUrl: string,
  cloud = CLOUD,
  resolve: (host: string) => Promise<string[]> = async (host) =>
    (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
): Promise<boolean> {
  if (!reachable(baseUrl, cloud)) return false
  if (!cloud) return true
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) return true
  const addresses = await resolve(host).catch(() => [] as string[])
  return addresses.length > 0 && !addresses.some(privateAddress)
}

/** `/models` under the endpoint's address. */
const modelsUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, '')}/models`

/**
 * The endpoint's models, as its `/models` lists them (OpenAI's shape: `{ data: [{ id }] }`), sorted.
 * Throws, saying why, when it refuses the key, lists none, or cannot be reached. `fetcher` is for
 * tests.
 */
export async function listModels(
  baseUrl: string,
  key: string,
  fetcher: typeof fetch = fetch,
  resolve?: (host: string) => Promise<string[]>,
): Promise<string[]> {
  if (!(await reachableNow(baseUrl, CLOUD, resolve)))
    throw new Error(
      'This endpoint’s address is not one Brigade calls from a cloud computer: use its public https address.',
    )
  let response: Response
  try {
    response = await fetcher(modelsUrl(baseUrl), {
      headers: {
        accept: 'application/json',
        ...(key && key !== NO_KEY ? { authorization: `Bearer ${key}` } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(LIST_MS),
    })
  } catch (error) {
    throw new Error(
      `Could not reach ${new URL(baseUrl).host}: ${redact(error instanceof Error ? error.message : String(error), key)}`,
    )
  }
  if (response.status === 401 || response.status === 403)
    throw new Error('The endpoint refused this key.')
  if (!response.ok)
    throw new Error(
      `The endpoint did not list its models (HTTP ${response.status} for ${modelsUrl(baseUrl)}). Check that the address ends where its /models and /chat/completions are, such as …/v1.`,
    )
  const body = (await readJson(response, LIST_BYTES)) as { data?: unknown } | undefined
  const ids = Array.isArray(body?.data)
    ? body.data.flatMap((m: unknown) =>
        m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string'
          ? [(m as { id: string }).id]
          : [],
      )
    : []
  const models = [...new Set(ids)]
    .filter((id) => id.length > 0 && id.length <= 200)
    .sort()
    .slice(0, 300)
  if (models.length === 0) throw new Error('The endpoint listed no models.')
  return EndpointModels.parse(models)
}

/**
 * A response's JSON, read up to `max` bytes: one that says it is longer, or goes past it, is
 * refused before more is read. Undefined for what is not JSON.
 */
async function readJson(response: Response, max: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? NaN)
  if (declared > max) throw new Error('The endpoint’s list of models is too long to read.')
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      throw new Error('The endpoint’s list of models is too long to read.')
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * An endpoint as its file keeps it, within ENDPOINT_FILE_MAX: its first models only when all of
 * them would weigh more, so that the file, and its key with it, is always backed up.
 */
export function fitted(endpoint: Endpoint): Endpoint {
  const models = [...endpoint.models]
  while (
    models.length > 1 &&
    Buffer.byteLength(JSON.stringify({ ...endpoint, models })) > ENDPOINT_FILE_MAX
  )
    models.pop()
  return { ...endpoint, models }
}

/** The account's endpoint, or undefined without one. `dir` is the account's folder (accountDir). */
export async function readEndpoint(dir: string): Promise<Endpoint | undefined> {
  const text = await readFile(join(dir, ENDPOINT_FILE), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (!text) return undefined
  try {
    const value = JSON.parse(text) as Partial<Endpoint>
    if (
      typeof value.baseUrl !== 'string' ||
      typeof value.key !== 'string' ||
      !EndpointModels.safeParse(value.models).success
    )
      return undefined
    return { baseUrl: value.baseUrl, key: value.key, models: value.models! }
  } catch {
    return undefined
  }
}

/** Keep it in the account's folder (commitLoginFile): false when `current` said no. */
export const saveEndpoint = (
  dir: string,
  endpoint: Endpoint,
  current?: () => boolean,
  renaming?: () => void,
) => commitLoginFile(dir, ENDPOINT_FILE, JSON.stringify(fitted(endpoint)), current, renaming)

type Prompt = { url: string; flow: 'paste' }
type Done = { ok: boolean; error?: string; email?: string; org?: string; models?: string[] }

/**
 * An endpoint's sign-in: it asks for the key at once (the dashboard's paste step), lists the
 * endpoint's models with it and keeps the three. A key the endpoint refuses, or an endpoint that
 * lists no model, fails the sign-in and leaves what the account had.
 */
export class EndpointLogin {
  private finished = false
  private checking = false
  /** Its file's rename is under way: it lands, so the sign-in ends saying so, cancelled or not. */
  private committing = false
  private readonly timer: NodeJS.Timeout

  constructor(
    readonly account: AccountRef,
    private readonly dir: string,
    private readonly baseUrl: string,
    onPrompt: (prompt: Prompt) => void,
    private readonly onDone: (done: Done) => void,
    timeoutMs: number,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.timer = setTimeout(() => this.cancel('Sign-in timed out'), timeoutMs)
    queueMicrotask(() => {
      if (!this.finished) onPrompt({ url: baseUrl, flow: 'paste' })
    })
  }

  /** The key the person pasted (NO_KEY for none). Checked, then kept; never logged. */
  submit(code: string) {
    const key = code.trim()
    if (this.finished || this.checking) return
    this.checking = true
    void (async () => {
      try {
        if (CLOUD) throw new Error(ON_CLOUD)
        if (/\s/.test(key)) throw new Error('An API key has no spaces in it.')
        // As its file keeps them: the models a backup can hold (fitted).
        const { models } = fitted({
          baseUrl: this.baseUrl,
          key,
          models: await listModels(this.baseUrl, key, this.fetcher),
        })
        // Kept only while this is still the account's sign-in (not cancelled, not replaced).
        const kept = await saveEndpoint(
          this.dir,
          { baseUrl: this.baseUrl, key, models },
          () => !this.finished,
          () => (this.committing = true),
        )
        if (!kept) return
        this.finish({
          ok: true,
          email: new URL(this.baseUrl).host,
          // Two keys for one address are two accounts: told apart by a digest, never the key.
          org: keyId(`${this.baseUrl}\n${key}`),
          models,
        })
      } catch (error) {
        this.finish({
          ok: false,
          error: redact(error instanceof Error ? error.message : String(error), key).slice(0, 300),
        })
      } finally {
        this.checking = false
      }
    })()
  }

  /**
   * Stop it: what the account had stays. Once its own file's rename is under way, too late: it
   * lands, and the sign-in ends saying it did (a replacing sign-in commits after it).
   */
  cancel(reason = 'Cancelled', _keepDir = false) {
    if (this.committing) return
    this.finish({ ok: false, error: reason })
  }

  private finish(done: Done) {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.timer)
    this.onDone(done)
  }
}
