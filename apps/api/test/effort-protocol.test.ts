import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EFFORT_PROTOCOL } from '@brigade/contracts'

// Ultra and Persistent reach only runners that know them (EFFORT_PROTOCOL): an older runner's spec
// would refuse them, so it gets Max. No database: runnerEffort is a pure function.
process.env.DATABASE_URL ??= 'postgresql://localhost:1/none'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
const { runnerEffort } = await import('../src/thread-spec.js')

test('Ultra and Persistent go to runners that know them, Max to older ones', () => {
  for (const effort of ['ultra', 'persistent'] as const) {
    assert.equal(runnerEffort(effort, EFFORT_PROTOCOL), effort)
    assert.equal(runnerEffort(effort, EFFORT_PROTOCOL - 1), 'max')
    // A runner whose protocol is not known yet passes, as the spec's other gates.
    assert.equal(runnerEffort(effort, undefined), effort)
  }
  assert.equal(runnerEffort('xhigh', EFFORT_PROTOCOL - 1), 'xhigh')
  assert.equal(runnerEffort(null, EFFORT_PROTOCOL - 1), null)
})
