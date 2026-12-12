# AI included

The AI included plan ($29 a month) comes with $10 of AI credits a billing period
(`INCLUDED_AI_CREDIT_USD`), with no overage: teammates use Claude Code, Codex or Pi
through Brigade's own OpenRouter key, with no Claude or ChatGPT account to connect. Billing owns
the plan (`apps/api/src/billing.ts`); this is the rest: `apps/api/src/included-ai.ts`, the proxy
`apps/api/src/routes/runner-included-ai.ts`, and the runner's side, `apps/runner/src/included-ai.ts`
and `harness/{included,pi}.ts`.

## No key on the computer

Brigade's key is the API Worker's `OPENROUTER_API_KEY` (already a secret, for dictation). Without
it the offer is off (`includedAvailable()` false). It never leaves the API:

- The workspace's **included account** is an OpenRouter account (`Account.provider` `openrouter`,
  `Account.included`) on its cloud computer, shared by every member as every account there is.
  It has no key file. The runner learns it is one from the spec (`AccountRef.included`).
- Pi runs it as an OpenRouter account, its own OpenRouter provider and catalog unchanged, but at
  the API's proxy: `providers.openrouter.baseUrl` is `<API_URL>/runner/included-ai/v1`, and its
  credential is the runner's own token, which Pi holds in the runner like its config. Nothing of
  it reaches a teammate's sandbox, environment or files.
- Claude Code and Codex each use a local relay with a temporary token scoped to the session's
  model and protocol. The relay authenticates to Brigade with the runner token. Native clients
  use separate config directories so their requests stay separate from personal subscriptions.
- The proxy under `/runner/included-ai/v1` authenticates the runner token, takes
  only the workspace's **cloud computer** (a member's machine could read its runner's token), adds
  Brigade's key and forwards to OpenRouter.
- Nobody signs it in or removes it: the accounts routes answer 409 (`refuseIncluded`).

## Models

`INCLUDED_MODELS` in `packages/contracts/src/included-ai.ts`, each with its harness, its protocol
and OpenRouter's id (`openRouterId`); `includedModel(id)` finds one by the teammate's id (the
harness's own), `includedModelByOpenRouterId(id)` by OpenRouter's:

| Teammate model id                                             | Harness          | Proxy path (`/runner/included-ai/v1…`) | OpenRouter                     |
| ------------------------------------------------------------- | ---------------- | -------------------------------------- | ------------------------------ |
| `openrouter/z-ai/glm-5.3` (default, `INCLUDED_DEFAULT_MODEL`) | Pi               | `/chat/completions`                    | `z-ai/glm-5.3`                 |
| `openrouter/moonshotai/kimi-k3.1-pro`                         | Pi               | `/chat/completions`                    | `moonshotai/kimi-k3.1-pro`     |
| `openrouter/deepseek/deepseek-v4.1-flash`                     | Pi               | `/chat/completions`                    | `deepseek/deepseek-v4.1-flash` |
| `openrouter/google/gemini-3.8-flash`                          | Pi               | `/chat/completions`                    | `google/gemini-3.8-flash`      |
| `claude-haiku-5-5`                                            | Claude Code      | `/messages` (Anthropic's Messages)     | `anthropic/claude-haiku-5.5`   |
| `gpt-6-luna`                                                  | Codex app-server | `/responses` (OpenAI's Responses)      | `openai/gpt-6-luna`            |

Each path runs only its own protocol's models (Pi's requests name OpenRouter's id; Claude Code's
and Codex's their own, or OpenRouter's), and goes to the same OpenRouter endpoint
(`/api/v1/chat/completions`, `/api/v1/messages`, `/api/v1/responses`). Larger Claude, GPT and
Gemini models cost 10 to 50 times more and would spend $10 in a few turns: the proxy refuses any
model not listed (400), and a member brings an account of their own for those. Each model has a
`maxPrice` (about 1.5× OpenRouter's list price, and never below its dearest rate: a long-context
tier, a cache write), a `maxOutput` and its `contextTokens`.

Paid extras are refused or dropped, whatever the protocol: a server tool (web search, web fetch,
code execution, MCP, image generation, OpenRouter's `openrouter:*`) is refused (400), only the
harness's own tools pass (`function` on chat; custom tools on Messages; `function`, `custom` and
`local_shell` on Responses); fallback models (`models`, `fallbacks`), `plugins`, `provider`,
`route`, `n`, faster tiers (`speed`, `service_tier`), `mcp_servers`, `background`,
`previous_response_id` and `max_tool_calls` are dropped; Responses are never stored (`store:
false`) and `include` keeps only `reasoning.encrypted_content`; on Messages, only Anthropic beta
flags that change nothing of the price go on (`anthropicBetas`), and a thinking budget is kept
under the reserved `max_tokens`.

The runner's token comes as `authorization: Bearer`, or on `/messages` as `x-api-key`, as
Anthropic's clients send it. Errors come in the protocol's own shape: Anthropic's (`type:
"error"`, `error.type`, `billing_error` for out of credits) on `/messages`, OpenAI's elsewhere. The
runner never hands its token to Claude Code or Codex: it relays them locally on a token of their
own.

### Which account runs what

The included account runs only the included models, each on its own harness
(`packages/contracts/src/included-runs.ts`: `includedHarness`, `includedRuns`): OpenRouter's ids
(`openrouter/…`, GLM 5.3, Kimi, DeepSeek, Gemini 3.8 Flash) on Pi, and the native ids as teammates
name them, `claude-haiku-5-5` on Claude Code and `gpt-6-luna` on Codex, though its provider is
OpenRouter. Never Claude Code's or Codex's Default, never Pi on a Claude or GPT model, never a
model it does not list: those need an account of their own login. `accountRuns` says so for any
account, and `runningAccounts` keeps the accounts a turn may run on, as the API's
`usableAccounts` and the dashboard's pickers read them: on Claude Code and Codex the included
account stands in only where no account of that login is on the computer (a person's own plan
comes first, and the two are never fallbacks of each other in one turn); on Pi it is one
OpenRouter account among the others. Teammates whose model it runs on their harness keep it at
provisioning (`provisionTeammates`); GLM 5.3 stays the default the others move to. Once the plan
ends the account stays, and the proxy answers 402 (`INCLUDED_NO_PLAN`): its threads pause, and
none falls back to another login.

## Strict credits

Each call, before it goes out (`reserveCall`), under a row lock on the workspace's period
(`IncludedAiPeriod`, one per paid period, made by its first call or by `ensureIncludedAI`):

1. Calls unsettled for 20 minutes (`STALE_MS`: their Worker ended mid-answer) are charged what
   they reserved.
2. What is left is the credit, less what settled calls cost (`spentMicros`) and what calls under
   way hold (their `reservedMicros`).
3. Each request reserves its model's full context window (`contextTokens`) at the model's
   maximum input rate plus room for at least 1,024 output tokens. If pending calls hold the
   necessary credits, the proxy returns 503 with a five-second retry delay. If the remaining
   balance covers only cheaper models, a 400 suggests switching models. Only a balance too low
   for every model returns 402 and pauses the account until renewal.
4. Else the call may write as much as the rest pays for, up to what it asked and `maxOutput`: the
   proxy sets `max_tokens` (or `max_completion_tokens`, or Responses' `max_output_tokens`) to that, and reserves its cost
   (`IncludedAiCall`).

The request goes to OpenRouter with `provider.max_price` at the model's `maxPrice`, so no provider
costs more per token than was reserved, `usage: { include: true }` (and `stream_options`), and
without `models` (fallbacks to other models), `plugins` (web search is billed apart), `route` or
`n`. Its answer streams back unchanged; its events are read on the way for the generation's id (or
OpenRouter's `X-Generation-Id` header) and `usage.cost` (the last chat chunk, Messages'
`message_delta`, Responses' `response.completed`). Once it ends (`settleCall`, under the same lock), the call is charged that cost, or
its tokens at `maxPrice` without one, or OpenRouter's `/generation` figure for an answer cut short,
else all it reserved; what it held is let go. Settling twice changes nothing. A refused request
costs nothing. OpenRouter refusing Brigade's own key or credits (401, 402, 403) answers 503, never
the workspace's out of credits.

Concurrent calls share the same limit. The last few cents may be unusable if the remaining
balance cannot cover a reservation. Recheck the context window and price limits before adding models.

After each settlement the included account's usage meter (`Account.lastUsage`, window
`included_credits`) says the share spent, until the period's end.

## On Cloudflare

All API requests go through the Api object, which runs the whole API. An AI included call streams
for minutes and its request weighs megabytes, so the front (`src/front.ts`) sends
`POST /runner/included-ai/*` to the API Worker's own isolates (`API_WORKER`, as the stateless
reads), and never to the object too (a write is not sent twice: 503 if the isolates fail it).
There the request's database client is kept until the streamed answer is settled
(`callsUnderWay`, `stateless`'s `lingering` in `src/worker.ts`); the settlement runs on that
client (`onThisClient`).

## Provisioning

`ensureIncludedAI(workspaceId)`, which billing calls when an AI included plan starts and on each
renewal, does nothing without Brigade's key or a paid period (`includedPeriod`), and is idempotent:

- the cloud computer, made if the plan has none yet (`createWorkspaceComputer`);
- the included account on it, added by the organization's first owner, the default OpenRouter
  account of that member unless they have one; a replaced cloud computer moves it;
- Pi on API keys for the workspace (the `pi_api_keys` feature row gets the workspace, unless it
  is open to everyone);
- every teammate whose login no account in the workspace has (a Chief on Claude Code while nobody
  connected Claude, say) moves to Pi on `INCLUDED_DEFAULT_MODEL`, in one statement as it was read
  so that a person's change wins. Teammates the Chief proposes later take the Chief's harness and
  model (`POST /teammates/team`);
- the period's row; on renewal, the account's out-of-usage mark is lifted and the threads it
  paused resume (`resumeUsagePaused`).

## Runners

From `INCLUDED_AI_PROTOCOL` (68). An older runner would look for a key file: the hub keeps a turn
whose account or fallbacks are included for the updated runner (`sendKept`).

## Showing it

`GET /api/included-ai` (any member): `IncludedAiStatus`, with `available`, `active`, the period,
`creditUsd`, `spentUsd`, `reservedUsd`, `remainingUsd`, the included `accountId` and its `models`.
