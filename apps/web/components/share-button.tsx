'use client'
// A library file's public link (docs/public-links.md), from the bar of whatever shows the file:
// a document's panel, a file's, a design's. Off, the button is as quiet as History beside it; on,
// it turns into a globe and the bar's caption says "Public link", so anyone sees at a glance that
// the file can be read from outside. Its panel turns the link on and off and copies it.
import type { AppShareOptions, LibraryShare, SharedAppOperation } from '@brigade/contracts'
import { Check, Copy, Globe, Share, TriangleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useMaybeDashboard } from '@/components/dashboard'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Hint } from '@/components/ui/tooltip'
import { api, isViewer, useApi } from '@/lib/api'
import { DEMO } from '@/lib/demo/flag'
import { ShareLinks, turnLink } from '@/lib/share-state'
import { useLive } from '@/lib/use-live'
import { cn } from '@/lib/utils'

/**
 * The public link of the file a bar shows (`documentId`): undefined while it is asked, null when
 * it has none, and `toggle` to turn it on or off. Read again when the library changes, as another
 * member may have turned it on or off. Replies about another file than the one shown now, or that
 * a newer one answered, change nothing (ShareLinks, lib/share-state.ts).
 */
export function useShare(documentId: string | null | undefined) {
  const [links] = useState(
    () =>
      new ShareLinks((id, method, body) =>
        api<{ share: LibraryShare | null }>(`/library/${encodeURIComponent(id)}/share`, {
          method,
          ...(method === 'POST' && { body: body ?? {} }),
        }).then((r) => r.share),
      ),
  )
  useEffect(() => {
    if (!DEMO) links.show(documentId ?? null)
  }, [links, documentId])
  const share = useSyncExternalStore(
    links.subscribe,
    () => links.shareOf(documentId ?? null),
    () => undefined,
  )
  useLive(
    (message) => message.type === 'library.updated' && links.refresh(),
    () => links.refresh(),
  )
  const toggle = useCallback(
    (on: boolean, body?: unknown) =>
      documentId ? links.toggle(documentId, on, body) : Promise.resolve(null),
    [links, documentId],
  )
  return { documentId: documentId ?? null, share, toggle }
}

export type ShareLink = ReturnType<typeof useShare>

/** What a bar says beside a file's folder while its link is on. */
export const PUBLIC_LINK = 'Public link'

/** The button and its panel. Keyed by the file's id where it shows, so a tab switch starts it afresh. */
export function ShareButton({
  name,
  link,
  label,
  app,
  onChange,
}: {
  /** The file's or design's name, for the panel's title. */
  name: string
  /** An app's (its index.html): its link works live, with the reads picked here. */
  app?: boolean
  /** The file's link, from useShare. */
  link: ShareLink
  /** Shows "Share" beside the icon, in a bar whose other buttons say what they do. */
  label?: boolean
  /** After the link was turned on or off, for lists that show which files have one. */
  onChange?: (shared: boolean) => void
}) {
  const { share } = link
  const dashboard = useMaybeDashboard()
  const viewer = dashboard ? isViewer(dashboard.me) : false
  const [open, setOpen] = useState(false)
  if (DEMO || share === undefined) return null
  // A viewer only sees whether a file is shared, from the bar's caption.
  if (viewer && !share) return null

  const Icon = share ? Globe : Share
  const hint = share ? `Public link: anyone with it can ${app ? 'use it' : 'view'}` : 'Share'
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint label={hint}>
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant={open ? 'secondary' : 'ghost'}
            size={label ? 'sm' : 'icon-sm'}
            aria-label={label ? undefined : hint}
            className={cn(share && 'text-primary hover:text-primary')}
          >
            <Icon aria-hidden />
            {label && (share ? 'Shared' : 'Share')}
          </Button>
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 flex max-h-[min(36rem,calc(100dvh-6rem))] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto origin-(--radix-popover-content-transform-origin) flex-col gap-3 rounded-xl border bg-popover p-3.5 text-sm text-popover-foreground shadow-md data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <p className="truncate font-semibold">Share “{name}”</p>
          <SharePanel
            key={String(open)}
            link={link}
            viewer={viewer}
            app={app}
            onChange={onChange}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The same panel in a dialog, from a Library card's menu ("Share publicly…"). */
export function ShareDialog({
  documentId,
  name,
  about,
  app,
  onClose,
}: {
  /** The file's id; a design's or an app's is its page's. */
  documentId: string
  name: string
  /** An app's: its link works live, with the reads picked here. */
  app?: boolean
  /** What the link shows, for a kind the default line does not fit. */
  about?: string
  onClose: () => void
}) {
  const link = useShare(documentId)
  const dashboard = useMaybeDashboard()
  const viewer = dashboard ? isViewer(dashboard.me) : false
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-3 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate">Share “{name}”</DialogTitle>
          {about && <DialogDescription>{about}</DialogDescription>}
        </DialogHeader>
        {DEMO ? (
          <p className="text-sm text-muted-foreground">Public links are off in the demo.</p>
        ) : link.share === undefined ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <SharePanel link={link} viewer={viewer} app={app} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** The switch, the link with Copy, and what the link shows. */
function SharePanel({
  link,
  viewer,
  app,
  onChange,
}: {
  link: ShareLink
  viewer: boolean
  app?: boolean
  onChange?: (shared: boolean) => void
}) {
  if (app) return <AppSharePanel link={link} viewer={viewer} onChange={onChange} />
  return <FileSharePanel link={link} viewer={viewer} onChange={onChange} />
}

function FileSharePanel({
  link,
  viewer,
  onChange,
}: {
  link: ShareLink
  viewer: boolean
  onChange?: (shared: boolean) => void
}) {
  const { share } = link
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  async function toggle(on: boolean) {
    setBusy(true)
    setError(undefined)
    try {
      await turnLink(link.toggle, on, onChange)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  return (
    <>
      <label className="flex items-center gap-2.5 text-sm">
        <Switch
          checked={Boolean(share)}
          disabled={busy || viewer}
          onCheckedChange={(on) => void toggle(on)}
        />
        Anyone with the link can view
      </label>
      {share && <LinkField url={share.url} />}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {share
          ? 'Read only, always the latest version. Discussions and the rest of the library stay private. Turn it off to stop sharing.'
          : 'Makes a link anyone can open without signing in.'}
      </p>
      {error && <p className="text-xs text-destructive-text">{error}</p>}
    </>
  )
}

/** The link, with Copy. */
function LinkField({ url }: { url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2">
      <input
        readOnly
        value={url.replace(/^https?:\/\//, '')}
        aria-label="Public link"
        onFocus={(e) => e.currentTarget.select()}
        className="h-8 min-w-0 flex-1 rounded-md border bg-muted px-2 font-mono text-xs"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

const pickKey = (o: SharedAppOperation) => `${o.connectionId}\n${o.operation}`

/**
 * An app's link (docs/apps.md, Public links): it works live, as the member turning it on, with
 * the accounts attached to the app. Before it goes on, they see which accounts it uses on their
 * behalf and pick the reads anyone with the link may make: none by default, never a write.
 */
function AppSharePanel({
  link,
  viewer,
  onChange,
}: {
  link: ShareLink
  viewer: boolean
  onChange?: (shared: boolean) => void
}) {
  const { share, documentId } = link
  const options = useApi<AppShareOptions>(
    documentId && !viewer ? `/library/${encodeURIComponent(documentId)}/share/app` : null,
  )
  const saved = share?.app?.operations
  const [picked, setPicked] = useState<Set<string>>()
  const chosen = picked ?? new Set((saved ?? []).map(pickKey))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const data = options.data
  /** Whether a read open to any input is offered: what it can return becomes public. */
  const anyInput = (data?.accounts ?? []).some(
    (a) => !a.unavailable && a.operations.some((o) => o.fixedInputs === null),
  )
  const dirty =
    Boolean(share) &&
    picked !== undefined &&
    (picked.size !== (saved?.length ?? 0) || (saved ?? []).some((o) => !picked.has(pickKey(o))))

  /** On, with the reads picked: also to save a new pick, or to share again a changed app. */
  async function turnOn() {
    if (!data) return
    setBusy(true)
    setError(undefined)
    try {
      const operations = data.accounts.flatMap((a) =>
        a.operations
          .filter((o) => chosen.has(pickKey({ connectionId: a.connectionId, operation: o.name })))
          .map((o) => ({ connectionId: a.connectionId, operation: o.name })),
      )
      await turnLink(
        (on) => link.toggle(on, { app: { operations, revision: data.revision } }),
        true,
        onChange,
      )
      setPicked(undefined)
    } catch (e) {
      setError((e as Error).message)
      // The app changed since: its choices again.
      void options.reload()
    }
    setBusy(false)
  }

  async function turnOff() {
    setBusy(true)
    setError(undefined)
    try {
      await turnLink(link.toggle, false, onChange)
      setPicked(undefined)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }

  function flip(key: string, on: boolean) {
    const next = new Set(chosen)
    if (on) next.add(key)
    else next.delete(key)
    setPicked(next)
  }

  return (
    <>
      <label className="flex items-center gap-2.5 text-sm">
        <Switch
          checked={Boolean(share)}
          disabled={busy || viewer || (!share && !data)}
          onCheckedChange={(on) => void (on ? turnOn() : turnOff())}
        />
        Anyone with the link can use it
      </label>
      {share && <LinkField url={share.url} />}
      {share?.app?.changed && (
        <p className="flex gap-1.5 text-xs leading-relaxed text-warning">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          The app changed since it was shared: its calls are refused until you share it again.
        </p>
      )}
      {viewer ? null : options.error ? (
        <p className="text-xs text-destructive-text">{options.error.message}</p>
      ) : !data ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : data.accounts.length === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          It uses no connected app: the link shows it as it is, with its shared data, read only.
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          <p className="text-xs leading-relaxed text-muted-foreground">
            The link uses these accounts on your behalf. Pick the reads anyone with it may make:
            nothing else, and never a change.
          </p>
          {data.accounts.map((a) => (
            <div key={a.connectionId} className="flex flex-col gap-1.5 rounded-lg border p-2.5">
              <p className="truncate text-xs font-medium">
                {a.app} · {a.account}
              </p>
              {a.unavailable ? (
                <p className="text-xs text-muted-foreground">{a.unavailable}</p>
              ) : a.operations.length === 0 ? (
                <p className="text-xs text-muted-foreground">No read it may make.</p>
              ) : (
                a.operations.map((o) => {
                  const key = pickKey({ connectionId: a.connectionId, operation: o.name })
                  return (
                    <label key={key} className="flex items-start gap-2 text-xs">
                      <Checkbox
                        className="mt-0.5"
                        checked={chosen.has(key)}
                        disabled={busy}
                        onCheckedChange={(on) => flip(key, on === true)}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="font-mono break-all">{o.name}</span>
                        {o.description && (
                          <span className="line-clamp-2 text-muted-foreground">
                            {o.description}
                          </span>
                        )}
                        <span
                          className={cn(
                            o.fixedInputs === null ? 'text-warning' : 'text-muted-foreground',
                          )}
                        >
                          {o.fixedInputs === null
                            ? 'Any input: visitors can send their own'
                            : o.fixedInputs === 0
                              ? 'No input the app fixes: it cannot be called'
                              : `Only the ${o.fixedInputs === 1 ? 'input' : `${o.fixedInputs} inputs`} the app fixes`}
                        </span>
                      </span>
                    </label>
                  )
                })
              )}
            </div>
          ))}
          {anyInput && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              A read open to any input takes a visitor&apos;s own (a query, a filter): all it can
              return from the account becomes readable through the link. Ask the teammate who made
              the app to fix its inputs in its app.json.
            </p>
          )}
          {(dirty || (share?.app?.changed && data)) && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void turnOn()}>
              {share?.app?.changed ? 'Share again' : 'Save'}
            </Button>
          )}
        </div>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {share
          ? 'Live: visitors see fresh data, with limits on how often it calls. They read its shared data and change nothing; your own data and its thread stay private. Turn it off to stop it at once.'
          : 'Makes a link anyone can open without signing in.'}
      </p>
      {error && <p className="text-xs text-destructive-text">{error}</p>}
    </>
  )
}
