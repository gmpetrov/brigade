// A side chat works in its parent's folder (docs/side-panel.md): while only the side chat is at
// work, the parent's folder is in use, so disk tidying never archives it under the running turn
// (Folders asks inUse by the folder's thread, the parent's id).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import type { ThreadSpec } from '@brigade/contracts'

const home = await mkdtemp(join(tmpdir(), 'brigade-side-chat-'))
process.env.BRIGADE_HOME = home
await mkdir(join(home, 'state'), { recursive: true })
const { Threads } = await import('../src/threads.js')

const threads = new Threads({
  concurrency: 4,
  emit: () => undefined,
  folders: {
    arrive: async () => undefined,
    ready: async () => undefined,
    takeNote: async () => '',
    touch: () => undefined,
  },
  previews: { threadBusy: async () => undefined },
  attachments: { deliver: async () => [] },
  context: { memoryFor: () => ({ workspace: '', teammate: '' }) },
  memoryRoom: async () => true,
} as unknown as ConstructorParameters<typeof Threads>[0])

let end: (() => void) | undefined
const seats: { parkTimer?: NodeJS.Timeout; harness: { active: boolean } }[] = []
;(threads as unknown as { harness: (thread: unknown, spec: ThreadSpec) => unknown }).harness = (
  _,
  spec,
) => {
  const seat = {
    harness: {
      active: false,
      run: async () => {
        seat.harness.active = true
        await new Promise<void>((resolve) => (end = resolve))
        seat.harness.active = false
        return { status: 'idle' }
      },
      park: async () => undefined,
      backup: async () => undefined,
      awaitingPerson: async () => false,
      holdsMessages: async () => false,
      decidesNothing: () => false,
      awaitsApproval: async () => true,
      holdsAnswer: () => false,
      keepsAnswer: async () => false,
      answersToGive: async () => [],
    },
    folder: { key: `${spec.sessionId}-mark`, workDir: join(home, 'parent') },
    parkTimer: undefined,
    turn: [],
    waiting: false,
    told: new Set(),
    background: [],
  }
  seats.push(seat)
  return seat
}

test.after(async () => {
  for (const thread of (
    threads as unknown as { threads: Map<string, { quietTimer?: NodeJS.Timeout }> }
  ).threads.values())
    clearTimeout(thread.quietTimer)
  for (const seat of seats) clearTimeout(seat.parkTimer)
  await rm(home, { recursive: true, force: true })
})

test("a side chat at work keeps its parent's folder in use", async () => {
  assert.equal(threads.inUse('parent'), false)
  threads.handle({
    type: 'thread.prompt',
    commandId: 'c1',
    thread: {
      sessionId: 'chat',
      teammate: { id: 'mark', name: 'Mark', harness: 'claude-code' },
      teammates: [{ id: 'mark', name: 'Mark', harness: 'claude-code' }],
      account: { id: 'acct' },
      attachments: [],
      side: { parentId: 'parent', parentTitle: 'Fix the login', starter: true, digest: '' },
    } as unknown as ThreadSpec,
    text: 'What is this about?',
    memberId: 'm1',
    messageId: 'msg1',
    then: [],
    attachments: [],
  })
  for (let i = 0; i < 100 && !end; i++) await sleep(10)
  assert.ok(end, 'its turn runs')
  assert.equal(threads.inUse('chat'), true)
  assert.equal(threads.inUse('parent'), true)
  // Another thread's folder is not.
  assert.equal(threads.inUse('other'), false)
  end!()
  for (let i = 0; i < 100 && threads.inUse('parent'); i++) await sleep(10)
  assert.equal(threads.inUse('parent'), false)
})
