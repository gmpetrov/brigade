// A teammate's read_board (docs/board.md, Read by teammates): the Board as the person its thread
// works for sees it on the Board page (board.ts, the one place it is computed), so what a teammate
// reads of the workspace never disagrees with what people see. Or, with a thread's id, that
// thread's sub-threads, as its Tree section shows them (thread-tree.ts). Every member reads both
// for any thread of the workspace; a teammate reads them for the member its thread works for,
// within its own library access: a list it may not read gives no line of its text, the card
// keeps its threads. Read only: it writes in a thread with message_thread, which checks that.
//
// Before it, a teammate knew other threads only through search_workspace's summaries, written
// once a thread is idle: a routine set up to watch the workspace's hand-offs found nothing to read,
// and asked a person for that access again on each of its runs.
import {
  type BoardCard,
  type BoardThread,
  READ_BOARD_DONE_MAX,
  READ_BOARD_TOOL,
  type ScheduleOperation,
} from '@brigade/contracts'
import { board } from './board.js'
import { prisma, type ScopedDb } from './db.js'
import { teammateLibraryAccess } from './library-folders.js'
import type { Role, WorkspaceScope } from './scope.js'
import { threadTree } from './thread-tree.js'

type Operation = Extract<ScheduleOperation, { name: typeof READ_BOARD_TOOL }>

export const isBoardOperation = (op: ScheduleOperation): op is Operation =>
  op.name === READ_BOARD_TOOL

/** The stopped threads read_board lists at most, the latest first: the others are counted. */
const STOPPED_MAX = 20

type Session = {
  id: string
  organizationId: string
  workspaceId: string
  startedByMemberId: string
  playbookRunId: string | null
}

/** How a thread shows in what read_board returns. */
const threadOut = (t: BoardThread) => ({
  id: t.id,
  title: t.title,
  teammate: t.teammate.name,
  status: t.status,
  ...(t.routine ? { routine: t.routine.title } : {}),
})

/**
 * The scope of the member the thread works for: its starter, whom a routine's run and a
 * sub-thread work for too. Their role only says what they may close on the Board, which
 * read_board does not return.
 */
async function memberScope(session: Session): Promise<WorkspaceScope> {
  const member = await prisma.member.findUnique({
    where: { id: session.startedByMemberId },
    select: { userId: true, role: true },
  })
  return {
    organizationId: session.organizationId,
    workspaceId: session.workspaceId,
    memberId: session.startedByMemberId,
    userId: member?.userId ?? '',
    role: (member?.role as Role | undefined) ?? 'member',
  }
}

export async function handleBoardCall(
  db: ScopedDb,
  session: Session,
  teammate: Parameters<typeof teammateLibraryAccess>[1],
  op: Operation,
): Promise<object | { error: string }> {
  if (session.playbookRunId)
    return { error: "A playbook's run reads only its own threads: list_children shows them." }
  if (op.threadId) return subThreads(db, session.workspaceId, op.threadId)

  const projects = await db.project.findMany({ select: { id: true, name: true } })
  const asked = op.project?.toLowerCase()
  const project = asked
    ? projects.find((p) => p.id === op.project || p.name.toLowerCase() === asked)
    : undefined
  if (asked && !project)
    return {
      error: `No project is called "${op.project}". The projects: ${
        projects.map((p) => p.name).join(', ') || 'none'
      }.`,
    }
  const projectName = new Map(projects.map((p) => [p.id, p.name]))
  const inProject = (projectId: string | null) => !project || projectId === project.id

  const [read, access] = await Promise.all([
    board(db, await memberScope(session)),
    teammateLibraryAccess(db, teammate),
  ])
  // The lists it may read, by document: a line's text and its list's name come from its file.
  const readable = new Set(
    read.lists.filter((l) => access.of(l.path) !== 'none').map((l) => l.documentId),
  )
  const hidden = (list: { documentId: string } | null) => !!list && !readable.has(list.documentId)

  const cardOut = (c: BoardCard) => {
    const unread = hidden(c.list)
    return {
      // A line of a list it may not read goes by its first thread's title.
      title: unread ? (c.threads[0]?.title ?? 'A line of a list you may not read') : c.title,
      ...(c.reason ? { why: c.reason } : {}),
      // A thread's error, or the choice it asks: the thread's words, never the list's.
      ...(c.note ? { note: c.note } : {}),
      ...(c.list && !unread
        ? { list: c.list.section ? `${c.list.title} › ${c.list.section}` : c.list.title }
        : {}),
      ...(c.projectId && !project ? { project: projectName.get(c.projectId) } : {}),
      ...(c.kind === 'routine' ? { routineId: c.key.slice('routine:'.length) } : {}),
      threads: c.threads.map(threadOut),
      ...(c.pulls.length
        ? { pulls: c.pulls.map((p) => `${p.repository}#${p.number} (${p.state})`) }
        : {}),
      since: c.at,
      ...(c.wakeAt ? { wakesAt: c.wakeAt } : {}),
    }
  }

  const cards = read.cards.filter((c) => inProject(c.projectId))
  const done = cards.filter((c) => c.column === 'done')
  const stopped = read.stopped.filter((s) => inProject(s.projectId))
  const routines = read.routines.filter((r) => inProject(r.projectId))
  // A routine's last run that waits on a person (a ticket, a question): the Board counts it as
  // ended, and no card shows it.
  const lastIds = routines.flatMap((r) => (r.last ? [r.last.id] : []))
  const waiting = new Set(
    lastIds.length
      ? (
          await db.session.findMany({
            where: { id: { in: lastIds }, status: 'waiting' },
            select: { id: true },
          })
        ).map((s) => s.id)
      : [],
  )

  return {
    ...(project ? { project: project.name } : {}),
    needsYou: cards.filter((c) => c.column === 'needs_you').map(cardOut),
    inProgress: cards.filter((c) => c.column === 'in_progress').map(cardOut),
    doneThisWeek: done.slice(0, READ_BOARD_DONE_MAX).map((c) => {
      const { why: _why, since: _since, ...card } = cardOut(c)
      return { ...card, at: c.done?.at ?? c.at, ...(c.done?.by ? { by: c.done.by } : {}) }
    }),
    ...(done.length > READ_BOARD_DONE_MAX ? { moreDone: done.length - READ_BOARD_DONE_MAX } : {}),
    routines: routines.map((r) => ({
      id: r.id,
      title: r.title,
      teammate: r.teammate.name,
      ...(r.projectId && !project ? { project: projectName.get(r.projectId) } : {}),
      cron: `${r.cron} (${r.timezone})`,
      health: r.health,
      week: r.week,
      ...(r.running ? { runningSince: r.running.since } : {}),
      lastRun: r.last
        ? {
            threadId: r.last.id,
            at: r.last.at,
            outcome: waiting.has(r.last.id) ? 'waiting_on_person' : r.last.outcome,
            ...(r.last.summary ? { summary: r.last.summary } : {}),
          }
        : null,
      ...(r.error ? { error: r.error } : {}),
      nextRunAt: r.nextRunAt,
    })),
    stopped: stopped.slice(0, STOPPED_MAX).map((s) => ({
      title: hidden(s.list) ? 'A line of a list you may not read' : s.title,
      threadId: s.threadId,
      teammate: s.teammate.name,
      idleSince: s.idleSince,
    })),
    ...(stopped.length > STOPPED_MAX ? { moreStopped: stopped.length - STOPPED_MAX } : {}),
    hint:
      "needsYou waits on a person: each one's why says what. Give threadId for a thread's sub-threads. " +
      'Read only: message_thread writes in a thread you may write in.',
  }
}

/** A thread's sub-threads, each with when it last moved: its Tree section, for a teammate. */
async function subThreads(db: ScopedDb, workspaceId: string, threadId: string) {
  const thread = await db.session.findFirst({
    where: { id: threadId },
    select: {
      id: true,
      title: true,
      status: true,
      parentId: true,
      rootId: true,
      updatedAt: true,
      teammate: { select: { name: true } },
      schedule: { select: { title: true } },
      _count: { select: { tickets: { where: { status: 'open' } } } },
    },
  })
  if (!thread) return { error: 'No thread of this workspace has that id.' }
  const tree = await threadTree(db, workspaceId, thread)
  const moved = new Map(
    tree.nodes.length
      ? (
          await db.session.findMany({
            where: { id: { in: tree.nodes.map((n) => n.id) } },
            select: { id: true, updatedAt: true },
          })
        ).map((s) => [s.id, s.updatedAt.toISOString()])
      : [],
  )
  return {
    thread: {
      id: thread.id,
      title: thread.title,
      teammate: thread.teammate.name,
      status: thread.status,
      ...(thread._count.tickets ? { openTickets: thread._count.tickets } : {}),
      ...(thread.parentId ? { parentId: thread.parentId } : {}),
      ...(thread.schedule ? { routine: thread.schedule.title } : {}),
      lastActivity: thread.updatedAt.toISOString(),
    },
    subThreads: tree.nodes.map((n) => ({
      id: n.id,
      title: n.title,
      parentId: n.parentId,
      teammate: n.teammate.name,
      computer: n.computer.name,
      state: n.state,
      ...(n.report ? { report: `${n.report.status}: ${n.report.summary}` } : {}),
      ...(n.pullRequests.length
        ? { pulls: n.pullRequests.map((p) => `${p.repository}#${p.number} (${p.state})`) }
        : {}),
      startedAt: n.createdAt,
      lastActivity: moved.get(n.id) ?? n.createdAt,
    })),
    ...(tree.nodes.length ? {} : { note: 'It has no sub-threads.' }),
  }
}
