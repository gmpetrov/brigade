import { mayWrite } from './account-sharing.js'
import { waitingNow } from './pull-requests.js'
import { stateOf } from './thread-tree.js'
import { reportOf } from './children.js'
import type { WorkspaceScope } from './scope.js'
import {
  type ProjectWorkRow,
  type ChatWork,
  type ChatTask,
  PERSON_WORDS_MAX,
} from '@brigade/contracts'
import { Prisma, prisma, type ScopedDb } from './db.js'

import { taskRows } from './project-tasks.js'

type Chat = { id: string; startedByMemberId: string }

type Request = { seq: number; text: string }
const excerpt = (s: string, size: number) => (s.length > size ? s.slice(0, size) + ' [excerpt]' : s)

/** Only events written by this chat's owner. A wake-up, report or another chat's
 * message cannot supply the text, even when the caller provides an exact sequence. */
async function requests(chat: Chat, ids?: number[], before?: number) {
  return prisma.$queryRaw<Request[]>`
   SELECT seq, data->>'text' AS text FROM "SessionEvent"
   WHERE "sessionId" = ${chat.id} AND type='message.user'
     AND data->>'memberId'=${chat.startedByMemberId}
     AND data->>'text' IS NOT NULL
     ${ids ? Prisma.sql`AND seq IN (${Prisma.join(ids)})` : Prisma.empty}
     ${before ? Prisma.sql`AND seq < ${before}` : Prisma.empty}
   ORDER BY seq DESC LIMIT ${ids?.length ?? 12}`
}

export async function projectRequests(chat: Chat, before?: number) {
  const rows = await requests(chat, undefined, before)
  return {
    requests: rows.map((r) => ({ id: r.seq, text: excerpt(r.text, 600) })),
    ...(rows.length === 12 ? { before: rows.at(-1)!.seq } : {}),
  }
}

export async function requestContext(chat: Chat, ids?: number[]) {
  const rows = await requests(chat, ids)
  if (!rows.length || (ids ? rows.length !== new Set(ids).size : rows.length !== 1))
    return {
      error:
        'Use project_requests to choose the exact requestIds for this job and its clarifications. Only this chat owner’s messages count.',
    } as const
  rows.reverse()
  return {
    ids: rows.map((r) => r.seq),
    words: rows
      .map(
        (r) =>
          'Request ' + r.seq + '\n' + excerpt(r.text, Math.floor(PERSON_WORDS_MAX / rows.length)),
      )
      .join('\n\n'),
  }
}

export function workOf(value: unknown, chatId: string) {
  const work = value as ChatWork | null
  return work?.chatId === chatId ? work : undefined
}

/** Both levels, including reviews. Pulls use the same waiting rules as Today.
 * Skip the tree's file and usage queries on the hot path above the composer. */
export async function projectWork(
  db: ScopedDb,
  scope: WorkspaceScope,
  chatId: string,
): Promise<ProjectWorkRow[]> {
  const rows = await db.session.findMany({
    where: { rootId: chatId, origin: 'child', archivedAt: null, chiefDecisionId: null },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      title: true,
      status: true,
      report: true,
      doneAt: true,
      chatWork: true,
      parentId: true,
      teammate: { select: { id: true, name: true } },
      startedByMemberId: true,
      othersMayPrompt: true,
      controlledByMemberId: true,
      computer: { select: { kind: true } },
      _count: { select: { tickets: { where: { status: 'open' } } } },
      pullRequests: { where: waitingNow, select: { repository: true, number: true, title: true } },
    },
  })
  const running = new Set(
    rows.filter((r) => r.status === 'running' || r.status === 'starting').map((r) => r.parentId),
  )
  const tasks = await taskRows(db, chatId)
  const lead = await db.session.findFirstOrThrow({
    where: { id: chatId },
    select: {
      startedByMemberId: true,
      controlledByMemberId: true,
      teammate: { select: { id: true, name: true } },
    },
  })
  const linked = new Map(tasks.map((t) => [t.threadId, t]))
  const manage = lead.startedByMemberId === scope.memberId && !lead.controlledByMemberId
  const result: ProjectWorkRow[] = []
  const describe = (task: ChatTask, row?: ProjectWorkRow): ProjectWorkRow => {
    const { work, ...info } = task
    const direct =
      task.state !== 'delegated' && (task.state !== 'done' || work.finishedBy === 'lead' || !row)
    const state =
      task.state === 'queued'
        ? task.blockedBy.length
          ? 'blocked'
          : 'ready'
        : task.state === 'active'
          ? 'working'
          : task.state === 'delegated'
            ? row?.state === 'done'
              ? 'review'
              : (row?.state ?? 'paused')
            : task.state
    const attention = row && ['needs_you', 'working', 'waiting', 'failed'].includes(row.state)
    return {
      id: row?.id ?? task.id,
      parentId: chatId,
      title: row && task.id === row.id ? row.title : work.goal,
      teammate: direct ? lead.teammate : (row?.teammate ?? lead.teammate),
      lead: direct,
      state: attention ? row.state : state,
      status: row?.status ?? 'idle',
      mayWrite: !direct && !!row?.mayWrite,
      mayManage: manage,
      task: info,
      work,
      pulls: row?.pulls ?? [],
      report: row?.report,
    }
  }
  for (const t of rows) {
    const row: ProjectWorkRow = {
      id: t.id,
      title: t.title,
      teammate: t.teammate,
      parentId: t.parentId ?? chatId,
      status: t.status,
      mayWrite: !t.controlledByMemberId && mayWrite(t, scope),
      state: stateOf({
        ...t,
        tickets: t._count.tickets + t.pullRequests.length,
        childrenAtWork: running.has(t.id) ? 1 : 0,
      }),
      pulls: t.pullRequests,
      work: workOf(t.chatWork, chatId),
      report: reportOf(t.report)?.summary.slice(0, 320),
    }
    const task = linked.get(t.id)
    result.push(task ? describe(task, row) : row)
  }
  for (const task of tasks) if (!task.threadId) result.push(describe(task))
  const order = new Map(tasks.map((t, i) => [t.id, i]))
  const rank = (r: ProjectWorkRow) => order.get(r.task?.id ?? '') ?? tasks.length
  return result.sort((a, b) => rank(a) - rank(b))
}
