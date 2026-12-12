import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { parseEnv } from 'node:util'
import {
  INCLUDED_AI_WINDOW,
  INCLUDED_DEFAULT_MODEL,
  INCLUDED_MODELS,
  INCLUDED_NO_PLAN,
  includedHarness,
  includedModel,
  includedUsedUp,
  isHarnessModel,
  loginOf,
  resetsIn,
} from '@brigade/contracts'

// AI included (docs/included-ai.md): the plan's monthly credits, spent by Pi through the API's
// proxy to OpenRouter with Brigade's own key. Against the API's development database
// (apps/api/.env), in an organization of its own removed at the end; skipped when no database
// answers. OpenRouter itself is never called: its answers are made here.
const envFile = new URL('../.env', import.meta.url)
if (!process.env.DATABASE_URL && existsSync(envFile))
  process.env.DATABASE_URL = parseEnv(readFileSync(envFile, 'utf8')).DATABASE_URL
process.env.DATABASE_URL ??= 'postgresql://localhost:1/none'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')

const { prisma, scoped } = await import('../src/db.js')
const ai = await import('../src/included-ai.js')
const proxy = await import('../src/routes/runner-included-ai.js')
const database = await Promise.race([
  prisma.$queryRaw`select 1`.then(() => true),
  new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
]).catch(() => false)

const GLM = includedModel(INCLUDED_DEFAULT_MODEL)!

test('the included models run on their own harness, GLM on Pi the default among them', () => {
  assert.ok(INCLUDED_MODELS.length > 0)
  for (const m of INCLUDED_MODELS) assert.ok(m.maxPrice.input > 0 && m.maxPrice.output > 0, m.id)
  assert.equal(INCLUDED_MODELS[0]!.id, INCLUDED_DEFAULT_MODEL)
  assert.equal(includedHarness(INCLUDED_DEFAULT_MODEL), 'pi')
  assert.equal(loginOf('pi', INCLUDED_DEFAULT_MODEL), 'openrouter')
  // As teammates name them: Claude's and GPT's natively, on Claude Code and Codex.
  assert.equal(includedHarness('claude-haiku-5-5'), 'claude_code')
  assert.equal(includedHarness('gpt-6-luna'), 'codex')
  assert.equal(includedHarness('openrouter/google/gemini-3.8-flash'), 'pi')
  for (const id of ['claude-haiku-5-5', 'gpt-6-luna', 'openrouter/google/gemini-3.8-flash'])
    assert.ok(isHarnessModel(includedHarness(id)!, id), id)
  // Claude's frontier models would spend $10 in a few turns.
  assert.equal(includedModel('openrouter/anthropic/claude-opus-5.5'), undefined)
  assert.equal(includedHarness('claude-opus-5-5'), undefined)
})

test('the used-up message says when the credits reset, as the runner reads it', () => {
  const now = Date.parse('2026-12-01T00:00:00Z')
  const at = new Date(now + (3 * 1440 + 4 * 60 + 5) * 60_000)
  assert.equal(resetsIn(at, now), '3d 4h 5m')
  assert.match(includedUsedUp(at, now), /^Insufficient credits: .* reset in 3d 4h 5m\.$/)
  assert.match(INCLUDED_NO_PLAN, /^Payment required/)
})

test('the request to OpenRouter runs only the model asked, within what was reserved', () => {
  const body = proxy.upstreamBody(
    {
      model: 'z-ai/glm-5.3',
      messages: [],
      stream: true,
      max_tokens: 64_000,
      models: ['anthropic/claude-opus-5.5'],
      plugins: [{ id: 'web' }],
      n: 4,
      web_search_options: {},
      modalities: ['image'],
      provider: { sort: 'price' },
    },
    GLM,
    'z-ai/glm-5.3',
    5000,
  ) as Record<string, unknown>
  assert.equal(body.model, 'z-ai/glm-5.3')
  assert.equal(body.max_tokens, 5000)
  assert.equal(body.models, undefined)
  assert.equal(body.plugins, undefined)
  assert.equal(body.n, undefined)
  assert.equal(body.web_search_options, undefined)
  assert.equal(body.modalities, undefined)
  assert.deepEqual(body.usage, { include: true })
  assert.deepEqual(body.stream_options, { include_usage: true })
  assert.deepEqual(body.provider, {
    sort: 'price',
    max_price: { prompt: GLM.maxPrice.input, completion: GLM.maxPrice.output },
  })
  // A request that names max_completion_tokens keeps that name.
  const other = proxy.upstreamBody(
    { model: 'z-ai/glm-5.3', max_completion_tokens: 99 },
    GLM,
    'z-ai/glm-5.3',
    50,
  ) as Record<string, unknown>
  assert.equal(other.max_completion_tokens, 50)
  assert.equal(other.max_tokens, undefined)
})

const sse = (events: unknown[], split = 7) => {
  const text = `${events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')}`
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      // Cut anywhere, as the network does.
      for (let i = 0; i < bytes.length; i += split) controller.enqueue(bytes.slice(i, i + split))
      controller.close()
    },
  })
}

test('a streamed answer passes on unchanged, its id and cost read on the way', async () => {
  const events = [
    { id: 'gen-1', choices: [{ delta: { content: 'Hel' } }] },
    { id: 'gen-1', choices: [{ delta: { content: 'lo' } }] },
    {
      id: 'gen-1',
      choices: [],
      usage: { prompt_tokens: 1200, completion_tokens: 30, cost: 0.000126 },
    },
    '[DONE]',
  ]
  let seen: unknown
  let complete: boolean | undefined
  const out = proxy.metered(sse(events), (s, c) => {
    seen = s
    complete = c
  })
  const text = await new Response(out).text()
  assert.ok(text.includes('"content":"Hel"') && text.endsWith('data: [DONE]\n\n'))
  assert.deepEqual(seen, {
    generationId: 'gen-1',
    costUsd: 0.000126,
    inputTokens: 1200,
    outputTokens: 30,
  })
  assert.equal(complete, true)
})

test('a streamed answer the runner stops reading still ends once, cut', async () => {
  let ends = 0
  let complete: boolean | undefined
  const never = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"id":"gen-2","choices":[]}\n\n'))
    },
  })
  const out = proxy.metered(never, (_s, c) => {
    ends++
    complete = c
  })
  const reader = out.getReader()
  await reader.read()
  await reader.cancel()
  assert.equal(ends, 1)
  assert.equal(complete, false)
})

test('a call’s cost: OpenRouter’s, else its tokens at the highest price, else what it reserved', () => {
  assert.equal(ai.costOf({ reservedMicros: 900 }, GLM, { costUsd: 0.000126 }), 126)
  assert.equal(
    ai.costOf({ reservedMicros: 900 }, GLM, { inputTokens: 1000, outputTokens: 100 }),
    ai.callMicros(GLM, 1000, 100),
  )
  assert.equal(ai.costOf({ reservedMicros: 900 }, GLM, {}), 900)
})

describe('AI included credits', { skip: !database && 'no database answers' }, () => {
  const suffix = randomUUID().slice(0, 8)
  const org = `org-inc-${suffix}`
  const userId = `user-inc-${suffix}`
  const memberId = `member-inc-${suffix}`
  const runnerToken = `token-inc-${suffix}`
  let workspaceId = ''
  let cloud = ''
  let db: ReturnType<typeof scoped>
  const start = new Date(Date.now() - 86_400_000)
  const end = new Date(Date.now() + 20 * 86_400_000)
  let paid = true
  const sources = { ...ai.includedSource }
  let flagBefore: Awaited<ReturnType<typeof prisma.featureFlag.findUnique>> = null

  before(async () => {
    ai.includedSource.key = () => 'sk-or-test'
    ai.includedSource.period = async (id) => (paid && id === workspaceId ? { start, end } : null)
    await prisma.organization.create({ data: { id: org, name: 'Included', slug: org } })
    await prisma.user.create({ data: { id: userId, name: 'Ada', email: `${userId}@test.local` } })
    await prisma.member.create({
      data: { id: memberId, organizationId: org, userId, role: 'owner' },
    })
    workspaceId = (
      await prisma.workspace.create({ data: { organizationId: org, name: 'Included' } })
    ).id
    db = scoped({ organizationId: org, workspaceId })
    cloud = (
      await db.computer.create({
        data: { kind: 'cloud', name: 'Cloud computer', status: 'running' },
      } as never)
    ).id
    const { hashToken } = await import('../src/hub.js')
    await prisma.runner.create({
      data: {
        organizationId: org,
        workspaceId,
        computerId: cloud,
        tokenHash: hashToken(runnerToken),
      },
    })
    flagBefore = await prisma.featureFlag.findUnique({ where: { key: 'pi_api_keys' } })
  })

  after(async () => {
    Object.assign(ai.includedSource, sources)
    if (flagBefore) {
      const { key: _key, updatedAt: _at, ...rest } = flagBefore
      await prisma.featureFlag.update({ where: { key: 'pi_api_keys' }, data: rest })
    } else await prisma.featureFlag.deleteMany({ where: { key: 'pi_api_keys' } })
    if (workspaceId) await prisma.workspace.deleteMany({ where: { id: workspaceId } })
    await prisma.member.deleteMany({ where: { organizationId: org } })
    await prisma.organization.deleteMany({ where: { id: org } })
    await prisma.user.deleteMany({ where: { id: userId } })
  })

  /** The period with `leftMicros` left and nothing under way. */
  async function leave(leftMicros: number) {
    paid = true
    await prisma.includedAiCall.deleteMany({ where: { workspaceId } })
    await prisma.includedAiPeriod.deleteMany({ where: { workspaceId } })
    await prisma.includedAiPeriod.create({
      data: {
        organizationId: org,
        workspaceId,
        start,
        end,
        creditMicros: ai.CREDIT_MICROS,
        spentMicros: ai.CREDIT_MICROS - leftMicros,
      },
    })
  }

  const reserve = (inputTokens = 30_000, requestedOutput?: number) =>
    ai.reserveCall({
      workspaceId,
      organizationId: org,
      computerId: cloud,
      model: GLM,
      inputTokens,
      ...(requestedOutput ? { requestedOutput } : {}),
    })

  beforeEach(() => leave(ai.CREDIT_MICROS))

  test('calls at once never hold more than is left', async () => {
    const left = 1_000_000
    await leave(left)
    const results = await Promise.all(Array.from({ length: 24 }, () => reserve()))
    const granted = results.filter((r) => r.ok)
    const refused = results.filter((r) => !r.ok)
    const held = granted.reduce((s, r) => s + (r.ok ? r.reservedMicros : 0), 0)
    assert.ok(held <= left, `${held} held of ${left}`)
    assert.ok(refused.length > 0)
    for (const r of refused) assert.equal(r.ok ? '' : r.reason, 'used_up')
    // What is left would not pay for another call's input and MIN_OUTPUT tokens.
    assert.ok(left - held < ai.callMicros(GLM, 30_000, ai.MIN_OUTPUT))
    // A full call is capped at the model's maximum; the last one granted at what was left.
    assert.ok(granted.every((r) => r.ok && r.maxOutput <= GLM.maxOutput))
  })

  test('a call settled at its cost lets go of the rest; settling again changes nothing', async () => {
    const call = await reserve(1000, 2000)
    assert.ok(call.ok)
    assert.equal(call.maxOutput, 2000)
    let status = await ai.includedStatus(workspaceId)
    assert.ok(status.reservedUsd > 0)
    await ai.settleCall(call.callId, { costUsd: 0.0005, inputTokens: 1000, outputTokens: 120 })
    await ai.settleCall(call.callId, { costUsd: 1 })
    status = await ai.includedStatus(workspaceId)
    assert.equal(status.spentUsd, 0.0005)
    assert.equal(status.reservedUsd, 0)
    assert.equal(status.remainingUsd, 9.9995)
    const row = await prisma.includedAiCall.findUniqueOrThrow({ where: { id: call.callId } })
    assert.equal(row.costMicros, 500)
    assert.equal(row.outputTokens, 120)
  })

  test('a call never settled is charged what it reserved once stale', async () => {
    const call = await reserve(1000, 2000)
    assert.ok(call.ok)
    await prisma.includedAiCall.update({
      where: { id: call.callId },
      data: { createdAt: new Date(Date.now() - ai.STALE_MS - 1000) },
    })
    const next = await reserve(1000, 2000)
    assert.ok(next.ok)
    const period = await prisma.includedAiPeriod.findFirstOrThrow({ where: { workspaceId } })
    assert.equal(period.spentMicros, call.reservedMicros)
    // Settled late, it changes nothing more.
    await ai.settleCall(call.callId, { costUsd: 0 })
    const after = await prisma.includedAiPeriod.findFirstOrThrow({ where: { workspaceId } })
    assert.equal(after.spentMicros, call.reservedMicros)
  })

  test('without a paid plan, nothing is reserved', async () => {
    paid = false
    const call = await reserve()
    assert.deepEqual(call, { ok: false, reason: 'no_plan' })
    paid = true
  })

  const post = async (body: unknown, token = runnerToken) => {
    const { app } = await import('../src/app.js')
    return app.fetch(
      new Request('http://api.test/runner/included-ai/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  }

  test('the proxy streams OpenRouter’s answer on Brigade’s key and settles it at its cost', async () => {
    const sent: { url: string; auth: string | null; body: Record<string, unknown> }[] = []
    const fetchBefore = proxy.upstream.fetch
    proxy.upstream.fetch = async (url, init) => {
      sent.push({
        url: String(url),
        auth: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      })
      return new Response(
        sse([
          { id: 'gen-9', choices: [{ delta: { content: 'ok' } }] },
          {
            id: 'gen-9',
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.00002 },
          },
          '[DONE]',
        ]),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    try {
      const response = await post({
        model: 'z-ai/glm-5.3',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      })
      assert.equal(response.status, 200)
      const text = await response.text()
      assert.ok(text.includes('"content":"ok"'))
      assert.equal(sent.length, 1)
      assert.equal(sent[0]!.url, 'https://openrouter.ai/api/v1/chat/completions')
      // Brigade's key goes to OpenRouter; the runner's token never does.
      assert.equal(sent[0]!.auth, 'Bearer sk-or-test')
      assert.equal(sent[0]!.body.max_tokens, GLM.maxOutput)
      // Settled once the stream ended (in the same tick here, after the last read).
      for (let i = 0; i < 50; i++) {
        const call = await prisma.includedAiCall.findFirst({
          where: { workspaceId, settledAt: { not: null } },
        })
        if (call) break
        await new Promise((r) => setTimeout(r, 20))
      }
      const call = await prisma.includedAiCall.findFirstOrThrow({ where: { workspaceId } })
      assert.equal(call.costMicros, 20)
      assert.equal(call.generationId, 'gen-9')
    } finally {
      proxy.upstream.fetch = fetchBefore
    }
  })

  test('the proxy refuses other models, other computers’ tokens, and spent credits', async () => {
    const claude = await post({ model: 'anthropic/claude-opus-5.5', messages: [] })
    assert.equal(claude.status, 400)
    assert.equal((await post({ model: 'z-ai/glm-5.3' }, 'nobody')).status, 401)
    await leave(100)
    const spent = await post({ model: 'z-ai/glm-5.3', messages: [] })
    assert.equal(spent.status, 402)
    const body = (await spent.json()) as { error: { message: string } }
    assert.match(body.error.message, /^Insufficient credits: .* reset in /)
  })

  test('OpenRouter refusing Brigade’s own key is never the workspace’s out of credits', async () => {
    const fetchBefore = proxy.upstream.fetch
    proxy.upstream.fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
    try {
      const response = await post({ model: 'z-ai/glm-5.3', messages: [] })
      assert.equal(response.status, 503)
      const call = await prisma.includedAiCall.findFirstOrThrow({ where: { workspaceId } })
      assert.equal(call.costMicros, 0)
    } finally {
      proxy.upstream.fetch = fetchBefore
    }
  })

  test('provisioning: the included account, Pi, and the Chief on an included model, once', async () => {
    const chief = await db.teammate.create({
      data: { name: 'Chief', kind: 'chief', harness: 'claude_code' },
    } as never)
    const codexMate = await db.teammate.create({
      data: { name: 'Coder', harness: 'codex' },
    } as never)
    // On Claude Code's included model: AI included runs it, nobody needs a Claude account.
    const haikuMate = await db.teammate.create({
      data: { name: 'Quick', harness: 'claude_code', model: 'claude-haiku-5-5' },
    } as never)
    // On a Pi model AI included does not run, with no OpenRouter key of anyone's: moved.
    const grokMate = await db.teammate.create({
      data: { name: 'Grok', harness: 'pi', model: 'openrouter/x-ai/grok-4.7' },
    } as never)
    // Someone has a Codex login: that teammate keeps it.
    await db.account.create({
      data: {
        memberId,
        computerId: cloud,
        provider: 'codex',
        label: 'Codex',
        status: 'ready',
        source: 'brigade',
      },
    } as never)
    await ai.ensureIncludedAI(workspaceId)
    await ai.ensureIncludedAI(workspaceId)
    const accounts = await prisma.account.findMany({ where: { workspaceId, included: true } })
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0]!.provider, 'openrouter')
    assert.equal(accounts[0]!.status, 'ready')
    assert.equal(accounts[0]!.computerId, cloud)
    const after = await prisma.teammate.findUniqueOrThrow({ where: { id: chief.id } })
    assert.equal(after.harness, 'pi')
    assert.equal(after.model, INCLUDED_DEFAULT_MODEL)
    const kept = await prisma.teammate.findUniqueOrThrow({ where: { id: codexMate.id } })
    assert.equal(kept.harness, 'codex')
    const haiku = await prisma.teammate.findUniqueOrThrow({ where: { id: haikuMate.id } })
    assert.equal(haiku.harness, 'claude_code')
    assert.equal(haiku.model, 'claude-haiku-5-5')
    const grok = await prisma.teammate.findUniqueOrThrow({ where: { id: grokMate.id } })
    assert.equal(grok.harness, 'pi')
    assert.equal(grok.model, INCLUDED_DEFAULT_MODEL)
    const flag = await prisma.featureFlag.findUniqueOrThrow({ where: { key: 'pi_api_keys' } })
    assert.ok(flag.everyone || flag.workspaceIds.filter((w) => w === workspaceId).length === 1)
    // Its turns run on it, as the workspace's OpenRouter account, named included to the runner.
    const { usableAccounts, accountRef } = await import('../src/routes/accounts.js')
    const [usable] = await usableAccounts(db, {
      memberId,
      computerId: cloud,
      harness: 'pi',
      model: INCLUDED_DEFAULT_MODEL,
    })
    assert.deepEqual(accountRef(usable!), {
      id: accounts[0]!.id,
      provider: 'openrouter',
      source: 'brigade',
      included: true,
    })
    // Claude Code on Haiku and Codex on GPT-6 Luna run on it too, with no Claude account; Codex's
    // own login comes first where one is (here, the Codex account above).
    const ids = async (harness: 'claude_code' | 'codex' | 'pi', model: string | null) =>
      (await usableAccounts(db, { memberId, computerId: cloud, harness, model })).map((a) => a.id)
    assert.deepEqual(await ids('claude_code', 'claude-haiku-5-5'), [accounts[0]!.id])
    assert.deepEqual(await ids('claude_code', null), [])
    assert.deepEqual(await ids('claude_code', 'claude-sonnet-5-5'), [])
    assert.deepEqual(await ids('pi', 'claude-haiku-5-5'), [])
    assert.deepEqual(await ids('pi', 'openrouter/x-ai/grok-4.7'), [])
    assert.deepEqual(await ids('pi', 'openrouter/google/gemini-3.8-flash'), [accounts[0]!.id])
    const luna = await ids('codex', 'gpt-6-luna')
    assert.equal(luna.length, 1)
    assert.ok(!luna.includes(accounts[0]!.id))
    // A settled call shows on its usage meter.
    const call = await reserve(10, 100)
    assert.ok(call.ok)
    await ai.settleCall(call.callId, { costUsd: 1 })
    const account = await prisma.account.findUniqueOrThrow({ where: { id: accounts[0]!.id } })
    const usage = account.lastUsage as { window: string; utilization: number; resetsAt: string }[]
    assert.equal(usage[0]!.window, INCLUDED_AI_WINDOW)
    assert.equal(usage[0]!.utilization, 0.1)
    assert.equal(usage[0]!.resetsAt, end.toISOString())
  })

  test('without a paid plan or Brigade’s key, nothing is provisioned', async () => {
    await prisma.account.deleteMany({ where: { workspaceId, included: true } })
    paid = false
    await ai.ensureIncludedAI(workspaceId)
    paid = true
    ai.includedSource.key = () => undefined
    await ai.ensureIncludedAI(workspaceId)
    ai.includedSource.key = () => 'sk-or-test'
    assert.equal(await prisma.account.count({ where: { workspaceId, included: true } }), 0)
  })
})
