// AI included (docs/included-ai.md): the plan's monthly AI credits, which teammates spend on Pi
// through Brigade's own OpenRouter key. The key stays on the API: a cloud computer's runner calls
// the API's proxy (/runner/included-ai/v1) with its own token, and the API meters each call
// against the workspace's credits for its billing period, strictly, whatever runs at once.
import { OPENROUTER_PREFIX } from './models.js'

/** What a plan includes each billing period, in USD of OpenRouter's prices. No overage. */
export const INCLUDED_AI_CREDIT_USD = 10

/**
 * A model AI included runs, with the most a million tokens may cost on it, in USD: what the API
 * reserves before each call, and what OpenRouter may route it at (its `provider.max_price`), so
 * a call never costs more per token than was reserved. About 1.5× OpenRouter's list price, for
 * its providers' spread.
 */
export type IncludedModel = {
  /** As teammates name it: `openrouter/` and OpenRouter's own id (HARNESS_MODELS.pi). */
  id: string
  /** USD per million input tokens, and per million output (reasoning included). */
  maxPrice: { input: number; output: number }
  /** The most it writes in one answer, when the request asks for more or says nothing. */
  maxOutput: number
}

/**
 * The models AI included runs: open-weight models that work well on long agent sessions at a
 * price $10 a month lasts on (a turn of a few dozen calls costs cents). Claude, GPT, Gemini and
 * Grok through OpenRouter cost 10 to 50 times more: a member brings their own key for those.
 */
export const INCLUDED_MODELS: readonly IncludedModel[] = [
  // Default: capable and very cheap ($0.07 in, $1.40 out per million on OpenRouter).
  { id: 'openrouter/z-ai/glm-5.3', maxPrice: { input: 0.11, output: 2.1 }, maxOutput: 32_768 },
  // Moonshot's strongest Kimi, for harder work ($0.25 in, $8.80 out).
  {
    id: 'openrouter/moonshotai/kimi-k3.1-pro',
    maxPrice: { input: 0.38, output: 13.2 },
    maxOutput: 32_768,
  },
  // Very fast and nearly free, for simple tasks ($0.05 in, $0.48 out).
  {
    id: 'openrouter/deepseek/deepseek-v4.1-flash',
    maxPrice: { input: 0.08, output: 0.72 },
    maxOutput: 32_768,
  },
]

/** What a teammate provisioned on AI included runs (ensureIncludedAI). */
export const INCLUDED_DEFAULT_MODEL = 'openrouter/z-ai/glm-5.3'

/** The model AI included runs for a teammate's model id, or undefined for one it does not. */
export const includedModel = (model: string | null | undefined) =>
  INCLUDED_MODELS.find((m) => m.id === model)

/** The same by OpenRouter's own id (the proxy's request body names it so). */
export const includedModelByOpenRouterId = (id: string) =>
  INCLUDED_MODELS.find((m) => m.id === `${OPENROUTER_PREFIX}${id}`)

/** "3d 4h 5m": how long until `at`, as the runner reads "resets in" (EventMapper.exhaustedBy). */
export function resetsIn(at: Date, now = Date.now()) {
  const minutes = Math.max(1, Math.ceil((at.getTime() - now) / 60_000))
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ')
}

/**
 * The proxy's 402 once the period's credits are used up. The runner reads it as out of credits
 * (EventMapper.outOfCredits: the thread pauses at once) until "resets in" (exhaustedBy).
 */
export const includedUsedUp = (resetsAt: Date, now?: number) =>
  `Insufficient credits: this workspace's AI included credits for this billing period are used up. They reset in ${resetsIn(resetsAt, now)}.`

/** The proxy's 402 without a paid AI included plan: out of credits too, with no reset to wait for. */
export const INCLUDED_NO_PLAN =
  'Payment required: AI included comes with the AI included plan, which this workspace does not have now. An owner or admin can subscribe in Settings › Billing.'

/** The usage window an included account reports (Account.lastUsage): the period's credits. */
export const INCLUDED_AI_WINDOW = 'included_credits'

/**
 * GET /api/included-ai: the workspace's AI included, for Settings › Billing and the accounts page.
 * available: this Brigade offers it (its OpenRouter key is set). active: the workspace has a paid
 * AI included plan now. The amounts are this billing period's, in USD; null without an active plan.
 */
export type IncludedAiStatus = {
  available: boolean
  active: boolean
  period: { start: string; end: string } | null
  creditUsd: number
  /** Settled calls' cost. */
  spentUsd: number
  /** Calls under way, at most what they may cost. */
  reservedUsd: number
  /** What is left to start calls with: credit − spent − reserved, never below 0. */
  remainingUsd: number
  /** The included account on the cloud computer, once provisioned. */
  accountId: string | null
  /** The models it runs (teammate model ids), default first. */
  models: string[]
}
