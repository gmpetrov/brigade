import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StartThread, UpdateThread } from '../dist/api.js'
import { effortLabel, EFFORTS } from '../dist/models.js'
import { Effort } from '../dist/runner.js'

test('every effort the harnesses take has a label, and none is Default', () => {
  assert.deepEqual(
    EFFORTS.map((e) => e.id),
    Effort.options,
  )
  assert.equal(effortLabel('xhigh'), 'Extra high')
  assert.equal(effortLabel(null), 'Default')
})

test('a thread changes its effort, or goes back to the default', () => {
  assert.deepEqual(UpdateThread.parse({ effort: 'max' }), { effort: 'max' })
  assert.deepEqual(UpdateThread.parse({ effort: null }), { effort: null })
  assert.deepEqual(UpdateThread.parse({}), {})
  assert.equal(UpdateThread.safeParse({ effort: 'ultra' }).success, false)
})

test('a new thread may start with an effort', () => {
  const base = { teammateId: 't', computerId: 'c', text: 'hi' }
  assert.equal(StartThread.parse({ ...base, effort: 'high' }).effort, 'high')
  assert.equal(StartThread.parse(base).effort, undefined)
})

test("Default sits on the model's own level, Medium when it is not known", async () => {
  const { defaultEffort } = await import('../dist/models.js')
  assert.equal(defaultEffort('claude_code', 'claude-opus-5-5'), 'medium')
  assert.equal(defaultEffort('claude_code', 'claude-fable-5-2'), 'high')
  assert.equal(defaultEffort('claude_code', 'claude-fable-5-1'), 'high')
  // On Default, Claude Code runs the account's own model: not known here.
  assert.equal(defaultEffort('claude_code', null), 'medium')
  // On Default, Codex runs GPT-6.2 Sol, whose level OpenAI doesn't publish.
  assert.equal(defaultEffort('codex', null), 'medium')
  assert.equal(defaultEffort('codex', 'gpt-6-astra'), 'medium')
  assert.equal(defaultEffort('codex', 'gpt-6.1-sol'), 'medium')
})

test("a thread picks one of its teammate's models on the same login, or goes back to its own", async () => {
  const { threadModel, threadModels } = await import('../dist/models.js')
  assert.deepEqual(UpdateThread.parse({ model: 'claude-haiku-5-5' }), { model: 'claude-haiku-5-5' })
  assert.deepEqual(UpdateThread.parse({ model: null }), { model: null })
  const base = { teammateId: 't', computerId: 'c', text: 'hi' }
  assert.equal(StartThread.parse({ ...base, model: 'gpt-6.2-sol' }).model, 'gpt-6.2-sol')
  // Claude Code: Claude's models only; Pi on a Claude model: Claude's too, never GPT's login.
  const claude = threadModels('claude_code', null).map((m) => m.id)
  assert.ok(claude.includes('claude-haiku-5-5'))
  assert.ok(!claude.some((id) => id.startsWith('gpt-')))
  const pi = threadModels('pi', 'claude-opus-5-5').map((m) => m.id)
  assert.ok(pi.includes('claude-haiku-5-5'))
  assert.ok(!pi.some((id) => id.startsWith('gpt-')))
  // Pi on Default runs Opus, on a Claude login.
  assert.ok(!threadModels('pi', null).some((m) => m.id.startsWith('gpt-')))
  // Runs the thread's model while the teammate can, else its own (moved to Codex since).
  assert.equal(threadModel('claude_code', null, 'claude-haiku-5-5'), 'claude-haiku-5-5')
  assert.equal(threadModel('codex', 'gpt-6.2-sol', 'claude-haiku-5-5'), 'gpt-6.2-sol')
  assert.equal(threadModel('pi', 'claude-opus-5-5', 'gpt-6.2-sol'), 'claude-opus-5-5')
  assert.equal(threadModel('claude_code', 'claude-opus-5-5', null), 'claude-opus-5-5')
})
