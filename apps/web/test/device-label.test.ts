import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deviceDisplayName,
  deviceFrameSpec,
  deviceOsLabel,
  fitDeviceFrame,
} from '../lib/device-label'

test('device OS label does not repeat the platform', () => {
  assert.equal(deviceOsLabel('ios', 'iOS 27.0'), 'iOS 27.0')
  assert.equal(deviceOsLabel('ios', '27.0'), 'iOS 27.0')
  assert.equal(deviceOsLabel('android', 'Android'), 'Android')
  assert.equal(deviceOsLabel('android', '15'), 'Android 15')
  assert.equal(deviceOsLabel('ios', undefined), 'iOS')
})

test('deviceDisplayName cleans Android AVD underscores while preserving normal names', () => {
  assert.equal(deviceDisplayName('Pixel_9_Pro'), 'Pixel 9 Pro')
  assert.equal(deviceDisplayName('Pixel_8__API_35'), 'Pixel 8 API 35')
  assert.equal(deviceDisplayName('iPhone 17 Pro'), 'iPhone 17 Pro')
  assert.equal(deviceDisplayName('  iPad Air (M3)  '), 'iPad Air (M3)')
})

test('deviceFrameSpec picks hardware proportions and corner curvature per device family', () => {
  const iphone = deviceFrameSpec('iPhone 17 Pro', 'ios')
  assert.equal(iphone.kind, 'iphone')
  assert.equal(iphone.buttons, 'ios-phone')
  assert.ok(iphone.screenRadiusRatio > 0.1)

  const iphoneSe = deviceFrameSpec('iPhone SE (3rd generation)', 'ios')
  assert.equal(iphoneSe.kind, 'iphone')
  assert.equal(iphoneSe.screenRadiusRatio, 0)

  const ipad = deviceFrameSpec('iPad Pro 13-inch', 'ios')
  assert.equal(ipad.kind, 'ipad')
  assert.equal(ipad.buttons, 'tablet')
  assert.ok(ipad.screenRadiusRatio > 0 && ipad.screenRadiusRatio < 0.06)

  const pixel = deviceFrameSpec('Pixel_9_Pro', 'android')
  assert.equal(pixel.kind, 'android-phone')
  assert.equal(pixel.buttons, 'android-phone')
  assert.ok(pixel.screenRadiusRatio > 0.1)
})

test('fitDeviceFrame fits screen + concentric bezel inside stage with exact video aspect', () => {
  const spec = deviceFrameSpec('Pixel_9_Pro', 'android')
  const framed = fitDeviceFrame({
    stageWidth: 360,
    stageHeight: 680,
    videoWidth: 1280,
    videoHeight: 2856,
    spec,
    framed: true,
  })
  const totalWidth = framed.screenWidth + (framed.shellPadding + framed.glassPadding) * 2
  const totalHeight = framed.screenHeight + (framed.shellPadding + framed.glassPadding) * 2
  assert.ok(totalWidth <= 361, `width ${totalWidth} fits inside 360`)
  assert.ok(totalHeight <= 681, `height ${totalHeight} fits inside 680`)
  assert.equal(framed.outerRadius, framed.screenRadius + framed.shellPadding + framed.glassPadding)
  assert.equal(framed.landscape, false)
  // Screen aspect matches video aspect closely so video fills without letterbox bars.
  assert.ok(Math.abs(framed.screenWidth / framed.screenHeight - 1280 / 2856) < 0.01)

  // Frameless keeps matched screen corner radius with zero bezel padding.
  const frameless = fitDeviceFrame({
    stageWidth: 360,
    stageHeight: 680,
    videoWidth: 1280,
    videoHeight: 2856,
    spec,
    framed: false,
  })
  assert.equal(frameless.shellPadding, 0)
  assert.equal(frameless.glassPadding, 0)
  assert.equal(frameless.outerRadius, frameless.screenRadius)
  assert.ok(frameless.screenRadius > 20)

  // Landscape orientation flips flag and keeps corner radius scaled to short edge.
  const landscape = fitDeviceFrame({
    stageWidth: 680,
    stageHeight: 360,
    videoWidth: 2856,
    videoHeight: 1280,
    spec,
    framed: true,
  })
  assert.equal(landscape.landscape, true)
  assert.ok(landscape.screenWidth > landscape.screenHeight)
  assert.ok(landscape.screenRadius > 20)
})
