import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import type { DeviceInfo, ThreadSpec } from '@brigade/contracts'
import {
  agentDeviceSessionName,
  agentDeviceTargetArgs,
  bindAgentDeviceLauncher,
  pruneAgentDeviceLaunchers,
  removeAgentDeviceLauncher,
  writeAgentDeviceConfig,
} from '../src/devices/agent-shim.js'
import { CaffeinateLock } from '../src/devices/caffeinate.js'
import {
  CLOUD_PHASE1_NOTICE,
  DeviceManager,
  buildAgentQuickStart,
  pngDimensions,
} from '../src/devices/index.js'
import { chunkAndroidText, hidUsageForCode, remapIosTouch } from '../src/devices/input-bridge.js'
import { buildHubArgs } from '../src/devices/local-host.js'
import { DEVICE_MANIFEST_DIR, deviceInstallDir } from '../src/devices/toolchain.js'
import { agentKey } from '../src/harness/index.js'

const execFileAsync = promisify(execFile)

test('devices manifest pins expo-device-hub and agent-device with lockfile integrity hashes', async () => {
  const pkg = JSON.parse(await readFile(join(DEVICE_MANIFEST_DIR, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
  }
  assert.equal(pkg.dependencies['expo-device-hub'], '0.26.1')
  assert.equal(pkg.dependencies['agent-device'], '0.21.41')
  const lock = await readFile(join(DEVICE_MANIFEST_DIR, 'pnpm-lock.yaml'), 'utf8')
  assert.match(lock, /integrity:\s+sha512-/)
  const dir1 = await deviceInstallDir(DEVICE_MANIFEST_DIR, '/tmp/brigade-test-devices')
  const dir2 = await deviceInstallDir(DEVICE_MANIFEST_DIR, '/tmp/brigade-test-devices')
  assert.deepEqual(dir1, dir2)
  assert.match(dir1.dir, /^\/tmp\/brigade-test-devices\/[a-f0-9]{16}$/)
})

test('CaffeinateLock reference-counts macOS sleep locks and stays idle on Linux', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brigade-caf-'))
  try {
    const spawned: Array<{ cmd: string; args: string[]; killed: boolean }> = []
    const lock = new CaffeinateLock(join(root, 'caffeinate.json'), 'darwin', (cmd, args) => {
      const ee = new EventEmitter() as EventEmitter & {
        pid: number
        kill: () => boolean
      }
      const entry = { cmd, args, killed: false }
      spawned.push(entry)
      ee.pid = 999991
      ee.kill = () => {
        entry.killed = true
        ee.emit('exit', 0, null)
        return true
      }
      return ee
    })

    await lock.acquire('t1:d1')
    assert.equal(lock.active, true)
    assert.equal(lock.count, 1)
    assert.equal(spawned.length, 1)
    assert.deepEqual(spawned[0], { cmd: 'caffeinate', args: ['-di'], killed: false })

    // Second holder reuses the same process.
    await lock.acquire('t1:d2')
    assert.equal(lock.count, 2)
    assert.equal(spawned.length, 1)

    // Releasing first holder keeps lock active.
    await lock.release('t1:d1')
    assert.equal(lock.active, true)
    assert.equal(spawned[0]!.killed, false)

    // Releasing last holder kills caffeinate.
    await lock.release('t1:d2')
    assert.equal(lock.active, false)
    assert.equal(spawned[0]!.killed, true)

    // Non-macOS never spawns caffeinate.
    const linuxSpawns: string[] = []
    const linuxLock = new CaffeinateLock(join(root, 'linux.json'), 'linux', (cmd) => {
      linuxSpawns.push(cmd)
      throw new Error('should not spawn on linux')
    })
    await linuxLock.acquire('t1:d1')
    assert.equal(linuxSpawns.length, 0)
    await linuxLock.release('t1:d1')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('agent-device launcher binds session/device flags, strips env, blocks daemon subcommands and prunes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brigade-shim-'))
  try {
    const session = agentDeviceSessionName('thread_1', 'ABC-123')
    assert.deepEqual(agentDeviceTargetArgs('ios', 'ABC-123'), [
      '--platform',
      'ios',
      '--udid',
      'ABC-123',
    ])
    assert.deepEqual(agentDeviceTargetArgs('android', 'emulator-5554'), [
      '--platform',
      'android',
      '--serial',
      'emulator-5554',
    ])

    const configPath = await writeAgentDeviceConfig(root, session, {
      baseUrl: 'http://127.0.0.1:45123',
      token: 'secret-token',
    })
    const cfgStat = await stat(configPath)
    assert.equal(cfgStat.mode & 0o777, 0o600)

    // Fake agent-device CLI that echoes its argv and env as JSON.
    const fakeEntry = join(root, 'fake-agent-device.mjs')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      fakeEntry,
      'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), env: Object.keys(process.env).filter(k => k.startsWith("AGENT_DEVICE_")) }))\n',
      'utf8',
    )

    const launcher = await bindAgentDeviceLauncher({
      stateRoot: root,
      session,
      entryPath: fakeEntry,
      configPath,
      platform: 'ios',
      deviceId: 'ABC-123',
    })

    // Normal command forwards pre-bound flags and strips ambient AGENT_DEVICE_* env vars.
    const ok = await execFileAsync(launcher, ['snapshot', '-i'], {
      env: { ...process.env, AGENT_DEVICE_TOKEN: 'leaked', AGENT_DEVICE_SESSION: 'evil' },
    })
    const parsed = JSON.parse(ok.stdout) as { argv: string[]; env: string[] }
    assert.deepEqual(parsed.env, ['AGENT_DEVICE_NO_UPDATE_NOTIFIER'])
    assert.deepEqual(parsed.argv, [
      'snapshot',
      '-i',
      '--platform',
      'ios',
      '--udid',
      'ABC-123',
      '--config',
      configPath,
      '--session',
      session,
    ])

    // Managed subcommand is blocked with non-zero exit code.
    await assert.rejects(() => execFileAsync(launcher, ['daemon', 'stop']), /Brigade manages/i)

    // Pruning keeps active sessions and removes stale ones.
    const stale = agentDeviceSessionName('thread_old', 'OLD-1')
    const staleCfg = await writeAgentDeviceConfig(root, stale, {
      baseUrl: 'http://127.0.0.1:45123',
      token: 't',
    })
    const staleLauncher = await bindAgentDeviceLauncher({
      stateRoot: root,
      session: stale,
      entryPath: fakeEntry,
      configPath: staleCfg,
      platform: 'android',
      deviceId: 'emulator-5554',
    })
    await pruneAgentDeviceLaunchers(root, new Set([session]))
    await assert.doesNotReject(() => stat(launcher))
    await assert.rejects(() => stat(staleLauncher))

    await removeAgentDeviceLauncher(root, session)
    await assert.rejects(() => stat(launcher))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('input-bridge helpers remap iOS rotations, map HID keys and chunk Android UTF-8 text', () => {
  // Portrait framebuffer (390x844) remaps according to orientation.
  assert.deepEqual(
    remapIosTouch(0.25, 0.75, { width: 390, height: 844, orientation: 'portrait' }),
    {
      x: 0.25,
      y: 0.75,
    },
  )
  // Landscape left: (x, y) -> (y, 1 - x)
  assert.deepEqual(
    remapIosTouch(0.25, 0.75, { width: 390, height: 844, orientation: 'landscape_left' }),
    { x: 0.75, y: 0.75 },
  )
  // Landscape right: (x, y) -> (1 - y, x)
  assert.deepEqual(
    remapIosTouch(0.25, 0.75, { width: 390, height: 844, orientation: 'landscape_right' }),
    { x: 0.25, y: 0.25 },
  )
  // Upside down: (x, y) -> (1 - x, 1 - y)
  assert.deepEqual(
    remapIosTouch(0.25, 0.75, { width: 390, height: 844, orientation: 'portrait_upside_down' }),
    { x: 0.75, y: 0.25 },
  )
  // Already-landscape framebuffer needs no remap.
  assert.deepEqual(
    remapIosTouch(0.25, 0.75, { width: 844, height: 390, orientation: 'landscape_left' }),
    { x: 0.25, y: 0.75 },
  )

  assert.equal(hidUsageForCode('KeyA'), 0x04)
  assert.equal(hidUsageForCode('Enter'), 0x28)
  assert.equal(hidUsageForCode('Backspace'), 0x2a)
  assert.equal(hidUsageForCode('NonExistentKey'), null)

  // Multibyte emoji text chunked cleanly below 300 UTF-8 bytes without splitting code points.
  const longEmoji = '🚀'.repeat(120) // 480 UTF-8 bytes
  const chunks = chunkAndroidText(longEmoji)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) {
    assert.ok(Buffer.byteLength(chunk, 'utf8') <= 300)
  }
  assert.equal(chunks.join(''), longEmoji)
})

test('buildHubArgs enables WebRTC H.264, STUN, optional TURN and platform scoping', () => {
  const macStunOnly = buildHubArgs({
    entryPath: '/opt/hub.js',
    port: 4999,
    os: 'darwin',
  })
  assert.ok(macStunOnly.includes('--transport'))
  assert.ok(macStunOnly.includes('webrtc'))
  assert.ok(macStunOnly.includes('--webrtc-codec'))
  assert.ok(macStunOnly.includes('h264'))
  assert.ok(macStunOnly.includes('stun:stun.cloudflare.com:3478'))
  assert.ok(!macStunOnly.includes('--turn-url'))
  assert.ok(!macStunOnly.includes('--platform'))

  const linuxWithTurn = buildHubArgs({
    entryPath: '/opt/hub.js',
    port: 4999,
    os: 'linux',
    turn: {
      stunUrls: ['stun:stun.cloudflare.com:3478'],
      turnUrls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
      ],
      turnUsername: 'u1',
      turnCredential: 'c1',
      expiresAt: Date.now() + 60_000,
    },
  })
  assert.ok(linuxWithTurn.includes('--turn-url'))
  assert.ok(linuxWithTurn.includes('--turn-username'))
  assert.ok(linuxWithTurn.includes('u1'))
  assert.ok(linuxWithTurn.includes('--turn-credential'))
  assert.ok(linuxWithTurn.includes('c1'))
  assert.ok(linuxWithTurn.includes('--platform'))
  assert.ok(linuxWithTurn.includes('android'))
})

test('DeviceManager enforces Phase 1 local scope on cloud computers and parses PNG dimensions', async () => {
  const closedStreams: Array<{ streamId: string; reason?: string }> = []
  const manager = new DeviceManager({
    stateRoot: '/tmp/brigade-cloud-devices-unused',
    cloud: true,
    emitChanged: () => {},
    onScreen: () => {},
    onInputClosed: (streamId, reason) => closedStreams.push({ streamId, reason }),
  })

  const listed = await manager.list('s1')
  assert.equal(listed.devices.length, 0)
  assert.equal(listed.detail, CLOUD_PHASE1_NOTICE)
  assert.equal(
    listed.platforms.every((p) => !p.available),
    true,
  )

  await assert.rejects(() => manager.open({ sessionId: 's1', platform: 'ios' }), /Phase 2/)
  await assert.rejects(() => manager.screenshot({ sessionId: 's1' }), /Phase 2/)
  await manager.openInputBridge({
    streamId: 'st1',
    sessionId: 's1',
    deviceId: 'd1',
    platform: 'ios',
  })
  assert.deepEqual(closedStreams, [{ streamId: 'st1', reason: CLOUD_PHASE1_NOTICE }])

  // Valid PNG IHDR header with 390x844 dimensions.
  const png = Buffer.alloc(24)
  png.writeUInt32BE(0x89504e47, 0)
  png.writeUInt32BE(0x0d0a1a0a, 4)
  png.writeUInt32BE(13, 8)
  png.writeUInt32BE(0x49484452, 12)
  png.writeUInt32BE(390, 16)
  png.writeUInt32BE(844, 20)
  assert.deepEqual(pngDimensions(png), { width: 390, height: 844 })
  assert.deepEqual(pngDimensions(Buffer.from('not a png')), { width: 0, height: 0 })

  const quick = buildAgentQuickStart(
    {
      deviceId: 'UDID-1',
      platform: 'ios',
      name: 'iPhone 16',
      version: 'iOS 18.2',
      physical: false,
      status: 'running',
    } satisfies DeviceInfo,
    '/tmp/agent-device-launcher',
  )
  assert.match(quick, /\/tmp\/agent-device-launcher snapshot -i/)
})

test('agentKey changes when devices flag flips on, and stays backward-compatible when off', () => {
  const base = { connectors: [], effort: null } as unknown as ThreadSpec
  const withDevices = { connectors: [], effort: null, devices: true } as unknown as ThreadSpec
  assert.equal(agentKey(base), JSON.stringify([null, [], undefined]))
  assert.notEqual(agentKey(base), agentKey(withDevices))
})
