import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  hasNonLocalIceServers,
  hasRemoteIceCandidate,
  isH264MimeType,
  isPeerConnectionConnected,
  normalizeTouchPoint,
  renderedVideoRect,
} from '../lib/device-stream'

test('renderedVideoRect accounts for object-contain pillarboxing and letterboxing', () => {
  // Portrait iPhone (9:19.5) inside a square 400x400 container -> pillarboxed horizontally.
  const pillar = renderedVideoRect({ left: 100, top: 50, width: 400, height: 400 }, 390, 844)
  assert.ok(Math.abs(pillar.height - 400) < 0.01)
  assert.ok(pillar.width < 200)
  assert.ok(pillar.left > 100)
  assert.equal(pillar.top, 50)

  // Landscape video (16:9) inside a tall 300x600 container -> letterboxed vertically.
  const letter = renderedVideoRect({ left: 0, top: 0, width: 300, height: 600 }, 1600, 900)
  assert.equal(letter.width, 300)
  assert.ok(Math.abs(letter.height - 168.75) < 0.01)
  assert.ok(letter.top > 200)

  // Unknown video size falls back to container box.
  assert.deepEqual(renderedVideoRect({ left: 10, top: 20, width: 300, height: 600 }, 0, 0), {
    left: 10,
    top: 20,
    width: 300,
    height: 600,
  })
})

test('normalizeTouchPoint clamps coordinates and maps accurately inside letterboxed video', () => {
  const container = { left: 0, top: 0, width: 400, height: 400 }
  // 200x400 portrait video centered inside 400x400 container sits at x in [100, 300].
  const center = normalizeTouchPoint(200, 200, container, 200, 400)
  assert.equal(center.x, 0.5)
  assert.equal(center.y, 0.5)

  const leftEdge = normalizeTouchPoint(100, 0, container, 200, 400)
  assert.equal(leftEdge.x, 0)
  assert.equal(leftEdge.y, 0)

  // Outside rendered bounds clamps cleanly to [0, 1].
  const out = normalizeTouchPoint(50, 900, container, 200, 400)
  assert.equal(out.x, 0)
  assert.equal(out.y, 1)
})

test('WebRTC codec and ICE candidate helpers classify H.264 and srflx/relay candidates', () => {
  assert.equal(isH264MimeType('video/H264'), true)
  assert.equal(isH264MimeType('video/vp8'), false)

  const hostOnly = 'v=0\r\na=candidate:1 1 UDP 2122252543 192.168.1.5 51234 typ host\r\n'
  const withSrflx = `${hostOnly}a=candidate:2 1 UDP 1686052607 203.0.113.10 51234 typ srflx raddr 192.168.1.5 rport 51234\r\n`
  const withRelay = `${hostOnly}a=candidate:3 1 UDP 41885439 198.51.100.2 3478 typ relay\r\n`
  assert.equal(hasRemoteIceCandidate(hostOnly), false)
  assert.equal(hasRemoteIceCandidate(withSrflx), true)
  assert.equal(hasRemoteIceCandidate(withRelay), true)

  assert.equal(hasNonLocalIceServers([]), false)
  assert.equal(hasNonLocalIceServers([{ urls: ['stun:stun.cloudflare.com:3478'] }]), true)
  assert.equal(hasNonLocalIceServers([{ urls: 'turns:turn.cloudflare.com:5349' }]), true)

  assert.equal(
    isPeerConnectionConnected({ connectionState: 'connected', iceConnectionState: 'connected' }),
    true,
  )
  assert.equal(
    isPeerConnectionConnected({ connectionState: 'connecting', iceConnectionState: 'connected' }),
    false,
  )
  assert.equal(
    isPeerConnectionConnected({
      connectionState: 'disconnected',
      iceConnectionState: 'disconnected',
    }),
    false,
  )
  assert.equal(
    isPeerConnectionConnected({
      connectionState: undefined as unknown as RTCPeerConnectionState,
      iceConnectionState: 'completed',
    }),
    true,
  )
})
