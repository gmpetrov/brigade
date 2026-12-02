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
import { CLOUD } from './config.js'
import { type Endpoint, NO_KEY } from './endpoint.js'
import { REDIRECTED, endpointRequest, isRedirect } from './endpoint-net.js'

/** What Pi is given for an endpoint: the relay's address and its token, in place of the key. */
export type Relay = { baseUrl: string; token: string; close: () => void }

/** The most a request from Pi may weigh (its whole conversation, images included). */
const BODY_MAX = 64 * 1024 * 1024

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
    // A path under the endpoint's address, never another host's (`//host/…`).
    const path = request.url ?? '/'
    if (!path.startsWith('/') || path.startsWith('//')) return fail(response, 400, 'Bad path.')
    const body = method === 'POST' ? await readBody(request) : undefined
    if (method === 'POST' && !body) return fail(response, 413, 'This request is too large.')
    const endpoint = await read()
    // Pi stops waiting (the turn was stopped): the endpoint's answer is dropped too.
    const stop = new AbortController()
    response.on('close', () => {
      if (!response.writableFinished) stop.abort()
    })
    let upstream: IncomingMessage
    try {
      upstream = await endpointRequest(
        `${endpoint.baseUrl.replace(/\/+$/, '')}${path}`,
        {
          method,
          headers: {
            accept: request.headers.accept ?? 'application/json',
            ...(request.headers['content-type']
              ? { 'content-type': request.headers['content-type'] }
              : {}),
            ...(endpoint.key && endpoint.key !== NO_KEY
              ? { authorization: `Bearer ${endpoint.key}` }
              : {}),
          },
          ...(body ? { body } : {}),
          signal: stop.signal,
        },
        cloud,
      )
    } catch (error) {
      if (stop.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      // Never the key, whatever the error says.
      const said =
        endpoint.key && endpoint.key !== NO_KEY
          ? message.split(endpoint.key).join('[key]')
          : message
      return fail(response, 502, `Could not reach ${new URL(endpoint.baseUrl).host}: ${said}`)
    }
    if (isRedirect(upstream.statusCode)) {
      upstream.resume()
      return fail(response, 502, REDIRECTED)
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(upstream.headers))
      if (value !== undefined && PASSED.test(name))
        headers[name] = Array.isArray(value) ? value.join(', ') : value
    response.writeHead(upstream.statusCode ?? 502, headers)
    upstream.on('error', () => response.destroy())
    upstream.pipe(response)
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
