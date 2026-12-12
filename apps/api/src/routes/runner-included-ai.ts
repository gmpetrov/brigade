// AI included's proxy to OpenRouter (docs/included-ai.md, src/included-ai.ts), for Pi on a cloud
// computer's included account: OpenRouter's chat completions, at
//   POST /runner/included-ai/v1/chat/completions
// authenticated by the runner's own token, which Pi holds in the runner as its key. Brigade's
// OpenRouter key (OPENROUTER_API_KEY) is added here and never leaves the API. Each call:
// - runs only an included model (INCLUDED_MODELS), never a fallback list, a plugin or several
//   answers, routed only to providers at its highest price (provider.max_price);
// - reserves the most it may cost before it goes out, and writes no more than that pays for
//   (max_tokens), refused with 402 once the period's credits are used up: the runner reads it as
//   out of credits (EventMapper.outOfCredits) and pauses the thread until "resets in";
// - is settled at what OpenRouter says it cost (usage.cost), read from its answer as it passes.
// On Cloudflare the front sends it to the API Worker's own isolates, not the Api object
// (src/front.ts): answers stream for minutes and requests weigh megabytes.
import {
  INCLUDED_NO_PLAN,
  includedModelByOpenRouterId,
  includedUsedUp,
  type IncludedModel,
} from '@brigade/contracts'
import { Hono, type Context } from 'hono'
import { prisma } from '../db.js'
import { authenticateRunner } from '../hub.js'
import {
  callsUnderWay,
  estimateInputTokens,
  includedAvailable,
  includedSource,
  onThisClient,
  reserveCall,
  settleCall,
  type CallResult,
} from '../included-ai.js'

const OPENROUTER = 'https://openrouter.ai/api/v1'
/** A request's most: a long conversation with pictures stays well under it. */
export const MAX_BODY = 32 * 1024 * 1024
/** How long OpenRouter may take to start answering. */
const START_MS = 120_000

type Runner = NonNullable<Awaited<ReturnType<typeof authenticateRunner>>>
type Ctx = Context<{ Variables: { runner: Runner } }>

/** An error as OpenAI's API gives it, which Pi's client reads (`error.message`). */
const failure = (c: Ctx, status: number, message: string) =>
  c.json({ error: { message, code: status } }, status as never)

/** OpenRouter refused Brigade's own key or account (its credits, say): not the workspace's doing. */
const UNAVAILABLE = "Brigade's included AI is unavailable right now. Try again in a few minutes."

const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined

/**
 * The request as it goes to OpenRouter: the model's own id, its answer capped at what the
 * reservation pays for, its cost reported, only providers at the model's highest price, and none
 * of what would spend more than was reserved (another model, a plugin such as web search, several
 * answers).
 */
export function upstreamBody(
  body: Record<string, unknown>,
  model: IncludedModel,
  openRouterId: string,
  maxOutput: number,
) {
  const {
    models: _models,
    route: _route,
    plugins: _plugins,
    n: _n,
    max_tokens: _maxTokens,
    max_completion_tokens: maxCompletion,
    ...rest
  } = body
  const provider =
    rest.provider && typeof rest.provider === 'object' && !Array.isArray(rest.provider)
      ? (rest.provider as Record<string, unknown>)
      : {}
  return {
    ...rest,
    model: openRouterId,
    ...(maxCompletion !== undefined
      ? { max_completion_tokens: maxOutput }
      : { max_tokens: maxOutput }),
    usage: { include: true },
    ...(rest.stream === true
      ? {
          stream_options: {
            ...(rest.stream_options && typeof rest.stream_options === 'object'
              ? (rest.stream_options as Record<string, unknown>)
              : {}),
            include_usage: true,
          },
        }
      : {}),
    provider: {
      ...provider,
      max_price: { prompt: model.maxPrice.input, completion: model.maxPrice.output },
    },
  }
}

/** What an answer (or one streamed chunk of it) says of its cost. */
export function readUsage(chunk: unknown, seen: CallResult) {
  if (!chunk || typeof chunk !== 'object') return
  const value = chunk as { id?: unknown; usage?: Record<string, unknown> | null }
  if (typeof value.id === 'string' && !seen.generationId) seen.generationId = value.id
  const usage = value.usage
  if (!usage || typeof usage !== 'object') return
  if (typeof usage.cost === 'number') seen.costUsd = usage.cost
  if (typeof usage.prompt_tokens === 'number') seen.inputTokens = usage.prompt_tokens
  if (typeof usage.completion_tokens === 'number') seen.outputTokens = usage.completion_tokens
}

/**
 * A streamed answer passed on as it comes, its events read on the way for the call's id and
 * usage. `onEnd` is told once, whether it ended, failed or the runner stopped reading.
 */
export function metered(
  upstream: ReadableStream<Uint8Array>,
  onEnd: (seen: CallResult, complete: boolean) => void,
) {
  const reader = upstream.getReader()
  const decoder = new TextDecoder()
  const seen: CallResult = {}
  let buffer = ''
  let ended = false
  const end = (complete: boolean) => {
    if (ended) return
    ended = true
    onEnd(seen, complete)
  }
  const scan = (text: string) => {
    buffer += text
    let at: number
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      // Only the first event (its id) and those with usage (the last) are parsed.
      if (seen.generationId && !data.includes('"usage"')) continue
      try {
        readUsage(JSON.parse(data), seen)
      } catch {
        // Not JSON (a comment, a keep-alive): passed on as it is.
      }
    }
    // An event never ends: nothing of it is kept past a megabyte.
    if (buffer.length > 1024 * 1024) buffer = ''
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          scan(`${decoder.decode()}\n`)
          controller.close()
          end(true)
          return
        }
        scan(decoder.decode(value, { stream: true }))
        controller.enqueue(value)
      } catch (error) {
        end(false)
        controller.error(error)
      }
    },
    async cancel(reason) {
      end(false)
      await reader.cancel(reason).catch(() => undefined)
    },
  })
}

/**
 * What a generation cost, from OpenRouter, for an answer cut before it said: asked a few times, as
 * OpenRouter writes it down a moment after the answer ends. `fetcher` and `waitMs` are for tests.
 */
export async function generationCost(
  id: string,
  key: string,
  options: { fetcher?: typeof fetch; waitMs?: number; tries?: number } = {},
) {
  const fetcher = options.fetcher ?? fetch
  for (let attempt = 0; attempt < (options.tries ?? 3); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 2_000))
    const response = await fetcher(`${OPENROUTER}/generation?id=${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (!response?.ok) continue
    const body = (await response.json().catch(() => null)) as {
      data?: { total_cost?: unknown; tokens_prompt?: unknown; tokens_completion?: unknown }
    } | null
    if (typeof body?.data?.total_cost === 'number') return body.data.total_cost
  }
  return undefined
}

/** Seams for tests: OpenRouter's address and fetch. */
export const upstream = {
  url: OPENROUTER,
  fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
}

export const runnerIncludedAi = new Hono<{ Variables: { runner: Runner } }>()
  .use(async (c, next) => {
    const runner = await authenticateRunner(c.req.header('authorization'))
    if (!runner) return failure(c, 401, 'Unknown runner token')
    c.set('runner', runner)
    await next()
  })

  .post('/v1/chat/completions', async (c) => {
    const key = includedSource.key()
    if (!includedAvailable() || !key)
      return failure(c, 404, 'AI included is not set up on this Brigade')
    const { runner } = c.var
    // Only the workspace's cloud computer: AI included is the cloud's, and a member's own computer
    // could read the runner's token there.
    const computer = await prisma.computer.findFirst({
      where: { id: runner.computerId, workspaceId: runner.workspaceId },
      select: { kind: true },
    })
    if (computer?.kind !== 'cloud')
      return failure(c, 403, 'AI included runs on the workspace’s cloud computer only')
    if (Number(c.req.header('content-length') ?? 0) > MAX_BODY)
      return failure(c, 413, 'This request is too large')
    const text = await c.req.text()
    if (text.length > MAX_BODY) return failure(c, 413, 'This request is too large')
    let body: Record<string, unknown>
    try {
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      body = parsed as Record<string, unknown>
    } catch {
      return failure(c, 400, 'The request is not JSON')
    }
    const openRouterId = typeof body.model === 'string' ? body.model : ''
    const model = includedModelByOpenRouterId(openRouterId)
    if (!model)
      return failure(
        c,
        400,
        `AI included does not run ${openRouterId || 'this model'}. Pick GLM 5.3, Kimi K3.1 Pro or DeepSeek V4.1 Flash for this teammate, or connect an account of your own for other models.`,
      )
    const reservation = await reserveCall({
      workspaceId: runner.workspaceId,
      organizationId: runner.organizationId,
      computerId: runner.computerId,
      model,
      inputTokens: estimateInputTokens(body),
      ...((num(body.max_completion_tokens) ?? num(body.max_tokens))
        ? { requestedOutput: num(body.max_completion_tokens) ?? num(body.max_tokens) }
        : {}),
    })
    if (!reservation.ok)
      return failure(
        c,
        402,
        reservation.reason === 'no_plan' ? INCLUDED_NO_PLAN : includedUsedUp(reservation.resetsAt),
      )
    const later = onThisClient()
    const settle = (result: CallResult) =>
      later(() => settleCall(reservation.callId, result)).catch((error: unknown) =>
        console.error(`included-ai: call ${reservation.callId} not settled: ${String(error)}`),
      )
    let answer: Response
    try {
      answer = await upstream.fetch(`${upstream.url}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          // How OpenRouter names the app in its activity.
          'http-referer': 'https://www.brigade.lol',
          'x-title': 'Brigade',
        },
        body: JSON.stringify(upstreamBody(body, model, openRouterId, reservation.maxOutput)),
        signal: AbortSignal.timeout(START_MS),
      })
    } catch {
      await settle({ costUsd: 0 })
      return failure(c, 502, 'OpenRouter could not be reached. Try again in a moment.')
    }
    if (!answer.ok) {
      // A refused request costs nothing.
      const error = await answer.text().catch(() => '')
      await settle({ costUsd: 0 })
      if (answer.status === 401 || answer.status === 402 || answer.status === 403) {
        // Brigade's own key or credits: never the workspace's out of credits.
        console.error(
          `included-ai: OpenRouter refused Brigade's key (${answer.status}): ${error.slice(0, 300)}`,
        )
        return failure(c, 503, UNAVAILABLE)
      }
      return new Response(
        error || JSON.stringify({ error: { message: `OpenRouter answered ${answer.status}` } }),
        {
          status: answer.status,
          headers: { 'content-type': answer.headers.get('content-type') ?? 'application/json' },
        },
      )
    }
    const streamed = (answer.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!streamed || !answer.body) {
      const result: CallResult = {}
      const json = (await answer.json().catch(() => null)) as unknown
      readUsage(json, result)
      await settle(result)
      return c.json(json ?? { error: { message: 'OpenRouter gave no answer' } }, json ? 200 : 502)
    }
    // Streamed: settled once it ends, cut or not; the API Worker keeps its client until then.
    let done!: () => void
    callsUnderWay.set(c.req.raw, new Promise<void>((resolve) => (done = resolve)))
    const stream = metered(answer.body, (seen) => {
      void (async () => {
        const result = { ...seen }
        if (result.costUsd === undefined && result.generationId) {
          const cost = await generationCost(result.generationId, key)
          if (cost !== undefined) result.costUsd = cost
        }
        await settle(result)
      })().finally(done)
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      },
    })
  })
