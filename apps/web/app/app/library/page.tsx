'use client'
import {
  ArrowLeft,
  FileText,
  Folder,
  FolderUp,
  LayoutGrid,
  List,
  ListChecks,
  ListFilter,
  MessageSquare,
  Palette,
  AppWindow,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { toolFolderOf, type LibraryFile } from '@brigade/contracts'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { timeAgo } from '@/components/dashboard'
import { DesignSystemsBar } from '@/components/design-systems'
import { MemoryCard } from '@/components/memory-card'
import { libraryDocument, useDocumentPanel } from '@/components/document-panel'
import {
  ALL,
  filterOn,
  join,
  LibraryBrowser,
  useLibrarySort,
  type LibraryFilter,
  type LibraryLayout,
} from '@/components/library-browser'
import { LibraryCard } from '@/components/library-cards'
import { AskDialog, CreateTiles, MAKE_KINDS } from '@/components/library-create'
import { LibraryTrash } from '@/components/library-trash'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Hint } from '@/components/ui/tooltip'
import {
  api,
  isAdmin,
  uploadToLibrary,
  useApi,
  type LibraryTree,
  type Me,
  type MemoryOverview,
  type SearchHit,
  type Teammate,
} from '@/lib/api'
import { cn } from '@/lib/utils'

/** The workspace's shared files and memory, and one search over both. */
export default function LibraryPage() {
  return (
    <Suspense>
      <LibraryView />
    </Suspense>
  )
}

/** The files; the memory and the design systems, which open from their cards; the trash. */
type Mode = 'files' | 'memory' | 'design-systems' | 'trash'

const LAYOUT_KEY = 'brigade.library.layout'
const FILTER_KEY = 'brigade.library.filter'

/** A choice remembered in this browser. */
function useStored<T>(key: string, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState(initial)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw) setValue({ ...(initial as object), ...JSON.parse(raw) } as T)
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it mounts
  }, [key])
  return [
    value,
    (next: T) => {
      setValue(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {}
    },
  ]
}

const TYPE_LABEL: Record<LibraryFilter['type'], string> = {
  any: 'Any',
  docs: 'Docs and lists',
  designs: 'Designs',
  apps: 'Apps',
  media: 'Images and video',
  other: 'Other files',
}

function LibraryView() {
  const params = useSearchParams()
  const router = useRouter()
  const tree = useApi<LibraryTree>('/library/tree', ['library.updated'])
  const memory = useApi<MemoryOverview>('/library/memory', ['library.updated'])
  const teammates = useApi<Teammate[]>('/teammates', ['teammates.updated'])
  const systems = useApi<{ id: string; name: string }[]>('/design-systems')
  const me = useApi<Me>('/me')
  const [mode, setMode] = useState<Mode>('files')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [creating, setCreating] = useState<'file' | 'folder' | null>(null)
  const [asking, setAsking] = useState<{ message: string; title?: string }>()
  const view = useLibrarySort()
  const [sort, chooseSort] = view
  const [{ layout }, setLayout] = useStored<{ layout: LibraryLayout }>(LAYOUT_KEY, {
    layout: 'cards',
  })
  const [filter, setFilter] = useStored<LibraryFilter>(FILTER_KEY, ALL)
  const documents = useDocumentPanel()
  // What the panel saved: sizes, times and memory previews, once it closes or switches.
  const shown = JSON.stringify(documents.current?.target ?? null)
  const reloadTree = tree.reload
  const reloadMemory = memory.reload
  useEffect(() => {
    void reloadTree()
    void reloadMemory()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the open document changes
  }, [shown])
  const [uploading, setUploading] = useState<string>()
  const [error, setError] = useState<string>()
  const files = useRef<HTMLInputElement>(null)
  const folders = useRef<HTMLInputElement>(null)
  // ?folder=<path> shows that folder, ?file=<id> that file, ?tab=memory the memory; e.g. from search.
  const folder = params.get('folder') ?? ''
  const focus = params.get('file') ?? undefined
  const focusDesign = params.get('design') ?? undefined
  // ?app=<folder> opens an app; ?app-id=<its
  // index.html id> the app wherever it is now (Open in Brigade, from an installed app's window).
  const appId = params.get('app-id')
  // Its workspace, named beside it: the dashboard switches to it first (components/dashboard.tsx).
  const wantedWorkspace = params.get('workspace')
  const switching = !!wantedWorkspace && !!me.data && wantedWorkspace !== me.data.activeWorkspaceId
  const [appById, setAppById] = useState<string>()
  useEffect(() => {
    if (!appId || switching) return setAppById(undefined)
    let live = true
    api<LibraryFile>(`/library/${encodeURIComponent(appId)}`).then(
      (file) => live && setAppById(toolFolderOf(file.path)),
      () => {
        if (!live) return
        setAppById(undefined)
        setError(
          'This app could not be opened: it was deleted, or you no longer have access to its workspace.',
        )
      },
    )
    return () => {
      live = false
    }
  }, [appId, switching])
  const focusTool = params.get('app') ?? appById
  // Apps (docs/apps.md), for people who have them.
  const tools = me.data?.features?.includes('apps') ?? false
  const admin = me.data ? isAdmin(me.data) : false
  const setFolder = useCallback(
    (path: string) => {
      setCreating(null)
      setMode('files')
      router.replace(path ? `/app/library?folder=${encodeURIComponent(path)}` : '/app/library', {
        scroll: false,
      })
    },
    [router],
  )
  useEffect(() => {
    const asked = focus || focusDesign || focusTool ? 'files' : params.get('tab')
    if (!asked) return
    setQuery('')
    setSearching(false)
    // Designs and Apps were tabs: they are cards among the files now, narrowed to their kind.
    if (asked === 'designs' || asked === 'apps') {
      setMode('files')
      setFilter({ ...ALL, type: asked })
    } else if (asked === 'design-systems') setMode('design-systems')
    else if (asked === 'memory' || asked === 'trash' || asked === 'files') setMode(asked)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the address asks
  }, [focus, focusDesign, focusTool, params])

  async function upload(list: { file: File; path: string }[]) {
    if (list.length === 0) return
    setError(undefined)
    for (const [i, { file, path }] of list.entries()) {
      setUploading(list.length > 1 ? `${i + 1} of ${list.length}` : file.name)
      try {
        await uploadToLibrary(path, file)
      } catch (e) {
        setError(`${path}: ${(e as Error).message}`)
        break
      }
    }
    setUploading(undefined)
    for (const input of [files.current, folders.current]) if (input) input.value = ''
    await tree.reload()
  }

  /** Files picked from the computer, into the folder shown; a picked folder keeps its own. */
  const picked = (list: FileList | null) =>
    upload(
      Array.from(list ?? []).map((file) => ({
        file,
        path: join(folder, file.webkitRelativePath || file.name),
      })),
    )

  /** A blank doc or list in the folder shown, opened in the editor. */
  async function blank(kind: 'doc' | 'list') {
    setError(undefined)
    const base = kind === 'list' ? 'Untitled list' : 'Untitled'
    const taken = new Set(tree.data?.files.map((f) => f.path))
    let name = `${base}.md`
    for (let n = 2; taken.has(join(folder, name)); n++) name = `${base} ${n}.md`
    try {
      const file = await api<LibraryFile>('/library/text', {
        body: { path: join(folder, name), text: kind === 'list' ? '- [ ] ' : '' },
      })
      await tree.reload()
      documents.open(libraryDocument(file))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const ask = (message: string, title?: string) => setAsking({ message, ...(title && { title }) })
  const open = (next: Mode) => {
    setQuery('')
    setSearching(false)
    setMode(next)
  }
  const searchingNow = searching && query.trim().length > 0

  const workspaceMemory = memory.data?.workspace
  const extraCards: ReactNode =
    filterOn(filter) || folder ? null : (
      <>
        <LibraryCard
          kind="memory"
          label={false}
          title="Memory"
          meta={
            <>
              {1 + (memory.data?.projects.length ?? 0) + (memory.data?.teammates.length ?? 0)}{' '}
              memories
              {workspaceMemory?.updatedAt && ` · ${timeAgo(workspaceMemory.updatedAt)}`}
            </>
          }
          thumb={<MemoryThumb text={workspaceMemory?.text} />}
          onOpen={() => open('memory')}
        />
        <LibraryCard
          kind="design"
          label={false}
          title="Design systems"
          meta={
            systems.data
              ? `${systems.data.length} design system${systems.data.length === 1 ? '' : 's'}`
              : 'Design systems'
          }
          thumb={<SystemsThumb names={systems.data?.map((s) => s.name) ?? []} />}
          onOpen={() => open('design-systems')}
        />
      </>
    )

  return (
    <div data-look="library" className="flex flex-col gap-6">
      <header className="flex items-center justify-between gap-4">
        {mode === 'files' ? (
          <h1 className="text-3xl font-extrabold tracking-tight">Library</h1>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label="Back to the library"
              onClick={() => open('files')}
            >
              <ArrowLeft />
            </Button>
            <h1 className="truncate text-3xl font-extrabold tracking-tight">
              {mode === 'memory' ? 'Memory' : mode === 'trash' ? 'Trash' : 'Design systems'}
            </h1>
          </div>
        )}
        {uploading && (
          <span className="truncate text-sm text-muted-foreground">Uploading {uploading}…</span>
        )}
      </header>

      {mode === 'files' && (
        <div data-corner-clear className="flex flex-wrap items-center gap-2">
          <Tabs
            value={filter.scope}
            onValueChange={(v) => setFilter({ ...filter, scope: v as LibraryFilter['scope'] })}
          >
            <TabsList aria-label="Made by">
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="mine">By you</TabsTrigger>
              <TabsTrigger value="teammates">By teammates</TabsTrigger>
            </TabsList>
          </Tabs>
          <span className="flex-1" />
          {searching ? (
            <div className="relative w-72 max-w-full">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearching(false))}
                placeholder="Search files, memory and past threads"
                aria-label="Search the library"
                className="pr-9 pl-9"
              />
              <button
                type="button"
                aria-label="Close search"
                onClick={() => (setQuery(''), setSearching(false))}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label="Search"
              tooltip="Search"
              onClick={() => setSearching(true)}
            >
              <Search />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="relative rounded-full"
                aria-label="Filter and sort"
                tooltip="Filter and sort"
              >
                <ListFilter />
                {filterOn(filter) && (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-background" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  Sort by
                  <span className="ml-auto text-muted-foreground">
                    {sort === 'updated' ? 'Last changed' : 'Name'}
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup
                    value={sort}
                    onValueChange={(v) => chooseSort(v as typeof sort)}
                  >
                    <DropdownMenuRadioItem value="updated">
                      Last changed, every file under this folder
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="name">
                      Name, this folder only
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  Type
                  <span className="ml-auto text-muted-foreground">{TYPE_LABEL[filter.type]}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup
                    value={filter.type}
                    onValueChange={(v) =>
                      setFilter({ ...filter, type: v as LibraryFilter['type'] })
                    }
                  >
                    {(Object.keys(TYPE_LABEL) as LibraryFilter['type'][])
                      .filter((t) => tools || t !== 'apps')
                      .map((t) => (
                        <DropdownMenuRadioItem key={t} value={t}>
                          {TYPE_LABEL[t]}
                        </DropdownMenuRadioItem>
                      ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={filter.pinnedOnly}
                onCheckedChange={(on) => setFilter({ ...filter, pinnedOnly: on === true })}
                onSelect={(e) => e.preventDefault()}
              >
                Pinned only
              </DropdownMenuCheckboxItem>
              {layout === 'cards' && sort === 'updated' && (
                <DropdownMenuCheckboxItem
                  checked={filter.folders}
                  onCheckedChange={(on) => setFilter({ ...filter, folders: on === true })}
                  onSelect={(e) => e.preventDefault()}
                >
                  Show folders
                </DropdownMenuCheckboxItem>
              )}
              {filterOn(filter) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setFilter({ ...ALL, folders: filter.folders })}>
                    Clear the filter
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Tabs value={layout} onValueChange={(v) => setLayout({ layout: v as LibraryLayout })}>
            <TabsList aria-label="View">
              <Hint label="Cards">
                <TabsTrigger value="cards" aria-label="Cards">
                  <LayoutGrid aria-hidden />
                </TabsTrigger>
              </Hint>
              <Hint label="List">
                <TabsTrigger value="list" aria-label="List">
                  <List aria-hidden />
                </TabsTrigger>
              </Hint>
            </TabsList>
          </Tabs>
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full"
            aria-label="Trash"
            tooltip="Trash"
            onClick={() => open('trash')}
          >
            <Trash2 />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                className="rounded-full"
                disabled={Boolean(uploading)}
                aria-label="New"
                tooltip="New"
              >
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {(teammates.data?.length ?? 0) > 0 && (
                <>
                  <DropdownMenuItem onSelect={() => ask('')}>
                    <MessageSquare aria-hidden />
                    Ask a teammate
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuLabel className="text-xs text-muted-foreground">Blank</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => void blank('doc')}>
                <FileText aria-hidden />
                Doc
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void blank('list')}>
                <ListChecks aria-hidden />
                List
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreating('file')}>
                <FileText aria-hidden />
                File, named here
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCreating('folder')}>
                <Folder aria-hidden />
                Folder
              </DropdownMenuItem>
              {(teammates.data?.length ?? 0) > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">
                    Made by a teammate
                  </DropdownMenuLabel>
                  {MAKE_KINDS.filter((k) => k.kind === 'design' || (tools && k.kind === 'app')).map(
                    (k) => (
                      <DropdownMenuItem key={k.kind} onSelect={() => ask(k.ask('', folder))}>
                        {k.kind === 'design' ? <Palette aria-hidden /> : <AppWindow aria-hidden />}
                        {k.name}…
                      </DropdownMenuItem>
                    ),
                  )}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => files.current?.click()}>
                <Upload aria-hidden />
                Upload files
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => folders.current?.click()}>
                <FolderUp aria-hidden />
                Upload a folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={files}
            type="file"
            multiple
            hidden
            onChange={(e) => void picked(e.target.files)}
          />
          <input
            ref={folders}
            type="file"
            hidden
            {...{ webkitdirectory: '' }}
            onChange={(e) => void picked(e.target.files)}
          />
        </div>
      )}
      {error && <p className="text-sm text-destructive-text">{error}</p>}

      {mode === 'memory' ? (
        <div className="flex flex-col gap-4">
          <Memory overview={memory.data} reload={memory.reload} />
        </div>
      ) : mode === 'trash' ? (
        <div className="flex flex-col gap-4">
          <LibraryTrash
            onRestored={async (id) => {
              await tree.reload()
              setMode('files')
              router.replace(`/app/library?file=${id}`, { scroll: false })
            }}
          />
        </div>
      ) : mode === 'design-systems' ? (
        <DesignSystemsBar
          tree={tree.data}
          teammates={teammates.data}
          admin={admin}
          open
          onOpenChange={(o) => !o && open('files')}
        />
      ) : searchingNow ? (
        <SearchResults
          query={query.trim()}
          onMemory={() => open('memory')}
          onFile={() => (setQuery(''), setSearching(false))}
        />
      ) : (
        <div className="flex flex-col gap-6">
          {!folder && !filterOn(filter) && (
            <CreateTiles
              folder={folder}
              teammates={teammates.data}
              apps={tools}
              onBlank={(k) => void blank(k)}
              onUpload={() => files.current?.click()}
              onAsk={(m) => ask(m)}
            />
          )}
          <div className={cn('flex flex-col gap-4', !folder && 'gap-2.5')}>
            {!folder && <h2 className="text-sm font-semibold">Recent</h2>}
            <LibraryBrowser
              tree={tree.data}
              folder={folder}
              setFolder={setFolder}
              focus={focus}
              focusDesign={focusDesign}
              focusTool={focusTool}
              reload={tree.reload}
              upload={upload}
              teammates={teammates.data}
              admin={admin}
              creating={creating}
              setCreating={setCreating}
              view={view}
              layout={layout}
              filter={filter}
              extraCards={extraCards}
              onAsk={(m) => ask(m, 'Ask a teammate about it')}
            />
          </div>
        </div>
      )}
      {asking && teammates.data && (
        <AskDialog
          message={asking.message}
          teammates={teammates.data}
          {...(asking.title && { title: asking.title })}
          onClose={() => setAsking(undefined)}
        />
      )}
    </div>
  )
}

/** The workspace memory's first lines, by section, on a page. */
function MemoryThumb({ text }: { text: string | undefined }) {
  const lines = (text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('# '))
    .slice(0, 7)
  return (
    <span className="absolute inset-x-[14%] top-4 -bottom-2 flex flex-col gap-1 overflow-hidden rounded-t-lg bg-white px-3.5 py-3 text-neutral-600 shadow-sm">
      <span className="text-[6.5px] font-bold tracking-wider text-violet-600 uppercase">
        Workspace
      </span>
      {lines.length === 0
        ? [90, 100, 70].map((w, i) => (
            <span key={i} className="h-1 rounded-full bg-neutral-200" style={{ width: `${w}%` }} />
          ))
        : lines.map((l, i) =>
            l.startsWith('#') ? (
              <span
                key={i}
                className="text-[6.5px] font-bold tracking-wider text-violet-600 uppercase"
              >
                {l.replace(/^#+\s*/, '')}
              </span>
            ) : (
              <span key={i} className="line-clamp-2 text-[7px] leading-snug">
                {l.replace(/^[-*]\s+/, '').replace(/[*_`]/g, '')}
              </span>
            ),
          )}
    </span>
  )
}

/** Up to three design systems, each a column with its name and a type sample. */
function SystemsThumb({ names }: { names: string[] }) {
  const shown = names.length ? names.slice(0, 3) : ['', '', '']
  return (
    <span className="absolute inset-x-3.5 top-3.5 -bottom-px grid grid-cols-3 gap-2">
      {shown.map((name, i) => (
        <span key={i} className="flex flex-col gap-2 rounded-t-lg border border-b-0 bg-card p-2">
          <span className="truncate text-[0.625rem] font-bold">{name}</span>
          <span className="grid grid-cols-2 gap-1">
            {['var(--chart-2)', 'var(--chart-1)', 'var(--chart-3)', 'var(--foreground)'].map(
              (c, j) => (
                <span
                  key={j}
                  className="h-3 rounded-sm"
                  style={{ background: c, opacity: 1 - i * 0.2 }}
                />
              ),
            )}
          </span>
          <span className="text-xl leading-none font-extrabold tracking-tighter">Aa</span>
        </span>
      ))}
    </span>
  )
}

function Memory({
  overview,
  reload,
}: {
  overview: MemoryOverview | undefined
  reload: () => Promise<void>
}) {
  if (!overview) return <p className="text-sm text-muted-foreground">Loading…</p>
  return (
    <>
      <MemoryCard
        title="Workspace"
        description="People, terms, decisions and where things live. Every teammate loads it."
        file={overview.workspace}
        target={{ kind: 'workspace_memory' }}
        onSaved={reload}
      />
      {/* A project's empty memory is on its own page; here it would only add an empty card. */}
      {overview.projects
        .filter(
          (p) =>
            p.memory.documentId &&
            (p.memory.archived > 0 || p.memory.text.replace(/^#[^\n]*\n+/, '').trim()),
        )
        .map((p) => (
          <MemoryCard
            key={p.projectId}
            title={p.name}
            description={`What teammates know about this project. Every thread in it loads the core; topics, when its work touches them.`}
            file={p.memory}
            target={{ kind: 'project_memory', projectId: p.projectId }}
            onSaved={reload}
          />
        ))}
      {overview.teammates.map((t) => (
        <MemoryCard
          key={t.teammateId}
          title={t.name}
          description={`What ${t.name} has learned about its job. Only ${t.name} loads it.`}
          file={t.memory}
          target={{ kind: 'teammate_memory', teammateId: t.teammateId }}
          onSaved={reload}
        />
      ))}
      <Card className="gap-0 overflow-hidden pb-0">
        <CardHeader className="pb-4">
          <CardTitle>
            <h2 className="text-base font-bold">Thread summaries</h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Written when a thread goes quiet. Teammates find them with search.
          </p>
        </CardHeader>
        <CardContent className="px-0">
          {overview.summaries.length === 0 ? (
            <p className="border-t px-6 py-3 text-sm text-muted-foreground">None yet.</p>
          ) : (
            overview.summaries.map((s) => (
              <div key={s.sessionId} className="flex flex-col gap-1 border-t px-6 py-3">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
                  <Link
                    href={`/app/threads/${s.sessionId}`}
                    className="truncate text-sm font-semibold hover:underline"
                  >
                    {s.title}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {timeAgo(s.updatedAt)}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {s.text.replace(/^#[^\n]*\n+/, '').trim()}
                </p>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </>
  )
}

const KIND_LABEL: Record<SearchHit['kind'], string> = {
  library: 'File',
  workspace_memory: 'Memory',
  teammate_memory: 'Memory',
  project_memory: 'Memory',
  archived_memory: 'Removed from memory',
  thread_summary: 'Thread',
}

/** Matches arrive between « and »; shown highlighted. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/«|»/)
  return (
    <p className="text-sm text-muted-foreground">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </p>
  )
}

function SearchResults({
  query,
  onMemory,
  onFile,
}: {
  query: string
  onMemory: () => void
  onFile: () => void
}) {
  const [hits, setHits] = useState<SearchHit[]>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      api<SearchHit[]>(`/library/search?q=${encodeURIComponent(query)}`).then(
        (h) => live && (setHits(h), setError(undefined)),
        (e: Error) => live && setError(e.message),
      )
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query])

  if (error) return <p className="text-sm text-destructive-text">{error}</p>
  if (!hits) return <p className="text-sm text-muted-foreground">Searching…</p>
  if (hits.length === 0)
    return <p className="text-sm text-muted-foreground">Nothing matches “{query}”.</p>
  return (
    <Card className="gap-0 divide-y py-0">
      {hits.map((h, i) => {
        const title = <span className="block truncate text-sm font-semibold">{h.title}</span>
        return (
          <div key={`${h.kind}:${h.documentId}:${i}`} className="flex flex-col gap-1 px-5 py-3">
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
              <StatusBadge status={h.kind} tone="neutral" label={KIND_LABEL[h.kind]} />
              {h.kind === 'library' ? (
                <Link
                  href={`/app/library?file=${h.documentId}`}
                  onClick={onFile}
                  className="min-w-0 hover:underline"
                >
                  {title}
                </Link>
              ) : h.kind === 'thread_summary' && h.sessionId ? (
                <Link href={`/app/threads/${h.sessionId}`} className="min-w-0 hover:underline">
                  {title}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={onMemory}
                  className="min-w-0 text-left hover:underline"
                >
                  {title}
                </button>
              )}
            </div>
            <Snippet text={h.snippet} />
          </div>
        )
      })}
    </Card>
  )
}
