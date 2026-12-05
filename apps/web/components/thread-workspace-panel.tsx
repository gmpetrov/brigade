'use client'
// Unified tabbed right-side workspace panel beside a thread: Web preview, Device simulator,
// Files, Diff / Changes, and thread Files share one tab bar with a + launcher and Alt+Shift
// shortcuts (W / M / F / D). Stateful tabs (Web iframe and Device WebRTC stream) stay mounted
// while hidden so switching tabs or threads never drops a live stream or reloads a page.
import { FileDiff, FileText, FolderTree, Globe, Plus, Smartphone, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { CodeWorkspace } from '@/components/code-workspace'
import {
  DeviceView,
  deviceLive,
  type DeviceTabInfo,
  type ThreadDevice,
} from '@/components/device-view'
import type { OpenFile } from '@/components/file-links'
import { FilePanel } from '@/components/file-panel'
import {
  PHASE,
  PREVIEW_PANEL,
  PreviewPanel,
  previewLive,
  previewPhase,
  type PickHandlers,
  type ThreadPreview,
} from '@/components/preview-panel'
import { PanelExpandButton, SidePanel } from '@/components/side-panel'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Hint } from '@/components/ui/tooltip'
import { setCodePanel } from '@/lib/code-tabs'
import { deviceDisplayName, deviceOsLabel } from '@/lib/device-label'
import { useIsMac } from '@/lib/platform'
import {
  closeWorkspaceTab,
  openWorkspaceTab,
  setActiveWorkspaceTab,
  useThreadWorkspace,
  type WorkspaceTab,
} from '@/lib/thread-tabs'
import { cn } from '@/lib/utils'

/** Focus is in an input, editor, terminal or device video: single-letter keys belong there. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return true
  return !!target.closest('[data-keyboard]')
}

/** Compact Apple silhouette mark for iOS simulator tabs. */
function AppleMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="currentColor"
      className={cn('size-3.5 shrink-0', className)}
    >
      <path d="M11.182 8.532c-.015-1.57 1.283-2.327 1.34-2.362-.733-1.07-1.872-1.212-2.275-1.227-.96-.1-1.888.572-2.378.572-.496 0-1.248-.56-2.055-.544-1.05.016-2.028.616-2.567 1.56-1.1 1.906-.28 4.72.78 6.265.522.755 1.14 1.6 1.95 1.57.786-.032 1.08-.504 2.028-.504.944 0 1.213.504 2.036.486.845-.014 1.377-.765 1.888-1.524.602-.872.848-1.724.86-1.768-.02-.008-1.644-.63-1.66-2.524ZM9.622 3.92c.432-.528.726-1.256.645-1.992-.624.026-1.392.42-1.838.94-.396.456-.746 1.202-.655 1.918.7.054 1.416-.352 1.848-.866Z" />
    </svg>
  )
}

export type ThreadWorkspaceDevices = {
  enabled: boolean
  device?: ThreadDevice
  cloud: boolean
  online: boolean
}

export type ThreadWorkspaceCode = {
  teammateId?: string
  teammateName: (id: string | undefined) => string
  mayEdit: boolean
  changedCount?: number
  changedMore?: boolean
}

export type ThreadWorkspacePanelProps = {
  threadId: string
  hidden?: boolean
  preview?: ThreadPreview
  devices?: ThreadWorkspaceDevices
  teammateName: string
  computerName: string
  mayControl: boolean
  onClose: () => void
  onStart?: () => void
  starting?: boolean
  waking?: boolean
  onAsk?: (text: string) => void
  onPick?: PickHandlers
  picked?: number
  code?: ThreadWorkspaceCode
  previewCopy?: { teammateId: string; name: string; open: (path: string) => void }
  onOpenFile: OpenFile
  onOpenDesign?: (folder: string, board?: string) => void
}

export function ThreadWorkspacePanel({
  threadId,
  hidden = false,
  preview,
  devices,
  teammateName,
  computerName,
  mayControl,
  onClose,
  onStart,
  starting,
  waking,
  onAsk,
  onPick,
  picked,
  code,
  previewCopy,
  onOpenFile,
  onOpenDesign,
}: ThreadWorkspacePanelProps) {
  const workspace = useThreadWorkspace(threadId)
  const mac = useIsMac()
  const [deviceInfo, setDeviceInfo] = useState<DeviceTabInfo>()

  const tabs = workspace.tabs
  const activeTab = tabs.find((t) => t.id === workspace.activeId) ?? tabs[0]
  const hasWebTab = tabs.some((t) => t.id === 'web')
  const hasDeviceTab = tabs.some((t) => t.id === 'device')

  const devicesEnabled = !!devices?.enabled
  const codeTeammateId = code?.teammateId
  const canOpenCode = !!codeTeammateId
  const webIsLive = previewLive(preview)
  const webPhase = preview ? previewPhase(preview) : undefined
  const deviceEventLive = devicesEnabled && deviceLive(devices?.device)

  // Keep CodeWorkspace's Files/Changes sub-mode aligned with the active workspace tab.
  useEffect(() => {
    if (activeTab?.kind === 'diff') {
      setCodePanel(threadId, { side: 'changes' })
    } else if (activeTab?.kind === 'files') {
      setCodePanel(threadId, { side: 'files' })
    }
  }, [threadId, activeTab?.kind])

  // Clear stale reported device info when the Device tab is closed.
  useEffect(() => {
    if (!hasDeviceTab) setDeviceInfo(undefined)
  }, [hasDeviceTab])

  // Alt+Shift tab shortcuts (⌥⇧W / M / F / D on Mac) while the workspace panel is visible.
  // Requires Alt+Shift so bare letters still reach the composer's type-to-focus handler.
  useEffect(() => {
    if (hidden) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || !e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey)
        return
      if (isTypingTarget(e.target)) return
      if (document.querySelector('[role=dialog][data-state=open]')) return
      if (e.code === 'KeyW') {
        e.preventDefault()
        openWorkspaceTab(threadId, { id: 'web', kind: 'web' })
      } else if (e.code === 'KeyM' && devicesEnabled) {
        e.preventDefault()
        openWorkspaceTab(threadId, { id: 'device', kind: 'device' })
      } else if (e.code === 'KeyF' && canOpenCode) {
        e.preventDefault()
        setCodePanel(threadId, { side: 'files', tree: true })
        openWorkspaceTab(threadId, { id: 'files', kind: 'files' })
      } else if (e.code === 'KeyD' && canOpenCode) {
        e.preventDefault()
        setCodePanel(threadId, { side: 'changes', tree: true })
        openWorkspaceTab(threadId, { id: 'diff', kind: 'diff' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hidden, threadId, devicesEnabled, canOpenCode])

  const liveDeviceName =
    deviceInfo?.name ??
    (deviceEventLive && devices?.device ? deviceDisplayName(devices.device.name) : undefined)
  const liveDevicePlatform =
    deviceInfo?.platform ?? (deviceEventLive ? devices?.device?.platform : undefined)
  const liveDeviceVersion =
    deviceInfo?.version ?? (deviceEventLive ? devices?.device?.version : undefined)

  const deviceDotClass = (() => {
    if (deviceInfo) {
      if (deviceInfo.status === 'live') return 'bg-success'
      if (deviceInfo.status === 'error') return 'bg-destructive'
      return 'bg-warning animate-pulse'
    }
    if (deviceEventLive) {
      return devices?.device?.status === 'running' ? 'bg-success' : 'bg-warning animate-pulse'
    }
    return undefined
  })()

  const deviceStatusLabel = (() => {
    if (deviceInfo) {
      const s =
        deviceInfo.status === 'live'
          ? 'Live'
          : deviceInfo.status === 'reconnecting'
            ? 'Reconnecting…'
            : deviceInfo.status === 'starting'
              ? 'Starting…'
              : deviceInfo.status === 'error'
                ? 'Disconnected'
                : 'Connecting…'
      const res =
        deviceInfo.screen?.width && deviceInfo.screen?.height
          ? ` · ${deviceInfo.screen.width}×${deviceInfo.screen.height}`
          : ''
      const os = liveDevicePlatform
        ? ` · ${deviceOsLabel(liveDevicePlatform, liveDeviceVersion)}`
        : ''
      return `${deviceInfo.name}${os} · ${s}${res}`
    }
    if (liveDeviceName && liveDevicePlatform) {
      return `${liveDeviceName} · ${deviceOsLabel(liveDevicePlatform, liveDeviceVersion)}`
    }
    return 'Device simulator'
  })()

  const changedCount = code?.changedCount ?? 0
  const changedBadge =
    changedCount > 0 ? (code?.changedMore ? `${changedCount}+` : String(changedCount)) : undefined

  const openFromMenu = (tab: WorkspaceTab) => {
    if (tab.kind === 'files') setCodePanel(threadId, { side: 'files', tree: true })
    if (tab.kind === 'diff') setCodePanel(threadId, { side: 'changes', tree: true })
    openWorkspaceTab(threadId, tab)
  }

  return (
    <SidePanel
      aria-label="Workspace"
      name={PREVIEW_PANEL}
      hidden={hidden}
      onClose={onClose}
      rememberFull={`brigade:preview-full:${threadId}`}
    >
      {/* Unified single-row tab bar */}
      <div className="flex h-10 shrink-0 flex-nowrap items-center gap-1 border-b bg-card/50 px-2">
        <div
          role="tablist"
          aria-label="Workspace tabs"
          className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id
            const { icon, label, tooltip, dotClass, badge } = describeTab(tab, {
              webIsLive,
              webPhase,
              liveDeviceName,
              liveDevicePlatform,
              deviceDotClass,
              deviceStatusLabel,
              changedBadge,
            })
            return (
              <Hint key={tab.id} label={tooltip}>
                <div
                  role="tab"
                  aria-selected={active}
                  className={cn(
                    'group flex h-7 shrink-0 items-center gap-1 rounded-md border pr-1 pl-2 text-xs font-medium transition-colors',
                    active
                      ? 'border-border bg-background text-foreground shadow-2xs'
                      : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-1.5"
                    onClick={() => setActiveWorkspaceTab(threadId, tab.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1) closeWorkspaceTab(threadId, tab.id)
                    }}
                  >
                    {icon}
                    <span className="max-w-36 truncate">{label}</span>
                    {dotClass && (
                      <span
                        aria-hidden
                        className={cn('size-1.5 shrink-0 rounded-full', dotClass)}
                      />
                    )}
                    {badge && (
                      <span className="min-w-4 rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground tabular-nums">
                        {badge}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`Close ${label}`}
                    className={cn(
                      'grid size-4 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
                      !active && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                    )}
                    onClick={() => closeWorkspaceTab(threadId, tab.id)}
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </div>
              </Hint>
            )
          })}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="Open a tab"
                tooltip="Open a tab"
              >
                <Plus aria-hidden className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuItem onSelect={() => openFromMenu({ id: 'web', kind: 'web' })}>
                <Globe aria-hidden />
                <span className="flex-1 truncate">Web</span>
                {webIsLive && webPhase && (
                  <span aria-hidden className={cn('size-1.5 rounded-full', PHASE[webPhase].dot)} />
                )}
                <DropdownMenuShortcut>{mac ? '⌥⇧W' : 'Alt+Shift+W'}</DropdownMenuShortcut>
              </DropdownMenuItem>
              {devicesEnabled && (
                <DropdownMenuItem onSelect={() => openFromMenu({ id: 'device', kind: 'device' })}>
                  {liveDevicePlatform === 'ios' ? <AppleMark /> : <Smartphone aria-hidden />}
                  <span className="flex-1 truncate">{liveDeviceName ?? 'Device'}</span>
                  {deviceDotClass && (
                    <span aria-hidden className={cn('size-1.5 rounded-full', deviceDotClass)} />
                  )}
                  <DropdownMenuShortcut>{mac ? '⌥⇧M' : 'Alt+Shift+M'}</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              {canOpenCode && (
                <>
                  <DropdownMenuItem onSelect={() => openFromMenu({ id: 'files', kind: 'files' })}>
                    <FolderTree aria-hidden />
                    <span className="flex-1 truncate">Files</span>
                    <DropdownMenuShortcut>{mac ? '⌥⇧F' : 'Alt+Shift+F'}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openFromMenu({ id: 'diff', kind: 'diff' })}>
                    <FileDiff aria-hidden />
                    <span className="flex-1 truncate">Diff</span>
                    {changedBadge && (
                      <span className="rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground tabular-nums">
                        {changedBadge}
                      </span>
                    )}
                    <DropdownMenuShortcut>{mac ? '⌥⇧D' : 'Alt+Shift+D'}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <PanelExpandButton />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Hide workspace panel"
            tooltip="Hide panel"
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>

      {/* Keep-alive stateful tab bodies (Web iframe + Device WebRTC stream stay mounted while hidden). */}
      {hasWebTab && (
        <div className={cn('flex min-h-0 flex-1 flex-col', activeTab?.id !== 'web' && 'hidden')}>
          <PreviewPanel
            embedded
            hidden={hidden || activeTab?.id !== 'web'}
            keepAlive={!hidden}
            threadId={threadId}
            {...(preview ? { preview } : {})}
            teammateName={teammateName}
            computerName={computerName}
            mayControl={mayControl}
            onClose={() => closeWorkspaceTab(threadId, 'web')}
            {...(onStart ? { onStart } : {})}
            {...(starting !== undefined ? { starting } : {})}
            {...(waking !== undefined ? { waking } : {})}
            {...(onAsk ? { onAsk } : {})}
            {...(onPick ? { onPick } : {})}
            {...(picked !== undefined ? { picked } : {})}
            {...(code
              ? {
                  code: {
                    mayEdit: code.mayEdit,
                    teammateName: (id) => code.teammateName(id),
                  },
                }
              : {})}
          />
        </div>
      )}

      {hasDeviceTab && devicesEnabled && devices && (
        <div className={cn('flex min-h-0 flex-1 flex-col', activeTab?.id !== 'device' && 'hidden')}>
          <DeviceView
            threadId={threadId}
            device={devices.device}
            computerName={computerName}
            computerCloud={devices.cloud}
            computerOnline={devices.online}
            mayControl={mayControl}
            hidden={hidden || activeTab?.id !== 'device'}
            onStateChange={setDeviceInfo}
          />
        </div>
      )}

      {/* Lazy tab bodies: mounted only while active. */}
      {(activeTab?.kind === 'files' || activeTab?.kind === 'diff') && codeTeammateId && code && (
        <CodeWorkspace
          threadId={threadId}
          teammateId={codeTeammateId}
          teammateName={(id) => code.teammateName(id)}
          mayEdit={code.mayEdit}
          inPreview={false}
          hideClose
          shown={!hidden}
          className="min-h-0 flex-1"
        />
      )}

      {(activeTab?.kind === 'files' || activeTab?.kind === 'diff') && !codeTeammateId && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
          <FolderTree aria-hidden className="size-7" />
          <p>No repository checked out in this thread yet.</p>
        </div>
      )}

      {activeTab?.kind === 'file' && (
        <FilePanel
          key={activeTab.id}
          embedded
          threadId={threadId}
          path={activeTab.path}
          {...(activeTab.teammateId ? { teammateId: activeTab.teammateId } : {})}
          teammateName={(id) => code?.teammateName(id) ?? teammateName}
          mayEdit={code?.mayEdit ?? mayControl}
          {...(previewCopy ? { previewCopy } : {})}
          onOpen={onOpenFile}
          {...(onOpenDesign ? { onOpenDesign } : {})}
          onClose={() => closeWorkspaceTab(threadId, activeTab.id)}
        />
      )}
    </SidePanel>
  )
}

function describeTab(
  tab: WorkspaceTab,
  ctx: {
    webIsLive: boolean
    webPhase?: ReturnType<typeof previewPhase>
    liveDeviceName?: string
    liveDevicePlatform?: 'ios' | 'android'
    deviceDotClass?: string
    deviceStatusLabel: string
    changedBadge?: string
  },
) {
  switch (tab.kind) {
    case 'web':
      return {
        icon: <Globe aria-hidden className="size-3.5 shrink-0" />,
        label: 'Web',
        tooltip:
          ctx.webIsLive && ctx.webPhase
            ? `Web preview · ${PHASE[ctx.webPhase].label}`
            : 'Web preview',
        dotClass: ctx.webIsLive && ctx.webPhase ? PHASE[ctx.webPhase].dot : undefined,
        badge: undefined,
      }
    case 'device':
      return {
        icon:
          ctx.liveDevicePlatform === 'ios' ? (
            <AppleMark />
          ) : (
            <Smartphone aria-hidden className="size-3.5 shrink-0" />
          ),
        label: ctx.liveDeviceName ?? 'Device',
        tooltip: ctx.deviceStatusLabel,
        dotClass: ctx.deviceDotClass,
        badge: undefined,
      }
    case 'files':
      return {
        icon: <FolderTree aria-hidden className="size-3.5 shrink-0" />,
        label: 'Files',
        tooltip: 'Repository files',
        dotClass: undefined,
        badge: undefined,
      }
    case 'diff':
      return {
        icon: <FileDiff aria-hidden className="size-3.5 shrink-0" />,
        label: 'Diff',
        tooltip: ctx.changedBadge ? `Changed files (${ctx.changedBadge})` : 'Changed files',
        dotClass: undefined,
        badge: ctx.changedBadge,
      }
    case 'file': {
      const clean = tab.path.replace(/:\d+(:\d+)?$/, '')
      const base = clean.split('/').pop() || clean
      return {
        icon: <FileText aria-hidden className="size-3.5 shrink-0" />,
        label: base,
        tooltip: clean,
        dotClass: undefined,
        badge: undefined,
      }
    }
  }
}
