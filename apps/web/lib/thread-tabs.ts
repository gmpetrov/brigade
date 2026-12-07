// The thread's unified right-side workspace panel: open tabs (Web preview, Device simulator,
// Files, Diff, thread Files), which tab is in front, and whether the panel is currently shown.
// Kept per thread in sessionStorage (same pattern as lib/code-tabs.ts) so switching threads
// or reloading restores the tabs as left.
import { designFolderOf, toolFolderOf } from '@brigade/contracts'
import { useCallback, useSyncExternalStore } from 'react'
import { readThreadSide, type ThreadSide } from '@/lib/thread-side'

export type WorkspaceTab =
  | { id: 'web'; kind: 'web' }
  | { id: 'device'; kind: 'device' }
  | { id: 'files'; kind: 'files' }
  | { id: 'diff'; kind: 'diff' }
  | { id: `file:${string}`; kind: 'file'; path: string; teammateId?: string }

export type ThreadWorkspaceState = {
  open: boolean
  tabs: WorkspaceTab[]
  activeId?: string
}

export const fileTabId = (path: string, teammateId?: string): `file:${string}` =>
  `file:${teammateId ?? ''}:${path}`

export const EMPTY_WORKSPACE: ThreadWorkspaceState = { open: false, tabs: [] }

const states = new Map<string, ThreadWorkspaceState>()
const listeners = new Set<() => void>()
const storageKey = (threadId: string) => `brigade:tabs:${threadId}`

function isValidTab(raw: unknown): raw is WorkspaceTab {
  if (!raw || typeof raw !== 'object') return false
  const t = raw as Record<string, unknown>
  if (t.kind === 'web' && t.id === 'web') return true
  if (t.kind === 'device' && t.id === 'device') return true
  if (t.kind === 'files' && t.id === 'files') return true
  if (t.kind === 'diff' && t.id === 'diff') return true
  if (
    t.kind === 'file' &&
    typeof t.id === 'string' &&
    t.id.startsWith('file:') &&
    typeof t.path === 'string' &&
    t.path.length > 0 &&
    (t.teammateId === undefined || typeof t.teammateId === 'string')
  ) {
    return true
  }
  return false
}

export function reduceOpenTab(
  state: ThreadWorkspaceState,
  tab: WorkspaceTab,
  options?: { focus?: boolean; open?: boolean },
): ThreadWorkspaceState {
  const focus = options?.focus ?? true
  const open = options?.open ?? true
  const exists = state.tabs.some((t) => t.id === tab.id)
  const tabs = exists ? state.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...state.tabs, tab]
  const activeId = focus || !state.activeId ? tab.id : state.activeId
  return {
    open: open ? true : state.open,
    tabs,
    activeId,
  }
}

export function reduceCloseTab(state: ThreadWorkspaceState, id: string): ThreadWorkspaceState {
  const idx = state.tabs.findIndex((t) => t.id === id)
  if (idx < 0) return state
  const tabs = state.tabs.filter((_, i) => i !== idx)
  if (tabs.length === 0) return EMPTY_WORKSPACE
  const activeId = state.activeId === id ? tabs[Math.min(idx, tabs.length - 1)]?.id : state.activeId
  return { ...state, tabs, ...(activeId ? { activeId } : {}) }
}

export function reduceSetActiveTab(state: ThreadWorkspaceState, id: string): ThreadWorkspaceState {
  if (!state.tabs.some((t) => t.id === id)) return state
  return { ...state, open: true, activeId: id }
}

export function reduceSetOpen(state: ThreadWorkspaceState, open: boolean): ThreadWorkspaceState {
  if (state.open === open) return state
  return { ...state, open }
}

/** Migrates a legacy single-panel ThreadSide entry into workspace tabs (excluding design/tool folders). */
export function migrateLegacyThreadSide(
  legacy: ThreadSide | undefined,
): ThreadWorkspaceState | undefined {
  if (!legacy) return undefined
  if (legacy.kind === 'preview') {
    return { open: true, tabs: [{ id: 'web', kind: 'web' }], activeId: 'web' }
  }
  if (legacy.kind === 'changes') {
    return { open: true, tabs: [{ id: 'diff', kind: 'diff' }], activeId: 'diff' }
  }
  const clean = legacy.path.trim().replace(/\/+$/, '')
  if (!clean.startsWith('/')) {
    if (designFolderOf(clean) === clean) return undefined
    const tool = toolFolderOf(clean)
    if (tool && (clean === tool || (clean === `${tool}/index.html` && !legacy.teammateId))) {
      return undefined
    }
  }
  const id = fileTabId(legacy.path, legacy.teammateId)
  return {
    open: true,
    tabs: [
      {
        id,
        kind: 'file',
        path: legacy.path,
        ...(legacy.teammateId ? { teammateId: legacy.teammateId } : {}),
      },
    ],
    activeId: id,
  }
}

function readFromStorage(threadId: string): ThreadWorkspaceState {
  try {
    const raw = sessionStorage.getItem(storageKey(threadId))
    if (raw) {
      const parsed = JSON.parse(raw) as {
        open?: unknown
        tabs?: unknown
        activeId?: unknown
      } | null
      if (parsed && Array.isArray(parsed.tabs)) {
        const tabs = parsed.tabs.filter(isValidTab)
        const activeId =
          typeof parsed.activeId === 'string' && tabs.some((t) => t.id === parsed.activeId)
            ? parsed.activeId
            : tabs[0]?.id
        return {
          open: Boolean(parsed.open) && tabs.length > 0,
          tabs,
          ...(activeId ? { activeId } : {}),
        }
      }
    }
    // Migrate legacy single-panel state on first read so open panels survive upgrades.
    const migrated = migrateLegacyThreadSide(readThreadSide(threadId))
    if (migrated) {
      sessionStorage.setItem(storageKey(threadId), JSON.stringify(migrated))
      return migrated
    }
  } catch {
    // Nothing saved or storage unavailable.
  }
  return EMPTY_WORKSPACE
}

function read(threadId: string): ThreadWorkspaceState {
  const known = states.get(threadId)
  if (known) return known
  const state = readFromStorage(threadId)
  states.set(threadId, state)
  return state
}

function write(threadId: string, change: (state: ThreadWorkspaceState) => ThreadWorkspaceState) {
  const prev = read(threadId)
  const next = change(prev)
  if (next === prev) return
  states.set(threadId, next)
  try {
    if (next.tabs.length === 0 && !next.open) {
      sessionStorage.removeItem(storageKey(threadId))
    } else {
      sessionStorage.setItem(storageKey(threadId), JSON.stringify(next))
    }
  } catch {
    // Full or blocked: kept in memory for this page only.
  }
  for (const listener of listeners) listener()
}

/** Opens (or brings to front) a tab in the thread's workspace panel. */
export function openWorkspaceTab(
  threadId: string,
  tab: WorkspaceTab,
  options?: { focus?: boolean; open?: boolean },
) {
  write(threadId, (state) => reduceOpenTab(state, tab, options))
}

/** Closes one tab; activates its neighbor, or closes the panel when the last tab closes. */
export function closeWorkspaceTab(threadId: string, id: string) {
  write(threadId, (state) => reduceCloseTab(state, id))
}

/** Switches to an already-open tab and ensures the panel is visible. */
export function setActiveWorkspaceTab(threadId: string, id: string) {
  write(threadId, (state) => reduceSetActiveTab(state, id))
}

/** Shows or hides the panel without discarding its open tabs. */
export function setWorkspaceOpen(threadId: string, open: boolean) {
  write(threadId, (state) => reduceSetOpen(state, open))
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useThreadWorkspace(threadId: string): ThreadWorkspaceState {
  const get = useCallback(() => read(threadId), [threadId])
  return useSyncExternalStore(subscribe, get, () => EMPTY_WORKSPACE)
}
