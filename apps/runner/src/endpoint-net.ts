// How the runner reaches an OpenAI-compatible endpoint (endpoint.ts), at its sign-in (its models) and
// for Pi's requests (endpoint-relay.ts). On a cloud computer the runner reaches what its teammates
// may not: the computer itself, its private networks, the provider's metadata. So every call to an
// endpoint goes out here, and:
// - follows no redirect: an endpoint cannot send the runner on to another address;
// - on a cloud computer, goes only to a public address, checked on the very addresses it connects
//   to (guardedLookup), not on a lookup made before: a name that resolves to a public address when
//   checked, then to a private one when connected (DNS rebinding), is refused at the connection.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'
import { EndpointUrl } from '@brigade/contracts'
import { CLOUD } from './config.js'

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

/** Why a call is refused: the address is not one the runner calls from a cloud computer. */
export const NOT_PUBLIC =
  'This endpoint’s address is not one Brigade calls from a cloud computer: use its public https address.'

/**
 * A lookup for the connection itself: on a cloud computer, a name with any private address is
 * refused (ENOTPUBLIC), so the address connected to is the one checked.
 */
export function guardedLookup(cloud = CLOUD): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true, verbatim: true }, (error, found) => {
      const addresses = (found ?? []) as unknown as LookupAddress[]
      if (error) return callback(error, '', 0)
      if (cloud && (addresses.length === 0 || addresses.some((a) => privateAddress(a.address))))
        return callback(
          Object.assign(new Error(NOT_PUBLIC), { code: 'ENOTPUBLIC' }) as NodeJS.ErrnoException,
          '',
          0,
        )
      if (addresses.length === 0)
        return callback(
          Object.assign(new Error(`${hostname} has no address`), { code: 'ENOTFOUND' }),
          '',
          0,
        )
      if (options.all)
        return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses)
      callback(null, addresses[0]!.address, addresses[0]!.family)
    })
  }
}

export type EndpointRequest = {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: Buffer
  signal?: AbortSignal
}

/**
 * One request to an endpoint, `url` being under its address: the response as it comes, a redirect
 * included (it is never followed: the caller refuses it). Rejects for an address the runner does
 * not call from here (NOT_PUBLIC).
 */
export function endpointRequest(
  url: string,
  init: EndpointRequest,
  cloud = CLOUD,
): Promise<http.IncomingMessage> {
  const target = new URL(url)
  // Checked by its address alone (no query, nothing after it): an IP is not looked up, so this is
  // what keeps a private one out; a name's addresses are checked at the connection.
  if (!reachable(`${target.origin}${target.pathname}`, cloud))
    return Promise.reject(new Error(NOT_PUBLIC))
  const client = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = client.request(
      target,
      {
        method: init.method,
        headers: init.headers,
        lookup: guardedLookup(cloud),
        // Its own connection, never one pooled with another address's.
        agent: false,
        ...(init.signal ? { signal: init.signal } : {}),
      },
      resolve,
    )
    request.on('error', reject)
    request.end(init.body)
  })
}

/** A redirect from an endpoint, which the runner never follows. */
export const isRedirect = (status: number | undefined) =>
  status !== undefined && status >= 300 && status < 400

/** Why a redirect from an endpoint is refused. */
export const REDIRECTED =
  'The endpoint redirected to another address, which Brigade does not follow: give it the address it answers at.'

/**
 * `fetch` for an endpoint (its models, at the sign-in), through endpointRequest: GET only, never a
 * redirect followed (one rejects with REDIRECTED).
 */
export const guardedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input)
  const response = await endpointRequest(url, {
    method: 'GET',
    headers: Object.fromEntries(new Headers(init?.headers).entries()),
    ...(init?.signal ? { signal: init.signal } : {}),
  })
  if (isRedirect(response.statusCode)) {
    response.resume()
    throw new Error(REDIRECTED)
  }
  const headers = new Headers()
  for (const [name, value] of Object.entries(response.headers))
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  const status = response.statusCode ?? 502
  const empty = status === 204 || status === 304
  if (empty) response.resume()
  return new Response(empty ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>), {
    status,
    headers,
  })
}) as typeof fetch
