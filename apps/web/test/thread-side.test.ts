import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  EMPTY_SIDE,
  newTerminal,
  parseSide,
  sideClose,
  sideKeep,
  sideMove,
  sideOpen,
  sideSelect,
  sideUpdate,
  tabKey,
  type ThreadSide,
} from '../lib/thread-side'

const keys = (side: ThreadSide) => side.tabs.map(tabKey)

test('a tab opens after the one in front, and the same one only comes in front', () => {
  let side = sideOpen(EMPTY_SIDE, { kind: 'preview' })
  side = sideOpen(side, { kind: 'changes' })
  side = sideSelect(side, 'preview')
  side = sideOpen(side, { kind: 'browser', id: 'a' })
  assert.deepEqual(keys(side), ['preview', 'browser:a', 'changes'])
  assert.equal(side.active, 'browser:a')
  assert.equal(side.open, true)
  const again = sideOpen(side, { kind: 'changes' })
  assert.deepEqual(keys(again), keys(side))
  assert.equal(again.active, 'changes')
})

test('closing the tab in front brings the one before it, or after it for the first', () => {
  let side = sideOpen(EMPTY_SIDE, { kind: 'preview' })
  side = sideOpen(side, { kind: 'changes' })
  side = sideOpen(side, { kind: 'details' })
  side = sideClose(side, 'details')
  assert.equal(side.active, 'changes')
  side = sideSelect(side, 'preview')
  side = sideClose(side, 'preview')
  assert.equal(side.active, 'changes')
  side = sideClose(side, 'changes')
  assert.deepEqual(side.tabs, [])
  assert.equal(side.active, undefined)
  // The panel stays open, on its list of surfaces.
  assert.equal(side.open, true)
})

test('closing another tab leaves the one in front', () => {
  let side = sideOpen(EMPTY_SIDE, { kind: 'preview' })
  side = sideOpen(side, { kind: 'changes' })
  side = sideClose(side, 'preview')
  assert.equal(side.active, 'changes')
})

test('terminals are numbered after those open', () => {
  let side = sideOpen(EMPTY_SIDE, newTerminal(EMPTY_SIDE, 'x'))
  side = sideOpen(side, newTerminal(side, 'y'))
  assert.deepEqual(
    side.tabs.map((t) => (t.kind === 'terminal' ? t.n : 0)),
    [1, 2],
  )
  side = sideClose(side, 'terminal:x')
  assert.equal((newTerminal(side, 'z') as { n: number }).n, 3)
})

test('a page tab takes its address and title, and stays the same tab', () => {
  const side = sideOpen(EMPTY_SIDE, { kind: 'browser', id: 'a' })
  const moved = sideUpdate(side, 'browser:a', { url: 'https://example.com/', title: 'Example' })
  assert.deepEqual(moved.tabs[0], {
    kind: 'browser',
    id: 'a',
    url: 'https://example.com/',
    title: 'Example',
  })
  assert.equal(sideUpdate(moved, 'browser:a', { title: 'Example' }), moved)
})

test('tabs that can no longer show go', () => {
  let side = sideOpen(EMPTY_SIDE, { kind: 'preview' })
  side = sideOpen(side, { kind: 'device' })
  side = sideKeep(side, (t) => t.kind !== 'device')
  assert.deepEqual(keys(side), ['preview'])
  assert.equal(side.active, 'preview')
})

test('what is read back is checked: unknown kinds, duplicates and a missing tab in front go', () => {
  const side = parseSide({
    open: true,
    tabs: [
      { kind: 'preview' },
      { kind: 'preview' },
      { kind: 'nope' },
      { kind: 'browser', id: 'a', url: 'https://example.com', favicon: 'data:image/png;base64,AA' },
      { kind: 'file', path: 'Projects/x.design' },
      { kind: 'terminal', id: 't' },
    ],
    active: 'missing',
  })
  assert.deepEqual(side, {
    open: true,
    tabs: [
      { kind: 'preview' },
      { kind: 'browser', id: 'a', url: 'https://example.com' },
      { kind: 'file', path: 'Projects/x.design' },
    ],
  })
  assert.equal(parseSide({ open: true, tabs: [] })?.open, false)
  assert.equal(parseSide('nope'), undefined)
})

test('a dragged tab goes before the one it is dropped on, or last, the one in front kept', () => {
  let side = sideOpen(EMPTY_SIDE, { kind: 'preview' })
  side = sideOpen(side, { kind: 'changes' })
  side = sideOpen(side, { kind: 'files' })
  side = sideMove(side, 'files', 'preview')
  assert.deepEqual(keys(side), ['files', 'preview', 'changes'])
  assert.equal(side.active, 'files')
  side = sideMove(side, 'files')
  assert.deepEqual(keys(side), ['preview', 'changes', 'files'])
  assert.equal(sideMove(side, 'files'), side)
  assert.equal(sideMove(side, 'nope', 'preview'), side)
})
