import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { parseEnv } from 'node:util'
import { Hono } from 'hono'
import { sessionStub } from './session-stub.js'

// A project's chat (src/project-chat.ts, docs/project-chat.md) against the API's development
// database (apps/api/.env), in an organization of its own removed at the end, with a stand-in for
// the computer's runner: what it is sent, and the events it sends back, as in production. Skipped
// when no database answers.
const envFile = new URL('../.env', import.meta.url)
if (!process.env.DATABASE_URL && existsSync(envFile))
  process.env.DATABASE_URL = parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL || undefined
process.env.DATABASE_URL ??= 'postgresql://localhost:1/none'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')

const { prisma, scoped, Prisma } = await import('../src/db.js')
const { inWorkspaceHub } = await import('./in-hub.js')
const {
  CHAT_HELPERS_AT_WORK,
  CHAT_NEWS_TURNS,
  CHAT_THREADS_AT_WORK,
  CHAT_THREADS_A_DAY,
  INBOX_HEAD,
  PROJECT_CHAT_PROTOCOL,
} = await import('@brigade/contracts')
const database = await Promise.race([
  prisma.$queryRaw`select 1`.then(() => true),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
]).catch(() => false)

type Sent = { type: string; [key: string]: any }
type Event = { type: string; [key: string]: unknown }

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 250; i++) {
    if (await check()) return
    await pause(20)
  }
  assert.fail(`timed out waiting for ${what}`)
}

describe('a project chat', { skip: !database && 'no database answers' }, () => {
  const suffix = randomUUID().slice(0, 8)
  const ids = {} as Record<
    'org' | 'user' | 'member' | 'workspace' | 'computer' | 'runner' | 'account' | 'riley' | 'cody',
    string
  >
  let db: ReturnType<typeof scoped>
  let scope: { organizationId: string; workspaceId: string }
  let app: Hono
  let restore: () => void
  let close: () => void
  let send: (message: object) => void
  const sent: Sent[] = []
  let children: typeof import('../src/children.js')
  let wakeups: typeof import('../src/wakeups.js')
  let chats: typeof import('../src/project-chat.js')
  let flagBefore: Awaited<ReturnType<typeof prisma.featureFlag.findUnique>> = null

  const flag = (on: boolean) =>
    prisma.featureFlag.upsert({
      where: { key: 'project_chat' },
      create: { key: 'project_chat', workspaceIds: on ? [ids.workspace] : [] },
      update: { workspaceIds: on ? [ids.workspace] : [], everyone: false, emails: [] },
    })

  before(async () => {
    children = await import('../src/children.js')
    wakeups = await import('../src/wakeups.js')
    chats = await import('../src/project-chat.js')
    const { auth } = await import('../src/auth.js')
    const { threads } = await import('../src/routes/threads.js')
    const { projects } = await import('../src/routes/projects.js')
    ids.org = `org-chat-${suffix}`
    ids.user = `user-chat-${suffix}`
    ids.member = `m-chat-${suffix}`
    await prisma.organization.create({
      data: { id: ids.org, name: 'Chat', slug: `chat-${suffix}` },
    })
    await prisma.user.create({
      data: { id: ids.user, name: 'Ada', email: `${ids.user}@test.local` },
    })
    await prisma.member.create({
      data: { id: ids.member, organizationId: ids.org, userId: ids.user, role: 'owner' },
    })
    ids.workspace = (
      await prisma.workspace.create({ data: { organizationId: ids.org, name: 'Chat' } })
    ).id
    scope = { organizationId: ids.org, workspaceId: ids.workspace }
    db = scoped(scope)
    ids.computer = (
      await db.computer.create({
        data: { kind: 'member_machine', memberId: ids.member, name: 'Laptop', status: 'running' },
      } as never)
    ).id
    ids.runner = (
      await db.runner.create({
        data: { computerId: ids.computer, tokenHash: `hash-chat-${suffix}` },
      } as never)
    ).id
    const account = await db.account.create({
      data: {
        memberId: ids.member,
        computerId: ids.computer,
        provider: 'claude_code',
        label: 'Claude',
        status: 'ready',
      },
    } as never)
    ids.account = account.id
    ids.riley = (await db.teammate.create({ data: { name: 'Riley' } } as never)).id
    ids.cody = (await db.teammate.create({ data: { name: 'Cody' } } as never)).id
    flagBefore = await prisma.featureFlag.findUnique({ where: { key: 'project_chat' } })
    await flag(true)
    const getSession = auth.api.getSession
    ;(auth.api as { getSession: unknown }).getSession = sessionStub(() => ({
      user: { id: ids.user },
      session: {
        id: `session-${suffix}`,
        activeOrganizationId: ids.org,
        activeWorkspaceId: ids.workspace,
      },
    }))
    restore = () => ((auth.api as { getSession: unknown }).getSession = getSession)
    app = new Hono().route('/api/threads', threads).route('/api/projects', projects)

    const { runnerSocket } = await import('../src/hub.js')
    const { PROTOCOL_VERSION } = await import('@brigade/contracts')
    const handle = runnerSocket({ id: ids.runner, computerId: ids.computer, ...scope })
    const ws = {
      send: (raw: string) => {
        const message = JSON.parse(raw) as Sent
        sent.push(message)
        // Each command is taken at once, as a runner does.
        if (message.commandId) send({ type: 'command.ack', commandIds: [message.commandId] })
      },
      close: () => {},
    }
    send = (message) => handle.onMessage(JSON.stringify(message), ws as never)
    send({
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      version: '0.0.0',
      platform: 'linux-x64',
    })
    await until(() => sent.some((m) => m.type === 'welcome'), 'the welcome')
    close = () => handle.onClose()
  })

  after(async () => {
    close?.()
    restore?.()
    if (flagBefore) {
      const { key: _key, ...rest } = flagBefore
      await prisma.featureFlag.update({ where: { key: 'project_chat' }, data: rest })
    } else await prisma.featureFlag.deleteMany({ where: { key: 'project_chat' } })
    if (ids.workspace) await prisma.workspace.deleteMany({ where: { id: ids.workspace } })
    await prisma.member.deleteMany({ where: { organizationId: ids.org } })
    await prisma.organization.deleteMany({ where: { id: ids.org } })
    await prisma.user.deleteMany({ where: { id: ids.user } })
    await prisma.$disconnect()
  })

  const request = (path: string, method = 'GET', body?: object) =>
    app.request(`/api${path}`, {
      method,
      ...(body
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    })
  const json = async (res: Response) => (await res.json()) as any

  const row = (id: string) => prisma.session.findUniqueOrThrow({ where: { id } })
  const prompts = (id: string) =>
    sent.filter((m) => m.type === 'thread.prompt' && m.thread?.sessionId === id)
  const waitingFor = (id: string) =>
    prisma.wakeup.count({ where: { sessionId: id, status: 'pending' } })

  let events = 0
  /** Events of a thread, as its runner sends them; back once they are stored. */
  async function emit(id: string, ...list: Event[]) {
    const from = (await row(id)).lastSeq
    send({
      type: 'events',
      events: list.map((event, i) => ({
        sessionId: id,
        seq: from + 1 + i,
        event: { at: new Date(Date.now() + ++events).toISOString(), ...event },
      })),
    })
    await until(async () => (await row(id)).lastSeq === from + list.length, 'the events')
  }
  /** Its latest prompt, read: the message in the thread, and its turn under way. */
  async function reads(id: string) {
    const prompt = prompts(id).at(-1)!
    await emit(
      id,
      {
        type: 'message.user',
        text: prompt.text,
        memberId: prompt.memberId ?? null,
        ...(prompt.messageId ? { messageId: prompt.messageId } : {}),
      },
      { type: 'turn.started', teammateId: ids.riley, accountId: ids.account },
    )
  }
  const ends = (id: string, extra: object = {}, ...before: Event[]) =>
    emit(id, ...before, { type: 'turn.completed', finishReason: 'stop', ...extra })

  let projects = 0
  /** A project, and its chat with Riley, whose first turn is under way. */
  async function chat(text = 'Ship the launch page. Keep it short.') {
    const project = await db.project.create({
      data: { name: `Launch ${++projects}` },
    } as never)
    const res = await request('/threads', 'POST', {
      teammateId: ids.riley,
      computerId: ids.computer,
      projectId: project.id,
      projectChat: true,
      text,
    })
    assert.equal(res.status, 201, await res.clone().text())
    const { id } = await json(res)
    await until(() => prompts(id).length === 1, 'its first message on the runner')
    await reads(id)
    return { id: id as string, project }
  }

  const call = async (id: string, op: object, by = { id: ids.riley, name: 'Riley' }) =>
    (await inWorkspaceHub(ids.workspace, async () =>
      children.handleChildCall(db, scope, await row(id), by, op as never),
    )) as Record<string, any>
  const start = (id: string, extra: object = {}) =>
    call(id, {
      name: 'start_child',
      title: 'Write the page',
      instructions: 'Write the launch page.',
      teammate: 'Cody',
      wait: true,
      ...extra,
    })
  /** A thread of the chat reports, and its turn ends. */
  async function report(id: string, summary: string, status = 'report') {
    const out = await call(id, { name: 'report', status, summary }, { id: ids.cody, name: 'Cody' })
    assert.equal(out.error, undefined, JSON.stringify(out))
    await emit(
      id,
      { type: 'turn.started', teammateId: ids.cody, accountId: ids.account },
      { type: 'turn.completed', finishReason: 'stop' },
    )
  }

  test('only with its feature, one per member and project, named after the project', async () => {
    const project = await db.project.create({
      data: { name: 'Hidden' },
    } as never)
    const body = {
      teammateId: ids.riley,
      computerId: ids.computer,
      projectId: project.id,
      projectChat: true,
      text: 'Hello',
    }
    await flag(false)
    try {
      assert.equal((await request('/threads', 'POST', body)).status, 404)
      assert.equal((await request(`/projects/${project.id}/chat`)).status, 404)
      assert.equal(await prisma.session.count({ where: { chatOfProjectId: project.id } }), 0)
    } finally {
      await flag(true)
    }
    assert.equal(await json(await request(`/projects/${project.id}/chat`)), null)
    const made = await request('/threads', 'POST', body)
    assert.equal(made.status, 201, await made.clone().text())
    const { id } = await json(made)
    assert.equal((await row(id)).title, 'Hidden chat')
    const again = await request('/threads', 'POST', body)
    assert.equal(again.status, 409)
    assert.match(await again.text(), /already have a chat/)
    assert.equal((await json(await request(`/projects/${project.id}/chat`))).id, id)
    // An ordinary thread of the project is still one, with nothing of the chat's.
    const other = await json(
      await request('/threads', 'POST', { ...body, projectChat: undefined, text: 'Alone' }),
    )
    assert.equal((await row(other.id)).chatOfProjectId, null)
    await until(() => prompts(other.id).length === 1, 'its message')
    assert.equal(prompts(other.id)[0]!.thread.chat ?? null, null)
    assert.ok(prompts(id)[0]!.thread.chat.roster)
  })

  test('two chats of one project started at once: one is made, the other is refused', async () => {
    const project = await db.project.create({
      data: { name: 'Twice' },
    } as never)
    const body = {
      teammateId: ids.riley,
      computerId: ids.computer,
      projectId: project.id,
      projectChat: true,
      text: 'Hello',
    }
    const made = await Promise.all([1, 2].map(() => request('/threads', 'POST', body)))
    assert.deepEqual(made.map((r) => r.status).sort(), [201, 409])
    assert.equal(await prisma.session.count({ where: { chatOfProjectId: project.id } }), 1)
  })

  test('a runner too old for it is refused, with why', async () => {
    const { localHub } = await import('../src/hub/memory-host.js')
    const conn = localHub(ids.workspace).runners.get(ids.computer)!
    const now = conn.protocolVersion
    conn.protocolVersion = PROJECT_CHAT_PROTOCOL - 1
    try {
      const project = await db.project.create({
        data: { name: 'Old' },
      } as never)
      const res = await request('/threads', 'POST', {
        teammateId: ids.riley,
        computerId: ids.computer,
        projectId: project.id,
        projectChat: true,
        text: 'Hello',
      })
      assert.equal(res.status, 409)
      assert.match(await res.text(), /too old for a project chat/)
    } finally {
      conn.protocolVersion = now
    }
  })

  test('its threads carry the person’s words, and their reports come together once it rests', async () => {
    const { id } = await chat()
    const a = await start(id)
    const b = await start(id, { title: 'Draw the logo' })
    assert.ok(a.threadId && b.threadId, JSON.stringify([a, b]))
    const child = await row(a.threadId)
    assert.equal(child.awaited, false)
    assert.equal(child.wakeEach, true)
    await until(() => prompts(a.threadId).length === 1, 'its brief')
    assert.match(prompts(a.threadId)[0]!.text, /> Ship the launch page\. Keep it short\./)

    // Both report while the lead's turn runs: nothing goes yet.
    await report(a.threadId, 'The page is written.')
    await report(b.threadId, 'A first logo.')
    await until(async () => (await waitingFor(id)) === 2, 'both reports kept')
    // One reports again, sent on by the lead: only its latest report is told.
    await prisma.session.update({
      where: { id: b.threadId },
      data: { report: Prisma.DbNull, reportDeliveredAt: null },
    })
    await report(b.threadId, 'The final logo.')
    await until(async () => (await waitingFor(id)) === 3, 'its second report kept')
    assert.equal(prompts(id).length, 1)

    await ends(id)
    await until(() => prompts(id).length === 2, 'the inbox')
    const inbox = prompts(id)[1]!
    assert.equal(inbox.memberId ?? null, null)
    assert.ok(inbox.text.startsWith(INBOX_HEAD), inbox.text)
    assert.match(inbox.text, /“Write the page”.*The page is written\./)
    assert.match(inbox.text, /“Draw the logo”.*The final logo\./)
    assert.doesNotMatch(inbox.text, /A first logo/)
    assert.match(inbox.thread.chat.roster, /“Write the page” .*reported/)
    assert.equal(await waitingFor(id), 0)
    // Nothing more goes while that turn is on its way, or runs.
    await inWorkspaceHub(ids.workspace, () => wakeups.fireDueWakeups(ids.workspace))
    await reads(id)
    await pause(100)
    assert.equal(prompts(id).length, 2)
  })

  test('interleaved requests retain the right source and structured work across turns', async () => {
    const { id } = await chat('Revise billing.')
    await emit(
      id,
      { type: 'message.user', text: 'Write the newsletter.', memberId: ids.member },
      { type: 'message.user', text: 'Use Checkout for billing.', memberId: ids.member },
      { type: 'message.user', text: 'A report, not a request', memberId: null },
    )
    const { requests } = await call(id, { name: 'project_requests' })
    assert.equal(requests.length, 3)
    assert.match((await start(id)).error, /requestIds/)
    assert.match((await start(id, { requestIds: [(await row(id)).lastSeq] })).error, /requestIds/)
    const billing = await start(id, {
      requestIds: [requests[0].id, requests[2].id],
      expected: 'A working checkout',
    })
    assert.ok(billing.threadId, JSON.stringify(billing))
    await until(() => prompts(billing.threadId).length > 0, 'billing')
    const text = prompts(billing.threadId)[0]!.text
    assert.match(text, /Revise billing.*Use Checkout/s)
    assert.doesNotMatch(text, /newsletter/)
    const letter = await start(id, { requestIds: [requests[1].id], dependsOn: [billing.threadId] })
    assert.ok(letter.threadId, JSON.stringify(letter))
    const update = {
      name: 'update_project_work',
      threadId: letter.threadId,
      decision: 'Launch on Tuesday',
    }
    assert.match((await call(id, { ...update, threadId: id })).error, /currently lead/)
    assert.match((await call(letter.threadId, update)).error, /Only a project chat/)
    await Promise.all([call(id, update), call(id, { ...update, decision: 'English only' })])
    const work = (await call(id, { name: 'read_child', threadId: letter.threadId })).work
    assert.deepEqual(work.requestIds, [requests[1].id])
    assert.deepEqual(work.dependsOn, [billing.threadId])
    assert.deepEqual(work.decisions.sort(), ['English only', 'Launch on Tuesday'])
    assert.match(await chats.rosterOf(db, id), /English only/)
    await emit(id, { type: 'message.user', text: 'Send me only a draft.', memberId: ids.member })
    const more = await call(id, { name: 'project_requests' })
    const { messageThread } = await import('../src/started-threads.js')
    const follow = await inWorkspaceHub(ids.workspace, async () =>
      messageThread(
        db,
        scope,
        await row(id),
        { id: ids.riley, name: 'Riley' },
        { threadId: letter.threadId, text: 'Draft only', requestIds: [more.requests[0].id] },
      ),
    )
    assert.ok('ok' in follow, JSON.stringify(follow))
    await until(() => prompts(letter.threadId).length === 2, 'linked clarification')
    assert.match(prompts(letter.threadId)[1]!.text, /Send me only a draft/)
    assert.doesNotMatch(prompts(letter.threadId)[1]!.text, /Checkout/)
    const panel = await json(await request('/threads/' + id + '/chat/work'))
    assert.equal(panel.length, 2)
    assert.deepEqual(panel.find((r: any) => r.id === letter.threadId).work.requestIds, [
      requests[1].id,
      more.requests[0].id,
    ])
    assert.equal((await request('/threads/' + letter.threadId + '/chat/work')).status, 404)
    await request('/threads/' + letter.threadId + '/chat', 'PUT', { on: false })
    assert.equal((await row(letter.threadId)).chatWork, null)
  })

  test('a workspace hold blocks existing leads and new starts, keeps reports and preserves individual stops', async () => {
    const first = await chat()
    const second = await chat()
    const child = await start(first.id)
    await chats.pauseChat(scope, await row(second.id), 'stopped')
    const canRun = async () => {
      const { handleScheduleCall } = await import('../src/schedules.js')
      let allowed: boolean | undefined
      await handleScheduleCall(
        { computerId: ids.computer, ...scope },
        {
          type: 'schedule.call',
          callId: randomUUID(),
          sessionId: first.id,
          teammateId: ids.riley,
          operation: { name: 'project_turn' },
        },
        (m) => {
          if (m.type === 'connector.result' && m.ok)
            allowed = (m.output as { allowed: boolean }).allowed
        },
      )
      return allowed
    }
    assert.equal(await canRun(), true)
    const hold = (paused: boolean) => request('/projects/chat/hold', 'PUT', { paused })
    try {
      await prisma.member.update({ where: { id: ids.member }, data: { role: 'member' } })
      try {
        assert.equal((await hold(true)).status, 403)
      } finally {
        await prisma.member.update({ where: { id: ids.member }, data: { role: 'owner' } })
      }
      assert.equal((await hold(true)).status, 200)
      assert.ok(sent.some((m) => m.type === 'thread.interrupt' && m.sessionId === first.id))
      assert.ok(!sent.some((m) => m.type === 'thread.interrupt' && m.sessionId === child.threadId))
      assert.equal((await json(await request('/projects/chat/hold'))).paused, true)
      assert.equal(await canRun(), false)
      assert.match((await start(first.id)).error, /paused/)
      assert.equal(
        (await request('/threads/' + first.id + '/messages', 'POST', { text: 'Next' })).status,
        409,
      )
      await ends(first.id, { finishReason: 'interrupted' })
      await report(child.threadId, 'Pending result.')
      await until(async () => (await waitingFor(first.id)) === 1, 'held report')
      await inWorkspaceHub(ids.workspace, () => wakeups.fireDueWakeups(ids.workspace))
      assert.equal(prompts(first.id).length, 1)
    } finally {
      await hold(false)
    }
    assert.equal(await canRun(), true)
    await inWorkspaceHub(ids.workspace, () => wakeups.fireDueWakeups(ids.workspace))
    await until(() => prompts(first.id).length === 2, 'resume')
    assert.equal((await row(second.id)).chatPause, 'stopped')
    await flag(false)
    try {
      assert.match((await start(first.id)).error, /paused/)
      assert.equal(
        (await request('/threads/' + first.id + '/messages', 'POST', { text: 'Hey' })).status,
        409,
      )
    } finally {
      await flag(true)
    }
  })

  test('a report read in full is not told again', async () => {
    const { id } = await chat()
    const a = await start(id)
    await report(a.threadId, 'Written.')
    await until(async () => (await waitingFor(id)) === 1, 'its report kept')
    assert.match(
      JSON.stringify(await call(id, { name: 'read_child', threadId: a.threadId })),
      /Written/,
    )
    assert.equal(await waitingFor(id), 0)
    await ends(id)
    await pause(150)
    assert.equal(prompts(id).length, 1)
  })

  test('a turn with nothing to tell leaves the chat read; one that says something does not', async () => {
    const { id } = await chat()
    const listed = async () =>
      ((await json(await request('/threads'))) as { id: string; unread: boolean }[]).find(
        (t) => t.id === id,
      )!
    await ends(id)
    await until(async () => (await listed()).unread, 'the answer unread')
    await prisma.threadRead.upsert({
      where: { memberId_sessionId: { memberId: ids.member, sessionId: id } } as never,
      create: {
        ...scope,
        memberId: ids.member,
        sessionId: id,
        seenAt: new Date(Date.now() + 5_000),
      } as never,
      update: { seenAt: new Date(Date.now() + 5_000) },
    })
    await pause(10)
    events += 10_000
    await emit(id, { type: 'turn.started', teammateId: ids.riley, accountId: ids.account })
    await ends(id, { quiet: true })
    assert.equal((await listed()).unread, false)
    events += 10_000
    await emit(id, { type: 'turn.started', teammateId: ids.riley, accountId: ids.account })
    await ends(id, {}, { type: 'message.done', id: 'm1', text: 'It is live.', said: true })
    assert.equal((await listed()).unread, true)
    // The project's page has what was said, not what a quiet turn wrote.
    events += 10_000
    await emit(id, { type: 'turn.started', teammateId: ids.riley, accountId: ids.account })
    await ends(id, { quiet: true }, { type: 'message.done', id: 'm2', text: 'Noted.' })
    const summary = await json(await request(`/projects/${(await row(id)).chatOfProjectId}/chat`))
    assert.equal(summary.said, 'It is live.')
  })

  test('stopped, it takes nothing until it is resumed or the person writes', async () => {
    const { id } = await chat()
    const a = await start(id)
    assert.equal((await request(`/threads/${id}/interrupt`, 'POST', {})).status, 200)
    await ends(id, { finishReason: 'interrupted' })
    await report(a.threadId, 'Written.')
    await until(async () => (await waitingFor(id)) === 1, 'its report kept')
    const tick = () => inWorkspaceHub(ids.workspace, () => wakeups.fireDueWakeups(ids.workspace))
    await tick()
    await pause(100)
    assert.equal(prompts(id).length, 1)
    assert.equal((await json(await request(`/threads/${id}`))).chatPause, 'stopped')
    // Its lead may start nothing meanwhile.
    assert.match((await start(id)).error, /stopped you/)
    assert.equal((await request(`/threads/${id}/chat/resume`, 'POST')).status, 200)
    await until(() => prompts(id).length === 2, 'the inbox')
    assert.equal((await json(await request(`/threads/${id}`))).chatPause, null)

    // Stopped again: the person's message starts it again, and the news follows their turn.
    await reads(id)
    await request(`/threads/${id}/interrupt`, 'POST', {})
    await ends(id, { finishReason: 'interrupted' })
    const wrote = await request(`/threads/${id}/messages`, 'POST', { text: 'Go on.' })
    assert.equal(wrote.status, 200, await wrote.clone().text())
    assert.equal((await row(id)).chatPause, null)
  })

  test('the minute’s tick brings what an idle chat missed, and leaves a held or busy one', async () => {
    const { id } = await chat()
    const wake = () =>
      prisma.wakeup.create({
        data: {
          ...scope,
          sessionId: id,
          teammateId: ids.riley,
          note: 'Check the deploy.',
          wakeAt: new Date(Date.now() - 1_000),
        } as never,
      })
    await wake()
    const due = () => wakeups.dueWakeups().then((d) => JSON.stringify(d).includes(ids.workspace))
    assert.equal(await due(), false, 'busy: its turn’s end brings it')
    await prisma.session.update({ where: { id }, data: { status: 'idle' } })
    assert.equal(await due(), true)
    await inWorkspaceHub(ids.workspace, () => wakeups.fireDueWakeups(ids.workspace))
    await until(() => prompts(id).length === 2, 'the wake-up')
    assert.match(prompts(id)[1]!.text, /A wake-up you set is due: Check the deploy\./)
    await prisma.session.update({ where: { id }, data: { status: 'failed' } })
    await wake()
    assert.equal(await due(), false, 'failed: held until it is tried again')
  })

  test('two flushes at once send one prompt', async () => {
    const { id } = await chat()
    await prisma.wakeup.createMany({
      data: [1, 2, 3].map(
        (n) =>
          ({
            ...scope,
            sessionId: id,
            teammateId: ids.riley,
            note: `Note ${n}.`,
            wakeAt: new Date(Date.now() - 1_000),
          }) as never,
      ),
    })
    await prisma.session.update({ where: { id }, data: { status: 'idle' } })
    await inWorkspaceHub(ids.workspace, () =>
      Promise.all([1, 2, 3, 4].map(() => chats.flushInbox(id))),
    )
    await until(() => prompts(id).length > 1, 'the inbox')
    await pause(150)
    assert.equal(prompts(id).length, 2)
    for (const n of [1, 2, 3]) assert.match(prompts(id)[1]!.text, new RegExp(`Note ${n}\\.`))
    assert.equal(await prisma.wakeup.count({ where: { sessionId: id, status: 'fired' } }), 3)
  })

  test('its limits: at work under it, under one of its threads, and in a day', async () => {
    const { id, project } = await chat()
    const under = (parentId: string, n: number, status: string) =>
      prisma.session.createMany({
        data: Array.from(
          { length: n },
          (_, i) =>
            ({
              ...scope,
              teammateId: ids.cody,
              startedByMemberId: ids.member,
              computerId: ids.computer,
              projectId: project.id,
              title: `Part ${i}`,
              status,
              origin: 'child',
              parentId,
              rootId: id,
              ...(status === 'idle' ? { reportDeliveredAt: new Date() } : {}),
            }) as never,
        ),
      })
    await under(id, CHAT_THREADS_AT_WORK - 1, 'running')
    const last = await start(id)
    assert.ok(last.threadId, JSON.stringify(last))
    assert.match((await start(id)).error, /already have 12 threads at work under this one/)
    // Its thread has its own room, less than the chat's.
    const cody = { id: ids.cody, name: 'Cody' }
    const helper = () =>
      call(
        last.threadId,
        { name: 'start_child', title: 'Help', instructions: 'Help.', wait: true },
        cody,
      )
    await under(last.threadId, CHAT_HELPERS_AT_WORK - 1, 'running')
    assert.ok((await helper()).threadId)
    assert.match((await helper()).error, /already have 8 threads at work under this one/)
    // All settled, the day's count still holds.
    await prisma.session.updateMany({
      where: { rootId: id },
      data: { status: 'idle', reportDeliveredAt: new Date() },
    })
    await under(id, CHAT_THREADS_A_DAY - CHAT_THREADS_AT_WORK, 'idle')
    assert.match((await start(id)).error, /40 threads in the last 24 hours/)
    await prisma.session.updateMany({
      where: { rootId: id },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) },
    })
    const next = await start(id)
    assert.ok(next.threadId, JSON.stringify(next))
  })

  test('news alone starts so many turns, then waits for the person', async () => {
    const { id } = await chat()
    await ends(id)
    // As many turns its news started since they wrote, the last of them read.
    const batch = (n: number) => `b${suffix}-${n}`
    await prisma.wakeup.createMany({
      data: Array.from(
        { length: CHAT_NEWS_TURNS },
        (_, i) =>
          ({
            ...scope,
            sessionId: id,
            teammateId: ids.riley,
            note: 'x',
            wakeAt: new Date(),
            status: 'fired',
            firedAt: new Date(Date.now() + 60_000 + i),
            batchId: batch(i),
          }) as never,
      ),
    })
    await emit(
      id,
      {
        type: 'message.user',
        text: 'x',
        memberId: null,
        messageId: wakeups.wakeupMessageId(batch(CHAT_NEWS_TURNS - 1)),
      },
      { type: 'turn.started', teammateId: ids.riley, accountId: ids.account },
    )
    await prisma.wakeup.create({
      data: {
        ...scope,
        sessionId: id,
        teammateId: ids.riley,
        note: 'One more.',
        wakeAt: new Date(Date.now() - 1_000),
      } as never,
    })
    await ends(id)
    await until(async () => (await row(id)).chatPause === 'limit', 'the pause')
    assert.equal(prompts(id).length, 1)
    assert.equal(await waitingFor(id), 1)
  })

  test('its threads’ questions are answered from it, at either level', async () => {
    const { id } = await chat()
    const a = await start(id)
    const cody = { id: ids.cody, name: 'Cody' }
    const deep = await call(
      a.threadId,
      { name: 'start_child', title: 'Deep', instructions: 'Dig.', wait: true },
      cody,
    )
    assert.ok(deep.threadId, JSON.stringify(deep))
    const question = {
      source: 'harness',
      questionId: 'q1',
      questions: [
        { id: 'colour', question: 'Which colour?', options: [{ id: 'red', label: 'Red' }] },
      ],
    }
    await db.ticket.create({
      data: {
        sessionId: deep.threadId,
        type: 'question',
        title: 'Which colour?',
        payload: question,
      },
    } as never)
    await db.ticket.create({
      data: { sessionId: a.threadId, type: 'approval', title: 'Send the email', payload: { x: 1 } },
    } as never)
    const asks = await json(await request(`/threads/${id}/asks`))
    assert.deepEqual(
      asks.map((x: any) => [x.type, x.title, x.thread.id, x.mayAnswer, !!x.payload]),
      [
        ['question', 'Which colour?', deep.threadId, true, true],
        // Only by its title: it is decided in its own thread.
        ['approval', 'Send the email', a.threadId, true, false],
      ],
    )
    const work = await json(await request('/threads/' + id + '/chat/work'))
    assert.equal(work.length, 2)
    assert.ok(work.every((r: any) => r.state === 'needs_you' && r.mayWrite))
    const answered = await request(`/threads/${deep.threadId}/answers`, 'POST', {
      questionId: 'q1',
      answer: { action: 'answered', answers: { colour: { optionIds: ['red'] } } },
    })
    assert.equal(answered.status, 200, await answered.clone().text())
    assert.equal((await json(await request(`/threads/${id}/asks`))).length, 1)
    // Any other thread has none to show.
    assert.deepEqual(await json(await request(`/threads/${a.threadId}/asks`)), [])
  })

  test('a thread is handed to it and taken back, and its own threads survive it', async () => {
    const { id, project } = await chat()
    await ends(id)
    const own = await json(
      await request('/threads', 'POST', {
        teammateId: ids.cody,
        computerId: ids.computer,
        projectId: project.id,
        text: 'Fix the header',
      }),
    )
    await until(() => prompts(own.id).length === 1, 'its message')
    const handed = await request(`/threads/${own.id}/chat`, 'PUT', { on: true })
    assert.equal(handed.status, 200, await handed.clone().text())
    assert.equal((await row(own.id)).parentId, id)
    await until(() => prompts(id).length === 2, 'the chat hears of it')
    assert.match(prompts(id)[1]!.text, /The person handed you their thread “Fix the header”/)
    // A second time, it is the chat's already.
    assert.equal((await request(`/threads/${own.id}/chat`, 'PUT', { on: true })).status, 409)

    assert.equal((await request(`/threads/${own.id}/chat`, 'PUT', { on: false })).status, 200)
    const back = await row(own.id)
    assert.deepEqual([back.parentId, back.rootId, back.origin], [null, null, 'member'])
    assert.equal((await request(`/threads/${own.id}/chat`, 'PUT', { on: false })).status, 409)

    // The chat deleted, the threads it started stay, each on its own.
    const a = await start(id)
    assert.equal((await request(`/threads/${id}`, 'DELETE')).status, 200)
    assert.equal(await prisma.session.count({ where: { id } }), 0)
    const kept = await row(a.threadId)
    assert.deepEqual([kept.parentId, kept.origin], [null, 'member'])
    assert.equal(await json(await request(`/projects/${project.id}/chat`)), null)
  })

  test('it stays in its project, and is never declared done', async () => {
    const { id } = await chat()
    assert.equal((await request(`/threads/${id}/project`, 'PUT', { projectId: null })).status, 409)
    const { completeThread } = await import('../src/thread-done.js')
    const out = (await completeThread(
      db,
      scope,
      (await row(id)) as never,
      { id: ids.riley },
      {
        name: 'complete_thread',
        summary: 'All done',
      },
    )) as { error?: string }
    assert.match(out.error ?? '', /never done/)
  })

  test('model and effort are for a chat’s threads only', async () => {
    const alone = await json(
      await request('/threads', 'POST', {
        teammateId: ids.riley,
        computerId: ids.computer,
        text: 'Alone',
      }),
    )
    assert.match(
      (await start(alone.id, { effort: 'low' })).error,
      /only for the threads a project chat/,
    )
    const { id } = await chat()
    const quick = await start(id, { effort: 'low' })
    assert.equal((await row(quick.threadId)).effort, 'low')
  })
})
