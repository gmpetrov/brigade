import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ThreadFile } from '@brigade/contracts'
import {
  joinFrontMatter,
  opensAsDocument,
  splitFrontMatter,
  threadFileQuery,
  threadFileTarget,
} from '../lib/thread-files'

const file = (over: Partial<ThreadFile>): ThreadFile => ({
  source: 'thread',
  path: 'drafts/post.md',
  contentType: 'text/markdown',
  size: 10,
  text: '# Post\n',
  truncated: false,
  teammateId: 'neon',
  hash: 'abc',
  ...over,
})

test('a Markdown file of a working folder or given to the thread opens as a document', () => {
  assert.equal(opensAsDocument(file({})), true)
  assert.equal(opensAsDocument(file({ source: 'attachment', teammateId: undefined })), true)
})

test('a library file, another text file or a binary one does not', () => {
  assert.equal(opensAsDocument(file({ source: 'library', documentId: 'd1' })), false)
  assert.equal(opensAsDocument(file({ contentType: 'text/plain', path: 'notes.txt' })), false)
  assert.equal(opensAsDocument(file({ text: undefined })), false)
})

test("a working folder's file is named by its path there and its teammate", () => {
  const target = threadFileTarget('t1', file({}), './drafts/post.md:12')
  assert.deepEqual(target, {
    kind: 'thread_file',
    threadId: 't1',
    teammateId: 'neon',
    path: 'drafts/post.md',
  })
  assert.equal(threadFileQuery(target), '/threads/t1/file?path=drafts%2Fpost.md&teammateId=neon')
})

test('a file given to the thread is named as the thread names it, with no teammate', () => {
  const target = threadFileTarget(
    't1',
    file({ source: 'attachment', path: 'brief.md', teammateId: undefined, hash: undefined }),
    'attachments/brief.md',
  )
  assert.deepEqual(target, { kind: 'thread_file', threadId: 't1', path: 'attachments/brief.md' })
  assert.equal(threadFileQuery(target), '/threads/t1/file?path=attachments%2Fbrief.md')
})

test('front matter is kept aside and written back as it was', () => {
  const text = '---\nname: ship\ndescription: Ship it\n---\n# Ship\n\nSteps.\n'
  const { front, body } = splitFrontMatter(text)
  assert.equal(front, '---\nname: ship\ndescription: Ship it\n---\n')
  assert.equal(body, '# Ship\n\nSteps.\n')
  assert.equal(joinFrontMatter(front, body, true), text)
})

test('a file without front matter is all body', () => {
  assert.deepEqual(splitFrontMatter('# Title\n---\nmore'), {
    front: '',
    body: '# Title\n---\nmore',
  })
  // A rule at the very top with no end is no front matter.
  assert.deepEqual(splitFrontMatter('---\nno end'), { front: '', body: '---\nno end' })
})

test('the final newline the file had is kept, and none is added', () => {
  assert.equal(joinFrontMatter('', '# A', true), '# A\n')
  assert.equal(joinFrontMatter('', '# A', false), '# A')
  assert.equal(joinFrontMatter('', '# A\n', true), '# A\n')
})
