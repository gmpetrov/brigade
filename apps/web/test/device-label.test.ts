import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deviceOsLabel } from '../lib/device-label'

test('device OS label does not repeat the platform', () => {
  assert.equal(deviceOsLabel('ios', 'iOS 27.0'), 'iOS 27.0')
  assert.equal(deviceOsLabel('ios', '27.0'), 'iOS 27.0')
  assert.equal(deviceOsLabel('android', 'Android'), 'Android')
  assert.equal(deviceOsLabel('android', '15'), 'Android 15')
  assert.equal(deviceOsLabel('ios', undefined), 'iOS')
})
