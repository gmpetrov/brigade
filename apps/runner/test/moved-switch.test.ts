// A thread that once moved to this computer keeps its spec's `moved` for good; the runner takes it
// in once (arrive: a new session told what was said up to the move) and notes so (movedAt). A move
// to another account (out of usage) forgot that note: the next turn took the old move in again and
// started over from the conversation as it was at the move, hours of work since forgotten. A
// teammate then answered about long-done work instead of the person's message.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HarnessAgent } from '@ai-sdk/harness/agent'
import type { AgentEvent, ThreadSpec } from '@brigade/contracts'
import { agentKey, HarnessThread } from '../src/harness/index.js'
import { createLocalSandboxSession } from '../src/harness/local-sandbox.js'

const OUT_OF_USAGE = 'Claude AI usage limit reached|1764800000'
const MOVED = { at: '2026-12-12T15:00:00.000Z', from: 'the cloud computer' }

type Emit = (part: Record<string, unknown>) => void

/** Every turn refused for want of usage, as all of a member's accounts were. */
const exhausted = {
  harnessId: 'scripted',
  specificationVersion: 'harness-v1',
  builtinTools: {},
  supportsBuiltinToolApprovals: true,
  doStart: async ({ sessionId }: { sessionId: string }) => ({
    sessionId,
    isResume: false,
    doPromptTurn: async ({ emit }: { emit: Emit }) => {
      emit({ type: 'stream-start', modelId: 'claude' })
      emit({ type: 'error', error: OUT_OF_USAGE })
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
  }),
}

async function turn(dir: string, spec: ThreadSpec, fetched: string[]) {
  const thread = new HarnessThread(
    spec,
    dir,
    dir,
    (_event: AgentEvent) => {},
    async () => ({ output: null, attachments: [] }),
    async () => null,
    {
      conversation: async (sessionId: string) => {
        fetched.push(sessionId)
        return [{ role: 'user', text: 'What was said before the move' }]
      },
    } as never,
  )
  const agent = new HarnessAgent({
    harness: exhausted as never,
    tools: {},
    permissionMode: 'allow-all',
    sandboxConfig: { workDir: '.' },
  })
  const sandboxes: ReturnType<typeof createLocalSandboxSession>[] = []
  Object.assign(thread, {
    attach: async function (this: { live?: unknown; spec: ThreadSpec }) {
      if (this.live) return this.live
      const sandbox = createLocalSandboxSession({
        id: `moved-switch-${sandboxes.length}`,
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
    return await thread.run(
      { kind: 'prompt', text: 'The latest request' },
      spec,
      new AbortController().signal,
    )
  } finally {
    for (const sandbox of sandboxes) await Promise.resolve(sandbox.destroy()).catch(() => undefined)
  }
}

test('a move to another account keeps the thread’s arrival taken in: its work since is not forgotten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brigade-moved-switch-'))
  try {
    const spec = {
      sessionId: 'moved-switch',
      starter: true,
      teammate: {
        id: 'riley',
        name: 'Riley',
        harness: 'claude_code',
        model: null,
        kind: 'teammate',
      },
      account: { id: 'first', provider: 'claude_code', source: 'machine' },
      connectors: [],
      fallbacks: [{ id: 'second', provider: 'claude_code', source: 'machine' }],
      moved: MOVED,
    } as unknown as ThreadSpec
    // Arrived long ago, and much said since.
    await writeFile(
      join(dir, 'moved-switch.json'),
      JSON.stringify({
        accountId: 'first',
        movedAt: MOVED.at,
        transcript: [{ role: 'assistant', text: 'Work done since the move' }],
      }),
    )
    const fetched: string[] = []
    // Out of usage on the first account, then on the fallback: paused.
    assert.deepEqual(await turn(dir, spec, fetched), { status: 'paused' })
    const saved = JSON.parse(await readFile(join(dir, 'moved-switch.json'), 'utf8'))
    assert.equal(saved.accountId, 'second')
    assert.equal(saved.movedAt, MOVED.at)
    // Usage back: the next turn, on the account the API picks, goes on from the work since.
    await turn(
      dir,
      {
        ...spec,
        account: { id: 'second', provider: 'claude_code', source: 'machine' },
        fallbacks: [],
      } as unknown as ThreadSpec,
      fetched,
    )
    assert.deepEqual(fetched, [])
    const after = JSON.parse(await readFile(join(dir, 'moved-switch.json'), 'utf8'))
    assert.ok(after.transcript.some((t: { text: string }) => t.text === 'Work done since the move'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
