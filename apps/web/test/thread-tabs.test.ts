import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  EMPTY_WORKSPACE,
  fileTabId,
  migrateLegacyThreadSide,
  reduceCloseTab,
  reduceOpenTab,
  reduceSetActiveTab,
  reduceSetOpen,
} from '../lib/thread-tabs'

test('reduceOpenTab appends new tabs, focuses them, and deduplicates by id', () => {
  let state = reduceOpenTab(EMPTY_WORKSPACE, { id: 'device', kind: 'device' })
  assert.equal(state.open, true)
  assert.equal(state.activeId, 'device')
  assert.deepEqual(
    state.tabs.map((t) => t.id),
    ['device'],
  )

  state = reduceOpenTab(state, { id: 'web', kind: 'web' })
  assert.equal(state.activeId, 'web')
  assert.deepEqual(
    state.tabs.map((t) => t.id),
    ['device', 'web'],
  )

  // Background open does not steal focus from the active tab.
  state = reduceOpenTab(state, { id: 'diff', kind: 'diff' }, { focus: false })
  assert.equal(state.activeId, 'web')
  assert.deepEqual(
    state.tabs.map((t) => t.id),
    ['device', 'web', 'diff'],
  )

  // Re-opening an existing tab brings it to front without duplicating it.
  state = reduceOpenTab(state, { id: 'device', kind: 'device' })
  assert.equal(state.activeId, 'device')
  assert.deepEqual(
    state.tabs.map((t) => t.id),
    ['device', 'web', 'diff'],
  )
})

test('reduceCloseTab activates neighbor and closes the panel on the last tab', () => {
  let state = reduceOpenTab(EMPTY_WORKSPACE, { id: 'device', kind: 'device' })
  state = reduceOpenTab(state, { id: 'web', kind: 'web' })
  state = reduceOpenTab(state, { id: 'diff', kind: 'diff' })

  // Closing the last (active) tab activates the previous one.
  state = reduceCloseTab(state, 'diff')
  assert.equal(state.open, true)
  assert.equal(state.activeId, 'web')

  // Closing an inactive tab preserves the active tab.
  state = reduceCloseTab(state, 'device')
  assert.equal(state.open, true)
  assert.equal(state.activeId, 'web')

  // Closing the final tab resets to empty closed state.
  state = reduceCloseTab(state, 'web')
  assert.deepEqual(state, EMPTY_WORKSPACE)
})

test('reduceSetOpen hides and restores the panel without losing open tabs', () => {
  let state = reduceOpenTab(EMPTY_WORKSPACE, { id: 'device', kind: 'device' })
  const fId = fileTabId('src/app.tsx', 'tm_1')
  state = reduceOpenTab(state, { id: fId, kind: 'file', path: 'src/app.tsx', teammateId: 'tm_1' })

  state = reduceSetOpen(state, false)
  assert.equal(state.open, false)
  assert.equal(state.tabs.length, 2)
  assert.equal(state.activeId, fId)

  state = reduceSetOpen(state, true)
  assert.equal(state.open, true)
  assert.equal(state.activeId, fId)

  state = reduceSetActiveTab(state, 'device')
  assert.equal(state.activeId, 'device')
  // Unknown tab id is a no-op.
  assert.equal(reduceSetActiveTab(state, 'missing'), state)
})

test('migrateLegacyThreadSide migrates preview, changes, and ordinary files while skipping design/tool folders', () => {
  assert.deepEqual(migrateLegacyThreadSide({ kind: 'preview' }), {
    open: true,
    tabs: [{ id: 'web', kind: 'web' }],
    activeId: 'web',
  })
  assert.deepEqual(migrateLegacyThreadSide({ kind: 'changes' }), {
    open: true,
    tabs: [{ id: 'diff', kind: 'diff' }],
    activeId: 'diff',
  })
  const migratedFile = migrateLegacyThreadSide({
    kind: 'file',
    path: 'notes/plan.md',
    teammateId: 'tm_1',
  })
  assert.deepEqual(migratedFile, {
    open: true,
    tabs: [
      {
        id: fileTabId('notes/plan.md', 'tm_1'),
        kind: 'file',
        path: 'notes/plan.md',
        teammateId: 'tm_1',
      },
    ],
    activeId: fileTabId('notes/plan.md', 'tm_1'),
  })
  // Standalone library designs and tools stay in KeepDesign / KeepTool instead of workspace tabs.
  assert.equal(migrateLegacyThreadSide({ kind: 'file', path: 'acme/pricing.design' }), undefined)
  assert.equal(migrateLegacyThreadSide({ kind: 'file', path: 'acme/review.webapp' }), undefined)
})
