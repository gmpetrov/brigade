import type { ThreadPrompt } from '@brigade/contracts'
import { HTTPException } from 'hono/http-exception'
import type { ScopedDb } from './db.js'

export async function lockTasks(tx: Pick<ScopedDb, '$executeRaw'>, chatId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'tree:' + chatId}, 0))`
}

/**
 * Called in the same transaction that stores the prompt (or a cap ticket).
 * A transfer takes this lock too. It either wins before this check, or sees
 * a pending command and cannot transfer the task out from under the worker.
 */
export async function claimFollowUp(
  tx: Pick<ScopedDb, '$executeRaw'>,
  threadId: string,
  task: NonNullable<ThreadPrompt['projectTask']>,
) {
  await lockTasks(tx, task.chatId)
  const claimed =
    await tx.$executeRaw`UPDATE "ProjectChatTask" SET version=version+1,"updatedAt"=NOW()
    WHERE id=${task.id} AND "chatId"=${task.chatId} AND "threadId"=${threadId}
    AND version=${task.version} AND state='delegated'`
  if (!claimed)
    throw new HTTPException(409, {
      message:
        'The assignment changed before this message could be sent. Read project_tasks again.',
    })
}
