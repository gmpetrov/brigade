import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SequencedEvent } from '@brigade/contracts'
import { threadDevices } from '../lib/thread-devices'

const changed = (
  seq: number,
  deviceId: string,
  status: 'starting' | 'running' | 'failed' | 'stopped',
  platform: 'ios' | 'android' = 'android',
  name = 'Pixel_9_Pro',
) =>
  ({
    seq,
    event: {
      type: 'device.changed',
      at: new Date(0).toISOString(),
      deviceId,
      platform,
      name,
      status,
    },
  }) as unknown as SequencedEvent

test('an emulator that came up under its serial replaces the one starting under its AVD name', () => {
  const devices = threadDevices([
    changed(1, 'Pixel_9_Pro', 'starting'),
    changed(2, 'emulator-5554', 'running'),
  ])
  assert.deepEqual([...devices.keys()], ['emulator-5554'])
  assert.equal(devices.get('emulator-5554')?.startedAs, 'Pixel_9_Pro')
})

test('the same id starting then running, and two iOS simulators of one name, stay as they are', () => {
  const devices = threadDevices([
    changed(1, 'emulator-5554', 'starting'),
    changed(2, 'emulator-5554', 'running'),
    changed(3, 'A', 'starting', 'ios', 'iPhone 17 Pro'),
    changed(4, 'B', 'running', 'ios', 'iPhone 17 Pro'),
  ])
  assert.deepEqual([...devices.keys()], ['emulator-5554', 'A', 'B'])
  assert.equal(devices.get('emulator-5554')?.startedAs, undefined)
  assert.equal(devices.get('A')?.status, 'starting')
})

test('another emulator coming up leaves one starting under another name', () => {
  const devices = threadDevices([
    changed(1, 'Pixel_9_Pro', 'starting'),
    changed(2, 'emulator-5556', 'running', 'android', 'Pixel_8'),
  ])
  assert.deepEqual([...devices.keys()], ['Pixel_9_Pro', 'emulator-5556'])
})
