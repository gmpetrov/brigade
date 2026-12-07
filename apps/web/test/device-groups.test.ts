import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeviceSummary } from '@brigade/contracts'
import { groupDevices } from '../lib/device-groups'

const sim = (
  id: string,
  name: string,
  version: string,
  extra: Partial<DeviceSummary> = {},
): DeviceSummary => ({
  id,
  name,
  platform: 'ios',
  version,
  booted: false,
  physical: false,
  ...extra,
})

test('running first, used ones next, untouched simulators folded one row per model', () => {
  const groups = groupDevices([
    sim('a', 'iPhone 17', 'iOS 27.0', { booted: true, recent: true }),
    sim('b', 'iPhone 11', 'iOS 18.1', { recent: true }),
    sim('c', 'iPhone 17', 'iOS 26.0', { recent: false }),
    sim('d', 'iPhone 17', 'iOS 26.3', { recent: false }),
    sim('e', 'iPad Air', 'iOS 27.0', { recent: false }),
    { ...sim('p', 'Pixel_9_Pro', 'Android 16', { recent: true }), platform: 'android' },
  ])
  assert.deepEqual(
    groups.running.map((d) => d.id),
    ['a'],
  )
  assert.deepEqual(
    groups.recent.map((d) => d.id),
    ['b', 'p'],
  )
  assert.equal(groups.moreCount, 3)
  assert.deepEqual(
    groups.more.map((m) => [m.name, m.versions.map((v) => v.id)]),
    [
      ['iPhone 17', ['d', 'c']],
      ['iPad Air', ['e']],
    ],
  )
})

test('a runner that cannot tell used devices apart lists them all, as before', () => {
  const groups = groupDevices([sim('a', 'iPhone 17', 'iOS 27.0'), sim('b', 'iPad', 'iOS 26.3')])
  assert.equal(groups.recent.length, 2)
  assert.equal(groups.more.length, 0)
})
