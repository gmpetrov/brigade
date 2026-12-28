// A workspace that starts paying for Max: Brigade's team is told once, by mail, so that its setup
// help by email starts (docs/billing.md, "Setup help with Max"). Kept as an OpsAlert row of its
// own key, written as already resolved: it is no problem, so the ops checks and GET /health/ops
// leave it alone. Its `notifiedAt` says whether the mail went.
//
// Mailed where feedback goes and not as an ops alert: triggers drop those (src/ops/alerts.ts
// isOwnAlert), and this one is there to start work.
import { env } from './config.js'
import { prisma, type Prisma } from './db.js'
import { addressOf } from './mail/names.js'
import { resendConfigured, sendEmail } from './mail/resend.js'

const PREFIX = 'max-customer:'
/** How many Max customers the offer is for. Past them, the mail says to take it off the pages. */
export const SETUP_OFFER = 11

/**
 * The workspace pays for Max: owed to the team, the first time only. Safe on every read of the
 * subscription (each webhook, each renewal): its row is made once and never removed. Written in
 * the billing lock's transaction, so it is there exactly when the plan is.
 */
export async function noteMaxCustomer(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string | undefined,
) {
  const now = new Date()
  await tx.opsAlert.createMany({
    data: {
      key: `${PREFIX}${workspaceId}`,
      severity: 'info',
      title: 'New Max customer',
      // Who subscribed: an id only, their address is read when the mail goes.
      detail: userId ?? '',
      firstAt: now,
      lastAt: now,
      resolvedAt: now,
    },
    skipDuplicates: true,
  })
}

/**
 * Mail the team about each new Max customer not told yet. One that fails stays owed and goes on a
 * later run, under the same idempotency key, so Resend sends it once.
 */
export async function tellMaxCustomers(now = new Date()) {
  const owed = await prisma.opsAlert.findMany({
    where: { key: { startsWith: PREFIX }, notifiedAt: null },
    orderBy: { firstAt: 'asc' },
    take: 20,
  })
  const failed: unknown[] = []
  for (const row of owed) {
    try {
      await tell(row)
      await prisma.opsAlert.update({ where: { key: row.key }, data: { notifiedAt: now } })
    } catch (error) {
      failed.push(error)
    }
  }
  if (failed.length) throw new AggregateError(failed, `new Max customer not told: ${failed[0]}`)
}

async function tell(row: { key: string; detail: string; firstAt: Date }) {
  const workspaceId = row.key.slice(PREFIX.length)
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true, organizationId: true, organization: { select: { name: true } } },
  })
  // Deleted before the mail went: nobody to help.
  if (!workspace) return
  const select = { name: true, email: true } as const
  const person =
    (row.detail && (await prisma.user.findUnique({ where: { id: row.detail }, select }))) ||
    (
      await prisma.member.findFirst({
        where: { organizationId: workspace.organizationId, role: 'owner' },
        orderBy: { createdAt: 'asc' },
        select: { user: { select } },
      })
    )?.user
  const number = await prisma.opsAlert.count({
    where: { key: { startsWith: PREFIX }, firstAt: { lte: row.firstAt } },
  })
  const text = [
    `A workspace now pays for Max. It is Max customer number ${number}.`,
    '',
    `Workspace: ${workspace.name} (${workspace.organization.name}, ${workspaceId})`,
    `Contact: ${person ? `${person.name || person.email} <${person.email}>` : 'unknown'}`,
    '',
    number <= SETUP_OFFER
      ? 'To do: start their setup by email. No calls.'
      : `The setup offer was for the first ${SETUP_OFFER}. If they subscribed while it was still on the pricing page, help them too.`,
    ...(number >= SETUP_OFFER
      ? ['', 'The offer is full: take it off the pages (docs/billing.md, "Setup help with Max").']
      : []),
  ].join('\n')

  const to = env.FEEDBACK_EMAILS.length ? env.FEEDBACK_EMAILS : env.OPS_ALERT_EMAILS
  // Locally and in previews no mail leaves: it is in the API's log.
  if (!resendConfigured() || to.length === 0) return console.log(`new Max customer:\n${text}`)
  await sendEmail(
    {
      from: `Brigade billing <${addressOf('billing')}>`,
      to,
      subject: `New Max customer: ${workspace.name}`,
      text,
    },
    `brigade-max-customer-${workspaceId}`,
  )
}
