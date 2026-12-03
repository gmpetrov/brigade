import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BrowserExclusiveLock,
  browserMcpServer,
  idleBrowsers,
  isBrowserTool,
  stopIdle,
} from '../src/browsers.js'
import { chromeLogErrors } from '../src/chrome-log.js'
import { profileUser } from '../src/teammates.js'

const MIN = 60_000

test('browser tools, as each harness names them, start the browser; others do not', () => {
  assert.equal(isBrowserTool('mcp__browser__browser_navigate'), true)
  assert.equal(isBrowserTool('browser.browser_snapshot'), true)
  assert.equal(isBrowserTool('browser_click'), true)
  assert.equal(isBrowserTool('mcp__harness-tools__start_preview'), false)
  assert.equal(isBrowserTool('Bash'), false)
  assert.equal(isBrowserTool('mcp__harness-tools__fill_credential'), false)
})

test('a browser nobody used for the idle time is stopped, one in use is not', () => {
  const used = new Map([
    ['bt-a', 0],
    ['bt-b', 10 * MIN],
  ])
  assert.deepEqual(
    idleBrowsers(['bt-a', 'bt-b'], used, 15 * MIN, () => false, 15 * MIN),
    ['bt-a'],
  )
  // Used again since: it stays.
  used.set('bt-a', 14 * MIN)
  assert.deepEqual(
    idleBrowsers(['bt-a', 'bt-b'], used, 16 * MIN, () => false, 15 * MIN),
    [],
  )
})

test('a browser the runner never saw used is counted from when it first sees it', () => {
  const used = new Map<string, number>()
  assert.deepEqual(
    idleBrowsers(['bt-a'], used, 100 * MIN, () => false, 15 * MIN),
    [],
  )
  assert.equal(used.get('bt-a'), 100 * MIN)
  assert.deepEqual(
    idleBrowsers(['bt-a'], used, 115 * MIN, () => false, 15 * MIN),
    ['bt-a'],
  )
})

test('a browser a person has control of is never idle, and is counted from when they hand back', () => {
  const used = new Map([['bt-a', 0]])
  let controlled = true
  assert.deepEqual(
    idleBrowsers(['bt-a'], used, 60 * MIN, () => controlled, 15 * MIN),
    [],
  )
  controlled = false
  assert.deepEqual(
    idleBrowsers(['bt-a'], used, 70 * MIN, () => controlled, 15 * MIN),
    [],
  )
  assert.deepEqual(
    idleBrowsers(['bt-a'], used, 75 * MIN, () => controlled, 15 * MIN),
    ['bt-a'],
  )
})

test('a stopped browser is forgotten', () => {
  const used = new Map([['bt-a', 0]])
  assert.deepEqual(
    idleBrowsers([], used, 60 * MIN, () => false, 15 * MIN),
    [],
  )
  assert.equal(used.has('bt-a'), false)
})

test("Chrome's last errors, without the ones repeated inside later ones", () => {
  const log = [
    '[1:2:0101/000000.000:INFO:x.cc(1)] fine',
    '[1:2:0101/000000.000:ERROR:ozone.cc(10)] Missing X server or $DISPLAY',
    '[1:2:0101/000000.000:ERROR:browser.cc(20)] Unable to show message box: Missing X server or $DISPLAY',
    '[1:2:0101/000000.000:FATAL:main.cc(30)] The platform failed to initialize.  Exiting.',
  ].join('\n')
  assert.equal(
    chromeLogErrors(log),
    'Missing X server or $DISPLAY / The platform failed to initialize.  Exiting.',
  )
  assert.equal(chromeLogErrors(''), '')
})

test('a browser used or taken control of while another one stops is not stopped', async () => {
  let clock = 20 * MIN
  const used = new Map([
    ['bt-a', 0],
    ['bt-b', 0],
    ['bt-c', 0],
  ])
  const controlled = new Set<string>()
  const stopped: string[] = []
  await stopIdle(
    ['bt-a', 'bt-b', 'bt-c'],
    used,
    (user) => controlled.has(user),
    async (user) => {
      stopped.push(user)
      // The stop takes a while: meanwhile b is used, and a person takes control of c.
      clock += 10_000
      used.set('bt-b', clock)
      controlled.add('bt-c')
    },
    () => clock,
    15 * MIN,
  )
  assert.deepEqual(stopped, ['bt-a'])
})

test('profileUser formats shared browser profile Linux users with bp- prefix', () => {
  assert.equal(profileUser('cm123abc'), 'bp-cm123abc')
  assert.throws(() => profileUser(''), /Invalid browser profile id/)
})

test('browserMcpServer builds direct and shared socket args', () => {
  const direct = browserMcpServer(21000, '/home/bt-a/.browser-tabs/s1.json', { lazy: true })
  assert.equal(direct.args[1], '21000')
  assert.match(direct.lazy ?? '', /direct$/)

  const shared = browserMcpServer(
    { socket: '/run/brigade-browser/s1/bt-a/cdp.sock' },
    '/home/bt-a/.browser-tabs/s1.json',
    { lazy: true },
  )
  assert.equal(shared.args[1], '--socket')
  assert.equal(shared.args[2], '/run/brigade-browser/s1/bt-a/cdp.sock')
  assert.match(shared.lazy ?? '', /socket$/)
})

test('BrowserExclusiveLock serializes threads and wakes the next waiter on release', async () => {
  const writes: Array<[string, string | null]> = []
  const lock = new BrowserExclusiveLock(async (profileId, sessionId) => {
    writes.push([profileId, sessionId])
  })
  await lock.acquire('p1', 's1')
  assert.equal(lock.holder('p1'), 's1')
  // Re-acquiring for the same session is a no-op.
  await lock.acquire('p1', 's1')
  // Releasing by a non-holder does nothing.
  lock.release('p1', 's2')
  assert.equal(lock.holder('p1'), 's1')

  let s2Acquired = false
  const waiting = lock.acquire('p1', 's2', 1000).then(() => {
    s2Acquired = true
  })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(s2Acquired, false)

  lock.release('p1', 's1')
  await waiting
  assert.equal(s2Acquired, true)
  assert.equal(lock.holder('p1'), 's2')

  // A third session times out while s2 holds the lock.
  await assert.rejects(() => lock.acquire('p1', 's3', 30), /one thread at a time/)
  lock.release('p1', 's2')
  assert.equal(lock.holder('p1'), undefined)
  assert.deepEqual(writes[writes.length - 1], ['p1', null])
})
