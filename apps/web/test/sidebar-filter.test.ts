import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { pageAfterDeletingThread, SIDEBAR_FILTER_KEY } from '../lib/sidebar-filter'

// Deleting the open thread leaves it for a page that keeps the sidebar's filter
// (lib/sidebar-filter.ts): a teammate or project picked from its row ends off its own page.

const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
} as Storage
beforeEach(() => store.clear())
const save = (v: unknown) => store.set(SIDEBAR_FILTER_KEY, JSON.stringify(v))

test('a teammate picked from its row goes back to its page', () => {
  save({ statuses: [], teammateId: 'tm1', byRow: 'teammate' })
  assert.equal(pageAfterDeletingThread(), '/app/teammates/tm1')
})

test('a project picked from its row goes back to its page', () => {
  save({ statuses: [], projectId: 'p1', byRow: 'project' })
  assert.equal(pageAfterDeletingThread(), '/app/projects/p1')
})

test('a filter from the menu, none, or an unreadable one goes Home', () => {
  save({ statuses: ['waiting'], teammateId: 'tm1' })
  assert.equal(pageAfterDeletingThread(), '/app')
  store.clear()
  assert.equal(pageAfterDeletingThread(), '/app')
  store.set(SIDEBAR_FILTER_KEY, '{not json')
  assert.equal(pageAfterDeletingThread(), '/app')
})
