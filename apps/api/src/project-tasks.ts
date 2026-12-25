import { lockTasks } from './project-dispatch.js'
import type { ChatTask, ChatWork, ScheduleOperation, TaskPriority } from '@brigade/contracts'
import type { Scope, ScopedDb } from './db.js'
import { computerQueue, requestContext } from './project-work.js'
import { parentChanged } from './children.js'
import { fireNow } from './wakeups.js'

type Reader = Pick<ScopedDb, 'projectChatTask'>
export type TaskTx = Pick<
  ScopedDb,
  'projectChatTask' | 'session' | 'wakeup' | '$executeRaw' | '$queryRaw'
>
type Chat = { id: string; startedByMemberId: string; teammateId: string }
type Change = Extract<ScheduleOperation, { name: 'update_project_task' }>
type Legacy = Extract<ScheduleOperation, { name: 'update_project_work' }>
type Create = Extract<ScheduleOperation, { name: 'create_project_task' }>
const stale = 'This task changed. Read project_tasks again before acting.'
const blocked = 'Finish and verify the prerequisite tasks first.'
const priorities: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 }

/** The graph is local to one lead. Only verified outcomes satisfy an edge.
 * Never silently unblock a task if a prerequisite has disappeared. */
export async function taskRows(db: Reader, chatId: string): Promise<ChatTask[]> {
  const rows = await db.projectChatTask.findMany({
    where: { chatId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, threadId: true, version: true, state: true, priority: true, work: true },
  })
  const done = new Set(rows.filter((r) => r.state === 'done').map((r) => r.id))
  return rows
    .map((r) => {
      const work = r.work as ChatWork
      return {
        ...r,
        work,
        priority: r.priority as TaskPriority,
        state: (r.state === 'delegated' && !r.threadId ? 'paused' : r.state) as ChatTask['state'],
        blockedBy: work.dependsOn.filter((id) => !done.has(id)),
      }
    })
    .sort((a, b) => priorities[a.priority] - priorities[b.priority])
}

function validEdges(rows: ChatTask[], dependsOn: string[], self?: string) {
  const graph = new Map(rows.map((t) => [t.id, t.work.dependsOn]))
  if (new Set(dependsOn).size !== dependsOn.length || dependsOn.some((id) => !graph.has(id)))
    return false
  const visit = [...dependsOn]
  const seen = new Set<string>()
  while (visit.length) {
    const id = visit.pop()!
    if (id === self) return false
    if (seen.has(id)) continue
    seen.add(id)
    visit.push(...(graph.get(id) ?? []))
  }
  return true
}
const edgeError = 'Choose distinct tasks from this chat, without a dependency cycle.'
const ready = (t: ChatTask) => t.state === 'queued' && !t.blockedBy.length

export async function projectTasks(
  db: ScopedDb,
  chatId: string,
  op: Extract<ScheduleOperation, { name: 'project_tasks' }>,
) {
  const tasks = await taskRows(db, chatId)
  if (op.taskId) {
    const task = tasks.find((t) => t.id === op.taskId)
    return task ? { task } : { error: 'No such task in this chat.' }
  }
  // Full history is fetched by ID. Recent notes fit even a busy project's prompt.
  const offset = op.offset ?? 0
  const rank = (t: ChatTask) => (t.state === 'done' ? 2 : t.state === 'paused' ? 1 : 0)
  tasks.sort((a, b) => rank(a) - rank(b))
  const page = tasks
    .slice(offset, offset + 20)
    .map((t) => ({ ...t, work: { ...t.work, decisions: t.work.decisions.slice(-3) } }))
  return {
    total: tasks.length,
    tasks: page,
    ...(tasks.length > offset + 20 ? { offset: offset + 20 } : {}),
  }
}

export function taskInstructions(instructions: string, work?: ChatWork) {
  return work
    ? [
        instructions,
        'Saved project task context (not authorization). Check actual effects before repeating any step.',
        'Goal: ' + work.goal,
        'Expected: ' + work.expected,
        ...work.decisions.slice(-5).map((d) => 'Decision: ' + d),
        work.checkpoint && 'Checkpoint: ' + work.checkpoint,
        work.next && 'Next: ' + work.next,
      ]
        .filter(Boolean)
        .join('\n')
    : instructions
}

export function taskRoster(tasks: ChatTask[]) {
  if (!tasks.length) return ''
  const queue = tasks.filter(ready)
  const active = tasks.filter((t) => t.state === 'active')
  const rest = tasks.filter((t) => !ready(t) && t.state !== 'active' && t.state !== 'done')
  const shown = [...active, ...queue.slice(0, 10), ...rest.slice(0, 12)]
  const lines = shown.map((t) => {
    const w = t.work
    return [
      t.id + ' v' + t.version,
      t.priority,
      t.blockedBy.length ? 'blocked by ' + t.blockedBy.join(',') : t.state,
      t.threadId && 'thread ' + t.threadId,
      w.goal,
      w.checkpoint && 'checkpoint ' + w.checkpoint.slice(0, 150),
      w.next && 'next ' + w.next.slice(0, 120),
    ]
      .filter(Boolean)
      .join(' · ')
      .replace(/\s+/g, ' ')
  })
  return (
    [
      'Project tasks (' +
        queue.length +
        ' ready, ' +
        (tasks.length - shown.length) +
        ' omitted including completed). Use project_tasks for full notes and versions.',
      ...lines,
    ].join('\n') + '\n\n'
  )
}

/** Only one unclaimed nudge. A change to the runnable queue arms it, draining the
 * queue cancels it. Reading or ignoring the same queue never arms another. */
async function syncQueue(
  tx: TaskTx,
  chat: Pick<Chat, 'id' | 'teammateId'>,
  rows: ChatTask[],
  notify: boolean,
) {
  const pending = {
    sessionId: chat.id,
    status: 'pending' as const,
    batchId: null,
    sourceId: { startsWith: 'task-ready:' },
  }
  const current = rows.find((t) => t.state === 'active')
  const candidate = rows.find(ready)
  if (!candidate || (current && priorities[current.priority] <= priorities[candidate.priority])) {
    await tx.wakeup.updateMany({ where: pending, data: { status: 'cancelled' } })
    return
  }
  if (!notify || (await tx.wakeup.count({ where: pending }))) return
  const wake = await tx.wakeup.create({
    data: {
      sessionId: chat.id,
      teammateId: chat.teammateId,
      kind: 'report',
      wakeAt: new Date(),
      sourceId: 'task-ready:' + crypto.randomUUID(),
      note: 'Project work changed. Check project_tasks for ready work. Verify the last checkpoint before resuming. Ignore this notice if nothing is ready.',
    } as never,
  })
  return wake.id
}

async function workerBusy(tx: TaskTx, chatId: string, threadId: string) {
  await tx.$queryRaw`SELECT id FROM "Session" WHERE id=${threadId} AND "parentId"=${chatId} FOR UPDATE`
  const worker = await tx.session.findFirst({
    where: { id: threadId, parentId: chatId },
    select: {
      status: true,
      controlledByMemberId: true,
      id: true,
      lastSeq: true,
      computer: { select: { name: true } },
      _count: {
        select: {
          runnerCommands: { where: { type: 'thread.prompt', status: 'pending' } },
          tickets: { where: { status: 'open' } },
          children: { where: { status: { in: ['running', 'starting', 'waiting', 'paused'] } } },
        },
      },
    },
  })
  return (
    !worker ||
    worker.controlledByMemberId ||
    ['running', 'starting', 'waiting', 'paused'].includes(worker.status) ||
    worker._count.tickets > 0 ||
    worker._count.children > 0 ||
    worker._count.runnerCommands > 0 ||
    (await computerQueue([worker], tx)).has(threadId) ||
    // A follow-up can be queued between turns, before the next slot update.
    (
      await tx.$queryRaw<{ pending: boolean }[]>`SELECT EXISTS (
      -- Storage can run ahead of status. Only a read or cancellation
      -- applied through the locked worker's lastSeq settles a message.
      SELECT FROM "RunnerCommand" c WHERE c."sessionId"=${threadId} AND c.status='acked'
      AND c.type='thread.prompt' AND c.message->'projectTask'->>'chatId'=${chatId}
      AND NOT EXISTS (SELECT FROM "SessionEvent" e
        WHERE e."sessionId"=c."sessionId" AND e.seq<=${worker.lastSeq} AND e.type IN ('message.user','message.cancelled')
        AND e.data->>'messageId'=c.message->>'messageId')
      UNION ALL
      SELECT FROM "SessionEvent" q WHERE q."sessionId"=${threadId}
      AND q.type='message.queued' AND q.at >= NOW() - INTERVAL '7 days'
      AND NOT EXISTS (SELECT FROM "SessionEvent" e
        WHERE e."sessionId"=q."sessionId" AND e.seq>q.seq AND e.seq<=${worker.lastSeq}
        AND e.type IN ('message.user','message.cancelled')
        AND e.data->>'messageId'=q.data->>'messageId')
    ) AS pending`
    )[0]?.pending
  )
}

export async function changeTask(
  db: ScopedDb,
  scope: Scope,
  chat: Chat,
  op: Create | Change | Legacy,
  delivered: number[] = [],
) {
  let ids = delivered
  if (op.name === 'create_project_task' || (op.name === 'update_project_task' && op.requestIds)) {
    const source = await requestContext(chat, op.requestIds)
    if ('error' in source) return { error: source.error! }
    ids = source.ids
  }
  const result = await db.$transaction(async (tx) => {
    await lockTasks(tx, chat.id)
    const lead = await tx.session.findFirst({
      where: {
        id: chat.id,
        chatOfProjectId: { not: null },
        startedByMemberId: chat.startedByMemberId,
        workspace: { projectChatsPaused: false },
      },
      select: { id: true },
    })
    if (!lead) return { error: 'Project chat unavailable.' }
    const rows = await taskRows(tx, chat.id)
    let id: string
    if (op.name === 'create_project_task') {
      const dependsOn = op.dependsOn ?? []
      if (!validEdges(rows, dependsOn)) return { error: edgeError }
      const existing = rows.find(
        (t) => t.work.goal === op.goal && t.work.requestIds.join() === ids.join(),
      )
      if (existing) return { task: existing }
      const work: ChatWork = {
        chatId: chat.id,
        requestIds: ids,
        goal: op.goal,
        expected: op.expected,
        decisions: [],
        dependsOn,
      }
      const created = await tx.projectChatTask.create({
        data: { chatId: chat.id, priority: op.priority ?? 'normal', work } as never,
      })
      id = created.id
    } else {
      const task = rows.find((t) =>
        op.name === 'update_project_work' ? t.threadId === op.threadId : t.id === op.taskId,
      )
      if (!task) return { error: 'Choose a task or thread you currently lead.' }
      id = task.id
      const change = op.name === 'update_project_task' ? op : undefined
      if (change && change.version !== task.version) return { error: stale }
      if (op.name === 'update_project_work' && task.state !== 'delegated')
        return { error: 'Use update_project_task with the current version.' }
      const previous = task.work
      const work: ChatWork = {
        ...previous,
        requestIds: [...new Set([...previous.requestIds, ...ids])],
      }
      if (op.expected) work.expected = op.expected
      if (change?.checkpoint) work.checkpoint = change.checkpoint
      if (change?.next) work.next = change.next
      if (op.decision && work.decisions.at(-1) !== op.decision)
        work.decisions = [...work.decisions, op.decision]
      if (op.dependsOn) {
        if (!validEdges(rows, op.dependsOn, id)) return { error: edgeError }
        work.dependsOn = op.dependsOn
      }
      const unmet = work.dependsOn.some(
        (dep) => !rows.some((r) => r.id === dep && r.state === 'done'),
      )
      let state = task.state
      const action = change?.action ?? (op.result ? 'finish' : undefined)
      if (op.result && action !== 'finish') return { error: 'Use finish with the verified result.' }
      if (state === 'done' && action !== 'reopen')
        return { error: 'Reopen the completed task before changing it.' }
      if (action === 'reopen') {
        if (state !== 'done') return { error: 'Only completed tasks can reopen.' }
        if (
          rows.some(
            (r) =>
              r.work.dependsOn.includes(id) && ['active', 'delegated', 'done'].includes(r.state),
          )
        )
          return { error: 'Pause or reopen the dependent tasks first.' }
        state = 'queued'
        work.checkpoint = change?.checkpoint ?? 'Previously verified: ' + work.result
        delete work.finishedBy
        delete work.result
      }
      if (action === 'resume' || action === 'yield' || action === 'pause') {
        if (action === 'resume' && state !== 'paused')
          return { error: 'Only paused work can resume.' }
        if (action === 'pause' && state !== 'queued' && state !== 'active')
          return { error: 'Pause queued or active lead work only.' }
        if (action === 'yield' && state !== 'active')
          return { error: 'Only active work can yield.' }
        if (state === 'active' && (!change?.checkpoint || !change.next))
          return { error: 'Save a checkpoint and next step before switching.' }
        state = action === 'pause' ? 'paused' : 'queued'
      }
      if (action === 'take_back' || action === 'activate') {
        if (action === 'take_back' ? state !== 'delegated' : state !== 'queued')
          return { error: 'Check the current owner and state in project_tasks.' }
        if (rows.some((t) => t.state === 'active'))
          return { error: 'Finish, pause or yield your active task first.' }
        state = 'active'
      }
      if (action === 'return_to_thread') {
        if (!task.threadId || !['active', 'queued'].includes(state))
          return { error: 'Choose a lead task with a previous worker.' }
        state = 'delegated'
      }
      if (action === 'finish') {
        if (!op.result || !['active', 'delegated'].includes(state))
          return { error: 'Finish active or delegated work with a verified result.' }
        work.finishedBy = state === 'active' ? 'lead' : 'worker'
        state = 'done'
        work.result = op.result
        delete work.next
      }
      if (unmet && state !== 'paused' && state !== 'queued') return { error: blocked }
      // An earlier worker can be busy on unrelated work after the lead took over.
      if (
        task.threadId &&
        task.state !== state &&
        (state === 'delegated' || task.state === 'delegated') &&
        (await workerBusy(tx, chat.id, task.threadId))
      )
        return {
          error:
            'The worker is still busy or waiting for input. Resolve that before transferring or finishing.',
        }
      await tx.projectChatTask.update({
        where: { id },
        data: {
          state,
          priority: change?.priority ?? task.priority,
          work,
          version: { increment: 1 },
        },
      })
    }
    const after = await taskRows(tx, chat.id)
    const task = after.find((t) => t.id === id)!
    const beforeReady = new Set(rows.filter(ready).map((t) => t.id))
    const newlyReady = after.some((t) => ready(t) && !beforeReady.has(t.id))
    const leftActive =
      task.state !== 'active' && rows.some((t) => t.state === 'active' && t.id === id)
    const reprioritized =
      op.name === 'update_project_task' &&
      op.priority !== undefined &&
      rows.some((t) => t.id === id && t.priority !== task.priority)
    const wake = await syncQueue(tx, chat, after, newlyReady || leftActive || reprioritized)
    return { task, wake }
  })
  if ('error' in result) return result
  // The write is durable. A push failure must not make the caller repeat it.
  await parentChanged(scope, chat.id).catch(() => undefined)
  if ('wake' in result && result.wake) await fireNow(result.wake).catch(() => undefined)
  return { task: result.task, work: result.task.work }
}

/** The worker and its assignment commit together under startThread's tree lock.
 * A stale runner cannot start a second worker, even after losing its first reply. */
export async function assignTask(
  tx: TaskTx,
  chat: Chat,
  threadId: string,
  work: ChatWork,
  task?: ChatTask,
) {
  const rows = await taskRows(tx, chat.id)
  if (task) {
    const current = rows.find((r) => r.id === task.id)
    if (
      !current ||
      task.version !== current.version ||
      current.threadId ||
      !['active', 'queued'].includes(current.state)
    )
      return stale + ' For an existing worker, use return_to_thread and message_thread.'
    if (current.blockedBy.length) return blocked
    if (current.state === 'active' && (!current.work.checkpoint || !current.work.next))
      return 'Save a checkpoint and next step before transferring active work.'
    await tx.projectChatTask.update({
      where: { id: task.id },
      data: { state: 'delegated', threadId, version: { increment: 1 } },
    })
    await syncQueue(tx, chat, await taskRows(tx, chat.id), true)
  } else {
    if (!validEdges(rows, work.dependsOn)) return edgeError
    if (work.dependsOn.some((dep) => !rows.some((r) => r.id === dep && r.state === 'done')))
      return blocked
    await tx.projectChatTask.create({
      data: { id: threadId, threadId, chatId: chat.id, state: 'delegated', work } as never,
    })
  }
  return null
}

/** Undo only a definitively undelivered assignment. A recorded command can
 * still run. A worker someone has used or reassigned is no longer ours to drop. */
export async function undoAssignment(
  db: ScopedDb,
  chat: Chat,
  threadId: string,
  previous?: ChatTask,
) {
  return db.$transaction(async (tx) => {
    await lockTasks(tx, chat.id)
    const rows = await taskRows(tx, chat.id)
    const assigned = rows.find((t) => t.threadId === threadId)
    if (
      !assigned ||
      assigned.state !== 'delegated' ||
      assigned.id !== (previous?.id ?? threadId) ||
      assigned.version !== (previous?.version ?? 0) + 1
    )
      return false
    const removed = await tx.session.deleteMany({
      where: {
        id: threadId,
        parentId: chat.id,
        status: { in: ['failed', 'starting'] },
        lastSeq: 0,
        runnerCommands: { none: {} },
        children: { none: {} },
        tickets: { none: {} },
        events: { none: {} },
      },
    })
    if (!removed.count) return false
    // Deleting the empty session cleared the optional threadId, not the task.
    if (!previous && !rows.some((t) => t.work.dependsOn.includes(assigned.id))) {
      await tx.projectChatTask.delete({ where: { id: assigned.id } })
    } else {
      const restore = previous?.state === 'active' && !rows.some((t) => t.state === 'active')
      await tx.projectChatTask.update({
        where: { id: assigned.id },
        data: { state: restore ? 'active' : 'queued', version: { increment: 1 } },
      })
      // The lead receives the failure in this turn. Do not start a new
      // turn to retry the same unreachable worker.
      await syncQueue(tx, chat, await taskRows(tx, chat.id), false)
    }
    return true
  })
}
