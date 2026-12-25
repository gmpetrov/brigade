import { mayWrite } from './account-sharing.js'
import { waitingNow } from './pull-requests.js'
import { stateOf } from './thread-tree.js'
import { reportOf } from './children.js'
import type { WorkspaceScope } from './scope.js'
import {
  type ProjectWorkRow,
  type ChatWork,
  type ScheduleOperation,
  PERSON_WORDS_MAX,
} from '@brigade/contracts'
import { Prisma, prisma, type ScopedDb } from './db.js'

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
   ORDER BY seq DESC LIMIT 12`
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

export async function validDependencies(
  db: Pick<ScopedDb, 'session'>,
  chatId: string,
  ids: string[],
  self?: string,
) {
  return (
    !ids.length ||
    (!ids.includes(self ?? '') &&
      (await db.session.count({
        where: { parentId: chatId, origin: 'child', id: { in: ids }, archivedAt: null },
      })) === ids.length)
  )
}

type Update = Extract<ScheduleOperation, { name: 'update_project_work' }>
/** Serialize corrections and new instructions with a row lock. Never overwrite a
 * concurrent hand-back. Notes describe work and can't grant a permission. */
export async function updateWork(
  db: ScopedDb,
  chatId: string,
  op: Update,
  requestIds: number[] = [],
) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Session" WHERE id=${op.threadId} AND "parentId"=${chatId} FOR UPDATE`
    const child = await tx.session.findFirst({
      where: { id: op.threadId, parentId: chatId, origin: 'child' },
      select: { title: true, chatWork: true },
    })
    if (!child) return { error: 'Choose a thread you currently lead.' }
    if (op.dependsOn && !(await validDependencies(tx, chatId, op.dependsOn, op.threadId)))
      return { error: 'Dependencies must be distinct other threads you lead.' }
    const old = workOf(child.chatWork, chatId)
    const work: ChatWork = {
      chatId,
      goal: old?.goal ?? child.title,
      requestIds: [...new Set([...(old?.requestIds ?? []), ...requestIds])],
      expected: op.expected ?? old?.expected ?? child.title,
      decisions: [
        ...(old?.decisions ?? []),
        ...(op.decision && old?.decisions.at(-1) !== op.decision ? [op.decision] : []),
      ],
      dependsOn: op.dependsOn ?? old?.dependsOn ?? [],
      ...(op.result
        ? { result: op.result }
        : old?.result && !requestIds.length && !op.expected
          ? { result: old.result }
          : {}),
    }
    await tx.session.updateMany({
      where: { id: op.threadId, parentId: chatId },
      data: { chatWork: work },
    })
    return { work }
  })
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
  return rows.map((t) => ({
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
  }))
}
