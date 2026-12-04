import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { parseEnv } from 'node:util'
import type { ScheduleOperation } from '@brigade/contracts'

// A teammate's read_board (src/board-calls.ts, docs/board.md, Read by teammates), through its
// runner's schedule call, against the API's development database (apps/api/.env), in an
// organization of its own removed at the end; skipped when no database answers:
// - the Board as the person the thread works for sees it: what waits on them and why, what is at
//   work, a routine whose last run waits on a person, a project's part of it alone;
// - a line of a list the teammate may not read goes by its thread's title, never the line's text;
// - with a thread's id, its sub-threads, each with what it is at and when it last moved;
// - none in a playbook's run, nor for a thread of another workspace.
const envFile = new URL('../.env', import.meta.url)
if (!process.env.DATABASE_URL && existsSync(envFile))
  process.env.DATABASE_URL = parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL || undefined
process.env.DATABASE_URL ??= 'postgresql://localhost:1/none'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')

const { prisma, scoped } = await import('../src/db.js')
const database = await Promise.race([
  prisma.$queryRaw`select 1 from "Session" limit 1`.then(() => true),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
]).catch(() => false)

type Thread = { id: string; title: string; teammate: string; status: string; routine?: string }
type Card = {
  title: string
  why?: string
  note?: string
  list?: string
  project?: string
  threads: Thread[]
}
type Read = {
  project?: string
  needsYou: Card[]
  inProgress: Card[]
  doneThisWeek: Card[]
  routines: {
    id: string
    title: string
    health: string
    lastRun: { threadId: string; outcome: string } | null
  }[]
  stopped: { title: string; threadId: string }[]
}
type Tree = {
  thread: { id: string; title: string; status: string; lastActivity: string }
  subThreads: {
    id: string
    title: string
    parentId: string
    state: string
    report?: string
    lastActivity: string
  }[]
  note?: string
}
type Reply = { type: string; ok?: boolean; error?: string; output?: unknown }

describe("a teammate's read_board", { skip: !database && 'no database answers' }, () => {
  const suffix = randomUUID().slice(0, 8)
  const ids = {} as Record<
    'org' | 'user' | 'member' | 'workspace' | 'computer' | 'riley' | 'web' | 'open' | 'secret',
    string
  >
  let db: ReturnType<typeof scoped>
  let scope: { organizationId: string; workspaceId: string }

  /** A top-level thread of Riley's that Ada started, Riley seated in it. */
  async function thread(title: string, data: Record<string, unknown> = {}) {
    const row = await db.session.create({
      data: {
        teammateId: ids.riley,
        startedByMemberId: ids.member,
        computerId: ids.computer,
        title,
        origin: 'member',
        status: 'idle',
        ...data,
      },
    } as never)
    await db.threadTeammate.create({ data: { sessionId: row.id, teammateId: ids.riley } as never })
    return row.id as string
  }

  /** Riley calls read_board from a thread on its runner's connection; the API's answer. */
  async function call(sessionId: string, operation: object): Promise<Reply> {
    const { handleScheduleCall } = await import('../src/schedules.js')
    const { fakeRunner } = await import('./in-hub.js')
    const runner = await fakeRunner(scope, ids.computer)
    const callId = randomUUID()
    try {
      await runner.run(() =>
        handleScheduleCall(
          { computerId: ids.computer, ...scope },
          {
            type: 'schedule.call',
            callId,
            sessionId,
            teammateId: ids.riley,
            operation: { name: 'read_board', ...operation } as ScheduleOperation,
          },
          runner.reply as never,
        ),
      )
      const result = runner.sent.find((m) => m.callId === callId && m.type === 'connector.result')
      assert.ok(result, 'the call is answered at once')
      return result as unknown as Reply
    } finally {
      runner.close()
    }
  }

  async function read(sessionId: string, operation: object = {}) {
    const reply = await call(sessionId, operation)
    assert.equal(reply.ok, true, reply.error)
    return reply.output as Read
  }

  const titles = (cards: Card[]) => cards.map((c) => c.title)

  before(async () => {
    const library = await import('../src/library.js')
    ids.org = `org-read-board-${suffix}`
    ids.user = `user-read-board-${suffix}`
    ids.member = `m-read-board-${suffix}`
    await prisma.organization.create({
      data: { id: ids.org, name: 'Read board', slug: `read-board-${suffix}` },
    })
    await prisma.user.create({
      data: { id: ids.user, name: 'Ada', email: `${ids.user}@test.local` },
    })
    await prisma.member.create({
      data: { id: ids.member, organizationId: ids.org, userId: ids.user, role: 'member' },
    })
    ids.workspace = (
      await prisma.workspace.create({ data: { organizationId: ids.org, name: 'Read board' } })
    ).id
    scope = { organizationId: ids.org, workspaceId: ids.workspace }
    db = scoped(scope)
    ids.computer = (
      await db.computer.create({
        data: { kind: 'cloud', name: 'Cloud', status: 'running' },
      } as never)
    ).id
    ids.riley = (await db.teammate.create({ data: { name: `Riley ${suffix}` } } as never)).id
    ids.web = (await db.project.create({ data: { name: 'Web' } } as never)).id
    const save = async (path: string, lines: string[]) =>
      (
        await library.saveLibraryFile(
          db,
          scope,
          { type: 'member', id: ids.member },
          { path, bytes: new TextEncoder().encode(lines.join('\n')) },
        )
      ).id as string
    ids.open = await save('Projects/Acme/launch.md', [
      '# Launch',
      '',
      '## Tech',
      '',
      '* [ ] Ship the **board** <!-- item:aaaaaaaaaaaaaaaa -->',
      '',
    ])
    ids.secret = await save('Projects/Secret/plan.md', [
      '# Plan',
      '',
      '* [ ] Buy the rival company <!-- item:cccccccccccccccc -->',
      '',
    ])
    // Teammates reach Projects/Secret only through a grant, and Riley has none.
    await db.libraryFolder.create({ data: { path: 'Projects/Secret', restricted: true } } as never)
  })

  after(async () => {
    if (ids.workspace) await prisma.workspace.deleteMany({ where: { id: ids.workspace } })
    await prisma.libraryObject.deleteMany({ where: { organizationId: ids.org } })
    await prisma.libraryObjectFolder.deleteMany({ where: { organizationId: ids.org } })
    await prisma.member.deleteMany({ where: { organizationId: ids.org } })
    await prisma.organization.deleteMany({ where: { id: ids.org } })
    await prisma.user.deleteMany({ where: { id: ids.user } })
  })

  test('the Board as its person sees it: what waits on them and why, what moves, a project alone', async () => {
    const monitor = await thread('Watch the hand-offs', { status: 'running' })
    const asking = await thread('Connect Slack', { projectId: ids.web })
    await db.ticket.create({
      data: { sessionId: asking, type: 'question', title: 'Which Slack workspace?' },
    } as never)
    const working = await thread('Neon metrics', { status: 'running' })
    const onLine = await thread('Ship it', { status: 'running' })
    await db.listItem.create({
      data: { id: 'aaaaaaaaaaaaaaaa', documentId: ids.open, text: 'Ship the **board**' },
    } as never)
    await db.listItemThread.create({
      data: { itemId: 'aaaaaaaaaaaaaaaa', sessionId: onLine },
    } as never)

    const board = await read(monitor)
    const asked = board.needsYou.find((c) => c.title === 'Connect Slack')
    assert.equal(asked?.why, 'ticket')
    assert.equal(asked?.project, 'Web')
    assert.deepEqual(
      asked?.threads.map((t) => [t.id, t.teammate, t.status]),
      [[asking, `Riley ${suffix}`, 'idle']],
    )
    assert.ok(titles(board.inProgress).includes('Neon metrics'))
    assert.equal(board.inProgress.find((c) => c.title === 'Neon metrics')?.why, 'working')
    assert.equal(
      board.inProgress.find((c) => c.threads.some((t) => t.id === working))?.title,
      'Neon metrics',
    )
    // A list's line it may read: its plain text, with its list and section.
    const line = board.inProgress.find((c) => c.threads.some((t) => t.id === onLine))
    assert.equal(line?.title, 'Ship the board')
    assert.equal(line?.list, 'Launch › Tech')

    // Its project's part alone, named any case; an unknown project lists those there are.
    const web = await read(monitor, { project: 'web' })
    assert.equal(web.project, 'Web')
    assert.deepEqual(titles(web.needsYou), ['Connect Slack'])
    assert.deepEqual(web.inProgress, [])
    assert.equal(web.needsYou[0]!.project, undefined, 'said once, at the top')
    const unknown = await call(monitor, { project: 'Mobile' })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.error, 'No project is called "Mobile". The projects: Web.')
  })

  test('a line of a list it may not read goes by its thread, never by its text', async () => {
    const monitor = await thread('Watch the lists', { status: 'running' })
    const secret = await thread('Due diligence', { status: 'running' })
    await db.listItem.create({
      data: { id: 'cccccccccccccccc', documentId: ids.secret, text: 'Buy the rival company' },
    } as never)
    await db.listItemThread.create({
      data: { itemId: 'cccccccccccccccc', sessionId: secret },
    } as never)

    const board = await read(monitor)
    const card = board.inProgress.find((c) => c.threads.some((t) => t.id === secret))
    assert.equal(card?.title, 'Due diligence')
    assert.equal(card?.list, undefined)
    assert.ok(!JSON.stringify(board).includes('rival'), 'nothing of the line, nor of its list')
    assert.ok(!JSON.stringify(board).includes('Plan'))
  })

  test('a routine whose last run waits on a person says so; the Board counts it ended', async () => {
    const monitor = await thread('Check the routines', { status: 'running' })
    const schedule = await db.schedule.create({
      data: {
        teammateId: ids.riley,
        ownerMemberId: ids.member,
        title: 'Hand-off monitor',
        instructions: 'Check the hand-offs',
        cron: '*/30 * * * *',
        timezone: 'UTC',
      },
    } as never)
    const run = await thread('Hand-off monitor · 1 Dec', {
      scheduleId: schedule.id,
      origin: 'schedule',
      status: 'waiting',
    })
    await db.ticket.create({
      data: { sessionId: run, type: 'question', title: 'Give me the status of every thread' },
    } as never)

    const board = await read(monitor)
    const routine = board.routines.find((r) => r.id === schedule.id)
    assert.equal(routine?.lastRun?.threadId, run)
    assert.equal(routine?.lastRun?.outcome, 'waiting_on_person')
    // Once answered, its outcome is the Board's again.
    await db.session.updateMany({ where: { id: run }, data: { status: 'idle' } })
    const after = await read(monitor)
    assert.equal(after.routines.find((r) => r.id === schedule.id)?.lastRun?.outcome, 'ended')
  })

  test("with a thread's id, its sub-threads: what each is at, its report, when it last moved", async () => {
    const monitor = await thread('Watch a tree', { status: 'running' })
    const top = await thread('Launch film', { status: 'waiting' })
    const child = await db.session.create({
      data: {
        teammateId: ids.riley,
        startedByMemberId: ids.member,
        computerId: ids.computer,
        title: 'Storyboard',
        origin: 'child',
        status: 'running',
        parentId: top,
        rootId: top,
        awaited: true,
      },
    } as never)
    const grandchild = await db.session.create({
      data: {
        teammateId: ids.riley,
        startedByMemberId: ids.member,
        computerId: ids.computer,
        title: 'Find the music',
        origin: 'child',
        status: 'idle',
        parentId: child.id,
        rootId: top,
        report: {
          status: 'report',
          summary: 'Three tracks that can be used commercially.',
          at: new Date().toISOString(),
        },
      },
    } as never)
    const moved = new Date(Date.now() - 50 * 60_000)
    await prisma.$executeRaw`update "Session" set "updatedAt" = ${moved} where id = ${child.id}`

    const reply = await call(monitor, { threadId: top })
    assert.equal(reply.ok, true, reply.error)
    const tree = reply.output as Tree
    assert.deepEqual([tree.thread.id, tree.thread.status], [top, 'waiting'])
    assert.deepEqual(
      tree.subThreads.map((s) => [s.id, s.parentId, s.state]),
      [
        [child.id, top, 'working'],
        [grandchild.id, child.id, 'done'],
      ],
    )
    assert.equal(tree.subThreads[0]!.lastActivity, moved.toISOString())
    assert.equal(tree.subThreads[1]!.report, 'report: Three tracks that can be used commercially.')

    const leaf = (await call(monitor, { threadId: grandchild.id })).output as Tree
    assert.deepEqual(leaf.subThreads, [])
    assert.equal(leaf.note, 'It has no sub-threads.')
  })

  test("none in a playbook's run, nor for a thread of another workspace", async () => {
    const elsewhere = await prisma.workspace.create({
      data: { organizationId: ids.org, name: 'Elsewhere' },
    })
    const other = scoped({ organizationId: ids.org, workspaceId: elsewhere.id })
    const otherComputer = await other.computer.create({
      data: { kind: 'cloud', name: 'Other', status: 'running' },
    } as never)
    const otherTeammate = await other.teammate.create({ data: { name: 'Other' } } as never)
    const foreign = await other.session.create({
      data: {
        teammateId: otherTeammate.id,
        startedByMemberId: ids.member,
        computerId: otherComputer.id,
        title: 'Not yours',
        origin: 'member',
        status: 'idle',
      },
    } as never)
    try {
      const monitor = await thread('Watch elsewhere', { status: 'running' })
      const unknown = await call(monitor, { threadId: foreign.id })
      assert.equal(unknown.ok, false)
      assert.equal(unknown.error, 'No thread of this workspace has that id.')
      assert.ok(!JSON.stringify(await read(monitor)).includes('Not yours'))
    } finally {
      await prisma.workspace.deleteMany({ where: { id: elsewhere.id } })
    }

    // A playbook's run reads its own threads alone (the runner offers it no read_board either).
    const { handleBoardCall } = await import('../src/board-calls.js')
    const refused = await handleBoardCall(
      db,
      {
        id: 'run',
        ...scope,
        startedByMemberId: ids.member,
        playbookRunId: `run-${suffix}`,
      },
      { id: ids.riley, libraryAccess: 'read_write' },
      { name: 'read_board' },
    )
    assert.match((refused as { error: string }).error, /playbook's run reads only its own threads/)
  })
})
