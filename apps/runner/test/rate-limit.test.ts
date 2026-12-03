// A third-party endpoint behind Claude Code (Qwen, say) answers a rate limit as an exhausted
// account would, without saying when it ends, and is fine again within the hour: such a thread
// paused at once, waiting on a person each time. While Threads has tries left for it, the turn
// fails instead, saying what the provider said, for Threads to try it again later (retry.test.ts);
// then, and for a limit that says when it resets, it pauses as before, keeping the provider's words.
// The harness is scripted, the session the runner's own (HarnessThread), as in codex-plan.test.ts.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HarnessAgent } from '@ai-sdk/harness/agent'
import { type AgentEvent, RATE_LIMITED, retriedOnItsOwn, type ThreadSpec } from '@brigade/contracts'
import { agentKey, HarnessThread } from '../src/harness/index.js'
import { createLocalSandboxSession } from '../src/harness/local-sandbox.js'

const LIMITED = 'API Error: 429 Too many requests, please slow down'
/** Claude's own limit, with when it resets (`|epoch`). */
const OUT_OF_USAGE = 'Claude AI usage limit reached|1764800000'

type Emit = (part: Record<string, unknown>) => void

/** Claude Code as a thread sees it, its every turn refused with `error`. */
function refusing(error: string) {
  return {
    harnessId: 'scripted',
    specificationVersion: 'harness-v1',
    builtinTools: {},
    supportsBuiltinToolApprovals: true,
    doStart: async ({ sessionId }: { sessionId: string }) => ({
      sessionId,
      isResume: false,
      doPromptTurn: async ({ emit }: { emit: Emit }) => {
        emit({ type: 'stream-start', modelId: 'qwen3.7-plus' })
        emit({ type: 'error', error })
        return { submitToolResult: async () => {}, done: Promise.resolve() }
      },
      doContinueTurn: async () => ({ submitToolResult: async () => {}, done: Promise.resolve() }),
      // Parked, as a paused or limited thread is: its conversation kept for the next try.
      doStop: async () => ({
        type: 'resume-session',
        harnessId: 'scripted',
        specificationVersion: 'harness-v1',
        data: {},
      }),
      doDestroy: async () => {},
    }),
  }
}

async function limited(error: string, retryLimits: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'brigade-rate-limit-'))
  const events: AgentEvent[] = []
  const spec = {
    sessionId: 'rate-limit',
    starter: true,
    teammate: { id: 'chief', name: 'Chief', harness: 'claude_code', model: null, kind: 'teammate' },
    account: { id: 'third-party', provider: 'claude_code', source: 'machine' },
    connectors: [],
    fallbacks: [],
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
    harness: refusing(error) as never,
    tools: {},
    permissionMode: 'allow-all',
    sandboxConfig: { workDir: '.' },
  })
  const sandboxes: ReturnType<typeof createLocalSandboxSession>[] = []
  Object.assign(thread, {
    attach: async function (this: { live?: unknown }) {
      if (this.live) return this.live
      const sandbox = createLocalSandboxSession({
        id: `rate-limit-${sandboxes.length}`,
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
        account: spec.account,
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
      { kind: 'prompt', text: 'Go' },
      spec,
      new AbortController().signal,
      { retryLimits },
    )
    return { outcome, events }
  } finally {
    for (const sandbox of sandboxes) await Promise.resolve(sandbox.destroy()).catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  }
}

const pauses = (events: AgentEvent[]) => events.filter((e) => e.type === 'account.switched')
const errors = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === 'error' ? [e.message] : []))

test('a limit with no end, tries left: the turn fails saying what the provider said, and pauses not', async () => {
  const { outcome, events } = await limited(LIMITED, true)
  assert.equal(outcome.status, 'failed')
  assert.equal(outcome.error, `Rate limited by the account's provider: ${LIMITED}`)
  assert.match(outcome.error!, RATE_LIMITED)
  // Threads tries it again on its own, and the API counts it as waiting on nobody meanwhile.
  assert.ok(retriedOnItsOwn(outcome.error!))
  assert.deepEqual(errors(events), [outcome.error])
  assert.deepEqual(pauses(events), [])
})

test('a limit with no end, no tries left: the thread pauses, with the provider’s words', async () => {
  const { outcome, events } = await limited(LIMITED, false)
  assert.deepEqual(outcome, { status: 'paused' })
  assert.deepEqual(errors(events), [])
  const [pause] = pauses(events)
  assert.equal(pause?.type === 'account.switched' && pause.resetsAt, null)
  assert.equal(pause?.type === 'account.switched' && pause.message, LIMITED)
})

test('a limit that says when it resets pauses at once, tries left or not', async () => {
  const { outcome, events } = await limited(OUT_OF_USAGE, true)
  assert.deepEqual(outcome, { status: 'paused' })
  assert.deepEqual(errors(events), [])
  const [pause] = pauses(events)
  assert.equal(
    pause?.type === 'account.switched' && pause.resetsAt,
    new Date(1764800000 * 1000).toISOString(),
  )
  assert.equal(pause?.type === 'account.switched' && pause.message, OUT_OF_USAGE)
})
