'use client'
// "Make something new" at the top of the Library: a tile per kind a teammate can make (a doc, a
// list, a design, an app) and one to upload. Hovering a tile says what the kind is for and
// offers to ask a teammate for one, with what to make typed in place, or to start a blank one.
// Asking opens a new thread with the request written for the teammate.
import {
  AppWindow,
  ArrowUp,
  FileText,
  ListChecks,
  MessageSquare,
  Palette,
  Upload,
} from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { kindStyle, type CardKind } from '@/components/library-cards'
import { NewThread, useLastTeammate, useThreadDraft } from '@/components/new-thread'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { Teammate } from '@/lib/api'
import { cn } from '@/lib/utils'

export type MakeKind = 'doc' | 'list' | 'design' | 'app'

type Kind = {
  kind: MakeKind
  name: string
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  about: string
  example: string
  /** What the teammate is asked, with the request and where it goes. */
  ask: (request: string, folder: string) => string
  beta?: boolean
}

const where = (folder: string) => (folder ? ` in the library folder ${folder}` : ' in the library')

export const MAKE_KINDS: Kind[] = [
  {
    kind: 'doc',
    name: 'Doc',
    icon: FileText,
    about:
      'A page your team and teammates read and edit together. Teammates keep it current as work moves.',
    example: 'A spec for the new pricing page',
    ask: (r, f) => `Write a doc${where(f)}: ${r}`,
  },
  {
    kind: 'list',
    name: 'List',
    icon: ListChecks,
    about:
      'A checklist people hand to teammates line by line. Lines tick themselves when the work ships.',
    example: 'A launch checklist for the relaunch',
    ask: (r, f) => `Make a checklist${where(f)}: ${r}`,
  },
  {
    kind: 'design',
    name: 'Design',
    icon: Palette,
    about:
      'Screens, pages and prototypes drawn in your design system, on a canvas people comment on.',
    example: 'A settings page for billing',
    ask: (r, f) => `Make a design${where(f)}: ${r}`,
  },
  {
    kind: 'app',
    name: 'App',
    icon: AppWindow,
    about:
      'A small web app in the library: a dashboard, a review board, a tracker, with its own state and connected apps.',
    example: 'A board to approve generated clips',
    ask: (r, f) => `Make an app${where(f)}: ${r}`,
    beta: true,
  },
]

/** A coloured tile with its dot grid (globals.css, [data-library-tile]) and its icon. */
function Tile({
  kind,
  icon: Icon,
  name,
  beta,
  ...rest
}: {
  kind: CardKind
  icon: Kind['icon']
  name: string
  beta?: boolean
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      style={kindStyle(kind)}
      className="group/tile flex w-28 shrink-0 flex-col gap-2 text-left outline-none"
    >
      <span
        data-library-tile
        className="relative grid h-[4.75rem] w-full place-items-center overflow-hidden rounded-[calc(var(--radius)-4px)] border border-[color-mix(in_oklch,var(--kind)_30%,transparent)] bg-[color-mix(in_oklch,var(--kind)_18%,var(--card))] text-[var(--kind)] transition group-hover/tile:-translate-y-0.5 group-hover/tile:shadow-md group-focus-visible/tile:ring-2 group-focus-visible/tile:ring-ring/50 group-data-[state=open]/tile:-translate-y-0.5 group-data-[state=open]/tile:shadow-md"
      >
        <Icon aria-hidden className="relative size-7 stroke-[1.75]" />
      </span>
      <span className="flex items-center gap-1.5 text-sm font-semibold">
        {name}
        {beta && (
          <span className="rounded-full bg-secondary px-1.5 text-[0.6875rem] font-semibold text-muted-foreground">
            Beta
          </span>
        )}
      </span>
    </button>
  )
}

/** A popover that opens while the pointer is on its tile or on it, and with the keyboard. */
function HoverPopover({
  trigger,
  children,
}: {
  trigger: ReactNode
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const show = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(true), 120)
  }
  const hide = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(false), 200)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild onPointerEnter={show} onPointerLeave={hide}>
        {trigger}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={10}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={hide}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="z-50 flex w-80 max-w-[calc(100vw-1rem)] origin-(--radix-popover-content-transform-origin) flex-col gap-3 rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {children(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function CreateTiles({
  folder,
  teammates,
  apps,
  onBlank,
  onUpload,
  onAsk,
}: {
  /** The folder shown: what is made goes there. */
  folder: string
  teammates: Teammate[] | undefined
  /** Apps (docs/apps.md), for people who have them. */
  apps: boolean
  /** Starts a blank doc or list in the folder shown. */
  onBlank: (kind: 'doc' | 'list') => void
  onUpload: () => void
  /** Opens a new thread with this message. */
  onAsk: (message: string) => void
}) {
  const [lastId] = useLastTeammate()
  const teammate = teammates?.find((t) => t.id === lastId) ?? teammates?.[0]
  const kinds = MAKE_KINDS.filter((k) => apps || k.kind !== 'app')
  return (
    <section aria-labelledby="make-something-new" className="flex flex-col gap-2.5">
      <h2 id="make-something-new" className="text-sm font-semibold">
        Make something new
      </h2>
      <div className="flex gap-4 overflow-x-auto pb-1">
        {kinds.map((k) => (
          <HoverPopover
            key={k.kind}
            trigger={<Tile kind={k.kind} icon={k.icon} name={k.name} beta={k.beta} />}
          >
            {(close) => (
              <MakePanel
                kind={k}
                folder={folder}
                teammate={teammate}
                onAsk={(m) => (close(), onAsk(m))}
                onBlank={
                  k.kind === 'doc' || k.kind === 'list'
                    ? () => (close(), onBlank(k.kind as 'doc' | 'list'))
                    : undefined
                }
              />
            )}
          </HoverPopover>
        ))}
        <Tile kind="file" icon={Upload} name="Upload" onClick={onUpload} />
      </div>
    </section>
  )
}

function MakePanel({
  kind,
  folder,
  teammate,
  onAsk,
  onBlank,
}: {
  kind: Kind
  folder: string
  teammate: Teammate | undefined
  onAsk: (message: string) => void
  onBlank?: () => void
}) {
  const [request, setRequest] = useState('')
  const Icon = kind.icon
  const ask = () => onAsk(kind.ask(request.trim() || kind.example, folder))
  return (
    <>
      <div className="flex items-center gap-2 font-semibold" style={kindStyle(kind.kind)}>
        <span className="grid size-6 place-items-center rounded-md bg-[color-mix(in_oklch,var(--kind)_18%,transparent)] text-[var(--kind)]">
          <Icon aria-hidden className="size-3.5" />
        </span>
        {kind.name}
      </div>
      <p className="-mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">{kind.about}</p>
      {teammate && (
        <form
          onSubmit={(e) => (e.preventDefault(), ask())}
          className="flex h-9 items-center gap-2 rounded-full border bg-background pr-1 pl-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40"
        >
          <input
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder={kind.example}
            aria-label={`What ${teammate.name} should make`}
            className="min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-muted-foreground"
          />
          <Button type="submit" size="icon-sm" className="size-7 rounded-full" aria-label="Ask">
            <ArrowUp aria-hidden />
          </Button>
        </form>
      )}
      <div className="flex gap-2">
        {teammate && (
          <Button size="sm" onClick={ask}>
            <MessageSquare aria-hidden />
            Ask {teammate.name}
          </Button>
        )}
        {onBlank && (
          <Button size="sm" variant="outline" onClick={onBlank}>
            Blank {kind.name.toLowerCase()}
          </Button>
        )}
      </div>
    </>
  )
}

/** A new thread with a message written for the teammate: change it if you like, then send. */
export function AskDialog({
  message,
  teammates,
  title = 'Ask a teammate',
  onClose,
}: {
  message: string
  teammates: Teammate[]
  title?: string
  onClose: () => void
}) {
  const draft = useThreadDraft()
  const [lastId, setLastId] = useLastTeammate()
  const teammate = teammates.find((t) => t.id === lastId) ?? teammates[0]
  const set = draft.setText
  useEffect(() => set(message), [message, set])
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn('max-h-[90vh] overflow-y-auto sm:max-w-xl')}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Change the message if you like, then start the thread. What the teammate makes is saved
            to the library.
          </DialogDescription>
        </DialogHeader>
        {teammate ? (
          <NewThread
            teammate={teammate}
            picker={{ teammates, onChange: setLastId }}
            draft={draft}
            rows={5}
            openAtOnce
            autoFocus
            onStarted={onClose}
          />
        ) : (
          <p className="text-sm text-muted-foreground">Add a teammate first.</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
