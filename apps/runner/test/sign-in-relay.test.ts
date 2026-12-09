import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SignInRelay, type SignInMessage } from '../src/sign-in-relay.js'

// A sign-in's link or outcome said while the runner is not connected used to be dropped: the
// member waited on "Installing…" or "Signing in" with nothing coming. It is kept and said once
// the runner is welcomed again; its hello names it meanwhile (waiting), so the API keeps it.
function relay() {
  let connected = true
  const sent: SignInMessage[] = []
  const r = new SignInRelay((message) => {
    if (!connected) return false
    sent.push(message)
    return true
  })
  return { r, sent, connect: (on: boolean) => (connected = on) }
}

const prompt = (loginId: string, url = 'https://auth.openai.com/codex/device'): SignInMessage => ({
  type: 'account.login.prompt',
  loginId,
  url,
  userCode: 'ABCD-1234',
  flow: 'device',
})
const done = (loginId: string, ok = true): SignInMessage => ({
  type: 'account.login.done',
  loginId,
  ok,
})

test('said at once while connected, and nothing kept', () => {
  const { r, sent } = relay()
  r.post(prompt('l1'))
  assert.equal(sent.length, 1)
  assert.deepEqual(r.waiting, [])
})

test('kept while away, the latest only, and said once welcomed again', () => {
  const { r, sent, connect } = relay()
  connect(false)
  r.post({ type: 'account.login.progress', loginId: 'l1', step: 'installing' })
  r.post(prompt('l1'))
  assert.deepEqual(r.waiting, ['l1'])
  connect(true)
  r.flush()
  assert.deepEqual(sent, [prompt('l1')])
  assert.deepEqual(r.waiting, [])
})

test('an outcome kept while away is not replaced by anything after it', () => {
  const { r, sent, connect } = relay()
  connect(false)
  r.post(done('l1'))
  r.post(prompt('l1'))
  connect(true)
  r.flush()
  assert.deepEqual(sent, [done('l1')])
})

test('a word said once connected again makes the one kept from before stale', () => {
  const { r, sent, connect } = relay()
  connect(false)
  r.post(prompt('l1', 'https://example.com/old'))
  connect(true)
  r.post(done('l1'))
  r.flush()
  assert.deepEqual(sent, [done('l1')])
  assert.deepEqual(r.waiting, [])
})

test('what still cannot be said stays for the next welcome', () => {
  const { r, sent, connect } = relay()
  connect(false)
  r.post(done('l1', false))
  r.post(prompt('l2'))
  r.flush()
  assert.deepEqual(sent, [])
  assert.deepEqual(r.waiting.sort(), ['l1', 'l2'])
})
