'use client'
// The library files this member pinned (the pin on a Library card), under Pinned in the
// sidebar, below the pinned threads and lists: each opens where the Library opens it, a design
// in its viewer, an app in its window, any other file in its panel.
import {
  designFolderOf,
  designName,
  toolFolderOf,
  toolName,
  type LibraryFile,
} from '@brigade/contracts'
import { AppWindow, Palette } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useState } from 'react'
import { fileIcon } from '@/components/file-icon'
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { useApi } from '@/lib/api'

const PINNED = 'brigade:library-pin'
type PinDone = { id: string; ok: boolean }

/**
 * Pins and unpins clicked whose answer has not reached the sidebar yet: shown over whatever the
 * API last said, so an answer asked for before the click cannot hide them.
 */
const pending = new Map<string, { file: LibraryFile; pinned: boolean }>()
const changed = (detail?: PinDone) =>
  window.dispatchEvent(new CustomEvent<PinDone | undefined>(PINNED, { detail }))

/** A pin or unpin just clicked: the sidebar shows it before the API answers. */
export function pinLocally(file: LibraryFile, pinned: boolean) {
  pending.set(file.id, { file, pinned })
  changed()
}

/**
 * The API answered it: refused, the sidebar goes back to what it said; done, it is shown as clicked
 * until the sidebar has read the list again.
 */
export function pinDone(id: string, ok: boolean) {
  if (!ok) pending.delete(id)
  changed({ id, ok })
}

/** This member's pinned library files, in the order they pinned them; a new one last. */
export function usePinnedFiles() {
  const pins = useApi<LibraryFile[]>('/library/pinned', ['library.updated'])
  const [, setShown] = useState(0)
  const { reload } = pins
  useEffect(() => {
    const heard = (event: Event) => {
      const done = (event as CustomEvent<PinDone | undefined>).detail
      setShown((n) => n + 1)
      if (done?.ok)
        void reload().finally(() => {
          pending.delete(done.id)
          setShown((n) => n + 1)
        })
    }
    window.addEventListener(PINNED, heard)
    return () => window.removeEventListener(PINNED, heard)
  }, [reload])
  let data = pins.data
  for (const [id, { file, pinned }] of pending) {
    const rest = (data ?? []).filter((f) => f.id !== id)
    data = pinned ? [...rest, file] : rest
  }
  return { ...pins, data }
}

/** Where a pinned file opens, its name and its icon. */
function entryOf(f: LibraryFile) {
  const design = designFolderOf(f.path)
  if (design)
    return {
      key: 'design',
      value: design,
      href: `/app/library?design=${encodeURIComponent(design)}`,
      name: designName(design),
      Icon: Palette,
    }
  const app = toolFolderOf(f.path)
  if (app)
    return {
      key: 'app',
      value: app,
      href: `/app/library?app=${encodeURIComponent(app)}`,
      name: toolName(app),
      Icon: AppWindow,
    }
  return {
    key: 'file',
    value: f.id,
    href: `/app/library?file=${f.id}`,
    name: f.path.split('/').pop() ?? f.path,
    Icon: fileIcon(f.contentType),
  }
}

/** Their rows; the address read inside a Suspense boundary, as Next asks of search params. */
export function PinnedFileRows({ files }: { files: LibraryFile[] }) {
  return (
    <Suspense>
      <Rows files={files} />
    </Suspense>
  )
}

function Rows({ files }: { files: LibraryFile[] }) {
  const pathname = usePathname()
  const params = useSearchParams()
  return files.map((f) => {
    const { key, value, href, name, Icon } = entryOf(f)
    return (
      <SidebarMenuItem key={f.id}>
        <SidebarMenuButton
          asChild
          tooltip={name}
          isActive={pathname === '/app/library' && params.get(key) === value}
        >
          <Link href={href} aria-label={name} data-nav-stop="link">
            <Icon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    )
  })
}
