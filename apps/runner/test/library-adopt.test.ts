// A mirror left on disk that the runner's index no longer lists (a disk put back, Dec 4): the
// next sync takes it back, links its copies to the store and removes what is gone.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const home = await mkdtemp(join(tmpdir(), 'brigade-library-adopt-'))
process.env.BRIGADE_HOME = home
after(() => rm(home, { recursive: true, force: true }))
const { Library, LIBRARY_DIR, libraryDirFor, leftOnDisk } = await import('../src/library.js')

const bytes = 'video bytes'
const sha = createHash('sha256').update(bytes).digest('hex')
const manifest = {
  files: [{ id: 'f1', path: 'Projects/video.mp4', sha256: sha, size: bytes.length }],
  memory: { workspace: '', teammates: {} },
  access: { teammates: [{ id: 'rose', library: 'read' }], folders: [] },
}

test('a mirror the index lacks is taken back: copies linked, removed files gone', async () => {
  const root = libraryDirFor('rose')
  await mkdir(join(root, 'Projects'), { recursive: true })
  await writeFile(join(root, 'Projects', 'video.mp4'), bytes) // a copy, not a link
  await writeFile(join(root, 'Projects', 'deleted.md'), 'gone from the library')
  await writeFile(join(root, '.tmp-left'), 'an interrupted write')

  assert.deepEqual(await leftOnDisk(root), { 'Projects/video.mp4': '', 'Projects/deleted.md': '' })
  assert.equal(await leftOnDisk(join(home, 'nowhere')), undefined)

  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: URL | string) =>
    String(url).endsWith('/runner/library')
      ? Response.json(manifest)
      : new Response(bytes)) as typeof fetch
  try {
    await new Library({ apiUrl: 'http://api.test', token: 't' } as never).sync()
  } finally {
    globalThis.fetch = realFetch
  }

  const target = join(root, 'Projects', 'video.mp4')
  const stored = join(LIBRARY_DIR, '.files', sha)
  assert.equal((await stat(target)).ino, (await stat(stored)).ino, 'linked to the store')
  assert.equal(await readFile(target, 'utf8'), bytes)
  await assert.rejects(stat(join(root, 'Projects', 'deleted.md')))
  const views = JSON.parse(await readFile(join(home, 'state', 'library-views.json'), 'utf8'))
  assert.deepEqual(views, { rose: { 'Projects/video.mp4': sha } })
})
