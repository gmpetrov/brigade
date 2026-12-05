import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectDevice } from '../lib/device'

test('Windows is told apart from the other devices', () => {
  const chrome = (platform: string) =>
    `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`
  assert.equal(detectDevice(chrome('Windows NT 10.0; Win64; x64')), 'windows')
  assert.equal(detectDevice(chrome('Macintosh; Intel Mac OS X 10_15_7')), 'mac')
  assert.equal(detectDevice(chrome('X11; Linux x86_64')), 'linux')
  // A Chromebook says X11 too: its terminal runs no command until Linux is turned on.
  assert.equal(detectDevice(chrome('X11; CrOS x86_64 14541.0.0')), 'chromeos')
  assert.equal(detectDevice(chrome('Linux; Android 14; Pixel 8')), 'phone')
  assert.equal(detectDevice(chrome('iPhone; CPU iPhone OS 18_0 like Mac OS X')), 'phone')
  // Safari on an iPad in desktop mode says Macintosh: its touch screen tells it apart.
  const safari =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  assert.equal(detectDevice(safari, 5), 'phone')
  assert.equal(detectDevice(safari, 0), 'mac')
})

test("Windows gets Brigade.app's download unless the latest release is older than its runner", async () => {
  const { windowsReadyFrom } = await import('../lib/windows-app')
  assert.equal(windowsReadyFrom('desktop-v0.4.12'), true)
  assert.equal(windowsReadyFrom('desktop-v0.4.5'), false)
  // GitHub did not say (its API refused, or another kind of release): ready, as every desktop
  // release since 0.4.6 runs teammates on Windows.
  assert.equal(windowsReadyFrom(undefined), true)
})
