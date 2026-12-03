// Markdown images (`![](path)`) in a thread: relative images in a teammate's folder show inline
// and open full size on click, falling back to a chip if they cannot load. A teammate's Markdown
// file opened in the FilePanel goes to the document panel (components/thread-file-view.tsx).
// Links (`[](path)`), remote images, and paths outside a thread stay as before.
// Skipped where no Chrome is installed (CHROME_PATH, else /usr/bin/google-chrome).
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { build, type Plugin } from 'esbuild'
import { type Browser, chromium, type Page } from 'playwright-core'

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const skip = existsSync(CHROME) ? false : `no Chrome at ${CHROME}`
const WEB = fileURLToPath(new URL('..', import.meta.url))

// 1x1 transparent PNG for intercepting valid image requests in Chrome.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

const STUBS: Record<string, string> = {
  'next/link': `import { createElement } from 'react'
    export default function Link({ href, children, ...rest }) {
      return createElement('a', { href: String(href), ...rest }, children)
    }`,
  '@/components/attachments': `import { createElement } from 'react'
    export function MediaPreview({ media, onClose }) {
      if (!media) return null
      return createElement('div', { 'data-media-preview': media.src, 'data-media-name': media.name },
        createElement('button', { type: 'button', onClick: onClose }, 'Close preview'))
    }`,
  '@/components/mention': `import { createElement } from 'react'
    export const MentionChip = ({ mention }) => createElement('span', null, '@' + mention.label)
    export const MentionIcon = () => null
    export const MessageText = ({ text }) => createElement('span', null, text)`,
  '@/components/ui/tooltip': `export const Hint = ({ children }) => children`,
  '@/hooks/use-renewing-media': `export const useRenewingMedia = (src) => ({ src })`,
  '@/lib/config': `export const API_URL = 'http://brigade.test'`,
  '@/lib/api': `export const threadImageUrl = (threadId, path, teammateId) =>
      'http://brigade.test/api/threads/' + threadId + '/image?' + new URLSearchParams({ path, ...(teammateId ? { teammateId } : {}) })
    export const storedFileUrl = (threadId, name) =>
      'http://brigade.test/api/threads/' + threadId + '/files/' + name
    export const useApi = () => ({ data: undefined })
    export const api = async (url) => {
      if (url.includes('/threads/th1/file')) {
        return {
          path: 'drafts/post.md',
          source: 'thread',
          teammateId: 'tm1',
          contentType: 'text/markdown',
          size: 80,
          text: '# Post\\n\\n![Diagram](../images/diagram.png)',
        }
      }
      throw new Error('Unexpected api call: ' + url)
    }
    export const attachmentUrl = (id) => 'http://brigade.test/api/attachments/' + id + '/content'`,
  '@/components/code-file': `export const CodeFile = () => null
    export const editableFile = () => false`,
  '@/components/design-view': `export const DesignPanel = () => null`,
  '@/components/dashboard': `export const useDashboard = () => ({ me: { features: [] } })`,
  '@/components/tool-view': `export const ToolPanel = () => null`,
  '@/components/file-preview': `export const FilePreview = () => null
    export const PdfView = () => null`,
  '@/components/ui/badge': `import { createElement } from 'react'
    export const Badge = ({ children }) => createElement('span', null, children)`,
  '@/components/document-panel': `export const libraryDocument = (d) => d
    export const threadFileDocument = (threadId, file, path) =>
      ({ target: { kind: 'thread_file', threadId, teammateId: file.teammateId, path } })
    export const useDocumentPanel = () => ({ open: (d) => { window.openedDocument = d } })`,
  '@/components/side-panel': `import { createElement } from 'react'
    export const PanelExpandButton = () => null
    export const SidePanel = ({ children }) => createElement('div', { 'data-side-panel': '1' }, children)`,
  '@/components/ui/button': `import { createElement } from 'react'
    export const Button = ({ children, onClick, ...rest }) => createElement('button', { type: 'button', onClick, 'aria-label': rest['aria-label'] }, children)`,
  '@/lib/code-drafts': `export const draftKey = () => ''
    export const getDraft = () => undefined
    export const setDraft = () => {}`,
}

const stubs: Plugin = {
  name: 'stubs',
  setup(b) {
    b.onResolve({ filter: /^(?:@\/|next\/)/ }, (args) =>
      args.path in STUBS
        ? { path: args.path, namespace: 'stub' }
        : b.resolve(`./${args.path.slice(2)}`, { resolveDir: WEB, kind: args.kind }),
    )
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
      contents: STUBS[args.path],
      loader: 'js',
      resolveDir: WEB,
    }))
  },
}

const PAGE = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FileLinksProvider } from '@/components/file-links'
import { Markdown } from '@/components/markdown'
import { FilePanel } from '@/components/file-panel'

const ctrl = (window.ctrl = {})
function App() {
  const [state, setState] = useState({ mode: 'markdown', text: '', links: null })
  ctrl.show = (next) => setState(next)
  if (state.mode === 'file-panel') {
    return (
      <FilePanel
        threadId="th1"
        path="drafts/post.md"
        teammateId="tm1"
        teammateName={() => 'Neon'}
        onOpen={() => {}}
        onClose={() => {}}
      />
    )
  }
  return state.links ? (
    <FileLinksProvider value={{ open: () => {}, ...state.links }}>
      <Markdown text={state.text} />
    </FileLinksProvider>
  ) : (
    <Markdown text={state.text} />
  )
}
createRoot(document.getElementById('root')).render(<App />)
`

describe('Markdown relative images', { skip }, () => {
  let browser: Browser
  let page: Page

  before(async () => {
    const out = await build({
      stdin: { contents: PAGE, resolveDir: WEB, loader: 'tsx' },
      bundle: true,
      format: 'iife',
      write: false,
      plugins: [stubs],
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    })
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
    page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.route('http://brigade.test/**', async (route) => {
      const url = route.request().url()
      if (url.includes('missing.png')) {
        await route.fulfill({ status: 404, body: 'Not found' })
      } else {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 })
      }
    })
    await page.setContent('<!doctype html><div id="root"></div>')
    await page.addScriptTag({ content: out.outputFiles[0]!.text })
    if (errors.length) throw new Error('Page error: ' + errors.join('; '))
    await page.waitForFunction(
      () => Boolean((window as unknown as { ctrl?: { show?: unknown } }).ctrl?.show),
      null,
      { timeout: 5000 },
    )
  })

  after(async () => {
    await browser?.close()
  })

  test('renders relative ![](path) inline in a thread and opens MediaPreview on click', async () => {
    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '![Diagram](../images/diagram.png)',
        links: { base: 'drafts', threadId: 'th1', teammateId: 'tm1' },
      })
    })
    const img = page.locator('img[alt="Diagram"]')
    await img.waitFor({ state: 'visible' })
    const src = await img.getAttribute('src')
    assert.equal(
      src,
      'http://brigade.test/api/threads/th1/image?path=images%2Fdiagram.png&teammateId=tm1',
    )

    await img.click()
    const preview = page.locator('[data-media-preview]')
    await preview.waitFor({ state: 'visible' })
    assert.equal(await preview.getAttribute('data-media-preview'), src)
    assert.equal(await preview.getAttribute('data-media-name'), 'diagram.png')
    await page.locator('button', { hasText: 'Close preview' }).click()

    // Uses the thread's stored copy when message.images holds one.
    const sha = 'a'.repeat(64)
    await page.evaluate((name) => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '![Kept](images/diagram.png)',
        links: {
          threadId: 'th1',
          teammateId: 'tm1',
          images: { 'images/diagram.png': 'brigade-file:' + name },
        },
      })
    }, `${sha}.png`)
    const kept = page.locator('img[alt="Kept"]')
    await kept.waitFor({ state: 'visible' })
    assert.equal(
      await kept.getAttribute('src'),
      `http://brigade.test/api/threads/th1/files/${sha}.png`,
    )
  })

  test('falls back to a clickable chip when an inline image fails to load, and recovers for a new src', async () => {
    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '![Broken](../images/missing.png)',
        links: { base: 'drafts', threadId: 'th1', teammateId: 'tm1' },
      })
    })
    const chip = page.locator('button', { hasText: 'Broken' })
    await chip.waitFor({ state: 'visible' })
    assert.equal(await page.locator('img[alt="Broken"]').count(), 0)

    await chip.click()
    await page.locator('[data-media-preview]').waitFor({ state: 'visible' })
    await page.locator('button', { hasText: 'Close preview' }).click()

    // Switching to a working image clears the previous failed src.
    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '![Recovered](../images/ok.png)',
        links: { base: 'drafts', threadId: 'th1', teammateId: 'tm1' },
      })
    })
    await page.locator('img[alt="Recovered"]').waitFor({ state: 'visible' })
  })

  test('keeps [](image) links, remote images, and non-thread images out of inline <img>', async () => {
    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '[Open chart](../images/diagram.png)\n\n![Remote](https://example.com/pic.png)',
        links: { base: 'drafts', threadId: 'th1', teammateId: 'tm1' },
      })
    })
    await page.locator('button', { hasText: 'Open chart' }).waitFor({ state: 'visible' })
    const remote = page.locator('a[href="https://example.com/pic.png"]')
    await remote.waitFor({ state: 'visible' })
    assert.equal(await page.locator('img').count(), 0)

    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'markdown',
        text: '![Outside](images/diagram.png)',
        links: { base: '' },
      })
    })
    await page.locator('span', { hasText: 'Outside' }).waitFor({ state: 'visible' })
    assert.equal(await page.locator('img').count(), 0)
  })

  test("FilePanel hands a teammate's Markdown file to the document panel", async () => {
    await page.evaluate(() => {
      ;(window as unknown as { ctrl: { show: (s: unknown) => void } }).ctrl.show({
        mode: 'file-panel',
      })
    })
    await page.waitForFunction(() => 'openedDocument' in window)
    assert.deepEqual(
      await page.evaluate(() => (window as unknown as { openedDocument: unknown }).openedDocument),
      {
        target: { kind: 'thread_file', threadId: 'th1', teammateId: 'tm1', path: 'drafts/post.md' },
      },
    )
  })
})
