// Choices nobody picked yet wait on a person: one rule for everything that counts what waits on
// someone (Home's Needs you and its count, the sidebar, the app badge, a list item's state, the
// Board, the Tasks board), as failed threads do (src/failed.ts).
//
// A teammate that ends its reply on a choices card (OFFER_CHOICES_TOOL, written as a `choices`
// block) offered alternatives for a person to pick from: the thread stops there until someone
// does. It waits while the thread is idle, until a message comes in it: a person's (a pick is
// one) or one Brigade writes there (a wake-up, a child's report), as the card in the thread
// reads it: any message after the card closes it. Or until a person dismisses it without
// picking (Session.choicesDismissedSeq): the thread stops then. And only while recent: a choice
// nobody made in CHOICE_DAYS closes as a stopped thread does (docs/board.md). Not in a child
// thread (it reports to its parent's teammate), a routine's run, a playbook's run nobody
// joined, nor once the thread is archived or done. It waits on whoever started the thread,
// unless they put it away for later; the boards, which every member shares, take it whoever
// started it.
import { type Choices, OFFER_CHOICES_TOOL, safeChoices, STOPPED_DAYS } from '@brigade/contracts'
import { type Prisma, prisma, type ScopedDb } from './db.js'

const DAY = 24 * 60 * 60_000
/** A choice nobody made waits this long, then closes with its thread, as Stopped does. */
export const CHOICE_DAYS = STOPPED_DAYS
/** The highest seq a column holds (a PostgreSQL integer). */
const LAST_INT = 2_147_483_647
/** Threads whose events are read in one query: a few, so the query stays small. */
const CHUNK = 200

/** A thread whose choices may wait on a person, whoever started it. */
export const CHOICE_THREAD = {
  status: 'idle',
  parentId: null,
  scheduleId: null,
  archivedAt: null,
  doneAt: null,
  OR: [{ playbookRunId: null, quiet: false }, { surfacedAt: { not: null } }],
} satisfies Prisma.SessionWhereInput

/** Choices a teammate offered that nobody picked: its card's event, since when, what it asks. */
export type ChoiceWaiting = { seq: number; at: Date; question: string; choices: Choices }

/**
 * A thread, with the choices card a person dismissed, if any: it and those before it are closed.
 * And the card its events end on as noted when they were stored (Session.choicesSeq), true while
 * choicesThrough is its lastSeq.
 */
type Floor = {
  id: string
  choicesDismissedSeq: number | null
  lastSeq: number
  choicesSeq: number | null
  choicesThrough: number | null
}

/** What choicesOf reads of a thread. */
export const FLOOR = {
  id: true,
  choicesDismissedSeq: true,
  lastSeq: true,
  choicesSeq: true,
  choicesThrough: true,
} satisfies Prisma.SessionSelect

/** A choices card offered: a `tool.started` event of OFFER_CHOICES_TOOL. */
const isOffer = (event: { type: string; toolName?: unknown }) =>
  event.type === 'tool.started' &&
  typeof event.toolName === 'string' &&
  event.toolName.endsWith(OFFER_CHOICES_TOOL)

/**
 * The choices card a thread ends on (Session.choicesSeq) once these events of it, in order, come
 * after `current`: a card it can show waits, until a message comes in. As the thread's card reads
 * it: one it could not show leaves the one before it.
 */
export function choicesAfter(
  current: number | null,
  events: { seq: number; event: { type: string } }[],
): number | null {
  let seq = current
  for (const { seq: at, event } of events) {
    if (event.type === 'message.user') seq = null
    else if (isOffer(event) && safeChoices((event as { input?: unknown }).input)) seq = at
  }
  return seq
}

/** Its choicesSeq is true: noted as its events were stored. Not before its first event. */
const noted = (t: Floor) => t.lastSeq > 0 && t.choicesThrough === t.lastSeq

/**
 * The choices card each of these threads ended on that nobody answered: the latest one after
 * the last message in it and the card dismissed, offered `since` then if given. Read from the
 * card each thread noted; a thread that noted none is looked up in its events, a chunk at a time,
 * and noted then.
 */
async function choicesOf(db: ScopedDb, threads: Floor[], since: Date | null) {
  const cards = await notedCards(db, threads.filter(noted))
  for (let i = 0, rest = threads.filter((t) => !noted(t)); i < rest.length; i += CHUNK)
    for (const [id, card] of await lookedUp(db, rest.slice(i, i + CHUNK))) cards.set(id, card)
  const found = new Map<string, ChoiceWaiting>()
  for (const t of threads) {
    const card = cards.get(t.id)
    if (!card || card.seq <= (t.choicesDismissedSeq ?? -1)) continue
    if (since && card.at < since) continue
    found.set(t.id, card)
  }
  return found
}

/** A card's event, as the thread shows it: none when it cannot. */
function cardOf(offer: { seq: number; at: Date; data: unknown }): ChoiceWaiting | undefined {
  const choices = safeChoices((offer.data as { input?: unknown } | null)?.input)
  return choices ? { seq: offer.seq, at: offer.at, question: choices.question, choices } : undefined
}

/** The cards these threads noted: their events, read by key. */
async function notedCards(db: ScopedDb, threads: Floor[]) {
  const cards = new Map<string, ChoiceWaiting>()
  const offered = threads.filter((t) => t.choicesSeq !== null)
  for (let i = 0; i < offered.length; i += CHUNK) {
    const chunk = offered.slice(i, i + CHUNK)
    const seqOf = new Map(chunk.map((t) => [t.id, t.choicesSeq]))
    const events = await db.sessionEvent.findMany({
      where: {
        sessionId: { in: chunk.map((t) => t.id) },
        seq: { in: [...new Set(chunk.map((t) => t.choicesSeq!))] },
        type: 'tool.started',
      },
      select: { sessionId: true, seq: true, at: true, data: true },
    })
    for (const event of events) {
      if (seqOf.get(event.sessionId) !== event.seq) continue
      const card = cardOf(event)
      if (card) cards.set(event.sessionId, card)
    }
  }
  return cards
}

/**
 * Up to where a thread's events are looked at: its lastSeq, the contiguous events the runner's
 * note builds on, so the note is true where it says. One stored past a gap is not read until
 * the gap fills, as the thread shows it. A thread before its first event: all of them.
 */
const through = (t: Floor) => (t.lastSeq > 0 ? t.lastSeq : LAST_INT)

/**
 * The card each of these threads ends on, looked for in their events: the latest one after the
 * last message in it. Then noted on the thread, unless an event was stored meanwhile; without
 * touching its updatedAt, which is its activity.
 */
async function lookedUp(db: ScopedDb, threads: Floor[]) {
  const cards = new Map<string, ChoiceWaiting>()
  if (!threads.length) return cards
  const written = await db.sessionEvent.groupBy({
    by: ['sessionId'],
    where: {
      OR: threads.map((t) => ({ sessionId: t.id, seq: { lte: through(t) } })),
      type: 'message.user',
    },
    _max: { seq: true },
  })
  const after = new Map(written.map((w) => [w.sessionId, w._max.seq ?? -1]))
  // Only what came after each one's last message: one turn or a few, never the whole thread.
  const offers = await db.sessionEvent.findMany({
    where: {
      OR: threads.map((t) => ({
        sessionId: t.id,
        seq: { gt: after.get(t.id) ?? -1, lte: through(t) },
      })),
      type: 'tool.started',
      data: { path: ['toolName'], string_ends_with: OFFER_CHOICES_TOOL },
    },
    orderBy: { seq: 'desc' },
    select: { sessionId: true, seq: true, at: true, data: true },
  })
  for (const offer of offers) {
    if (cards.has(offer.sessionId)) continue
    // As the thread's card reads it: one it could not show does not wait on anyone.
    const card = cardOf(offer)
    if (card) cards.set(offer.sessionId, card)
  }
  const toNote = threads.filter((t) => t.lastSeq > 0)
  if (toNote.length)
    await prisma.$executeRaw`
      UPDATE "Session" s SET "choicesSeq" = v.seq, "choicesThrough" = v.last
      FROM unnest(
        ${toNote.map((t) => t.id)}::text[],
        ${toNote.map((t) => cards.get(t.id)?.seq ?? null)}::int[],
        ${toNote.map((t) => t.lastSeq)}::int[]
      ) AS v(id, seq, last)
      WHERE s.id = v.id AND s."lastSeq" = v.last
        AND s."choicesThrough" IS DISTINCT FROM v.last`.catch((error: unknown) =>
      console.warn(`choices not noted: ${String(error)}`),
    )
  return cards
}

/** Since when a choice nobody made still waits. */
const recent = (now: Date) => new Date(now.getTime() - CHOICE_DAYS * DAY)

/**
 * The choices card a thread's conversation shows open, however old, whatever the thread is
 * doing: what a person may dismiss.
 */
export async function openChoices(db: ScopedDb, thread: Floor) {
  return (await choicesOf(db, [thread], null)).get(thread.id)
}

/**
 * Among these threads, those whose choices wait on a person, whoever started them (the boards'
 * rule: Tasks, a list's items, the Board): by thread.
 */
export async function choicesWaitingAmong(
  db: ScopedDb,
  sessionIds: string[],
  now = new Date(),
): Promise<Map<string, ChoiceWaiting>> {
  if (!sessionIds.length) return new Map()
  const threads = await db.session.findMany({
    where: { id: { in: sessionIds }, ...CHOICE_THREAD },
    select: FLOOR,
  })
  return choicesOf(db, threads, recent(now))
}

export type ThreadChoice = ChoiceWaiting & {
  id: string
  title: string
  teammate: { id: string; name: string }
}

/**
 * The threads whose choices wait on this member: those they started, not put away for later,
 * active in the last CHOICE_DAYS; the latest first. Each idle one is read, however many: a
 * cap before knowing which offered choices would lose an old one behind newer quiet threads.
 */
export async function choicesWaitingOn(
  db: ScopedDb,
  memberId: string,
  now = new Date(),
): Promise<ThreadChoice[]> {
  const threads = await db.session.findMany({
    where: {
      ...CHOICE_THREAD,
      startedByMemberId: memberId,
      laters: { none: { memberId, until: { gt: new Date() } } },
      updatedAt: { gte: new Date(now.getTime() - CHOICE_DAYS * DAY) },
    },
    select: {
      ...FLOOR,
      title: true,
      teammate: { select: { id: true, name: true } },
    },
  })
  const choices = await choicesOf(db, threads, recent(now))
  return threads
    .flatMap((t): ThreadChoice[] => {
      const c = choices.get(t.id)
      return c ? [{ ...c, id: t.id, title: t.title, teammate: t.teammate }] : []
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime())
}
