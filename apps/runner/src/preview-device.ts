// A mobile app's preview (PreviewRecipe.device, docs/devices.md): once its server (Metro, an
// Expo dev server) answers, the app opens on a simulator in the thread's Device view, in dev
// mode on that server, so what is saved shows there at once. In one step for a person, from
// Preview: a device is opened (booted when it is not), the app is built and installed when the
// device does not have it, and the recipe's link points the app's development build at the
// server. Only on a member's own computer, where simulators run (devices/index.ts).
import { execFile, spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { promisify } from 'node:util'
import type {
  DeviceInfo,
  DevicePlatform,
  PreviewDevice,
  PreviewDeviceState,
} from '@brigade/contracts'
import { processGroups } from './process-groups.js'
import { ownGroup, posixShell, stopTree } from './windows.js'

const run = promisify(execFile)

/** How long the install command may build and install the app. */
const INSTALL_MS = Number(process.env.BRIGADE_PREVIEW_INSTALL_MS) || 30 * 60_000
/** How often, while it runs, the device is asked whether the app is there yet. */
const INSTALL_POLL_MS = 5_000
/** How long a stopped install command gets to end before it is killed. */
const STOP_GRACE_MS = 5_000
/** The first use of agent-device on a Mac builds its XCTest runner: a couple of minutes, once. */
const LAUNCHER_FIRST_MS = 5 * 60_000
const LAUNCHER_MS = 60_000

/** What a preview's device step reaches: the thread's devices (DeviceManager.forPreviews). */
export type PreviewDevices = {
  /** A device for the thread, shown in its Device view: the one it has open that fits, else opened (booted). */
  open(input: {
    sessionId: string
    teammateId: string
    platform: DevicePlatform
    name?: string
    os?: string
  }): Promise<DeviceInfo>
  /** Whether the app is on the device. */
  installed(device: DeviceInfo, app: string): Promise<boolean>
  /** An Android device reaches these ports of the computer at its own localhost. */
  reverse(device: DeviceInfo, ports: number[]): Promise<void>
  /** Open a link on the device: its app opens it. */
  openLink(device: DeviceInfo, url: string): Promise<void>
  /** The thread's `agent-device` launcher for the device, to answer what the system asks. */
  launcher?(sessionId: string, device: DeviceInfo): Promise<string>
  /** The environment for commands about devices: `base` with the Android SDK on PATH. */
  env(base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv
}

export type DeviceStep = {
  devices: PreviewDevices
  device: PreviewDevice
  sessionId: string
  teammateId: string
  /** The app's port, ${PORT} in the link, and its other ports: an Android device reaches them all. */
  port: number
  ports: number[]
  /** Where the install command runs, and the preview's environment it gets. */
  dir: string
  env: NodeJS.ProcessEnv
  /** Aborted when the preview stops or another takes its place: the step gives up. */
  signal: AbortSignal
  /** A line in the preview's output. */
  log: (line: string) => void
  /** Where it stands, as it changes. */
  state: (state: PreviewDeviceState) => void
  installMs?: number
  pollMs?: number
}

const DEVICE_KIND = { ios: 'an iOS Simulator', android: 'an Android device' } as const

/** The link that opens the app on the preview's server: ${PORT} is its port. */
export const deviceLink = (device: PreviewDevice, port: number) =>
  device.url.replaceAll('${PORT}', String(port))

/**
 * Open the preview's app on a device: what it comes to, also said through `state` and the
 * preview's output as it goes. Nothing is said once `signal` is aborted.
 */
export async function openOnDevice(step: DeviceStep): Promise<PreviewDeviceState> {
  const { devices, device: spec, signal } = step
  let state: PreviewDeviceState = { platform: spec.platform, status: 'opening' }
  const set = (next: PreviewDeviceState) => {
    state = next
    if (!signal.aborted) step.state(next)
  }
  const log = (line: string) => {
    if (!signal.aborted) step.log(line)
  }
  set(state)
  try {
    log(`[preview] Opening ${spec.name ?? DEVICE_KIND[spec.platform]} for ${spec.app}`)
    const device = await devices.open({
      sessionId: step.sessionId,
      teammateId: step.teammateId,
      platform: spec.platform,
      ...(spec.name ? { name: spec.name } : {}),
      ...(spec.os ? { os: spec.os } : {}),
    })
    signal.throwIfAborted()
    set({ ...state, name: device.name })
    if (!(await devices.installed(device, spec.app))) {
      signal.throwIfAborted()
      if (!spec.install?.trim())
        throw new Error(
          `${spec.app} is not installed on ${device.name}, and the preview has no install command to build it`,
        )
      set({ ...state, status: 'installing' })
      log(`[preview] Installing ${spec.app} on ${device.name}: the first build takes a while`)
      await install(step, device)
      log(`[preview] ${spec.app} is installed on ${device.name}`)
    }
    signal.throwIfAborted()
    if (spec.platform === 'android') await devices.reverse(device, [step.port, ...step.ports])
    const link = deviceLink(spec, step.port)
    log(`[preview] Opening ${link} on ${device.name}`)
    const opening = devices.openLink(device, link)
    if (spec.platform === 'ios') {
      // iOS asks first, and on iOS 27 the link waits for the answer: answered meanwhile, until
      // the link fails.
      const failed = new AbortController()
      opening.catch(() => failed.abort())
      await acceptOpening(step, device, AbortSignal.any([signal, failed.signal]))
    }
    await opening
    signal.throwIfAborted()
    set({ platform: spec.platform, name: device.name, status: 'open' })
    log(`[preview] ${spec.app} runs on ${device.name}: what you save shows there`)
  } catch (error) {
    if (signal.aborted) return state
    const reason = message(error).slice(0, 1000)
    set({ ...state, status: 'failed', reason })
    log(`[preview] The app could not be opened on the device: ${reason}`)
  }
  return state
}

/**
 * Run the install command until the app is on the device. A command that goes on once it is
 * there (expo run:* opening it, waiting on the device) is stopped then: the link opens it.
 */
async function install(step: DeviceStep, device: DeviceInfo) {
  const { devices, device: spec, signal } = step
  const env = devices.env({
    // CocoaPods fails without a UTF-8 locale, which an app started from the Dock may not have.
    LANG: 'en_US.UTF-8',
    ...step.env,
    BRIGADE_DEVICE_ID: device.deviceId,
    BRIGADE_DEVICE_NAME: device.name,
    BRIGADE_DEVICE_PLATFORM: device.platform,
  })
  const child = spawn(posixShell(), ['-c', spec.install!], {
    cwd: step.dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...ownGroup(),
  })
  processGroups.add(child.pid, `the install of ${step.sessionId}'s preview app`)
  // Its output in the preview's, line by line.
  const decoder = new StringDecoder('utf8')
  let partial = ''
  const take = (chunk: Buffer) => {
    const lines = (partial + decoder.write(chunk)).split('\n')
    partial = lines.pop() ?? ''
    for (const line of lines) step.log(line)
  }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  let ended = false
  const exited = new Promise<number | null>((done) => {
    child.once('error', () => done(null))
    child.once('close', (code) => done(code))
  }).finally(() => {
    ended = true
    if (partial) step.log(partial)
  })
  const stop = async () => {
    if (ended || !child.pid) return
    await stopTree(child.pid, 'SIGTERM')
    const gone = await Promise.race([
      exited.then(() => true),
      sleep(STOP_GRACE_MS).then(() => false),
    ])
    if (!gone) await stopTree(child.pid, 'SIGKILL')
  }
  const minutes = Math.round((step.installMs ?? INSTALL_MS) / 60_000)
  const deadline = Date.now() + (step.installMs ?? INSTALL_MS)
  const aborted = new Promise<'aborted'>((done) => {
    if (signal.aborted) return done('aborted')
    signal.addEventListener('abort', () => done('aborted'), { once: true })
  })
  try {
    for (;;) {
      const code = await Promise.race([
        exited,
        aborted,
        sleep(step.pollMs ?? INSTALL_POLL_MS).then(() => 'poll' as const),
      ])
      signal.throwIfAborted()
      if (code !== 'poll') {
        if (await devices.installed(device, spec.app)) return
        throw new Error(
          code === null
            ? 'The install command could not start'
            : code === 0
              ? `The install command ended, and ${spec.app} is still not on ${device.name}: check the app's id`
              : `The install command failed (exit code ${code})`,
        )
      }
      if (await devices.installed(device, spec.app)) {
        if (!ended) step.log('[preview] The app is on the device: the install command is stopped')
        return
      }
      if (Date.now() > deadline)
        throw new Error(`The install command did not install ${spec.app} within ${minutes} minutes`)
    }
  } finally {
    await stop()
  }
}

/**
 * iOS asks "Open in “App”?" of a link opened from outside the app: answered as a person would,
 * with the thread's agent-device launcher. When it cannot be, the person taps Open.
 */
async function acceptOpening(step: DeviceStep, device: DeviceInfo, signal: AbortSignal) {
  const { devices } = step
  if (!devices.launcher) return
  try {
    const launcher = await devices.launcher(step.sessionId, device)
    const env = devices.env()
    await run(launcher, ['open', 'com.apple.springboard'], {
      env,
      timeout: LAUNCHER_FIRST_MS,
      signal,
    })
    for (let attempt = 1; ; attempt++) {
      try {
        await run(launcher, ['alert', 'accept'], { env, timeout: LAUNCHER_MS, signal })
        return
      } catch (error) {
        if (attempt >= 3 || signal.aborted) throw error
        await sleep(1500)
      }
    }
  } catch (error) {
    if (signal.aborted) return
    const said = (error as { stderr?: string }).stderr?.trim() || message(error)
    step.log(
      `[preview] If ${device.name} asks whether to open the app, tap Open (${said.slice(0, 300)})`,
    )
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
