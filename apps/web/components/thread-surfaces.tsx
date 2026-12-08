'use client'
// The surfaces of a thread's tabs that are panels of their own here (components/side-tabs.tsx):
// what it made (Files), its computer's screen (Computer) and its shells (Terminal). The others
// are the panels the thread had before tabs: its preview and device, its changes, a file.
import { Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { ComputerScreen } from '@/components/computer-panel'
import type { OpenFile } from '@/components/file-links'
import { SidePanel } from '@/components/side-panel'
import { Terminal } from '@/components/terminal'
import { ThreadOutputs, type ChangedFiles } from '@/components/thread-outputs'
import type { ThreadOutput } from '@/components/thread-outputs'
import { Button } from '@/components/ui/button'
import type { Thread } from '@/lib/api'
import { cn } from '@/lib/utils'

/** What the thread made, newest first: files, designs, pull requests, its changes. */
export function FilesSurface({
  threadId,
  outputs,
  onOpen,
  changes,
  onClose,
}: {
  threadId: string
  outputs: ThreadOutput[]
  onOpen: OpenFile
  changes?: ChangedFiles
  onClose: () => void
}) {
  return (
    <SidePanel aria-label="Files" onClose={onClose} rememberFull={`brigade:files-full:${threadId}`}>
      <div className="min-h-0 flex-1 overflow-y-auto border-t p-4">
        {outputs.length > 0 || changes ? (
          <ThreadOutputs outputs={outputs} onOpen={onOpen} changes={changes} />
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Files, designs and pull requests the thread makes show here.
          </p>
        )}
      </div>
    </SidePanel>
  )
}

/** The cloud computer's screen, live: take control there, or open a terminal as a tab. */
export function ComputerSurface({
  thread,
  memberId,
  onChange,
  onTerminal,
  onClose,
}: {
  thread: Thread
  memberId: string
  onChange: () => void
  /** Its shell button: a terminal tab, beside it. */
  onTerminal?: () => void
  onClose: () => void
}) {
  return (
    <SidePanel
      aria-label="Computer"
      onClose={onClose}
      rememberFull={`brigade:computer-full:${thread.id}`}
    >
      <div className="relative min-h-0 flex-1 border-t">
        <ComputerScreen
          thread={thread}
          memberId={memberId}
          shell={false}
          onShell={(open) => {
            if (open) onTerminal?.()
          }}
          onChange={onChange}
        />
      </div>
    </SidePanel>
  )
}

/**
 * The thread's terminals: all of them stay in the page while the thread shows, each its own
 * shell, so going to another tab and back finds one as it was left. Only the one in front shows.
 */
export function TerminalsSurface({
  thread,
  terminals,
  active,
  shown,
  onNew,
  onExit,
  onClose,
}: {
  thread: Thread
  terminals: { id: string; n: number }[]
  /** The terminal in front, if a terminal is. */
  active?: string
  /** A terminal is the tab in front, the panel open beside the thread. */
  shown: boolean
  onNew: () => void
  /** Its shell ended: its tab closes. */
  onExit: (id: string) => void
  onClose: () => void
}) {
  if (!terminals.length) return null
  const where =
    thread.computer.kind === 'cloud'
      ? `As ${thread.teammate.name}, in the thread's folder. ${thread.teammate.name} goes on working; what you run is told to it.`
      : `On ${thread.computer.name}, as you, in the thread's folder.`
  return (
    <SidePanel
      aria-label="Terminal"
      hidden={!shown}
      onClose={onClose}
      rememberFull={`brigade:terminal-full:${thread.id}`}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-t px-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={where}>
          {where}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="New terminal"
          tooltip="New terminal"
          onClick={onNew}
        >
          <Plus aria-hidden />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 bg-[#0b0b0c]">
        {terminals.map((term) => (
          <TerminalSlot key={term.id} front={term.id === active}>
            <Terminal sessionId={thread.id} fill onExit={() => onExit(term.id)} />
          </TerminalSlot>
        ))}
      </div>
    </SidePanel>
  )
}

function TerminalSlot({ front, children }: { front: boolean; children: ReactNode }) {
  // Hidden by visibility, not display: a terminal measures its box to fit it.
  return (
    <div className={cn('absolute inset-0 p-2', !front && 'invisible')} aria-hidden={!front}>
      {children}
    </div>
  )
}
