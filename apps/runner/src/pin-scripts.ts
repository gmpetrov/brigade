// Scripts an app loads from a CDN (docs/apps.md, "A changed app asks again"), pinned when it is
// saved: an app's page may run only scripts from its own address, so that the code that runs is
// the files whose hash a person allowed an account with. A `<script src="https://…">` would be
// refused there; `save_app` downloads it instead, checks it against its `integrity` when it has
// one, saves it in the app's `_pinned/` folder and points the tag there. The script is then one
// of the app's files: a CDN that changes it later, or a version tag that moves, changes nothing
// the app runs. A script that cannot be pinned stays as it was (refused when the page opens, as
// before), and the teammate hears why.
import { createHash } from 'node:crypto'

/** Where pinned scripts go, at the top of the app's folder. */
export const PINNED_FOLDER = '_pinned'
/** A script larger than this is not pinned: an app is a page, not a bundle of libraries. */
export const PINNED_SCRIPT_MAX = 5 * 1024 * 1024
/** Scripts one save pins, at most, and their bytes in all. */
export const PINNED_SCRIPTS_MAX = 20
export const PINNED_TOTAL_MAX = 20 * 1024 * 1024
const FETCH_TIMEOUT_MS = 30_000

export type PinnedScript = { url: string; file: string }
export type UnpinnedScript = { url: string; why: string }

export type Pinning = {
  /** The pages whose tags now point to pinned scripts, as they are to be saved. */
  pages: Map<string, string>
  /** The pinned scripts, by their path in the app's folder. */
  files: Map<string, Buffer>
  pinned: PinnedScript[]
  unpinned: UnpinnedScript[]
}

type Fetch = (url: string, init: { signal: AbortSignal; redirect: 'manual' }) => Promise<Response>

/**
 * The public CDNs scripts are pinned from, and the only addresses this asks, redirects included:
 * the runner sits outside the threads' own networks (thread-net.ts), so an address a page names
 * must never reach this computer's or a thread's services.
 */
export const PINNED_HOSTS: readonly string[] = [
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'ga.jspm.io',
  'cdn.skypack.dev',
  'code.jquery.com',
  'ajax.googleapis.com',
  'cdn.tailwindcss.com',
  'd3js.org',
  'cdn.plot.ly',
]
const REDIRECTS_MAX = 5
const fromCdn = (url: URL) =>
  url.protocol === 'https:' && url.port === '' && PINNED_HOSTS.includes(url.hostname.toLowerCase())

/** The pages of an app: its HTML files. */
export const isPage = (file: string) => /\.html?$/i.test(file)

/** `<script …>` opening tags, outside comments. */
const SCRIPT_TAG = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi
const COMMENT = /<!--[\s\S]*?-->/g
/** One attribute of a tag: its name and its value, quoted or not. */
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

type Attribute = { name: string; value: string | undefined; raw: string }

function attributesOf(text: string): Attribute[] {
  const out: Attribute[] = []
  for (const m of text.matchAll(ATTRIBUTE))
    out.push({ name: m[1]!.toLowerCase(), value: m[2] ?? m[3] ?? m[4], raw: m[0] })
  return out
}

const decode = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

const escape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** The https address a tag's `src` names, when it is outside the app (`//cdn…` too). */
function externalUrl(src: string): URL | 'insecure' | undefined {
  const value = decode(src).trim()
  const absolute = value.startsWith('//') ? `https:${value}` : value
  if (/^http:/i.test(absolute)) return 'insecure'
  if (!/^https:\/\//i.test(absolute)) return undefined
  try {
    return new URL(absolute)
  } catch {
    return undefined
  }
}

/**
 * Whether bytes match an `integrity` attribute, as a browser checks it: by the strongest
 * algorithm it names, any of its hashes. Undefined when it names none a browser knows.
 */
export function matchesIntegrity(bytes: Buffer, integrity: string): boolean | undefined {
  const known = ['sha512', 'sha384', 'sha256'] as const
  const hashes = integrity
    .trim()
    .split(/\s+/)
    .map((token) => /^(sha256|sha384|sha512)-([A-Za-z0-9+/=_-]+)(?:\?.*)?$/i.exec(token))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ algorithm: m[1]!.toLowerCase(), digest: m[2]! }))
  const strongest = known.find((a) => hashes.some((h) => h.algorithm === a))
  if (!strongest) return undefined
  const actual = createHash(strongest).update(bytes).digest('base64')
  // Base64 or base64url, padded or not.
  const normal = (d: string) => d.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  return hashes.some((h) => h.algorithm === strongest && normal(h.digest) === normal(actual))
}

/** A module that imports other files: pinned alone, its imports would be refused. */
const IMPORTS =
  /(?:^|[^\w$.])(?:import\s*(?:[\w$*{}\s,]+?\s*from\s*)?|export\s*[\w$*{}\s,]*?\s*from\s*|import\s*\(\s*)["'`][^"'`]+["'`]/

/** A pinned script's name: its content's hash, then its own name, as a script. */
function pinnedName(url: URL, bytes: Buffer, module: boolean) {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const last = url.pathname.split('/').filter(Boolean).pop() ?? ''
  let named = last
  try {
    named = decodeURIComponent(last)
  } catch {
    // Kept as it is: only a name.
  }
  const base =
    (named || url.hostname)
      .replace(/[^\w.-]+/g, '-')
      .replace(/^[.-]+/, '')
      .slice(0, 60) || 'script'
  const script = /\.m?js$/i.test(base) ? base : `${base}${module ? '.mjs' : '.js'}`
  return `${PINNED_FOLDER}/${hash}-${script}`
}

/** A path relative to a page of the app, to a file at the top of its folder. */
const fromPage = (page: string, file: string) => '../'.repeat(page.split('/').length - 1) + file

type Fetched = { bytes: Buffer } | { why: string }

async function download(url: URL, fetcher: Fetch, left: number): Promise<Fetched> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  let response: Response | undefined
  let at = url
  // Redirects followed here, each checked: only the CDNs are ever asked.
  for (let hop = 0; ; hop++) {
    if (!fromCdn(at))
      return {
        why:
          hop === 0
            ? `scripts are pinned only from ${PINNED_HOSTS.join(', ')}`
            : `its address sent it on to ${at.origin}, not one of the CDNs scripts are pinned from`,
      }
    try {
      response = await fetcher(at.href, { signal, redirect: 'manual' })
    } catch (error) {
      return {
        why: `it could not be downloaded (${error instanceof Error ? error.message : String(error)})`,
      }
    }
    const location = response.headers.get('location')
    if (response.status < 300 || response.status > 399 || location === null) break
    await response.body?.cancel().catch(() => undefined)
    if (hop >= REDIRECTS_MAX) return { why: 'its address sent it on too many times' }
    try {
      at = new URL(location, at)
    } catch {
      return { why: 'its address sent it on to an address that is not one' }
    }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { why: `its address answered ${response.status}` }
  }
  const type = response.headers.get('content-type') ?? ''
  if (/text\/html|application\/xhtml/i.test(type)) {
    await response.body?.cancel().catch(() => undefined)
    return { why: 'its address answered a web page, not a script' }
  }
  const limit = Math.min(PINNED_SCRIPT_MAX, left)
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined)
    return { why: `it is larger than ${Math.round(limit / 1024 / 1024)} MB` }
  }
  const chunks: Buffer[] = []
  let size = 0
  try {
    if (response.body)
      for await (const chunk of response.body) {
        size += chunk.byteLength
        // Leaving the loop cancels the download.
        if (size > limit) return { why: `it is larger than ${Math.round(limit / 1024 / 1024)} MB` }
        chunks.push(Buffer.from(chunk))
      }
  } catch (error) {
    return {
      why: `it could not be downloaded (${error instanceof Error ? error.message : String(error)})`,
    }
  }
  return { bytes: Buffer.concat(chunks) }
}

/**
 * Pin the CDN scripts of an app's pages: each `<script src="https://…">` downloaded once, checked,
 * and its tag pointed to its copy in `_pinned/` (`data-pinned-from` keeps where it came from; its
 * `integrity`, checked here, and `crossorigin` go, since the copy is one of the app's own files).
 */
export async function pinScripts(
  pages: { file: string; html: string }[],
  fetcher: Fetch = fetch,
): Promise<Pinning> {
  const result: Pinning = { pages: new Map(), files: new Map(), pinned: [], unpinned: [] }
  // One download an address, whichever pages and tags load it; one outcome a tag's kind of check.
  const downloads = new Map<string, Promise<Fetched>>()
  const outcomes = new Map<string, { file: string } | { why: string }>()
  let total = 0
  const decide = async (
    url: URL,
    integrity: string | undefined,
    module: boolean,
  ): Promise<{ file: string } | { why: string }> => {
    if (integrity !== undefined && matchesIntegrity(Buffer.alloc(0), integrity) === undefined)
      return { why: 'its integrity attribute names no sha256, sha384 or sha512 hash' }
    let download_ = downloads.get(url.href)
    if (!download_) {
      if (downloads.size >= PINNED_SCRIPTS_MAX)
        return { why: `an app pins up to ${PINNED_SCRIPTS_MAX} scripts` }
      download_ = download(url, fetcher, PINNED_TOTAL_MAX - total).then((fetched) => {
        if ('bytes' in fetched) total += fetched.bytes.byteLength
        return fetched
      })
      downloads.set(url.href, download_)
    }
    const fetched = await download_
    if ('why' in fetched) return fetched
    if (integrity !== undefined && !matchesIntegrity(fetched.bytes, integrity))
      return { why: 'what its address sends does not match its integrity attribute' }
    if (module && IMPORTS.test(fetched.bytes.toString('utf8')))
      return {
        why:
          'it is a module that imports other files, which would not load: use a build in one ' +
          'file (a UMD or IIFE script, or a bundled module)',
      }
    const file = pinnedName(url, fetched.bytes, module)
    result.files.set(file, fetched.bytes)
    return { file }
  }
  const pin = async (url: URL, integrity: string | undefined, module: boolean) => {
    const key = `${module ? 'module' : 'classic'} ${integrity ?? ''} ${url.href}`
    const known = outcomes.get(key)
    if (known) return known
    const outcome = await decide(url, integrity, module)
    outcomes.set(key, outcome)
    if ('file' in outcome) {
      if (!result.pinned.some((p) => p.file === outcome.file))
        result.pinned.push({ url: url.href, file: outcome.file })
    } else if (!result.unpinned.some((u) => u.url === url.href && u.why === outcome.why))
      result.unpinned.push({ url: url.href, why: outcome.why })
    return outcome
  }

  for (const page of pages) {
    const comments = [...page.html.matchAll(COMMENT)].map((m) => [m.index, m.index + m[0].length])
    const inComment = (at: number) => comments.some(([start, end]) => at >= start! && at < end!)
    const edits: { start: number; end: number; text: string }[] = []
    for (const tag of page.html.matchAll(SCRIPT_TAG)) {
      if (inComment(tag.index)) continue
      const attributes = attributesOf(tag[1]!)
      const src = attributes.find((a) => a.name === 'src')
      if (src?.value === undefined) continue
      const url = externalUrl(src.value)
      if (url === undefined) continue
      if (url === 'insecure') {
        const href = decode(src.value).trim()
        if (!result.unpinned.some((u) => u.url === href))
          result.unpinned.push({ url: href, why: 'it is not served over https' })
        continue
      }
      const type = attributes
        .find((a) => a.name === 'type')
        ?.value?.trim()
        .toLowerCase()
      const module = type === 'module'
      // Not a script a browser runs (a template, JSON, an import map): left as it is.
      if (type && !module && !/^(text|application)\/(java|ecma)script$/.test(type)) continue
      const integrity = attributes.find((a) => a.name === 'integrity')?.value
      const outcome = await pin(
        url,
        integrity === undefined ? undefined : decode(integrity),
        module,
      )
      if (!('file' in outcome)) continue
      const kept = attributes
        .filter((a) => a.name !== 'src' && a.name !== 'integrity' && a.name !== 'crossorigin')
        .filter((a) => a.name !== 'data-pinned-from')
        .map((a) => a.raw)
      const text = `<script src="${escape(fromPage(page.file, outcome.file))}" data-pinned-from="${escape(url.href)}"${kept.length ? ` ${kept.join(' ')}` : ''}>`
      edits.push({ start: tag.index, end: tag.index + tag[0].length, text })
    }
    if (!edits.length) continue
    let html = page.html
    for (const edit of edits.reverse())
      html = html.slice(0, edit.start) + edit.text + html.slice(edit.end)
    result.pages.set(page.file, html)
  }
  return result
}
