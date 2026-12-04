// Routines that could not start because their computer was off (schedules.ts, fire). Their owner
// gets one ticket a computer, not one a routine: what did not run and when, that it runs once the
// computer is back, and, where Brigade Cloud is sold, that Cloud keeps routines running while it
// is off. When the computer's runner says hello again (hub/runner-messages.ts), each routine the
// ticket names runs once, however many of its firings it missed, and the ticket closes.
import { billingEnabled } from './billing.js'
import { cloudAvailable } from './cloud.js'
import { prisma, scoped, type Scope } from './db.js'
import type { Schedule, Teammate } from './generated/prisma/client.js'
import { hubs } from './hub.js'
import { fire, localTime } from './schedules.js'

/** A firing's error when its computer was off: the schedule's lastError, as before. */
export const OFFLINE = 'the computer is offline'

/** A routine that did not run, as its ticket keeps it: its latest missed firing. */
export type MissedRun = { scheduleId: string; title: string; dueAt: string; due: string }

/** The ticket's payload: whose, which computer, what it missed (docs/schedules.md). */
export type OfflineRunsPayload = {
  memberId: string
  /** Each routine it names, so Needs you shows the ticket rather than each routine (failed.ts). */
  scheduleIds: string[]
  offlineRuns: { computerId: string; missed: MissedRun[]; cloudOffer: boolean }
}

type Computer = { id: string; name: string; kind: string; memberId: string | null }

/** What its owner calls the computer: "your Mac" for their own, else its name. */
async function computerWord(computer: Computer, ownerMemberId: string) {
  if (computer.kind !== 'member_machine' || computer.memberId !== ownerMemberId)
    return computer.name
  const runner = await prisma.runner.findFirst({
    where: { computerId: computer.id },
    orderBy: { lastSeenAt: 'desc' },
    select: { platform: true },
  })
  const platform = runner?.platform ?? ''
  if (platform.startsWith('darwin')) return 'your Mac'
  if (platform.startsWith('win32')) return 'your PC'
  return 'your computer'
}

/** The ticket's title: one routine by name and time, several by number. */
export function offlineTitle(missed: MissedRun[], computer: string) {
  if (missed.length === 1)
    return `“${missed[0]!.title}” didn't run at ${missed[0]!.due}: ${computer} was off`
  return `${missed.length} routines didn't run: ${computer} was off`
}

const lockKey = (computerId: string, memberId: string) => `offline-runs:${computerId}:${memberId}`

/**
 * A firing that found its computer off: the schedule keeps the error, and its owner's ticket for
 * that computer names the routine, with this firing's time (a routine named already keeps one
 * line, its latest). Under a lock on the computer and owner: firings at the same minute make one
 * ticket.
 */
export async function noteMissedRun(
  schedule: Pick<
    Schedule,
    'id' | 'title' | 'timezone' | 'ownerMemberId' | 'organizationId' | 'workspaceId'
  >,
  computer: Computer,
  dueAt: Date,
) {
  const scope: Scope = {
    organizationId: schedule.organizationId,
    workspaceId: schedule.workspaceId,
  }
  const db = scoped(scope)
  await db.schedule.updateMany({ where: { id: schedule.id }, data: { lastError: OFFLINE } })
  const word = await computerWord(computer, schedule.ownerMemberId)
  const line: MissedRun = {
    scheduleId: schedule.id,
    title: schedule.title,
    dueAt: dueAt.toISOString(),
    due: localTime(dueAt, schedule.timezone),
  }
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(computer.id, schedule.ownerMemberId)}, 0))`
    const open = await tx.ticket.findFirst({
      where: {
        workspaceId: scope.workspaceId,
        type: 'question',
        status: 'open',
        AND: [
          { payload: { path: ['offlineRuns', 'computerId'], equals: computer.id } },
          { payload: { path: ['memberId'], equals: schedule.ownerMemberId } },
        ],
      },
    })
    const before = (open?.payload as OfflineRunsPayload | undefined)?.offlineRuns.missed ?? []
    const missed = [...before.filter((m) => m.scheduleId !== schedule.id), line]
    const payload: OfflineRunsPayload = {
      memberId: schedule.ownerMemberId,
      scheduleIds: missed.map((m) => m.scheduleId),
      offlineRuns: {
        computerId: computer.id,
        missed,
        // Sold here and not had (else the run would have gone to the cloud computer).
        cloudOffer: billingEnabled() && cloudAvailable(),
      },
    }
    const title = offlineTitle(missed, word)
    if (open) await tx.ticket.update({ where: { id: open.id }, data: { title, payload } })
    else
      await tx.ticket.create({
        data: { ...scope, type: 'question', title, payload },
      })
  })
  const hub = hubs.get(scope.workspaceId)
  hub.notifyList('tickets.updated')
}

/**
 * The computer is back (its runner's hello): each routine its open tickets name runs once, now,
 * unless it ran meanwhile or was paused or deleted. A ticket is claimed (closed) before its runs
 * start, so two hellos at once never run a routine twice; a run that cannot start makes its own
 * ticket again (fire), and one lost meanwhile leaves its routine in Needs you with Run now
 * (failed.ts: its lastError stays until a run starts).
 */
export async function catchUpMissed(scope: Scope, computerId: string) {
  const tickets = await prisma.ticket.findMany({
    where: {
      workspaceId: scope.workspaceId,
      type: 'question',
      status: 'open',
      payload: { path: ['offlineRuns', 'computerId'], equals: computerId },
    },
    select: { id: true, payload: true },
  })
  const started: string[] = []
  for (const ticket of tickets) {
    const { count } = await prisma.ticket.updateMany({
      where: { id: ticket.id, status: 'open' },
      data: { status: 'resolved', resolvedAt: new Date() },
    })
    if (!count) continue
    hubs.get(scope.workspaceId).notifyList('tickets.updated')
    const { missed } = (ticket.payload as OfflineRunsPayload).offlineRuns
    for (const run of missed) {
      const schedule = await prisma.schedule.findFirst({
        where: {
          id: run.scheduleId,
          workspaceId: scope.workspaceId,
          pausedAt: null,
          // Ran meanwhile (Run now, or a firing on another computer): nothing to catch up.
          lastError: OFFLINE,
        },
        include: { teammate: true },
      })
      if (!schedule) continue
      const result = await fire(
        schedule as Schedule & { teammate: Teammate },
        new Date(run.dueAt),
        {
          late: true,
        },
      ).catch((error: unknown) => {
        console.error(`schedule ${schedule.id}: could not catch up`, error)
        return null
      })
      if (result && 'threadId' in result) started.push(result.threadId)
    }
  }
  return started
}
