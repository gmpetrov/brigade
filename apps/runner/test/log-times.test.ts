import assert from 'node:assert/strict'
import { test } from 'node:test'
import { needsTimes, stampLogs } from '../src/log-times.js'

// Brigade.app writes the runner's output to ~/.brigade/logs/runner.log as it comes: each line
// carries its time, so a hang can be placed (on Nov 28 one could not).

test('each line starts with its time; a format string stays one', () => {
  const lines: unknown[][] = []
  const target = {
    log: (...args: unknown[]) => void lines.push(args),
    info: (...args: unknown[]) => void lines.push(args),
    warn: (...args: unknown[]) => void lines.push(args),
    error: (...args: unknown[]) => void lines.push(args),
    debug: (...args: unknown[]) => void lines.push(args),
  }
  stampLogs(target as unknown as Console, () => new Date('2026-11-28T12:08:57.837Z'))
  target.warn('thread %s: stuck', 'abc')
  target.error(new Error('boom'))
  assert.deepEqual(lines[0], ['2026-11-28T12:08:57.837Z thread %s: stuck', 'abc'])
  assert.equal(lines[1]![0], '2026-11-28T12:08:57.837Z')
  assert.ok(lines[1]![1] instanceof Error)
})

test('only where nothing stamps the lines already: not the journal, not a terminal', () => {
  assert.equal(needsTimes({}, false), true)
  assert.equal(needsTimes({ JOURNAL_STREAM: '8:12345' }, false), false)
  assert.equal(needsTimes({}, true), false)
})
