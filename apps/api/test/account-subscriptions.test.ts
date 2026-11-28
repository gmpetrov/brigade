import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import type { SequencedEvent } from '@brigade/contracts'
import pg from 'pg'

// One subscription signed in on several computers (src/subscriptions.ts): its logins are grouped
// into one subscription, and the usage and limits one of them meets are the others' too, but never
// another member's or another organization's under the same email. The grouping is pure; what a
// turn's events change is against apps/api/.env's database, skipped without one.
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

async function reachable() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2_000,
  })
  try {
    await client.connect()
    await client.query('select "vendorOrg" from "Account" limit 1')
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => {})
  }
}
const skip = (await reachable()) ? false : 'no database to reach (apps/api/.env DATABASE_URL)'

const { subscriptionIds } = await import('../src/subscriptions.js')

const row = (
  id: string,
  over: Partial<{
    memberId: string
    provider: string
    email: string | null
    vendorOrg: string | null
  }> = {},
  day = Number(id.replace(/\D/g, '')) || 1,
) => ({
  id,
  memberId: 'm1',
  provider: 'claude_code',
  email: 'ada@example.com',
  vendorOrg: null,
  createdAt: new Date(Date.UTC(2026, 10, day)),
  ...over,
})

test("one member's logins under one email are one subscription, named by the oldest", () => {
  const ids = subscriptionIds([row('a2'), row('a1', { email: ' ADA@example.com ' })])
  assert.equal(ids.get('a1'), 'a1')
  assert.equal(ids.get('a2'), 'a1')
})

test('two organizations under one email stay apart; an unknown one joins only a single one', () => {
  // Personal and team under one email: a token that can't tell which stands alone.
  const both = subscriptionIds([
    row('a1'),
    row('a2', { vendorOrg: 'team' }),
    row('a3', { vendorOrg: 'personal' }),
  ])
  assert.deepEqual(
    ['a1', 'a2', 'a3'].map((id) => both.get(id)),
    ['a1', 'a2', 'a3'],
  )
  // One organization known: it is that one, oldest or not. None known: the unknown ones are one.
  const one = subscriptionIds([row('a1'), row('a2', { vendorOrg: 'personal' }), row('a4')])
  assert.deepEqual(
    ['a1', 'a2', 'a4'].map((id) => one.get(id)),
    ['a2', 'a2', 'a2'],
  )
  const none = subscriptionIds([row('a1'), row('a4')])
  assert.equal(none.get('a4'), 'a1')
})

test("another member's, another provider's and an unknown email stay their own", () => {
  const ids = subscriptionIds([
    row('a1'),
    row('a2', { memberId: 'm2' }),
    row('a3', { provider: 'codex' }),
    row('a4', { email: null }),
    row('a5', { email: null }),
  ])
  for (const id of ['a2', 'a3', 'a4', 'a5']) assert.equal(ids.get(id), id)
})

const { prisma } = await import('../src/db.js')
const { inHub } = await import('../src/hub/context.js')
const { noteEvents } = await import('../src/hub/thread-events.js')
const { noteOneAccount } = await import('../src/account-health.js')
const { takeSubscriptionLimit } = await import('../src/subscriptions.js')

const run = randomUUID().slice(0, 8)
const org = `org-sub-${run}`
const users = [`u-sub-${run}`, `u2-sub-${run}`]
const memberId = `m-sub-${run}`
const otherMemberId = `m2-sub-${run}`
let workspaceId: string
let session: Awaited<ReturnType<typeof prisma.session.create>>
const ids: Record<'cloud' | 'mac' | 'others' | 'codex', string> = {} as never
let macComputerId: string

before(async () => {
  if (skip) return
  await prisma.organization.create({ data: { id: org, name: 'Sub', slug: org } })
  for (const [i, id] of users.entries())
    await prisma.user.create({ data: { id, name: `User ${i}`, email: `${id}@example.com` } })
  await prisma.member.create({
    data: { id: memberId, organizationId: org, userId: users[0]!, role: 'owner' },
  })
  await prisma.member.create({
    data: { id: otherMemberId, organizationId: org, userId: users[1]!, role: 'member' },
  })
  workspaceId = (await prisma.workspace.create({ data: { organizationId: org, name: 'Sub' } })).id
  const cloud = await prisma.computer.create({
    data: { organizationId: org, workspaceId, kind: 'cloud', name: 'Cloud', status: 'running' },
  })
  const mac = await prisma.computer.create({
    data: { organizationId: org, workspaceId, kind: 'member_machine', memberId, name: 'Mac' },
  })
  macComputerId = mac.id
  const account = (data: {
    memberId: string
    computerId: string
    provider?: 'claude_code' | 'codex'
    email: string | null
    vendorOrg?: string
    label: string
  }) =>
    prisma.account
      .create({
        data: {
          organizationId: org,
          workspaceId,
          provider: 'claude_code',
          status: 'ready',
          source: 'brigade',
          ...data,
        },
      })
      .then((a) => a.id)
  // The member's plan as a token on the cloud computer (no organization known), and on their Mac.
  ids.cloud = await account({
    memberId,
    computerId: cloud.id,
    email: 'ada@example.com',
    label: 'Claude on the cloud',
  })
  ids.mac = await account({
    memberId,
    computerId: mac.id,
    email: 'Ada@Example.com',
    vendorOrg: 'personal-org',
    label: 'Claude on the Mac',
  })
  // Another member typed the same email on the cloud computer: never theirs to change.
  ids.others = await account({
    memberId: otherMemberId,
    computerId: cloud.id,
    email: 'ada@example.com',
    label: "Someone else's",
  })
  ids.codex = await account({
    memberId,
    computerId: cloud.id,
    provider: 'codex',
    email: 'ada@example.com',
    label: 'Codex',
  })
  const teammate = await prisma.teammate.create({
    data: { organizationId: org, workspaceId, name: 'Riley' } as never,
  })
  session = await prisma.session.create({
    data: {
      organizationId: org,
      workspaceId,
      teammateId: teammate.id,
      startedByMemberId: memberId,
      computerId: cloud.id,
      accountId: ids.cloud,
      title: 'A thread',
      status: 'running',
      lastSeq: 0,
    } as never,
  })
})

after(async () => {
  if (skip) return
  await prisma.workspace.deleteMany({ where: { organizationId: org } })
  await prisma.organization.deleteMany({ where: { id: org } })
  await prisma.user.deleteMany({ where: { id: { in: users } } })
})

const at = new Date().toISOString()
const read = async () =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(ids).map(async ([name, id]) => [
        name,
        await prisma.account.findUniqueOrThrow({ where: { id } }),
      ]),
    ),
  ) as Record<keyof typeof ids, Awaited<ReturnType<typeof prisma.account.findUniqueOrThrow>>>

test(
  'out of usage on one computer: its logins elsewhere are out too, no one else',
  { skip },
  async () => {
    const resetsAt = new Date(Date.now() + 3 * 60 * 60_000).toISOString()
    const events: SequencedEvent[] = [
      {
        seq: 1,
        event: {
          at,
          type: 'account.switched',
          fromAccountId: ids.cloud,
          toAccountId: null,
          reason: 'usage_limit',
          resetsAt,
        },
      },
    ]
    // A hub's own memory, for what noteEvents keeps between tries (noteFailures).
    const kept = new Map<string, unknown>()
    const hub = {
      workspaceId,
      local: <T>(key: string, make: () => T): T => {
        if (!kept.has(key)) kept.set(key, make())
        return kept.get(key) as T
      },
    }
    assert.equal(await inHub(hub as never, () => noteEvents(session, events)), true)
    const after = await read()
    assert.equal(after.cloud.exhaustedUntil?.toISOString(), resetsAt)
    assert.equal(after.mac.exhaustedUntil?.toISOString(), resetsAt)
    assert.equal(after.others.exhaustedUntil, null)
    assert.equal(after.codex.exhaustedUntil, null)
  },
)

test("a reading or a reply that worked stays its own login's", { skip }, async () => {
  const limits = [{ window: 'seven_day', utilization: 0.42, resetsAt: null }]
  const before = (await read()).mac.exhaustedUntil
  assert.ok(before, 'the Mac is out from the test before')
  // A reply on the cloud computer, maybe delivered late: the Mac's limit stays.
  await noteOneAccount(session, ids.cloud, [
    { seq: 2, event: { at, type: 'usage.updated', limits } },
    { seq: 3, event: { at, type: 'message.done', id: 'm1', text: 'Done.' } as never },
  ])
  const after = await read()
  assert.deepEqual(after.cloud.lastUsage, limits)
  assert.equal(after.cloud.exhaustedUntil, null)
  assert.equal(after.mac.lastUsage, null)
  assert.equal(after.mac.exhaustedUntil?.toISOString(), before.toISOString())
})

test(
  'a login that joins its subscription late is out while another of it is',
  { skip },
  async () => {
    const until = new Date(Date.now() + 2 * 60 * 60_000)
    await prisma.account.update({ where: { id: ids.cloud }, data: { exhaustedUntil: until } })
    // Signed in on the Mac before its identity was read (Codex's, after a turn).
    const late = await prisma.account.create({
      data: {
        organizationId: org,
        workspaceId,
        memberId,
        computerId: macComputerId,
        provider: 'claude_code',
        source: 'brigade',
        status: 'ready',
        label: 'Read late',
        email: null,
      },
    })
    await takeSubscriptionLimit(workspaceId, late.id)
    assert.equal(
      (await prisma.account.findUniqueOrThrow({ where: { id: late.id } })).exhaustedUntil,
      null,
    )
    await prisma.account.update({
      where: { id: late.id },
      data: { email: 'ada@example.com', vendorOrg: 'personal-org' },
    })
    await takeSubscriptionLimit(workspaceId, late.id)
    const joined = await prisma.account.findUniqueOrThrow({ where: { id: late.id } })
    assert.ok(joined.exhaustedUntil && joined.exhaustedUntil >= until)
    // A later limit of its own is never shortened.
    const later = new Date(Date.now() + 9 * 60 * 60_000)
    await prisma.account.update({ where: { id: late.id }, data: { exhaustedUntil: later } })
    await takeSubscriptionLimit(workspaceId, late.id)
    assert.equal(
      (
        await prisma.account.findUniqueOrThrow({ where: { id: late.id } })
      ).exhaustedUntil?.toISOString(),
      later.toISOString(),
    )
    await prisma.account.delete({ where: { id: late.id } })
  },
)

test("a token can't tell personal from team: its limit stays its own", { skip }, async () => {
  await prisma.account.updateMany({
    where: { id: { in: [ids.cloud, ids.mac] } },
    data: { exhaustedUntil: null },
  })
  await prisma.account.create({
    data: {
      organizationId: org,
      workspaceId,
      memberId,
      computerId: macComputerId,
      provider: 'claude_code',
      source: 'brigade',
      status: 'ready',
      label: 'Team seat',
      email: 'ada@example.com',
      vendorOrg: 'team-org',
    },
  })
  const kept = new Map<string, unknown>()
  const hub = {
    workspaceId,
    local: <T>(key: string, make: () => T): T => {
      if (!kept.has(key)) kept.set(key, make())
      return kept.get(key) as T
    },
  }
  const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString()
  await inHub(hub as never, () =>
    noteEvents(session, [
      {
        seq: 4,
        event: {
          at,
          type: 'account.switched',
          fromAccountId: ids.cloud,
          toAccountId: null,
          reason: 'usage_limit',
          resetsAt,
        },
      },
    ]),
  )
  const after = await read()
  assert.equal(after.cloud.exhaustedUntil?.toISOString(), resetsAt)
  assert.equal(after.mac.exhaustedUntil, null)
})
