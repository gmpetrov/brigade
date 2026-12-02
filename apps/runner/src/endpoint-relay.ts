// The runner's relay to an OpenAI-compatible endpoint (endpoint.ts), for Pi (harness/pi.ts). Pi's
// OpenAI client follows redirects and looks names up on its own, which the runner cannot hold to
// its address rules on a cloud computer (endpoint-net.ts). So Pi never calls the endpoint itself:
// it calls this relay, on the runner's own loopback, which makes each request through
// endpointRequest (no redirect followed, only public addresses from a cloud computer) and streams
// the answer back as it comes.
//
// The relay also holds the key: Pi is given a token of the relay's instead, and the relay sends the
// account's key, read from its file at each request (a key signed in again is used at once). The
// token, random for each relay, is what keeps any other process on the computer from using the
// relay and the member's key: a teammate's commands run in their thread's own network on a cloud
// computer, which does not reach the runner's loopback, and where they share it (a member's own
// machine, an older cloud computer) they do not have the token.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Transform, type TransformCallback } from 'node:stream'
import { CLOUD } from './config.js'
import { type Endpoint, NO_KEY } from './endpoint.js'
import { REDIRECTED, endpointRequest, isRedirect } from './endpoint-net.js'

/** What Pi is given for an endpoint: the relay's address and its token, in place of the key. */
export type Relay = { baseUrl: string; token: string; close: () => void }

/** The most a request from Pi may weigh (its whole conversation, images included). */
const BODY_MAX = 64 * 1024 * 1024

/** The most of an answer passed on: a whole streamed reply fits well within it. */
const ANSWER_MAX = 64 * 1024 * 1024
/** The most of an error's answer passed on: Pi keeps an error whole in memory. */
const ERROR_MAX = 1024 * 1024
/** The most of a streamed answer between two events' ends (a blank line): Pi keeps it whole. */
const EVENT_MAX = 8 * 1024 * 1024

/** Where Pi's provider points under the relay: the endpoint's own host and path (relayPrefix). */
export const relayPrefix = (baseUrl: string) => {
  const url = new URL(baseUrl)
  return `/${url.host}${url.pathname.replace(/\/+$/, '')}`
}

/** A text without the key in it, as sent or as JSON writes it. */
function mask(text: string, key: string | undefined) {
  if (!key) return text
  let masked = text.split(key).join('[key]')
  const escaped = JSON.stringify(key).slice(1, -1)
  if (escaped !== key) masked = masked.split(escaped).join('[key]')
  return masked
}

/**
 * The endpoint's answer on its way to Pi: never the key in it (an error that quotes it back would
 * reach the thread through Pi), and never more than Pi should hold in the runner's memory: `max` in
 * all, `eventMax` between a streamed answer's events. Past either, it fails, and the answer stops.
 */
class Guard extends Transform {
  private readonly needles: Buffer[]
  private readonly hold: number
  private held: Buffer = Buffer.alloc(0)
  private total = 0
  private sinceEvent = 0
  private tail: Buffer = Buffer.alloc(0)

  constructor(private readonly limits: { key?: string; max: number; eventMax?: number }) {
    super()
    const key = limits.key
    const forms = key ? [...new Set([key, JSON.stringify(key).slice(1, -1)])] : []
    this.needles = forms.map((form) => Buffer.from(form))
    this.hold = Math.max(0, ...this.needles.map((n) => n.length - 1))
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
    this.total += chunk.length
    if (this.total > this.limits.max) return done(new Error('The endpoint’s answer is too long.'))
    if (this.limits.eventMax !== undefined) {
      // Where the last event ended (\n\n, or \r\n\r\n), looking across the chunk's start too.
      const seen = Buffer.concat([this.tail, chunk])
      const end = Math.max(seen.lastIndexOf('\n\n'), seen.lastIndexOf('\r\n\r\n'))
      this.sinceEvent =
        end < 0 ? this.sinceEvent + chunk.length : seen.length - end - (seen[end] === 13 ? 4 : 2)
      this.tail = seen.subarray(Math.max(0, seen.length - 3))
      if (this.sinceEvent > this.limits.eventMax)
        return done(new Error('The endpoint sent an event too long to read.'))
    }
    if (this.needles.length === 0) return done(null, chunk)
    let text: Buffer = Buffer.concat([this.held, chunk])
    for (const needle of this.needles) text = replaceAll(text, needle)
    // The end might start a key that the next chunk finishes: held back until then.
    const out = text.subarray(0, Math.max(0, text.length - this.hold))
    this.held = Buffer.from(text.subarray(out.length))
    done(null, out)
  }

  override _flush(done: TransformCallback) {
    done(null, this.held)
  }
}

const MASKED = Buffer.from('[key]')

function replaceAll(text: Buffer, needle: Buffer): Buffer {
  let at = text.indexOf(needle)
  if (at < 0) return text
  const parts: Buffer[] = []
  let from = 0
  while (at >= 0) {
    parts.push(text.subarray(from, at), MASKED)
    from = at + needle.length
    at = text.indexOf(needle, from)
  }
  parts.push(text.subarray(from))
  return Buffer.concat(parts)
}

/** The answer's headers Pi may need; the rest (cookies, the endpoint's own) stay with the relay. */
const PASSED = /^(content-type|cache-control|retry-after|x-ratelimit-[a-z-]+|x-request-id)$/i

const relays = new Map<string, Promise<Relay>>()

/**
 * The relay for an endpoint account, started on first use and kept while the runner runs. `read`
 * gives the account's endpoint as its file has it now.
 */
export function relayFor(
  accountId: string,
  read: () => Promise<Endpoint>,
  cloud = CLOUD,
): Promise<Relay> {
  let relay = relays.get(accountId)
  if (!relay) {
    relay = startRelay(read, cloud)
    relay.catch(() => relays.delete(accountId))
    relays.set(accountId, relay)
  }
  return relay
}

/** Stop an account's relay (its account was removed): its port closes, its token is no more. */
export function closeRelay(accountId: string) {
  const relay = relays.get(accountId)
  relays.delete(accountId)
  void relay?.then((r) => r.close()).catch(() => undefined)
}

/** An OpenAI-shaped error, which Pi shows as the turn's error. */
function fail(response: ServerResponse, status: number, message: string) {
  if (response.headersSent) return void response.destroy()
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ error: { message, type: 'brigade_relay' } }))
}

const sameToken = (given: string | undefined, token: string) => {
  const a = Buffer.from(given ?? '')
  const b = Buffer.from(`Bearer ${token}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readBody(request: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).byteLength
    if (size > BODY_MAX) return undefined
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Start a relay: a server on the runner's loopback, at a port of the system's choosing. */
export async function startRelay(read: () => Promise<Endpoint>, cloud = CLOUD): Promise<Relay> {
  const token = randomBytes(32).toString('base64url')
  const server = createServer((request, response) => {
    void relay(request, response).catch((error: unknown) =>
      fail(response, 502, error instanceof Error ? error.message : String(error)),
    )
  })

  async function relay(request: IncomingMessage, response: ServerResponse) {
    if (!sameToken(request.headers.authorization, token))
      return fail(response, 401, 'Not this relay’s token.')
    const method = request.method
    if (method !== 'GET' && method !== 'POST') return fail(response, 405, 'GET or POST only.')
    // Pi stops waiting (the turn was stopped): nothing more goes to the endpoint, and its answer
    // is dropped.
    const stop = new AbortController()
    response.on('close', () => {
      if (!response.writableFinished) stop.abort()
    })
    const body = method === 'POST' ? await readBody(request) : undefined
    if (method === 'POST' && !body) return fail(response, 413, 'This request is too large.')
    const endpoint = await read()
    if (stop.signal.aborted) return
    // A path under the endpoint's own (relayPrefix), never another host's.
    const prefix = relayPrefix(endpoint.baseUrl)
    const path = request.url ?? '/'
    if (!path.startsWith(`${prefix}/`)) return fail(response, 404, 'Not under this endpoint.')
    const key = endpoint.key && endpoint.key !== NO_KEY ? endpoint.key : undefined
    let upstream: IncomingMessage
    try {
      upstream = await endpointRequest(
        `${endpoint.baseUrl.replace(/\/+$/, '')}${path.slice(prefix.length)}`,
        {
          method,
          headers: {
            accept: request.headers.accept ?? 'application/json',
            ...(request.headers['content-type']
              ? { 'content-type': request.headers['content-type'] }
              : {}),
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          ...(body ? { body } : {}),
          signal: stop.signal,
        },
        cloud,
      )
    } catch (error) {
      if (stop.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      return fail(
        response,
        502,
        mask(`Could not reach ${new URL(endpoint.baseUrl).host}: ${message}`, key),
      )
    }
    if (isRedirect(upstream.statusCode)) {
      upstream.destroy()
      return fail(response, 502, REDIRECTED)
    }
    const status = upstream.statusCode ?? 502
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(upstream.headers))
      if (value !== undefined && PASSED.test(name))
        headers[name] = Array.isArray(value) ? value.join(', ') : value
    response.writeHead(status, headers)
    const guard = new Guard({
      key,
      max: status >= 200 && status < 300 ? ANSWER_MAX : ERROR_MAX,
      eventMax: /event-stream/i.test(headers['content-type'] ?? '') ? EVENT_MAX : undefined,
    })
    // Past a limit: the endpoint's answer stops there, and Pi's request fails.
    guard.on('error', () => {
      upstream.destroy()
      response.destroy()
    })
    upstream.on('error', () => response.destroy())
    upstream.pipe(guard).pipe(response)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  // The runner's other work decides when it exits, not this.
  server.unref()
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
