import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'

// The team told of a new Max customer (src/max-customers.ts): once per workspace, whatever Stripe
// repeats, and only once Max is paid. Stripe and Resend are faked. Runs against the local database
// of apps/api/.env (or DATABASE_URL), on rows of its own removed at the end; without one, skipped.
const fromEnvFile = () => {
  try {
    const line = readFileSync(new URL('../.env', import.meta.url), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('DATABASE_URL='))
    return line?.slice('DATABASE_URL='.length).replace(/^"|"$/g, '') || undefined
  } catch {
    return undefined
  }
}
process.env.DATABASE_URL ??= fromEnvFile() ?? 'postgresql://test@localhost/test'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
process.env.STRIPE_SECRET_KEY = 'sk_test_never_called'
process.env.RESEND_API_KEY = 're_never_called'
process.env.FEEDBACK_EMAILS = 'team@example.test'

async function reachable() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2_000,
  })
  try {
    await client.connect()
    await client.query('select 1 from "OpsAlert" limit 1')
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => {})
  }
}
const skip = (await reachable()) ? false : 'no database to reach (apps/api/.env DATABASE_URL)'

const { prisma } = await import('../src/db.js')
const billing = await import('../src/billing.js')
const { tellMaxCustomers } = await import('../src/max-customers.js')
const { openAlerts } = await import('../src/ops/alerts.js')
const { ownAlertMail } = await import('../src/triggers.js')

type Fake = Record<string, any>
const subscriptions = new Map<string, Fake>()
billing.stripeClient!.subscriptions.retrieve = (async (id: string) =>
  structuredClone(subscriptions.get(id))) as never

/** Mails sent, by a fake Resend that answers `status`. */
let mails: { key: string | null; body: Fake }[] = []
let status = 200
const realFetch = globalThis.fetch
globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  mails.push({
    key: new Headers(init?.headers).get('idempotency-key'),
    body: JSON.parse(String(init?.body)),
  })
  return Response.json(status === 200 ? { id: 'mail' } : { message: 'no' }, { status })
}) as typeof fetch

const id = randomUUID().slice(0, 8)
const organizationId = `org-max-customers-${id}`
const ownerId = `user-max-customers-${id}`
const now = Math.floor(Date.now() / 1000)
const MAX = 'brigade_cloud_monthly'
const STARTER = 'brigade_cloud_starter_monthly'
const INCLUDED = 'brigade_cloud_included_monthly'

/** A workspace with a Stripe subscription on `price`. */
async function subscribed(price: string, state = 'active') {
  const workspace = await prisma.workspace.create({
    data: { organizationId, name: `ws-${randomUUID().slice(0, 8)}` },
  })
  const subscription: Fake = {
    id: `sub_${randomUUID().slice(0, 8)}`,
    status: state,
    customer: `cus_${id}`,
    cancel_at_period_end: false,
    start_date: now,
    metadata: { workspaceId: workspace.id, userId: ownerId },
    items: {
      data: [
        {
          current_period_start: now - 86400,
          current_period_end: now + 86400,
          price: { lookup_key: price },
        },
      ],
    },
  }
  subscriptions.set(subscription.id, subscription)
  const save = () =>
    prisma.$transaction((tx) => billing.savePlan(tx, workspace.id, subscription as never))
  return { workspace, subscription, save }
}
const rowOf = (workspaceId: string) =>
  prisma.opsAlert.findUnique({ where: { key: `max-customer:${workspaceId}` } })

const cleanRows = async () => {
  const workspaces = await prisma.workspace.findMany({ where: { organizationId } })
  await prisma.opsAlert.deleteMany({
    where: { key: { in: workspaces.map((w) => `max-customer:${w.id}`) } },
  })
}
before(async () => {
  if (skip) return
  await prisma.organization.create({
    data: { id: organizationId, name: organizationId, slug: organizationId },
  })
  await prisma.user.create({
    data: { id: ownerId, name: 'Owner', email: `${ownerId}@example.com` },
  })
})
beforeEach(async () => {
  mails = []
  status = 200
  if (!skip) await cleanRows()
})
after(async () => {
  globalThis.fetch = realFetch
  if (skip) return
  await cleanRows()
  await prisma.organization.deleteMany({ where: { id: organizationId } })
  await prisma.user.deleteMany({ where: { id: ownerId } })
  await prisma.$disconnect()
})

test('a new Max subscription is told once, repeats and renewals included', { skip }, async () => {
  const { workspace, subscription, save } = await subscribed(MAX)
  await Promise.all([save(), save()])
  await tellMaxCustomers()
  assert.equal(mails.length, 1)
  const { key, body } = mails[0]!
  assert.equal(key, `brigade-max-customer-${workspace.id}`)
  assert.deepEqual(body.to, ['team@example.test'])
  assert.equal(body.subject, `New Max customer: ${workspace.name}`)
  assert.match(body.text, new RegExp(`${ownerId}@example\\.com`))
  // The webhook again, then a renewal.
  await save()
  subscription.items.data[0].current_period_start = now + 86400
  subscription.items.data[0].current_period_end = now + 2 * 86400
  await save()
  await tellMaxCustomers()
  assert.equal(mails.length, 1)
})

for (const from of [STARTER, INCLUDED])
  test(`moving up from ${from} is told, once Max is reached`, { skip }, async () => {
    const { workspace, subscription, save } = await subscribed(from)
    await save()
    assert.equal(await rowOf(workspace.id), null)
    subscription.items.data[0].price.lookup_key = MAX
    await save()
    await tellMaxCustomers()
    assert.equal(mails.length, 1)
    // Down, and up again: still the same customer.
    subscription.items.data[0].price.lookup_key = from
    await save()
    subscription.items.data[0].price.lookup_key = MAX
    await save()
    await tellMaxCustomers()
    assert.equal(mails.length, 1)
  })

test('Max not paid yet is not told', { skip }, async () => {
  for (const state of ['trialing', 'incomplete', 'past_due']) {
    const { workspace, subscription, save } = await subscribed(MAX, state)
    await save()
    assert.equal(await rowOf(workspace.id), null, state)
    subscription.status = 'active'
    await save()
    assert.ok(await rowOf(workspace.id), `${state}, then paid`)
  }
})

test('a mail that fails is sent on a later run, under the same key', { skip }, async () => {
  const { workspace, save } = await subscribed(MAX)
  await save()
  status = 422
  await assert.rejects(tellMaxCustomers(), /not told/)
  assert.equal((await rowOf(workspace.id))?.notifiedAt, null)
  status = 200
  await tellMaxCustomers()
  await tellMaxCustomers()
  assert.equal(mails.length, 2)
  assert.equal(mails[0]!.key, mails[1]!.key)
  assert.deepEqual(mails[0]!.body, mails[1]!.body)
})

test('from the 11th customer, the mail says to end the offer', { skip }, async () => {
  const saves = []
  for (let i = 0; i < 12; i++) saves.push(await subscribed(MAX))
  for (const { save } of saves) await save()
  await tellMaxCustomers()
  const full = mails.map((m) => /The offer is full/.test(m.body.text))
  const number = mails.map((m) => Number(/number (\d+)/.exec(m.body.text)![1]))
  assert.equal(mails.length, 12)
  assert.deepEqual(
    full,
    number.map((n) => n >= 11),
  )
  assert.ok(full.includes(true))
})

test('it is no open problem, and triggers do not drop its mail', { skip }, async () => {
  const { workspace, save } = await subscribed(MAX)
  await save()
  await tellMaxCustomers()
  assert.ok(!(await openAlerts()).some((a) => a.key.endsWith(workspace.id)))
  const { from, subject } = mails[0]!.body
  assert.equal(ownAlertMail({ kind: 'email' }, { payload: { from, subject } } as never), false)
})
