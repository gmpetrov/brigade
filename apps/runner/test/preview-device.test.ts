// A mobile app's preview (preview-device.ts): once its server answers, the app opens on a device
// in the thread's Device view, installed first when the device does not have it.
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { DeviceInfo, PreviewDevice, PreviewDeviceState } from '@brigade/contracts'
import { deviceLink, expoMetro, openOnDevice, type PreviewDevices } from '../src/preview-device.js'
import { onVersion } from '../src/devices/index.js'

const dir = await mkdtemp(join(tmpdir(), 'brigade-preview-device-'))
test.after(() => rm(dir, { recursive: true, force: true }))

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const IOS: PreviewDevice = {
  platform: 'ios',
  app: 'com.example.app',
  url: 'exp+example://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A${PORT}',
}

/** Devices as a member's computer has them, which say what was done to them. */
function fakeDevices(
  options: {
    platform?: 'ios' | 'android'
    /** Whether the app is there, asked each time. */
    installed?: () => boolean | Promise<boolean>
    openLink?: (url: string) => Promise<void>
    launcher?: string
  } = {},
) {
  const platform = options.platform ?? 'ios'
  const device: DeviceInfo = {
    deviceId: platform === 'ios' ? 'SIM-1' : 'emulator-5554',
    platform,
    name: platform === 'ios' ? 'iPhone 17 Pro' : 'Pixel_9_Pro',
    version: platform === 'ios' ? 'iOS 26.3' : 'Android 15',
    physical: false,
    status: 'running',
  }
  const calls: string[] = []
  const devices: PreviewDevices = {
    open: async (input) => {
      calls.push(`open ${input.platform} ${input.name ?? ''} ${input.os ?? ''}`.trimEnd())
      return device
    },
    installed: async () => (await options.installed?.()) ?? true,
    stopApp: async (_device, app) => void calls.push(`stop ${app}`),
    reverse: async (_device, ports) => void calls.push(`reverse ${ports.join(',')}`),
    openLink: async (_device, url) => {
      calls.push(`link ${url}`)
      await options.openLink?.(url)
    },
    ...(options.launcher ? { launcher: async () => options.launcher! } : {}),
    env: (base) => ({ ...process.env, ...base }),
  }
  return { devices, device, calls }
}

function step(
  devices: PreviewDevices,
  device: PreviewDevice,
  extra: { signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {},
) {
  const lines: string[] = []
  const states: PreviewDeviceState[] = []
  return {
    lines,
    states,
    input: {
      devices,
      device,
      sessionId: 'thread-1',
      teammateId: 'teammate-1',
      port: 8082,
      ports: [9000],
      dir,
      env: extra.env ?? {},
      signal: extra.signal ?? new AbortController().signal,
      log: (line: string) => lines.push(line),
      state: (state: PreviewDeviceState) => states.push(state),
      pollMs: 50,
    },
  }
}

test("the link names the preview's port", () => {
  assert.equal(
    deviceLink(IOS, 8082),
    'exp+example://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8082',
  )
})

test('an app the device has opens on the server at once, nothing built', async () => {
  const { devices, calls } = fakeDevices()
  const run = step(devices, { ...IOS, install: 'touch never', os: '26' })
  const final = await openOnDevice(run.input)
  assert.deepEqual(final, { platform: 'ios', name: 'iPhone 17 Pro', status: 'open' })
  assert.deepEqual(
    run.states.map((s) => s.status),
    ['opening', 'opening', 'open'],
  )
  assert.deepEqual(calls, [
    'open ios  26',
    'link exp+example://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8082',
  ])
  assert.equal(await exists(join(dir, 'never')), false)
})

test("an Android device reaches the preview's ports at its own localhost before the link opens", async () => {
  const { devices, calls } = fakeDevices({ platform: 'android' })
  const final = await openOnDevice(step(devices, { ...IOS, platform: 'android' }).input)
  assert.equal(final.status, 'open')
  assert.deepEqual(calls.slice(1), [
    'reverse 8082,9000',
    'link exp+example://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8082',
  ])
})

test('an app the device lacks is installed first, and an install that goes on after is stopped', async () => {
  const marker = join(dir, 'installed')
  const after = join(dir, 'went-on')
  // As expo run:ios with Xcode 27: installs, then waits on the device for good.
  const install =
    'printf "%s %s %s\\n" "$BRIGADE_DEVICE_ID" "$BRIGADE_DEVICE_PLATFORM" "$MINE" > installed; ' +
    `echo built; sleep 3; touch "${after}"`
  const { devices, calls } = fakeDevices({ installed: () => exists(marker) })
  const run = step(devices, { ...IOS, install }, { env: { MINE: 'from-the-preview' } })
  const started = Date.now()
  const final = await openOnDevice(run.input)
  assert.equal(final.status, 'open')
  assert.ok(Date.now() - started < 2500, 'not waiting for the command to end')
  // Written where it ran: the preview's folder.
  assert.equal((await readFile(marker, 'utf8')).trim(), 'SIM-1 ios from-the-preview')
  assert.deepEqual(
    run.states.map((s) => s.status),
    ['opening', 'opening', 'installing', 'open'],
  )
  assert.ok(run.lines.includes('built'), 'its output is the preview’s')
  assert.ok(run.lines.some((l) => /install command is stopped/.test(l)))
  assert.ok(calls.some((c) => c.startsWith('link ')))
  // Stopped: it never got that far.
  await sleep(3500)
  assert.equal(await exists(after), false)
  await rm(marker)
})

test('an app the install command opened on an address of its own is closed before the link opens it', async () => {
  // As expo run:android: installs, opens the app on the computer's LAN address (port 8081),
  // and ends. The app, starting, drops a link opened right after.
  const marker = join(dir, 'installed-android')
  const { devices, calls } = fakeDevices({ platform: 'android', installed: () => exists(marker) })
  const run = step(devices, { ...IOS, platform: 'android', install: `touch "${marker}"` })
  assert.equal((await openOnDevice(run.input)).status, 'open')
  assert.deepEqual(calls.slice(1), [
    'stop com.example.app',
    'reverse 8082,9000',
    'link exp+example://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8082',
  ])
  await rm(marker)
  // An app the device had is left as it runs: the link points it at the server.
  const had = fakeDevices({ platform: 'android' })
  await openOnDevice(step(had.devices, { ...IOS, platform: 'android' }).input)
  assert.ok(!had.calls.some((c) => c.startsWith('stop ')), had.calls.join('\n'))
})

test('an install that fails, or installs nothing, says why and opens nothing', async () => {
  const cases: [Partial<PreviewDevice>, RegExp][] = [
    [{ install: 'echo nope >&2; exit 3' }, /failed \(exit code 3\)/],
    [{ install: 'true' }, /still not on iPhone 17 Pro: check the app's id/],
    [{}, /not installed on iPhone 17 Pro, and the preview has no install command/],
  ]
  for (const [spec, reason] of cases) {
    const { devices, calls } = fakeDevices({ installed: () => false })
    const run = step(devices, { ...IOS, ...spec })
    const final = await openOnDevice(run.input)
    assert.equal(final.status, 'failed')
    assert.match(final.reason ?? '', reason)
    assert.equal(final.name, 'iPhone 17 Pro')
    assert.deepEqual(run.states.at(-1), final)
    assert.ok(!calls.some((c) => c.startsWith('link ')))
    assert.ok(run.lines.some((l) => l.startsWith('[preview] The app could not be opened')))
  }
})

test('a device that cannot be opened says why', async () => {
  const { devices } = fakeDevices()
  devices.open = async () => {
    throw new Error('No iOS Simulator on version 26 on this computer. It has iPhone 17 (iOS 27.0).')
  }
  const final = await openOnDevice(step(devices, IOS).input)
  assert.equal(final.status, 'failed')
  assert.match(final.reason ?? '', /on version 26/)
})

test('a preview that stops while the app installs stops its install and says nothing more', async () => {
  const after = join(dir, 'stopped-install')
  const { devices, calls } = fakeDevices({ installed: () => false })
  const abort = new AbortController()
  const run = step(
    devices,
    { ...IOS, install: `sleep 2; touch "${after}"` },
    { signal: abort.signal },
  )
  const done = openOnDevice(run.input)
  await sleep(300)
  const said = run.states.length
  abort.abort()
  const final = await done
  assert.equal(final.status, 'installing')
  assert.equal(run.states.length, said)
  assert.ok(!calls.some((c) => c.startsWith('link ')))
  await sleep(2500)
  assert.equal(await exists(after), false)
})

/**
 * The fake launcher below is a shell script, which Windows does not run as a program; agent-device
 * opens links on iOS only, on a Mac.
 */
const POSIX_ONLY = { skip: process.platform === 'win32' }

/** An agent-device launcher that notes how it was called, and answers with `script`. */
async function fakeLauncher(name: string, script: string) {
  const log = join(dir, `${name}.log`)
  const launcher = join(dir, name)
  await writeFile(launcher, `#!/bin/sh\necho "$@" >> "${log}"\n${script}\n`)
  await chmod(launcher, 0o755)
  return { launcher, calls: async () => (await readFile(log, 'utf8')).trim().split('\n') }
}

test(
  "on iOS, agent-device opens the link in the app, answering only that app's confirmation",
  POSIX_ONLY,
  async () => {
    const { launcher, calls } = await fakeLauncher(
      'agent-device',
      `echo '{"success":true,"data":{"appBundleId":"com.example.app","launchConfirmation":"accepted"}}'`,
    )
    const fake = fakeDevices({ launcher })
    const run = step(fake.devices, IOS)
    const final = await openOnDevice(run.input)
    assert.equal(final.status, 'open')
    // From Metro's address: agent-device answers the prompt only for a link it makes so.
    assert.deepEqual(await calls(), [
      'open com.example.app --metro-host 127.0.0.1 --metro-port 8082 --json',
    ])
    // Not opened a second time as is, nor anything left to the person.
    assert.ok(!fake.calls.some((c) => c.startsWith('link ')))
    assert.ok(!run.lines.some((l) => /tap Open/.test(l)))
  },
)

test("an Expo development build's link gives Metro's address; any other link stays as is", () => {
  assert.deepEqual(expoMetro(deviceLink(IOS, 8089)), { host: '127.0.0.1', port: '8089' })
  assert.deepEqual(
    expoMetro('exp+my-app://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081%2F'),
    { host: 'localhost', port: '8081' },
  )
  for (const link of [
    'myapp://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081',
    'exp+my-app://somewhere/?url=http%3A%2F%2F127.0.0.1%3A8081',
    'exp+my-app://expo-development-client/',
    'exp+my-app://expo-development-client/?url=http%3A%2F%2F127.0.0.1',
    'exp+my-app://expo-development-client/?url=https%3A%2F%2Fexample.com%3A443',
    'exp+my-app://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081%2Findex.bundle',
    'exp+my-app://expo-development-client/?url=http%3A%2F%2F%5B%3A%3A1%5D%3A8081',
    'not a link',
  ])
    assert.equal(expoMetro(link), undefined, link)
})

test(
  'on iOS, another link is opened as is, and the person is told to tap Open: agent-device does not look for the prompt then',
  POSIX_ONLY,
  async () => {
    // As agent-device 0.21.41 answers `open <app> <url>`: opened, with no word of the prompt.
    const { launcher, calls } = await fakeLauncher(
      'agent-device-as-is',
      `echo '{"success":true,"data":{"appBundleId":"com.example.app","message":"Opened: com.example.app"}}'`,
    )
    const fake = fakeDevices({ launcher })
    const other: PreviewDevice = { ...IOS, url: 'example://open?port=${PORT}' }
    const run = step(fake.devices, other)
    assert.equal((await openOnDevice(run.input)).status, 'open')
    assert.deepEqual(await calls(), ['open com.example.app example://open?port=8082 --json'])
    assert.ok(
      run.lines.some((l) => /tap Open \(not looked for\)/.test(l)),
      run.lines.join('\n'),
    )
    assert.ok(!fake.calls.some((c) => c.startsWith('link ')))

    // An Expo link whose prompt agent-device saw none of: nothing left to the person.
    const { launcher: quiet } = await fakeLauncher(
      'agent-device-none',
      `echo '{"success":true,"data":{"appBundleId":"com.example.app"}}'`,
    )
    const none = step(fakeDevices({ launcher: quiet }).devices, IOS)
    assert.equal((await openOnDevice(none.input)).status, 'open')
    assert.ok(!none.lines.some((l) => /tap Open/.test(l)), none.lines.join('\n'))
  },
)

test(
  'on iOS, a confirmation agent-device did not answer is left to the person',
  POSIX_ONLY,
  async () => {
    const { launcher } = await fakeLauncher(
      'agent-device-unanswered',
      `echo '{"success":true,"data":{"launchConfirmation":"unanswered","launchConfirmationReason":"alert-unrecognized"}}'`,
    )
    const fake = fakeDevices({ launcher })
    const run = step(fake.devices, IOS)
    assert.equal((await openOnDevice(run.input)).status, 'open')
    assert.ok(
      run.lines.some((l) => /tap Open \(alert-unrecognized\)/.test(l)),
      run.lines.join('\n'),
    )
    assert.ok(!fake.calls.some((c) => c.startsWith('link ')))
  },
)

test(
  "on iOS, a link of another app's scheme fails; agent-device failing otherwise opens it as is",
  POSIX_ONLY,
  async () => {
    const foreign = await fakeLauncher(
      'agent-device-foreign',
      `echo '{"success":false,"error":{"code":"COMMAND_FAILED","message":"The launch URL asks to open com.other instead.","details":{"foreignAppBundleId":"com.other"}}}'; exit 1`,
    )
    const one = fakeDevices({ launcher: foreign.launcher })
    const failed = await openOnDevice(step(one.devices, IOS).input)
    assert.equal(failed.status, 'failed')
    assert.match(failed.reason ?? '', /opens com\.other, not com\.example\.app/)
    assert.ok(!one.calls.some((c) => c.startsWith('link ')))

    const broken = await fakeLauncher(
      'agent-device-broken',
      `echo '{"success":false,"error":{"code":"COMMAND_FAILED","message":"The XCTest runner did not start"}}'; exit 1`,
    )
    const two = fakeDevices({ launcher: broken.launcher })
    const run = step(two.devices, IOS)
    assert.equal((await openOnDevice(run.input)).status, 'open')
    assert.ok(
      run.lines.some((l) => /could not open the link \(The XCTest runner did not start\)/.test(l)),
    )
    assert.ok(run.lines.some((l) => /tap Open$/.test(l)))
    assert.ok(two.calls.some((c) => c.startsWith('link ')))
  },
)

test('a link the device cannot open fails the step', async () => {
  const { devices } = fakeDevices({
    platform: 'android',
    openLink: async () => {
      throw new Error('Android could not open the link: Error: Activity not started')
    },
  })
  const final = await openOnDevice(step(devices, { ...IOS, platform: 'android' }).input)
  assert.equal(final.status, 'failed')
  assert.match(final.reason ?? '', /Activity not started/)
})

test('a preview that stops while its ports are being mapped opens nothing after', async () => {
  const fake = fakeDevices({ platform: 'android' })
  let mapped!: () => void
  let given: AbortSignal | undefined
  fake.devices.reverse = (_device, _ports, signal) => {
    given = signal
    // adb reverse already under way: it ends after the stop.
    return new Promise<void>((done) => (mapped = done))
  }
  const abort = new AbortController()
  const run = step(fake.devices, { ...IOS, platform: 'android' }, { signal: abort.signal })
  const done = openOnDevice(run.input)
  await sleep(50)
  abort.abort()
  assert.equal(given?.aborted, true, 'the command is told')
  mapped()
  await done
  assert.ok(!fake.calls.some((c) => c.startsWith('link ')))
})

test('the install command gets the preview credentials, as its command does', async () => {
  const marker = join(dir, 'with-credentials')
  const credentials = join(dir, 'credentials.env')
  await writeFile(credentials, "NPM_TOKEN='from the vault'\n")
  const { devices } = fakeDevices({ installed: () => exists(marker) })
  const run = step(devices, { ...IOS, install: 'printf "%s" "$NPM_TOKEN" > with-credentials' })
  // Git Bash on Windows reads a path with forward slashes.
  const file = process.platform === 'win32' ? credentials.replaceAll('\\', '/') : credentials
  const final = await openOnDevice({ ...run.input, envFiles: [file] })
  assert.equal(final.status, 'open')
  assert.equal(await readFile(marker, 'utf8'), 'from the vault')
})

test("a device's version is the one asked, or under it", () => {
  assert.ok(onVersion('iOS 26.3', '26'))
  assert.ok(onVersion('iOS 26.3', '26.3'))
  assert.ok(onVersion('26.3.1', '26.3'))
  assert.ok(!onVersion('iOS 27.0', '26'))
  assert.ok(!onVersion('iOS 260.1', '26'))
  assert.ok(!onVersion('iOS 26.31', '26.3'))
  assert.ok(onVersion('Android 15', '15'))
  assert.ok(!onVersion('', '15'))
})
