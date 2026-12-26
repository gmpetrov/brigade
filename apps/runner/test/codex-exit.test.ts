// Codex's app-server exiting during a turn: what it last wrote says why. It was dropped, and the
// thread showed `{"name":"Error","message":"Codex app-server exited (code 1…","stack":…}`.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { EventMapper, errorMessage } from '../src/harness/events.js'
import { codexBridgeTurn } from './fixtures/codex-bridge.js'

/** What people read of a turn whose app-server wrote this, then exited with code 1. */
async function exitWith(stderr: string, env: Record<string, string> = {}) {
  const turn = await codexBridgeTurn({ env: { FAKE_CODEX_EXIT: stderr, ...env } })
  assert.ok(turn.error, 'the turn fails')
  return errorMessage(JSON.parse(turn.error))
}

test(
  "an exit gives Codex's last words, in a message people can read",
  { timeout: 60_000 },
  async () => {
    const message = await exitWith('starting\n\x1b[31mError:\x1b[0m failed to open state DB\n')
    assert.equal(
      message,
      'Codex stopped unexpectedly (exit code 1). Try again. If it keeps happening, contact Brigade support with this message.' +
        "\n\nCodex's last output:\nstarting\nError: failed to open state DB",
    )
  },
)

test('its secrets, emails and home folders are removed first', { timeout: 60_000 }, async () => {
  const jwt = `eyJ${'a'.repeat(20)}.eyJ${'b'.repeat(20)}.${'c'.repeat(20)}`
  const secrets = [
    'sk-proj-abcdefgh12345678',
    jwt,
    'opaque-bearer-value',
    'refreshvalue',
    'hunter2pass',
    'someone@example.com',
    'plain-env-value',
    'querysecret',
    'urlpassword',
    'session=abc',
    'a1'.repeat(24),
    'janedoe',
    'johndoe',
    'mscott',
    homedir(),
  ]
  const message = await exitWith(
    [
      `key ${secrets[0]} jwt ${jwt}`,
      `Authorization: Bearer opaque-bearer-value`,
      `sent with bearer opaque-bearer-value`,
      `{"refresh_token":"refreshvalue","password": "hunter2pass"}`,
      `signed in as someone@example.com`,
      `value plain-env-value`,
      `GET https://user:urlpassword@example.com/v1?code=querysecret`,
      `cookie: session=abc; other=1`,
      `id ${'a1'.repeat(24)}`,
      `/Users/janedoe/.codex/config.toml /home/johndoe/x C:\\Users\\mscott\\.codex`,
      `${homedir()}/.codex/state_5.sqlite`,
      'Error: Missing optional dependency @openai/codex-darwin-arm64',
    ].join('\n'),
    { MY_SERVICE_TOKEN: 'plain-env-value' },
  )
  for (const secret of secrets) assert.ok(!message.includes(secret), `kept ${secret}: ${message}`)
  // What says why stays.
  assert.match(message, /~\/\.codex\/config\.toml/)
  assert.match(message, /Missing optional dependency @openai\/codex-darwin-arm64$/)
})

test(
  'only the end of a long output is kept, from the start of a line',
  { timeout: 60_000 },
  async () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i} of the log`)
    const message = await exitWith(`${lines.join('\n')}\nError: last\n`)
    assert.ok(message.length < 2400, String(message.length))
    assert.match(message, /Codex's last output:\nline \d+ of the log\n/)
    assert.match(message, /Error: last$/)
  },
)

test('an exit without a word, or on a signal, still reads as one', () => {
  const exit = (message: string) => errorMessage({ name: 'Error', message, stack: 'Error\n  at x' })
  assert.match(
    exit('Codex app-server exited (code 1, signal null).'),
    /\(exit code 1\).* Codex gave no reason\.$/,
  )
  assert.match(
    exit('Codex app-server exited (code null, signal SIGKILL).'),
    /unexpectedly \(SIGKILL\)\./,
  )
  // Any other error a bridge sends: its message alone.
  assert.equal(exit('something else'), 'something else')
})

test("a log line of Codex's is not taken for the account's limit", () => {
  const events: { type: string }[] = []
  const mapper = new EventMapper((event) => events.push(event))
  const message = 'Codex app-server exited (code 1, signal null).\nERROR usage limit reached'
  mapper.map({ type: 'error', error: { name: 'Error', message, stack: '' } } as never)
  assert.equal(events[0]?.type, 'error')
  assert.equal(mapper.exhausted, undefined)
})
