// A call Brigade keeps waiting for a person's approval (an email to send) returns without its
// result when the connection drops (STILL_WAITING). When the turn then ran out of usage, the
// thread went on on the next account in a new session, told only what was said: it made the
// call again, reworded, and the person had two emails to approve for one reply (Dec 14). The new
// session is now told the calls still waiting. The harness is scripted, the session the runner's
// own (HarnessThread), as in rate-limit.test.ts.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HarnessAgent } from '@ai-sdk/harness/agent'
import type { AgentEvent, ThreadSpec } from '@brigade/contracts'
import { STILL_WAITING } from '../src/connection.js'
import { heldSection, keepHeld, stillWaiting, HELD_KEPT } from '../src/harness/held.js'
import { agentKey, HarnessThread } from '../src/harness/index.js'
import { createLocalSandboxSession } from '../src/harness/local-sandbox.js'

/** Claude's own limit, with when it resets (`|epoch`). */
const OUT_OF_USAGE = 'Claude AI usage limit reached|1764800000'
const EMAIL = { to: ['customer@example.com'], subject: 'Re: Sitemap import', body: 'Hello' }

type Emit = (part: Record<string, unknown>) => void

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0 },
}

/**
 * Claude Code as a thread sees it: its first session sends the email, which comes back as still
 * waiting for a person (`result`), then runs out of usage; the next one answers. What each
 * session was given is kept, in order.
 */
function scripted(heard: string[], result: string) {
  let sessions = 0
  return {
    harnessId: 'scripted',
    specificationVersion: 'harness-v1',
    builtinTools: {},
    supportsBuiltinToolApprovals: true,
    doStart: async ({ sessionId }: { sessionId: string }) => {
      const first = sessions++ === 0
      return {
        sessionId,
        isResume: false,
        doPromptTurn: async ({ emit, prompt }: { emit: Emit; prompt: unknown }) => {
          heard.push(typeof prompt === 'string' ? prompt : JSON.stringify(prompt))
          emit({ type: 'stream-start', modelId: 'scripted' })
          if (first) {
            emit({
              type: 'tool-call',
              toolCallId: 'send-1',
              toolName: 'gmail_send',
              input: JSON.stringify(EMAIL),
              providerExecuted: true,
              dynamic: true,
            })
            emit({
              type: 'tool-result',
              toolCallId: 'send-1',
              toolName: 'gmail_send',
              result: JSON.stringify({ error: `Error: ${result}` }),
              isError: true,
              dynamic: true,
            })
            emit({ type: 'error', error: OUT_OF_USAGE })
            return { submitToolResult: async () => {}, done: Promise.resolve() }
          }
          emit({ type: 'text-start', id: 'r' })
          emit({ type: 'text-delta', id: 'r', delta: 'Waiting on its ticket.' })
          emit({ type: 'text-end', id: 'r' })
          emit({ type: 'finish-step', finishReason: { unified: 'stop', raw: 'stop' }, usage })
          return { submitToolResult: async () => {}, done: Promise.resolve() }
        },
        doContinueTurn: async () => ({ submitToolResult: async () => {}, done: Promise.resolve() }),
        doStop: async () => ({
          type: 'resume-session',
          harnessId: 'scripted',
          specificationVersion: 'harness-v1',
          data: {},
        }),
        doDestroy: async () => {},
      }
    },
  }
}

async function switched(result: string) {
  const dir = await mkdtemp(join(tmpdir(), 'brigade-held-handoff-'))
  const events: AgentEvent[] = []
  const heard: string[] = []
  const spec = {
    sessionId: 'held-handoff',
    starter: true,
    teammate: { id: 'riley', name: 'Riley', harness: 'claude_code', model: null, kind: 'teammate' },
    account: { id: 'first', provider: 'claude_code', source: 'machine' },
    connectors: [],
    fallbacks: [{ id: 'second', provider: 'claude_code', source: 'machine' }],
  } as unknown as ThreadSpec
  const thread = new HarnessThread(
    spec,
    dir,
    dir,
    (event) => events.push(event),
    async () => ({ output: null, attachments: [] }),
    async () => null,
    {} as never,
  )
  const agent = new HarnessAgent({
    harness: scripted(heard, result) as never,
    tools: {},
    permissionMode: 'allow-all',
    sandboxConfig: { workDir: '.' },
  })
  const sandboxes: ReturnType<typeof createLocalSandboxSession>[] = []
  Object.assign(thread, {
    attach: async function (this: { live?: unknown; spec: ThreadSpec }) {
      if (this.live) return this.live
      const sandbox = createLocalSandboxSession({
        id: `held-handoff-${sandboxes.length}`,
        workingDirectory: dir,
        port: 0,
        env: {},
      })
      sandboxes.push(sandbox)
      const session = await agent.createSession({ sandboxSession: sandbox })
      this.live = {
        agent,
        session,
        sandbox,
        account: this.spec.account,
        credentials: { cleanup: async () => {} },
        made: agentKey(spec),
        harness: 'claude_code',
        tools: { digests: {}, changed: [] },
      }
      return this.live
    },
  })
  try {
    const outcome = await thread.run(
      { kind: 'prompt', text: 'Answer the customer' },
      spec,
      new AbortController().signal,
    )
    return { outcome, events, heard }
  } finally {
    for (const sandbox of sandboxes) await Promise.resolve(sandbox.destroy()).catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  }
}

test('a call still waiting for a person is told to the session on the next account', async () => {
  const { outcome, events, heard } = await switched(STILL_WAITING)
  assert.equal(outcome.status, 'idle')
  const moved = events.find((e) => e.type === 'account.switched')
  assert.equal(moved?.type === 'account.switched' && moved.toAccountId, 'second')
  assert.equal(heard.length, 2)
  const handoff = heard[1]!
  assert.match(handoff, /still waiting for a person to approve them/)
  assert.match(handoff, /Do not make any of them again/)
  assert.match(handoff, /- gmail_send \(.+\): .*customer@example\.com.*Re: Sitemap import/)
})

test('a call that failed otherwise is not told as waiting', async () => {
  const { heard } = await switched('Lost the connection to Brigade during this call; try again')
  assert.equal(heard.length, 2)
  assert.doesNotMatch(heard[1]!, /still waiting for a person/)
})

test('kept: once per call, the newest, and not past a week', () => {
  const now = Date.parse('2026-12-14T14:00:00Z')
  const note = (id: string, at = '2026-12-14T13:40:00Z') => ({
    toolCallId: id,
    toolName: 'gmail_send',
    input: EMAIL,
    at,
  })
  assert.deepEqual(
    keepHeld([note('a')], note('a'), now).map((h) => h.toolCallId),
    ['a'],
  )
  let held = keepHeld(undefined, note('old', '2026-12-01T00:00:00Z'), now)
  assert.deepEqual(held, [])
  for (let i = 0; i < HELD_KEPT + 3; i++) held = keepHeld(held, note(`c${i}`), now)
  assert.equal(held.length, HELD_KEPT)
  assert.equal(held.at(-1)!.toolCallId, `c${HELD_KEPT + 2}`)
  assert.equal(heldSection([], now), undefined)
  assert.ok(stillWaiting(JSON.stringify({ error: `Error: ${STILL_WAITING}` })))
  assert.ok(!stillWaiting('Lost the connection to Brigade during this call; try again'))
})
