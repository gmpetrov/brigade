// Bridges light input events between WorkspaceHub (browser) and the runner's local
// expo-device-hub WebSocket (serve-sim for iOS, serve-emu for Android). Video never traverses
// this bridge; video goes directly over WebRTC.
import WebSocket from 'ws'
import type {
  DeviceInputEvent,
  DeviceOrientation,
  DevicePlatform,
  DeviceScreenState,
} from '@brigade/contracts'

const IOS_MSG_TOUCH = 0x03
const IOS_MSG_BUTTON = 0x04
const IOS_MSG_KEY = 0x06
const IOS_MSG_ORIENTATION = 0x07
const IOS_TAG_SCREEN_CONFIG = 0x82
const IOS_TAG_INPUT_ADMITTED = 0x83

const IOS_ORIENTATIONS: readonly DeviceOrientation[] = [
  'portrait',
  'landscape_left',
  'portrait_upside_down',
  'landscape_right',
]

// serve-emu limits each text packet to 300 UTF-8 bytes.
const ANDROID_MAX_TEXT_BYTES = 300
const ANDROID_MAX_TEXT_CHUNKS = 64

const HID_USAGE_BY_CODE: Readonly<Record<string, number>> = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  Delete: 0x4c,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  ControlLeft: 0xe0,
  ShiftLeft: 0xe1,
  AltLeft: 0xe2,
  MetaLeft: 0xe3,
  ControlRight: 0xe4,
  ShiftRight: 0xe5,
  AltRight: 0xe6,
  MetaRight: 0xe7,
}

const ANDROID_KEYCODE_BY_KEY: Readonly<Record<string, number>> = {
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Tab: 61,
  Enter: 66,
  Backspace: 67,
  Delete: 112,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
}

export function hidUsageForCode(code: string): number | null {
  if (/^Key[A-Z]$/.test(code)) return 0x04 + (code.charCodeAt(3) - 65)
  if (/^Digit[1-9]$/.test(code)) return 0x1e + (code.charCodeAt(5) - 49)
  if (code === 'Digit0') return 0x27
  return HID_USAGE_BY_CODE[code] ?? null
}

/** serve-sim streams raw portrait framebuffers; remap normalized display coordinates when rotated. */
export function remapIosTouch(
  x: number,
  y: number,
  screen: Pick<DeviceScreenState, 'width' | 'height' | 'orientation'> | undefined,
): { x: number; y: number } {
  if (!screen || screen.width > screen.height) return { x, y }
  switch (screen.orientation) {
    case 'landscape_left':
      return { x: y, y: 1 - x }
    case 'landscape_right':
      return { x: 1 - y, y: x }
    case 'portrait_upside_down':
      return { x: 1 - x, y: 1 - y }
    default:
      return { x, y }
  }
}

/** Split UTF-8 text into packets within serve-emu's 300-byte limit without splitting code points. */
export function chunkAndroidText(text: string): string[] {
  const chunks: string[] = []
  let chunk = ''
  let bytes = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    const size = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    if (bytes + size > ANDROID_MAX_TEXT_BYTES) {
      if (chunk) chunks.push(chunk)
      if (chunks.length >= ANDROID_MAX_TEXT_CHUNKS) return chunks
      chunk = ''
      bytes = 0
    }
    chunk += ch
    bytes += size
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

function taggedJson(tag: number, payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), 'utf8')
  const out = Buffer.allocUnsafe(1 + json.length)
  out[0] = tag
  json.copy(out, 1)
  return out
}

type BridgeEntry = {
  readonly streamId: string
  readonly sessionId: string
  readonly deviceId: string
  readonly platform: DevicePlatform
  readonly ws: WebSocket
  screen?: DeviceScreenState
  admitted: boolean
  closed: boolean
}

export class DeviceInputBridge {
  private readonly bridges = new Map<string, BridgeEntry>()

  constructor(
    private readonly onScreen: (streamId: string, screen: DeviceScreenState) => void,
    private readonly onClosed: (streamId: string, reason?: string) => void,
  ) {}

  get count(): number {
    return this.bridges.size
  }

  open(input: {
    streamId: string
    sessionId: string
    deviceId: string
    platform: DevicePlatform
    hubOrigin: string
    hubToken: string
  }): void {
    this.close(input.streamId)
    const device = encodeURIComponent(input.deviceId)
    const wsOrigin = input.hubOrigin.replace(/^http/, 'ws')
    const url =
      input.platform === 'ios'
        ? `${wsOrigin}/vendor/serve-sim/helper/ws?device=${device}`
        : `${wsOrigin}/vendor/serve-emu/ws?device=${device}&video=0`
    const subprotocol =
      input.platform === 'ios'
        ? `serve-sim.token.${input.hubToken}`
        : `serve-emu.token.${input.hubToken}`
    const ws = new WebSocket(url, [subprotocol], {
      headers: { authorization: `Bearer ${input.hubToken}` },
      handshakeTimeout: 10_000,
    })
    const entry: BridgeEntry = {
      streamId: input.streamId,
      sessionId: input.sessionId,
      deviceId: input.deviceId,
      platform: input.platform,
      ws,
      admitted: input.platform === 'android',
      closed: false,
    }
    this.bridges.set(input.streamId, entry)

    ws.on('open', () => {
      if (entry.closed) return
      if (entry.platform === 'android') {
        entry.screen = {
          width: 1080,
          height: 2400,
          orientation: 'portrait',
          inputConnected: true,
        }
        this.onScreen(entry.streamId, entry.screen)
      }
    })

    ws.on('message', (raw) => {
      if (entry.closed || entry.platform !== 'ios') return
      const bytes = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw as ArrayBuffer)
      if (bytes.length < 1) return
      if (bytes[0] === IOS_TAG_INPUT_ADMITTED) {
        entry.admitted = true
        if (entry.screen) {
          entry.screen = { ...entry.screen, inputConnected: !entry.screen.inputUnavailable }
          this.onScreen(entry.streamId, entry.screen)
        }
        return
      }
      if (bytes[0] === IOS_TAG_SCREEN_CONFIG) {
        try {
          const parsed = JSON.parse(bytes.subarray(1).toString('utf8')) as {
            width?: unknown
            height?: unknown
            orientation?: unknown
            inputUnavailable?: unknown
          }
          if (
            typeof parsed.width === 'number' &&
            parsed.width > 0 &&
            typeof parsed.height === 'number' &&
            parsed.height > 0
          ) {
            const orientation = IOS_ORIENTATIONS.includes(parsed.orientation as DeviceOrientation)
              ? (parsed.orientation as DeviceOrientation)
              : 'portrait'
            const inputUnavailable = parsed.inputUnavailable === true
            entry.screen = {
              width: parsed.width,
              height: parsed.height,
              orientation,
              inputConnected: entry.admitted && !inputUnavailable,
              ...(inputUnavailable ? { inputUnavailable: true } : {}),
            }
            this.onScreen(entry.streamId, entry.screen)
          }
        } catch {
          // Ignore malformed screen config frame.
        }
      }
    })

    ws.on('close', (code, reasonBuf) => {
      if (entry.closed) return
      entry.closed = true
      if (this.bridges.get(entry.streamId) === entry) this.bridges.delete(entry.streamId)
      const reason = reasonBuf.toString('utf8').trim() || `closed (${code})`
      this.onClosed(entry.streamId, reason)
    })

    ws.on('error', () => {
      ws.close()
    })
  }

  send(streamId: string, event: DeviceInputEvent): void {
    const entry = this.bridges.get(streamId)
    if (!entry || entry.closed || entry.ws.readyState !== WebSocket.OPEN) return
    if (entry.platform === 'ios') {
      if (!entry.admitted || entry.screen?.inputUnavailable) return
      this.sendIos(entry, event)
    } else {
      this.sendAndroid(entry, event)
    }
  }

  private sendIos(entry: BridgeEntry, event: DeviceInputEvent): void {
    switch (event.type) {
      case 'touch': {
        const point = remapIosTouch(event.x, event.y, entry.screen)
        entry.ws.send(taggedJson(IOS_MSG_TOUCH, { type: event.phase, ...point }))
        return
      }
      case 'key': {
        const usage = hidUsageForCode(event.code)
        if (usage !== null) entry.ws.send(taggedJson(IOS_MSG_KEY, { type: event.phase, usage }))
        return
      }
      case 'text':
        // iOS HID takes keycodes rather than arbitrary text payloads.
        return
      case 'button': {
        const name =
          event.button === 'home'
            ? 'home'
            : event.button === 'appSwitcher' || event.button === 'recents'
              ? 'app_switcher'
              : event.button === 'power'
                ? 'lock'
                : null
        if (name) entry.ws.send(taggedJson(IOS_MSG_BUTTON, { button: name }))
        return
      }
      case 'rotate': {
        const current = entry.screen?.orientation ?? 'portrait'
        const next =
          IOS_ORIENTATIONS[(IOS_ORIENTATIONS.indexOf(current) + 1) % IOS_ORIENTATIONS.length]!
        entry.ws.send(taggedJson(IOS_MSG_ORIENTATION, { orientation: next }))
        return
      }
    }
  }

  private sendAndroid(entry: BridgeEntry, event: DeviceInputEvent): void {
    switch (event.type) {
      case 'touch': {
        const action = event.phase === 'begin' ? 'down' : event.phase === 'move' ? 'move' : 'up'
        entry.ws.send(JSON.stringify({ type: 'touch', action, x: event.x, y: event.y }))
        return
      }
      case 'key': {
        if (event.phase !== 'down') return
        if (event.key === 'Escape') {
          entry.ws.send(JSON.stringify({ type: 'back' }))
          return
        }
        const keycode = ANDROID_KEYCODE_BY_KEY[event.key]
        if (keycode !== undefined) {
          entry.ws.send(JSON.stringify({ type: 'key', keycode }))
          return
        }
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
          entry.ws.send(JSON.stringify({ type: 'text', text: event.key }))
        }
        return
      }
      case 'text': {
        for (const chunk of chunkAndroidText(event.text)) {
          entry.ws.send(JSON.stringify({ type: 'text', text: chunk }))
        }
        return
      }
      case 'button': {
        const type = event.button === 'appSwitcher' ? 'recents' : event.button
        if (type === 'home' || type === 'back' || type === 'recents' || type === 'power') {
          entry.ws.send(JSON.stringify({ type }))
        }
        return
      }
      case 'rotate':
        return
    }
  }

  close(streamId: string): void {
    const entry = this.bridges.get(streamId)
    if (!entry) return
    entry.closed = true
    this.bridges.delete(streamId)
    try {
      entry.ws.close()
    } catch {
      // Already closed.
    }
  }

  closeForSession(sessionId: string): void {
    for (const [id, entry] of this.bridges) {
      if (entry.sessionId === sessionId) this.close(id)
    }
  }

  closeAll(): void {
    for (const id of [...this.bridges.keys()]) this.close(id)
  }
}
