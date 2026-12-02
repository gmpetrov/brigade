// DeviceManager: coordinates Phase 1 local device simulators (iOS Simulators and Android
// Emulators on the member's computer), WebRTC signaling, WorkspaceHub input bridging, per-session
// agent-device launchers, macOS caffeinate sleep locks, and runner-restart cleanup.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DeviceInfo,
  DeviceInputEvent,
  DeviceListResponse,
  DevicePlatform,
  DeviceScreenState,
  DeviceSummary,
  DeviceTurnConfig,
} from '@brigade/contracts'
import {
  agentDeviceSessionName,
  bindAgentDeviceLauncher,
  pruneAgentDeviceLaunchers,
  removeAgentDeviceLauncher,
  writeAgentDeviceConfig,
} from './agent-shim.js'
import { CaffeinateLock } from './caffeinate.js'
import { DeviceInputBridge } from './input-bridge.js'
import { LocalDeviceHost } from './local-host.js'

export const CLOUD_PHASE1_NOTICE =
  'No local device simulators are available on a cloud computer in Phase 1. Cloud simulators (Expo Simulators) arrive in Phase 2; to use your Mac iOS Simulator now, run this thread (or a sub-thread with computer: "mine") on your Mac.'

export function pngDimensions(png: Buffer): { width: number; height: number } {
  if (png.length < 24) return { width: 0, height: 0 }
  const isPng =
    png.readUInt32BE(0) === 0x89504e47 &&
    png.readUInt32BE(4) === 0x0d0a1a0a &&
    png.readUInt32BE(12) === 0x49484452
  return isPng
    ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
    : { width: 0, height: 0 }
}

const shellWord = (value: string) =>
  /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\"'\"'")}'`

export function buildAgentQuickStart(device: DeviceInfo, command: string): string {
  const exe = shellWord(command)
  const note =
    device.platform === 'ios'
      ? 'First iOS automation use builds an XCTest runner (~2 minutes); later commands are fast.'
      : 'The Android snapshot helper installs itself on first use.'
  return [
    `The member can watch ${device.name} (${device.version}) live in the Device view.`,
    `Drive it with ${exe}. It is pre-bound to this device and session (no --platform, --udid, --serial, --config or --session flags needed). Use this exact path.`,
    'Run open <bundle-or-package-id> before snapshots or taps so agent-device attaches to the app. Use device_screenshot just to inspect the screen.',
    `  ${exe} open <bundle-or-package-id> --relaunch`,
    `  ${exe} snapshot -i`,
    `  ${exe} press @e3 --settle`,
    `  ${exe} fill @e5 "text" --settle`,
    `  ${exe} install <app> <path-to-.app-or-.apk>`,
    'Prefer accessibility refs (@eN) over raw coordinates. The launcher is removed when the device closes.',
    note,
  ].join('\n')
}

export type DeviceManagerOptions = {
  readonly stateRoot: string
  readonly cloud: boolean
  readonly emitChanged: (sessionId: string, info: DeviceInfo, teammateId?: string) => void
  readonly onScreen: (streamId: string, screen: DeviceScreenState) => void
  readonly onInputClosed: (streamId: string, reason?: string) => void
  readonly host?: LocalDeviceHost
  readonly caffeinate?: CaffeinateLock
}

export class DeviceManager {
  readonly host: LocalDeviceHost
  readonly caffeinate: CaffeinateLock
  readonly inputBridge: DeviceInputBridge
  /** Open devices per thread sessionId -> Map<deviceId, DeviceInfo>. */
  private readonly openByThread = new Map<string, Map<string, DeviceInfo>>()
  /** Active WebRTC peer session IDs keyed by `${sessionId}:${deviceId}` so close tears them down. */
  private readonly peersByDevice = new Map<
    string,
    Set<{ peerSessionId: string; platform: DevicePlatform }>
  >()
  /** Maps active input streamId -> { sessionId, deviceId } so unexpected closes mark peers detached. */
  private readonly streamDevices = new Map<string, { sessionId: string; deviceId: string }>()
  /** Last discovered device catalog so open() can pick a device without re-listing. */
  private lastDevices: DeviceSummary[] = []

  constructor(private readonly options: DeviceManagerOptions) {
    this.host = options.host ?? new LocalDeviceHost(options.stateRoot)
    this.caffeinate =
      options.caffeinate ?? new CaffeinateLock(join(options.stateRoot, 'caffeinate.json'))
    this.inputBridge = new DeviceInputBridge(options.onScreen, (streamId, reason) => {
      const meta = this.streamDevices.get(streamId)
      this.streamDevices.delete(streamId)
      if (meta && !this.inputBridge.hasForDevice(meta.sessionId, meta.deviceId)) {
        this.host.markPeersDetached?.(meta.sessionId, meta.deviceId)
      }
      options.onInputClosed(streamId, reason)
    })
  }

  /** Reaps orphaned helpers (hub, agent-device daemon, caffeinate, stale launchers) on startup. */
  async reapOrphans(): Promise<void> {
    if (this.options.cloud) return
    await Promise.all([
      this.host.reapOrphans(),
      this.caffeinate.reapOrphan(),
      pruneAgentDeviceLaunchers(this.options.stateRoot, new Set()),
    ])
  }

  has(sessionId: string): boolean {
    return (this.openByThread.get(sessionId)?.size ?? 0) > 0
  }

  isOpen(sessionId: string, deviceId: string): boolean {
    return this.openByThread.get(sessionId)?.has(deviceId) ?? false
  }

  openForThread(sessionId: string): DeviceInfo[] {
    return [...(this.openByThread.get(sessionId)?.values() ?? [])]
  }

  async list(sessionId: string): Promise<DeviceListResponse> {
    if (this.options.cloud) {
      return {
        platforms: [
          { platform: 'ios', available: false, reason: CLOUD_PHASE1_NOTICE },
          { platform: 'android', available: false, reason: CLOUD_PHASE1_NOTICE },
        ],
        devices: [],
        open: [],
        detail: CLOUD_PHASE1_NOTICE,
      }
    }
    const { platforms, devices, detail } = await this.host.listDevices()
    this.lastDevices = devices
    return {
      platforms,
      devices,
      open: this.openForThread(sessionId),
      ...(detail ? { detail } : {}),
    }
  }

  private pickDevice(input: { deviceId?: string; platform?: DevicePlatform }): DeviceSummary {
    if (input.deviceId) {
      const exact = this.lastDevices.find((d) => d.id === input.deviceId)
      if (exact) return exact
      throw new Error(`Device ${input.deviceId} was not found. Call device_list for current ids.`)
    }
    const candidates = this.lastDevices.filter(
      (d) => input.platform === undefined || d.platform === input.platform,
    )
    if (candidates.length === 0) {
      throw new Error(
        input.platform
          ? `No ${input.platform} devices were found on this computer. Call device_list to see why.`
          : 'No simulators or emulators were found on this computer. Call device_list to see why.',
      )
    }
    const platforms = new Set(candidates.map((d) => d.platform))
    if (input.platform === undefined && platforms.size > 1) {
      throw new Error('Both iOS and Android devices are available; pass platform or deviceId.')
    }
    return candidates.find((d) => d.booted) ?? candidates[0]!
  }

  async open(input: {
    sessionId: string
    deviceId?: string
    platform?: DevicePlatform
    boot?: boolean
    turn?: DeviceTurnConfig
    forAgent?: boolean
    teammateId?: string
  }): Promise<{ device: DeviceInfo; command?: string; quickStart?: string }> {
    if (this.options.cloud) {
      throw new Error(CLOUD_PHASE1_NOTICE)
    }
    if (
      this.lastDevices.length === 0 ||
      (input.deviceId && !this.lastDevices.some((d) => d.id === input.deviceId))
    ) {
      await this.list(input.sessionId)
    }
    const target = this.pickDevice({ deviceId: input.deviceId, platform: input.platform })
    const starting: DeviceInfo = {
      deviceId: target.id,
      platform: target.platform,
      name: target.name,
      version: target.version,
      physical: target.physical,
      status: 'starting',
    }
    this.options.emitChanged(input.sessionId, starting, input.teammateId)

    try {
      let resolvedId = target.id
      if (!target.booted && input.boot !== false) {
        resolvedId = await this.host.bootDevice(target, input.turn)
      } else {
        await this.host.attachDevice({ id: target.id, platform: target.platform }, input.turn)
      }
      const running: DeviceInfo = {
        deviceId: resolvedId,
        platform: target.platform,
        name: target.name,
        version: target.version,
        physical: target.physical,
        status: 'running',
      }
      let map = this.openByThread.get(input.sessionId)
      if (!map) {
        map = new Map()
        this.openByThread.set(input.sessionId, map)
      }
      map.set(resolvedId, running)
      await this.caffeinate.acquire(`${input.sessionId}:${resolvedId}`)
      this.options.emitChanged(input.sessionId, running, input.teammateId)

      if (!input.forAgent) return { device: running }

      // Release any previous thread's stale agent-device claim on this same device.
      for (const [otherThread, devices] of this.openByThread) {
        if (otherThread !== input.sessionId && devices.has(resolvedId)) {
          await this.host.releaseAgentSession(agentDeviceSessionName(otherThread, resolvedId))
        }
      }
      const toolchain = await this.host.ensureToolchain()
      const endpoint = await this.host.ensureAgentDaemon()
      const session = agentDeviceSessionName(input.sessionId, resolvedId)
      const configPath = await writeAgentDeviceConfig(this.options.stateRoot, session, endpoint)
      const command = await bindAgentDeviceLauncher({
        stateRoot: this.options.stateRoot,
        session,
        entryPath: toolchain.agentDeviceEntryPath,
        configPath,
        platform: target.platform,
        deviceId: resolvedId,
      })
      return {
        device: running,
        command,
        quickStart: buildAgentQuickStart(running, command),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.emitChanged(
        input.sessionId,
        { ...starting, status: 'failed', reason: message },
        input.teammateId,
      )
      throw error
    }
  }

  async close(input: {
    sessionId: string
    deviceId?: string
    shutdown?: boolean
    teammateId?: string
  }): Promise<void> {
    const map = this.openByThread.get(input.sessionId)
    if (!map || map.size === 0) return
    const targets = input.deviceId
      ? map.has(input.deviceId)
        ? [map.get(input.deviceId)!]
        : []
      : [...map.values()]
    let firstShutdownError: Error | undefined
    for (const dev of targets) {
      map.delete(dev.deviceId)
      this.inputBridge.closeForDevice(input.sessionId, dev.deviceId, 'Device closed')
      const peerKey = `${input.sessionId}:${dev.deviceId}`
      const peers = this.peersByDevice.get(peerKey)
      if (peers) {
        this.peersByDevice.delete(peerKey)
        for (const peer of peers) {
          await this.host
            .webrtcClose({
              deviceId: dev.deviceId,
              platform: peer.platform,
              peerSessionId: peer.peerSessionId,
            })
            .catch(() => undefined)
        }
      }
      const session = agentDeviceSessionName(input.sessionId, dev.deviceId)
      await this.host.releaseAgentSession(session)
      await removeAgentDeviceLauncher(this.options.stateRoot, session)
      await this.caffeinate.release(`${input.sessionId}:${dev.deviceId}`)
      let shutdownError: string | undefined
      if (input.shutdown) {
        try {
          await this.host.shutdownDevice({ id: dev.deviceId, platform: dev.platform })
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error))
          shutdownError = err.message
          firstShutdownError ??= err
        }
      }
      this.options.emitChanged(
        input.sessionId,
        {
          ...dev,
          status: 'stopped',
          reason: shutdownError
            ? `Closed (shutdown failed: ${shutdownError})`
            : input.shutdown
              ? 'Device shut down'
              : 'Closed',
        },
        input.teammateId,
      )
    }
    if (map.size === 0) {
      this.openByThread.delete(input.sessionId)
      this.inputBridge.closeForSession(input.sessionId)
    }
    if (firstShutdownError) throw firstShutdownError
  }

  async screenshot(input: {
    sessionId: string
    deviceId?: string
  }): Promise<{ device: DeviceInfo; png: Buffer; width: number; height: number }> {
    if (this.options.cloud) throw new Error(CLOUD_PHASE1_NOTICE)
    const open = this.openForThread(input.sessionId)
    const target = input.deviceId ? open.find((d) => d.deviceId === input.deviceId) : open.at(-1)
    if (!target) {
      throw new Error(
        input.deviceId
          ? `Device ${input.deviceId} is not open in this thread. Call device_open first.`
          : 'No device is open in this thread. Call device_open first.',
      )
    }
    const png = await this.host.screenshot({ id: target.deviceId, platform: target.platform })
    const dims = pngDimensions(png)
    return { device: target, png, ...dims }
  }

  async webrtcOffer(input: {
    sessionId: string
    deviceId: string
    platform: DevicePlatform
    peerSessionId: string
    sdp: string
    turn?: DeviceTurnConfig
  }): Promise<string> {
    if (this.options.cloud) throw new Error(CLOUD_PHASE1_NOTICE)
    if (!this.isOpen(input.sessionId, input.deviceId)) {
      throw new Error(`Device ${input.deviceId} is not open in this thread. Open the device first.`)
    }
    const answer = await this.host.webrtcOffer(input)
    if (!this.isOpen(input.sessionId, input.deviceId)) {
      await this.host
        .webrtcClose({
          deviceId: input.deviceId,
          platform: input.platform,
          peerSessionId: input.peerSessionId,
        })
        .catch(() => undefined)
      throw new Error(`Device ${input.deviceId} was closed while connecting.`)
    }
    const peerKey = `${input.sessionId}:${input.deviceId}`
    let peers = this.peersByDevice.get(peerKey)
    if (!peers) {
      peers = new Set()
      this.peersByDevice.set(peerKey, peers)
    }
    peers.add({ peerSessionId: input.peerSessionId, platform: input.platform })
    return answer
  }

  async webrtcClose(input: {
    deviceId: string
    platform: DevicePlatform
    peerSessionId: string
  }): Promise<void> {
    if (this.options.cloud) return
    for (const [key, peers] of this.peersByDevice) {
      for (const peer of peers) {
        if (peer.peerSessionId === input.peerSessionId) peers.delete(peer)
      }
      if (peers.size === 0) this.peersByDevice.delete(key)
    }
    await this.host.webrtcClose(input)
  }

  async openInputBridge(input: {
    streamId: string
    sessionId: string
    deviceId: string
    platform: DevicePlatform
  }): Promise<void> {
    if (this.options.cloud) {
      this.options.onInputClosed(input.streamId, CLOUD_PHASE1_NOTICE)
      return
    }
    if (!this.isOpen(input.sessionId, input.deviceId)) {
      this.options.onInputClosed(input.streamId, 'Device is not open in this thread')
      return
    }
    try {
      const hub = await this.host.attachDevice({ id: input.deviceId, platform: input.platform })
      if (!this.isOpen(input.sessionId, input.deviceId)) {
        this.options.onInputClosed(input.streamId, 'Device is not open in this thread')
        return
      }
      this.streamDevices.set(input.streamId, {
        sessionId: input.sessionId,
        deviceId: input.deviceId,
      })
      this.inputBridge.open({
        ...input,
        hubOrigin: hub.origin,
        hubToken: hub.token,
      })
      this.host.touchPeerActivity?.(input.sessionId, input.deviceId)
    } catch (error) {
      this.streamDevices.delete(input.streamId)
      this.options.onInputClosed(
        input.streamId,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  sendInput(streamId: string, event: DeviceInputEvent): void {
    const meta = this.inputBridge.meta(streamId)
    if (meta) this.host.touchPeerActivity?.(meta.sessionId, meta.deviceId)
    this.inputBridge.send(streamId, event)
  }

  closeInputBridge(streamId: string): void {
    const meta = this.inputBridge.meta(streamId) ?? this.streamDevices.get(streamId)
    this.streamDevices.delete(streamId)
    this.inputBridge.close(streamId)
    if (meta && !this.inputBridge.hasForDevice(meta.sessionId, meta.deviceId)) {
      this.host.markPeersDetached?.(meta.sessionId, meta.deviceId)
    }
  }

  /** Stops helpers cleanly on runner shutdown or auto-update (simulators themselves keep running). */
  async stopAll(): Promise<void> {
    this.inputBridge.closeAll()
    for (const [sessionId, devices] of [...this.openByThread]) {
      for (const dev of devices.values()) {
        const session = agentDeviceSessionName(sessionId, dev.deviceId)
        await this.host.releaseAgentSession(session)
        await removeAgentDeviceLauncher(this.options.stateRoot, session)
      }
    }
    this.openByThread.clear()
    this.peersByDevice.clear()
    this.streamDevices.clear()
    await this.caffeinate.stop()
    await this.host.stopAll()
  }

  /** Seat-scoped adapter passed to HarnessThread for MCP device tools. */
  forSeat(seat: { sessionId: string; teammateId: string; workDir: string }) {
    let shotCount = 0
    return {
      list: () => this.list(seat.sessionId),
      open: (input: { deviceId?: string; platform?: DevicePlatform; boot?: boolean }) =>
        this.open({
          sessionId: seat.sessionId,
          teammateId: seat.teammateId,
          deviceId: input.deviceId,
          platform: input.platform,
          boot: input.boot,
          forAgent: true,
        }),
      screenshot: async (input: { deviceId?: string }) => {
        const { device, png, width, height } = await this.screenshot({
          sessionId: seat.sessionId,
          deviceId: input.deviceId,
        })
        shotCount += 1
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const path = `images/device-${stamp}-${shotCount}.png`
        const absolute = join(seat.workDir, path)
        await mkdir(join(seat.workDir, 'images'), { recursive: true })
        await writeFile(absolute, png)
        return { device, path, width, height }
      },
      close: (input: { deviceId?: string; shutdown?: boolean }) =>
        this.close({
          sessionId: seat.sessionId,
          teammateId: seat.teammateId,
          deviceId: input.deviceId,
          shutdown: input.shutdown,
        }),
    }
  }
}
