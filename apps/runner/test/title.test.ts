// Naming a new thread (title.ts): which model each harness uses, and parsing the reply.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTitle, TITLE_MODEL, titleModel, titlePrompt } from '../src/title.js'

test('titleModel picks the login’s small model on Claude/Codex, the thread’s own model at low effort on Antigravity, and none on OpenRouter/endpoints', () => {
  assert.equal(titleModel('claude_code', null), TITLE_MODEL.claude_code)
  assert.equal(titleModel('claude_code', 'claude-opus-5-5'), TITLE_MODEL.claude_code)
  assert.equal(titleModel('codex', null), TITLE_MODEL.codex)
  assert.equal(titleModel('codex', 'gpt-6.2-sol'), TITLE_MODEL.codex)

  // Pi follows its model's login: Claude/Codex use their small models, OpenRouter/endpoints use none.
  assert.equal(titleModel('pi', 'claude-opus-5-5'), TITLE_MODEL.claude_code)
  assert.equal(titleModel('pi', 'gpt-6.2-sol'), TITLE_MODEL.codex)
  assert.equal(titleModel('pi', 'openrouter/google/gemini-4-argon'), undefined)
  assert.equal(titleModel('pi', 'endpoint/acct_1/llama-4'), undefined)

  // Antigravity: Google offers different Gemini models per account, so title runs use the
  // thread's own model at low effort rather than a hardcoded model id.
  assert.equal(TITLE_MODEL.antigravity, undefined)
  assert.equal(titleModel('antigravity', 'gemini-4-neon'), 'gemini-4-neon-low')
  assert.equal(titleModel('antigravity', 'gemini-3.8-flash'), 'gemini-3.8-flash-low')
  assert.equal(titleModel('antigravity', null), 'gemini-3.8-flash-low')
})

test('parseTitle strips formatting and ignores empty or overly long answers', () => {
  assert.equal(parseTitle('Renommage des threads Gemini.'), 'Renommage des threads Gemini')
  assert.equal(parseTitle('Title: "**Fix Gemini thread titles**"'), 'Fix Gemini thread titles')
  assert.equal(parseTitle('\n  First line\nSecond line\n'), 'First line')
  assert.equal(parseTitle('   '), undefined)
  assert.equal(parseTitle('a'.repeat(61)), undefined)
})

test('titlePrompt converts mentions to plain text and trims whitespace', () => {
  const prompt = titlePrompt('  @[Neon](teammate:tm_1) fix this bug  ')
  assert.match(prompt, /Message:\n@Neon fix this bug$/)
})
