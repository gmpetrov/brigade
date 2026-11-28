// One subscription signed in on several computers. An account row is a login on one computer, so
// a member's Claude Max signed in on their Mac and on the cloud computer is two rows, while the
// provider counts their usage, and stops them at its limits, as one. Two rows are one subscription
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
 * joins the oldest of its email's that is known, so each row is in exactly one.
 */
export function subscriptionIds(rows: SubscriptionRow[]): Map<string, string> {
  const ids = new Map<string, string>()
  const oldestFirst = [...rows].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  )
  // Known organizations first: an unknown one then joins the oldest it matches.
  const known = oldestFirst.filter((r) => r.vendorOrg)
  const unknown = oldestFirst.filter((r) => !r.vendorOrg)
  const heads: SubscriptionRow[] = []
  for (const row of [...known, ...unknown]) {
    const head = heads.find((h) => sameSubscription(h, row))
    if (head) ids.set(row.id, head.id)
    else {
      heads.push(row)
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
