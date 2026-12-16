import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runChanged, startedElsewhere } from '../lib/turn-run'

test("a teammate's first turn on another harness than its own is marked", () => {
  const own = { harness: 'claude_code', model: null }
  assert.equal(
    startedElsewhere(own, { harness: 'codex', model: 'gpt-6.3-astra', effort: 'high' }),
    true,
  )
})

test("a first turn on another model of the teammate's harness is marked, its Default as the model it runs", () => {
  // A Codex teammate on Default asks for CODEX_DEFAULT_MODEL.
  const own = { harness: 'codex', model: null }
  assert.equal(startedElsewhere(own, { harness: 'codex', model: 'gpt-6.3-astra' }), true)
  assert.equal(startedElsewhere(own, { harness: 'codex', model: 'gpt-6.2-sol' }), false)
  const named = { harness: 'codex', model: 'gpt-6.3-astra' }
  assert.equal(startedElsewhere(named, { harness: 'codex', model: 'gpt-6.3-astra' }), false)
})

test("Claude Code's Default against a model named for the thread is another; Default on both is not", () => {
  const own = { harness: 'claude_code', model: null }
  assert.equal(startedElsewhere(own, { harness: 'claude_code', model: 'claude-opus-5-5' }), true)
  assert.equal(
    startedElsewhere(own, { harness: 'claude_code', model: null, ran: 'claude-opus-5-5-20261101' }),
    false,
  )
})

test('effort alone does not mark a first turn, and nothing shows before its model is known', () => {
  const own = { harness: 'codex', model: 'gpt-6.3-astra' }
  assert.equal(
    startedElsewhere(own, { harness: 'codex', model: 'gpt-6.3-astra', effort: 'max' }),
    false,
  )
  assert.equal(
    startedElsewhere({ harness: 'codex', model: null }, { harness: 'claude_code', model: null }),
    false,
  )
})

test('later turns still compare with the turn before', () => {
  assert.equal(
    runChanged(
      { harness: 'codex', model: 'gpt-6.2-sol' },
      { harness: 'codex', model: 'gpt-6.3-astra' },
    ),
    true,
  )
})
