// One subscription signed in on several computers. An account row is a login on one computer, so
// a member's Claude Max signed in on their Mac and on the cloud computer is two rows, while the
// provider counts their usage, and stops them at its limits, as one: the usage menu shows it once
// (the freshest reading of its logins), and a limit one login meets is its others' too, so no
// thread is sent to them into it. Only a limit is shared: a reading or a reply that worked stays
// its own login's, so one delivered late can't undo another's. Two rows are one subscription
// when they are the same member's, for the same provider, under the same email, and their CLIs did
// not name two different organizations (vendorOrg: Claude's organization, Codex's ChatGPT account): one
// email can hold a personal plan and a team seat. Only the member's own rows: an email can be typed
// by whoever adds an account, so another member's row never takes on this one's usage or limits.
import { prisma } from './db.js'

export type SubscriptionRow = {
  id: string
  memberId: string
  provider: string
  email: string | null
  vendorOrg: string | null
  createdAt: Date
}

const sameEmail = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** Whether two account rows are logins of one subscription. */
export const sameSubscription = (
  a: Omit<SubscriptionRow, 'id' | 'createdAt'>,
  b: Omit<SubscriptionRow, 'id' | 'createdAt'>,
) =>
  a.memberId === b.memberId &&
  a.provider === b.provider &&
  sameEmail(a.email, b.email) &&
  (!a.vendorOrg || !b.vendorOrg || a.vendorOrg === b.vendorOrg)

/**
 * Each row's subscription, named by the id of its oldest row. A row whose organization is unknown
 * (a Claude token can't tell) joins its email's logins only when they name a single organization:
 * under one email with a personal plan and a team seat, it can't be told which, so it stands alone
 * rather than take on the wrong one's limits.
 */
export function subscriptionIds(rows: SubscriptionRow[]): Map<string, string> {
  const ids = new Map<string, string>()
  const oldestFirst = [...rows].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  )
  const known = oldestFirst.filter((r) => r.vendorOrg)
  const unknown = oldestFirst.filter((r) => !r.vendorOrg)
  const heads: SubscriptionRow[] = []
  for (const row of known) {
    const head = heads.find((h) => sameSubscription(h, row))
    if (head) ids.set(row.id, head.id)
    else {
      heads.push(row)
      ids.set(row.id, row.id)
    }
  }
  for (const row of unknown) {
    const orgs = heads.filter((h) => h.vendorOrg && sameSubscription(h, row))
    // None known: the unknown ones of an email are one; one known: it's that one; several: alone.
    const head =
      orgs.length === 1
        ? orgs[0]
        : orgs.length === 0
          ? heads.find((h) => !h.vendorOrg && sameSubscription(h, row))
          : undefined
    if (head) ids.set(row.id, head.id)
    else {
      if (orgs.length === 0) heads.push(row)
      ids.set(row.id, row.id)
    }
  }
  return ids
}

/**
 * The ids of the account's subscription's logins in its workspace, itself first: its usage and its
 * limits are theirs too. Grouped as subscriptionIds groups them, so a login whose organization is
 * unknown reaches one subscription only. Only itself while its email is unknown.
 */
export async function subscriptionLogins(workspaceId: string, accountId: string) {
  const select = {
    id: true,
    memberId: true,
    provider: true,
    email: true,
    vendorOrg: true,
    createdAt: true,
  } as const
  const account = await prisma.account.findFirst({ where: { id: accountId, workspaceId }, select })
  if (!account) return []
  if (!account.email?.trim()) return [account.id]
  const rows = await prisma.account.findMany({
    where: {
      workspaceId,
      memberId: account.memberId,
      provider: account.provider,
      email: { equals: account.email.trim(), mode: 'insensitive' },
    },
    select,
  })
  const ids = subscriptionIds(rows.some((r) => r.id === account.id) ? rows : [...rows, account])
  const own = ids.get(account.id)
  return [
    account.id,
    ...rows.filter((r) => r.id !== account.id && ids.get(r.id) === own).map((r) => r.id),
  ]
}

/**
 * A login that just joined its subscription (its identity read after the others', or changed):
 * out of usage too while one of its others is, so a thread isn't sent to it into the same limit.
 */
export async function takeSubscriptionLimit(workspaceId: string, accountId: string) {
  const logins = await subscriptionLogins(workspaceId, accountId)
  if (logins.length < 2) return
  const out = await prisma.account.findFirst({
    where: { id: { in: logins.slice(1) }, workspaceId, exhaustedUntil: { gt: new Date() } },
    orderBy: { exhaustedUntil: 'desc' },
    select: { exhaustedUntil: true },
  })
  if (!out?.exhaustedUntil) return
  // Never shortens a later one of its own.
  await prisma.account.updateMany({
    where: {
      id: accountId,
      workspaceId,
      OR: [{ exhaustedUntil: null }, { exhaustedUntil: { lt: out.exhaustedUntil } }],
    },
    data: { exhaustedUntil: out.exhaustedUntil },
  })
}
