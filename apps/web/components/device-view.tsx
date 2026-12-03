'use client'
// 2D mobile device simulator view inside the thread's workspace side panel (docs/devices.md).
// Streams video over WebRTC directly from the member's local computer (or via Cloudflare TURN)
// and forwards normalized touch, keyboard and hardware-button input over WorkspaceHub.
import type {
  DeviceIceServer,
  DeviceInfo,
  DeviceListResponse,
  DevicePlatform,
  DeviceScreenState,
  DeviceSummary,
  SequencedEvent,
} from '@brigade/contracts'
import {
  ArrowLeft,
  ArrowLeftRight,
  Camera,
  CircleAlert,
  Home,
  Keyboard,
  LoaderCircle,
  Power,
  RefreshCw,
  RotateCw,
  Smartphone,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTouchScreen } from '@/components/desktop-touch'
import { DeviceFrame } from '@/components/device-frame'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { deviceDisplayName, deviceOsLabel } from '@/lib/device-label'
import {
  createDeviceInputChannel,
  createDeviceWebRtcClient,
  downloadDeviceScreenshot,
  normalizeTouchPoint,
  type DeviceInputChannel,
  type DeviceStreamStatus,
} from '@/lib/device-stream'
import { cn } from '@/lib/utils'

export type ThreadDevice = DeviceInfo & { teammateId?: string }

export type DeviceTabInfo = {
  deviceId: string
  name: string
  platform: DevicePlatform
  version?: string | null
  status: 'starting' | 'connecting' | 'live' | 'reconnecting' | 'error'
  screen?: DeviceScreenState
}

/** Latest device state reported by the thread's `device.changed` events. */
export function useThreadDevice(events: SequencedEvent[]): ThreadDevice | undefined {
  return useMemo(() => {
    const event = events.findLast((e) => e.event.type === 'device.changed')?.event
    if (event?.type !== 'device.changed') return undefined
    const { at: _at, type: _type, ...device } = event
    return device
  }, [events])
}

export const deviceLive = (device: ThreadDevice | undefined) =>
  device?.status === 'starting' || device?.status === 'running'

const SPECIAL_KEYS = new Set([
  'Backspace',
  'Enter',
  'Escape',
  'Tab',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
])

const TOUCH_FILLER = '_'.repeat(64)
const FRAME_PREF_KEY = 'brigade:device-frame'

/** An input channel closed while the video plays is opened again, this many times, waiting longer each time. */
const INPUT_RETRIES = 3
const INPUT_RETRY_MS = 2_000
/** A device the computer forgot is opened again at most this often by its view. */
const REOPEN_EVERY_MS = 30_000

function readFramedPreference(): boolean {
  try {
    return localStorage.getItem(FRAME_PREF_KEY) !== '0'
  } catch {
    return true
  }
}

export function DeviceView({
  threadId,
  device,
  computerName,
  computerCloud,
  computerOnline = true,
  mayControl,
  hidden = false,
  onStateChange,
}: {
  threadId: string
  device?: ThreadDevice
  computerName: string
  computerCloud: boolean
  computerOnline?: boolean
  mayControl: boolean
  hidden?: boolean
  /** Reports active device identity and connection status for the workspace tab bar. */
  onStateChange?: (info: DeviceTabInfo | undefined) => void
}) {
  const [catalog, setCatalog] = useState<DeviceListResponse>()
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState<string>()
  const [openingId, setOpeningId] = useState<string>()
  const [closing, setClosing] = useState(false)
  const [takingShot, setTakingShot] = useState(false)
  const [actionError, setActionError] = useState<string>()
  // Why the input channel of the current stream closed; one replaced by a new stream says nothing.
  const [inputError, setInputError] = useState<string>()
  const [localDevice, setLocalDevice] = useState<DeviceInfo>()
  const [iceServers, setIceServers] = useState<DeviceIceServer[]>()
  const [streamStatus, setStreamStatus] = useState<DeviceStreamStatus>('connecting')
  const [streamDetail, setStreamDetail] = useState<string>()
  const [screen, setScreen] = useState<DeviceScreenState>()
  const [videoSize, setVideoSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  })
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 360,
    height: 640,
  })
  const [framed, setFramed] = useState(readFramedPreference)
  const [keyboardOpen, setKeyboardOpen] = useState(false)

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const keyboardRef = useRef<HTMLTextAreaElement>(null)
  const keyboardHeldRef = useRef(TOUCH_FILLER)
  const composingRef = useRef(false)
  const inputRef = useRef<DeviceInputChannel | undefined>(undefined)
  const rtcRef = useRef<ReturnType<typeof createDeviceWebRtcClient> | undefined>(undefined)
  const activePointerRef = useRef<number | null>(null)
  /** When this view last opened its device again for a computer that no longer had it open. */
  const reopenedAtRef = useRef(0)
  const isTouchScreen = useTouchScreen()

  // Prefer live event state; fall back to local open result until the event arrives.
  const activeDevice: DeviceInfo | undefined = useMemo(() => {
    if (device && (device.status === 'starting' || device.status === 'running')) return device
    if (device && (device.status === 'stopped' || device.status === 'failed')) {
      if (localDevice && localDevice.deviceId === device.deviceId) return undefined
    }
    return localDevice
  }, [device, localDevice])

  // Clear local optimistic device when thread event reports it stopped or failed.
  useEffect(() => {
    if (
      device &&
      (device.status === 'stopped' || device.status === 'failed') &&
      localDevice &&
      localDevice.deviceId === device.deviceId
    ) {
      setLocalDevice(undefined)
    }
  }, [device, localDevice])

  // Report active device details up to the workspace tab bar.
  useEffect(() => {
    if (!onStateChange) return
    if (!activeDevice) {
      onStateChange(undefined)
      return
    }
    const status: DeviceTabInfo['status'] =
      activeDevice.status !== 'running'
        ? 'starting'
        : streamStatus === 'live'
          ? 'live'
          : streamStatus === 'reconnecting'
            ? 'reconnecting'
            : streamStatus === 'error'
              ? 'error'
              : 'connecting'
    onStateChange({
      deviceId: activeDevice.deviceId,
      name: deviceDisplayName(activeDevice.name),
      platform: activeDevice.platform,
      version: activeDevice.version,
      status,
      ...(screen ? { screen } : {}),
    })
  }, [activeDevice, streamStatus, screen, onStateChange])

  // Measure the stage box so DeviceFrame fits the phone cleanly without letterboxing or rail overlap.
  const hasActiveDevice = !!activeDevice
  useEffect(() => {
    const el = stageRef.current
    if (!el || !hasActiveDevice) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasActiveDevice, hidden])

  const toggleFramed = () => {
    setFramed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(FRAME_PREF_KEY, next ? '1' : '0')
      } catch {
        // Storage unavailable: keep in memory for this session.
      }
      return next
    })
  }

  const loadList = useCallback(async () => {
    if (computerCloud || !computerOnline) return
    setLoadingList(true)
    setListError(undefined)
    try {
      const res = await api<DeviceListResponse>(`/threads/${threadId}/device/list`)
      setCatalog(res)
      if (!activeDevice && res.open.length > 0) {
        setLocalDevice(res.open.at(-1))
      }
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingList(false)
    }
  }, [threadId, computerCloud, computerOnline, activeDevice])

  useEffect(() => {
    if (!hidden && !activeDevice) {
      void loadList()
    }
  }, [hidden, activeDevice, loadList])

  const openDevice = async (item: DeviceSummary) => {
    setOpeningId(item.id)
    setActionError(undefined)
    try {
      const res = await api<{ device: DeviceInfo; iceServers: DeviceIceServer[] }>(
        `/threads/${threadId}/device/open`,
        {
          method: 'POST',
          body: { deviceId: item.id, platform: item.platform, boot: !item.booted },
        },
      )
      setIceServers(res.iceServers)
      setLocalDevice(res.device)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setOpeningId(undefined)
    }
  }

  const closeDevice = async (shutdown: boolean) => {
    if (!activeDevice) return
    setClosing(true)
    setActionError(undefined)
    try {
      await api(`/threads/${threadId}/device/close`, {
        method: 'POST',
        body: { deviceId: activeDevice.deviceId, shutdown },
      })
      setLocalDevice(undefined)
      setScreen(undefined)
      setVideoSize({ width: 0, height: 0 })
      void loadList()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setClosing(false)
    }
  }

  const takeScreenshot = async () => {
    if (!activeDevice) return
    setTakingShot(true)
    setActionError(undefined)
    try {
      await downloadDeviceScreenshot(threadId, activeDevice.deviceId, activeDevice.name)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setTakingShot(false)
    }
  }

  // Establish WebRTC video + WorkspaceHub input channel whenever a device is running. Kept while its
  // thread or tab is hidden (components/kept-previews.tsx keeps the panel mounted), so coming back
  // finds it live rather than connecting again.
  const activeId = activeDevice?.status === 'running' ? activeDevice.deviceId : undefined
  const activePlatform: DevicePlatform | undefined =
    activeDevice?.status === 'running' ? activeDevice.platform : undefined

  useEffect(() => {
    if (!activeId || !activePlatform || !videoRef.current) return
    setStreamStatus('connecting')
    setStreamDetail(undefined)
    setInputError(undefined)
    setVideoSize({ width: 0, height: 0 })
    let disposed = false
    // Opened once an offer is answered: the offer starts the computer's device hub with its TURN
    // credentials. Opened first, the input channel started a hub without them, which the offer
    // then restarted (seconds lost, and that channel closed with "Server stopping"). Opened again
    // on each answer, since a runner restart that the video comes back from drops the computer's
    // side of it, and again shortly after it closes on its own while the video plays.
    let input: DeviceInputChannel | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let retries = 0
    const openInput = () => {
      clearTimeout(retry)
      if (disposed) return
      // Forgotten first, so its close is not taken for one to recover from.
      const previous = input
      input = undefined
      previous?.close()
      const channel = createDeviceInputChannel({
        threadId,
        deviceId: activeId,
        platform: activePlatform,
        onScreen: (next) => {
          if (channel !== input) return
          retries = 0
          setInputError(undefined)
          setScreen(next)
        },
        onClosed: (reason) => {
          if (disposed || channel !== input) return
          if (reason) setInputError(reason)
          input = undefined
          inputRef.current = undefined
          // Closed by the computer, its socket may still be open: closed here too, so no socket
          // nor keepalive is left behind by a retry.
          channel.close()
          if (retries < INPUT_RETRIES) {
            retries += 1
            retry = setTimeout(openInput, INPUT_RETRY_MS * retries)
          }
        },
        onPeerExpired: (peerSessionId, reason) => {
          rtcRef.current?.handlePeerExpired(peerSessionId, reason)
        },
      })
      input = channel
      inputRef.current = channel
    }

    const rtc = createDeviceWebRtcClient({
      threadId,
      deviceId: activeId,
      platform: activePlatform,
      video: videoRef.current,
      ...(iceServers ? { initialIceServers: iceServers } : {}),
      sendHeartbeat: (peerSessionId) => input?.sendHeartbeat(peerSessionId) ?? false,
      onAnswered: () => {
        retries = 0
        openInput()
      },
      onStatus: (status, detail) => {
        setStreamStatus(status)
        setStreamDetail(detail)
        // The computer forgot the device (a runner that restarted before it kept them, or lost
        // its state) while it still runs: open it again rather than retry a stream it refuses.
        // Opening reports it starting, then running, which connects a new stream.
        if (
          detail &&
          /not open in this thread/i.test(detail) &&
          mayControl &&
          Date.now() - reopenedAtRef.current > REOPEN_EVERY_MS
        ) {
          reopenedAtRef.current = Date.now()
          void api(`/threads/${threadId}/device/open`, {
            method: 'POST',
            body: { deviceId: activeId, platform: activePlatform, boot: false },
          }).catch((error: unknown) =>
            setActionError(error instanceof Error ? error.message : String(error)),
          )
        }
      },
      onVideoSize: (width, height) => setVideoSize({ width, height }),
    })
    rtcRef.current = rtc

    return () => {
      disposed = true
      clearTimeout(retry)
      rtc.close()
      rtcRef.current = undefined
      input?.close()
      inputRef.current = undefined
    }
    // iceServers is intentionally read when connection starts, not used to tear down an active stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, activeId, activePlatform])

  const sendPointer = (phase: 'begin' | 'move' | 'end', clientX: number, clientY: number) => {
    const video = videoRef.current
    if (!video || !inputRef.current || !mayControl) return
    const rect = video.getBoundingClientRect()
    const { x, y } = normalizeTouchPoint(
      clientX,
      clientY,
      rect,
      video.videoWidth || videoSize.width,
      video.videoHeight || videoSize.height,
    )
    inputRef.current.send({ type: 'touch', phase, x, y })
  }

  const handleRotate = () => {
    if (!inputRef.current || !mayControl) return
    inputRef.current.send({ type: 'rotate' })
  }

  const resetTouchField = (field: HTMLTextAreaElement) => {
    field.value = TOUCH_FILLER
    keyboardHeldRef.current = TOUCH_FILLER
    field.setSelectionRange(TOUCH_FILLER.length, TOUCH_FILLER.length)
  }

  const flushTouchField = (field: HTMLTextAreaElement) => {
    if (!inputRef.current || !mayControl) return
    const before = [...keyboardHeldRef.current]
    const now = [...field.value]
    let same = 0
    while (same < before.length && same < now.length && before[same] === now[same]) same++
    for (let i = same; i < before.length; i++) {
      inputRef.current.send({ type: 'key', phase: 'down', code: 'Backspace', key: 'Backspace' })
      inputRef.current.send({ type: 'key', phase: 'up', code: 'Backspace', key: 'Backspace' })
    }
    const added = now.slice(same).join('')
    if (added) {
      inputRef.current.send({ type: 'text', text: added })
    }
    keyboardHeldRef.current = field.value
    if (now.length < 16 || now.length > 512) resetTouchField(field)
  }

  const toggleTouchKeyboard = () => {
    const field = keyboardRef.current
    if (!field) return
    if (keyboardOpen) {
      field.blur()
      setKeyboardOpen(false)
    } else {
      resetTouchField(field)
      field.focus()
      setKeyboardOpen(true)
    }
  }

  // Cloud computer in Phase 1.
  if (computerCloud) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Smartphone aria-hidden className="size-8 text-muted-foreground" />
        <div className="max-w-sm space-y-1.5">
          <p className="text-sm font-medium text-foreground">
            Simulators run on your local computer
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            In Phase 1, iOS Simulators and Android Emulators run on your own Mac or PC and stream
            live to any browser over WebRTC. Cloud simulators arrive in Phase 2. Start a thread on
            your Mac to open its iOS Simulator.
          </p>
        </div>
      </div>
    )
  }

  // Offline local computer.
  if (!computerOnline && !activeDevice) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Smartphone aria-hidden className="size-8 text-muted-foreground" />
        <div className="max-w-sm space-y-1.5">
          <p className="text-sm font-medium text-foreground">{computerName} is offline</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Start Brigade on {computerName} to list and stream its simulators.
          </p>
        </div>
      </div>
    )
  }

  // Active device view (starting or running).
  if (activeDevice) {
    const isRunning = activeDevice.status === 'running'
    const hasFrame = videoSize.width > 0 && videoSize.height > 0
    const isAndroid = activeDevice.platform === 'android'
    const displayName = deviceDisplayName(activeDevice.name)
    const landscape = hasFrame && videoSize.width > videoSize.height * 1.05
    const horizontalRail = landscape || stageSize.width < 320
    const showPlaceholder =
      !isRunning ||
      streamStatus === 'connecting' ||
      streamStatus === 'closed' ||
      (!hasFrame && (streamStatus === 'reconnecting' || streamStatus === 'error'))
    const placeholderText = !isRunning
      ? `Starting ${displayName}…`
      : streamStatus === 'error'
        ? ''
        : streamStatus === 'reconnecting'
          ? 'Reconnecting…'
          : (streamDetail ?? `Connecting to ${displayName}…`)

    // Reserve breathing room around the hardware bezel and keep clear of the floating rail.
    const availableWidth = Math.max(120, stageSize.width - (horizontalRail ? 28 : 92))
    const availableHeight = Math.max(140, stageSize.height - (horizontalRail ? 76 : 32))

    return (
      <div className="relative flex min-h-0 flex-1 flex-col bg-muted/20">
        {(actionError ?? inputError) && (
          <div className="flex items-center gap-2 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text">
            <CircleAlert aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{actionError ?? inputError}</span>
            <button
              type="button"
              className="shrink-0 underline"
              onClick={() => {
                setActionError(undefined)
                setInputError(undefined)
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* 2D device viewport: full panel height, with floating action rail on the side */}
        <div
          ref={stageRef}
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden',
            horizontalRail ? 'px-3 pt-3 pb-14' : 'py-4 pr-14 pl-4 sm:px-14',
          )}
        >
          {/* Off-screen input for mobile/tablet touch keyboards */}
          <textarea
            ref={keyboardRef}
            aria-label="Type on the device"
            defaultValue={TOUCH_FILLER}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            data-keyboard
            className="pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden border-0 p-0 text-base opacity-0"
            onBlur={() => setKeyboardOpen(false)}
            onCompositionStart={() => (composingRef.current = true)}
            onCompositionEnd={(e) => {
              composingRef.current = false
              flushTouchField(e.currentTarget)
            }}
            onInput={(e) => {
              if (!composingRef.current) flushTouchField(e.currentTarget)
            }}
          />

          <DeviceFrame
            name={activeDevice.name}
            platform={activeDevice.platform}
            stageWidth={availableWidth}
            stageHeight={availableHeight}
            videoWidth={videoSize.width}
            videoHeight={videoSize.height}
            framed={framed}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              tabIndex={0}
              data-keyboard
              aria-label={`${displayName} live screen`}
              className={cn(
                'size-full touch-none select-none object-contain outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                'transition-opacity duration-200 motion-reduce:transition-none',
                streamStatus === 'live'
                  ? 'opacity-100'
                  : isRunning && streamStatus === 'reconnecting' && hasFrame
                    ? 'opacity-40'
                    : 'pointer-events-none opacity-0',
              )}
              onPointerDown={(e) => {
                if (!isRunning || !mayControl) return
                e.preventDefault()
                e.currentTarget.focus({ preventScroll: true })
                e.currentTarget.setPointerCapture(e.pointerId)
                activePointerRef.current = e.pointerId
                sendPointer('begin', e.clientX, e.clientY)
              }}
              onPointerMove={(e) => {
                if (activePointerRef.current !== e.pointerId) return
                e.preventDefault()
                sendPointer('move', e.clientX, e.clientY)
              }}
              onPointerUp={(e) => {
                if (activePointerRef.current !== e.pointerId) return
                e.preventDefault()
                activePointerRef.current = null
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                } catch {
                  // Pointer already released.
                }
                sendPointer('end', e.clientX, e.clientY)
              }}
              onPointerCancel={(e) => {
                if (activePointerRef.current !== e.pointerId) return
                activePointerRef.current = null
                sendPointer('end', e.clientX, e.clientY)
              }}
              onKeyDown={(e) => {
                if (!isRunning || !mayControl || !inputRef.current) return
                if (e.metaKey || e.ctrlKey || e.altKey) return
                if (SPECIAL_KEYS.has(e.key)) {
                  e.preventDefault()
                  inputRef.current.send({
                    type: 'key',
                    phase: 'down',
                    code: e.code || e.key,
                    key: e.key,
                  })
                } else if (e.key.length === 1) {
                  e.preventDefault()
                  inputRef.current.send({ type: 'text', text: e.key })
                }
              }}
              onKeyUp={(e) => {
                if (!isRunning || !mayControl || !inputRef.current) return
                if (SPECIAL_KEYS.has(e.key)) {
                  e.preventDefault()
                  inputRef.current.send({
                    type: 'key',
                    phase: 'up',
                    code: e.code || e.key,
                    key: e.key,
                  })
                }
              }}
              onPaste={(e) => {
                if (!isRunning || !mayControl || !inputRef.current) return
                const pasted = e.clipboardData.getData('text')
                if (!pasted) return
                e.preventDefault()
                inputRef.current.send({ type: 'text', text: pasted })
              }}
            />

            {/* Connecting / starting sheen inside the exact same bezel so the live video fades in seamlessly. */}
            {showPlaceholder && (
              <div className="pointer-events-none absolute inset-0">
                <div className="device-sheen absolute inset-0" />
                {placeholderText && (
                  <p
                    role="status"
                    className="absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-xs text-white/60"
                  >
                    {placeholderText}
                  </p>
                )}
                <span className="absolute bottom-2 left-1/2 h-1 w-1/3 -translate-x-1/2 rounded-full bg-white/25" />
              </div>
            )}

            {isRunning && streamStatus === 'reconnecting' && hasFrame && (
              <p
                role="status"
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-background/80 px-3 py-1.5 text-xs text-muted-foreground backdrop-blur-sm"
              >
                {streamDetail ?? 'Reconnecting…'}
              </p>
            )}

            {isRunning && streamStatus === 'error' && (
              <div className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-background/70 p-4 text-center backdrop-blur-[2px]">
                <CircleAlert aria-hidden className="size-6 text-destructive-text" />
                <p className="max-w-[200px] text-xs text-foreground">
                  {streamDetail ?? 'Could not connect to the simulator video stream.'}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => rtcRef.current?.reconnect()}
                >
                  <RefreshCw aria-hidden className="mr-1.5 size-3.5" />
                  Reconnect
                </Button>
              </div>
            )}
          </DeviceFrame>

          {/* Floating action rail: vertical on the right in portrait, horizontal pill at the bottom when narrow or landscape. */}
          <div
            role="toolbar"
            aria-label="Device controls"
            className={cn(
              'absolute z-10 flex items-center gap-0.5 rounded-xl border bg-card/90 p-1 shadow-sm backdrop-blur-md',
              horizontalRail
                ? 'bottom-2.5 left-1/2 -translate-x-1/2 flex-row'
                : 'top-1/2 right-2.5 -translate-y-1/2 flex-col',
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!isRunning || !mayControl}
              aria-label="Home button"
              tooltip="Home"
              onClick={() => inputRef.current?.send({ type: 'button', button: 'home' })}
            >
              <Home aria-hidden className="size-3.5" />
            </Button>
            {isAndroid && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={!isRunning || !mayControl}
                aria-label="Back button"
                tooltip="Back"
                onClick={() => inputRef.current?.send({ type: 'button', button: 'back' })}
              >
                <ArrowLeft aria-hidden className="size-3.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!isRunning || !mayControl}
              aria-label="Rotate device"
              tooltip="Rotate"
              onClick={handleRotate}
            >
              <RotateCw aria-hidden className="size-3.5" />
            </Button>
            {isTouchScreen && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={!isRunning || !mayControl}
                aria-pressed={keyboardOpen}
                className="aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                onPointerDown={(e) => e.preventDefault()}
                onClick={toggleTouchKeyboard}
                aria-label={keyboardOpen ? 'Hide keyboard' : 'Keyboard'}
                tooltip={keyboardOpen ? 'Hide keyboard' : 'Keyboard'}
              >
                <Keyboard aria-hidden className="size-3.5" />
              </Button>
            )}

            <span
              aria-hidden
              className={cn('bg-border', horizontalRail ? 'mx-0.5 h-4 w-px' : 'my-0.5 h-px w-4')}
            />

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!isRunning || takingShot}
              aria-label="Download screenshot"
              tooltip="Download screenshot"
              onClick={() => void takeScreenshot()}
            >
              {takingShot ? (
                <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
              ) : (
                <Camera aria-hidden className="size-3.5" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-pressed={framed}
              className="aria-pressed:bg-accent aria-pressed:text-accent-foreground"
              aria-label={framed ? 'Hide device frame' : 'Show device frame'}
              tooltip={framed ? 'Hide device frame' : 'Show device frame'}
              onClick={toggleFramed}
            >
              <Smartphone aria-hidden className="size-3.5" />
            </Button>

            {mayControl && (
              <>
                <span
                  aria-hidden
                  className={cn(
                    'bg-border',
                    horizontalRail ? 'mx-0.5 h-4 w-px' : 'my-0.5 h-px w-4',
                  )}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={closing}
                  aria-label="Switch device"
                  tooltip="Switch device (keep simulator running)"
                  onClick={() => void closeDevice(false)}
                >
                  <ArrowLeftRight aria-hidden className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={closing}
                  className="hover:text-destructive-text"
                  aria-label="Shut down simulator"
                  tooltip="Shut down simulator"
                  onClick={() => void closeDevice(true)}
                >
                  <Power aria-hidden className="size-3.5" />
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Device picker view.
  const iosDevices = (catalog?.devices ?? []).filter((d) => d.platform === 'ios')
  const androidDevices = (catalog?.devices ?? []).filter((d) => d.platform === 'android')
  const iosAvailability = catalog?.platforms.find((p) => p.platform === 'ios')
  const androidAvailability = catalog?.platforms.find((p) => p.platform === 'android')

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium text-foreground">
            Devices on {computerName}
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            Stream an iOS Simulator or Android Emulator live over WebRTC
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={loadingList}
          aria-label="Refresh devices"
          tooltip="Refresh devices"
          onClick={() => void loadList()}
        >
          <RefreshCw aria-hidden className={cn('size-4', loadingList && 'animate-spin')} />
        </Button>
      </div>

      {device?.status === 'failed' && device.reason && (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive-text">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{device.reason}</span>
        </div>
      )}

      {(listError || actionError) && (
        <div className="mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive-text">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{listError ?? actionError}</span>
        </div>
      )}

      {loadingList && !catalog ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
          <LoaderCircle aria-hidden className="size-5 animate-spin" />
          <span>Checking simulators on {computerName}…</span>
        </div>
      ) : (
        <div className="space-y-4">
          <DeviceSection
            title="iOS Simulators"
            devices={iosDevices}
            availability={iosAvailability}
            openingId={openingId}
            mayControl={mayControl}
            onOpen={openDevice}
          />
          <DeviceSection
            title="Android Emulators"
            devices={androidDevices}
            availability={androidAvailability}
            openingId={openingId}
            mayControl={mayControl}
            onOpen={openDevice}
          />
        </div>
      )}
    </div>
  )
}

function DeviceSection({
  title,
  devices,
  availability,
  openingId,
  mayControl,
  onOpen,
}: {
  title: string
  devices: DeviceSummary[]
  availability?: { available: boolean; reason?: string }
  openingId?: string
  mayControl: boolean
  onOpen: (device: DeviceSummary) => void
}) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
        {devices.length > 0 && (
          <span className="text-[0.6875rem] text-muted-foreground">{devices.length}</span>
        )}
      </div>
      {devices.length === 0 ? (
        <p className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          {availability?.reason ?? `No ${title.toLowerCase()} found on this computer.`}
        </p>
      ) : (
        <div className="space-y-1">
          {devices.map((item) => {
            const busy = openingId === item.id
            return (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2"
              >
                <span
                  aria-hidden
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    item.booted ? 'bg-success' : 'bg-muted-foreground/40',
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">
                    {deviceDisplayName(item.name)}
                  </p>
                  <p className="truncate text-[0.6875rem] text-muted-foreground">
                    {deviceOsLabel(item.platform, item.version)}
                    {item.booted ? ' · Booted' : ' · Shut down'}
                    {item.physical ? ' · USB' : ''}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={item.booted ? 'default' : 'outline'}
                  disabled={!mayControl || openingId !== undefined}
                  onClick={() => onOpen(item)}
                >
                  {busy ? (
                    <>
                      <LoaderCircle aria-hidden className="mr-1.5 size-3.5 animate-spin" />
                      Opening…
                    </>
                  ) : item.booted ? (
                    'Open'
                  ) : (
                    'Boot & open'
                  )}
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
