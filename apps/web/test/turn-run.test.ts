import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runChanged, turnModelLabel } from '../lib/turn-run'

test('a turn reads its model by name, the account’s own once its first stream names it', () => {
  assert.equal(turnModelLabel({ harness: 'claude_code', model: null }), undefined)
  assert.equal(
    turnModelLabel({ harness: 'claude_code', model: null, ran: 'claude-opus-5-5' }),
    turnModelLabel({ harness: 'claude_code', model: 'claude-opus-5-5' }),
  )
  assert.equal(turnModelLabel({ harness: 'pi', model: 'some/unknown' }), 'some/unknown')
})

test('a change shows only for what both turns name', () => {
  const opus = { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'high' as const }
  assert.equal(runChanged(opus, { ...opus }), false)
  assert.equal(runChanged(opus, { ...opus, effort: 'max' }), true)
  // An older runner names no effort.
  assert.equal(
    runChanged({ harness: 'claude_code', model: 'claude-opus-5-5' }, { ...opus, effort: 'max' }),
    false,
  )
  assert.equal(runChanged(opus, { harness: 'codex', model: 'gpt-6.2-sol', effort: 'high' }), true)
  // Default ran the same model: no change; until it names one, nothing shows.
  assert.equal(
    runChanged(opus, {
      harness: 'claude_code',
      model: null,
      ran: 'claude-opus-5-5-20260101',
      effort: 'high',
    }),
    false,
  )
  assert.equal(runChanged(opus, { harness: 'codex', model: null }), false)
  // Codex on a Free plan: Default asks for GPT-6.2 Sol and runs GPT-6 Luna, turn after turn.
  const free = { harness: 'codex', model: 'gpt-6.2-sol', effort: 'medium' as const }
  assert.equal(runChanged({ ...free, ran: 'gpt-6-luna' }, free), false)
  assert.equal(runChanged({ ...free, ran: 'gpt-6-luna' }, { ...free, ran: 'gpt-6-luna' }), false)
})
