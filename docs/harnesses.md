# Harnesses

A teammate's turns run on a harness (`Teammate.harness`, `TeammateHarness` in
`packages/contracts/src/runner.ts`): Claude Code or Codex, each the vendor's own CLI on its own
login, Antigravity (Google's `agy acp`, on a Google account) behind the `antigravity_harness`
feature, or Pi, behind the `pi_harness` feature. The login a turn runs on is
`loginOf(harness, model)` (`packages/contracts/src/models.ts`): Claude Code's, Codex's and
Antigravity's own, and for Pi the login of its model's vendor (a Claude model on a Claude login, a
GPT model on a ChatGPT one, an OpenRouter model on an OpenRouter key: see Pi below). Accounts,
usage, limits and fallbacks are the login's.

A thread can run its starting teammate on another harness and model than the teammate's own
(`Session.harness` and `Session.model`, picked in the composer's + menu,
`apps/web/components/thread-model.tsx`): any harness open to its person, with an account of that
login on the thread's computer (`threadRunAllowed`). The spec runs it as `teammate.harness` and
`teammate.model` (`threadRun` in `apps/api/src/thread-spec.ts`), back to the teammate's own once the
harness no longer lists the model. On another harness, the next turn starts a new session told the
conversation so far, as when a teammate moves to another harness. `model` in the spec is in the
runner's `agentKey`, so a change applies from the next turn; other teammates keep their own. It
changes only between turns (the API refuses it while one runs, is queued or waits on a person), so
a queued message, an answer to a waiting call or a turn resumed after a restart keeps the session
it started in; and while a turn is under way, its spec keeps the run that turn started on (its
`turn.started` since the pick was saved, `Session.runSeq`, with no `turn.completed` after it), so a
pick saved in a race with it never moves it. Only on a runner from
`THREAD_RUN_PROTOCOL` on, whose agent key has it: an older one keeps the teammate's own, and a
kept prompt with a pick waits for it to update. On Claude Code's Default, the composer names the model the
account last ran when asked for none (`Account.defaultModel`, noted with the turn's usage).

## Codex

- **Its home on a member's machine** (`apps/runner/src/codex-home.ts`). Codex saves each thread
  (`sessions/`, its state database) in its home, and the person's own ChatGPT and Codex desktop
  apps list every thread in `~/.codex` as one of theirs. Turns on an account signed in through
  Brigade already run in that account's folder (`CODEX_HOME`). Turns on the machine's own login
  (the account's `source` is `machine`) run in Brigade's own home, `~/.brigade/codex-home`. It
  links to the machine's `auth.json`, `config.toml`, `AGENTS.md`, `AGENTS.override.md` and
  `skills`, so they run signed in and configured as before. Codex keeps a linked `auth.json`
  linked: it writes a refreshed login to the link's target and takes that target's commit lock,
  so both homes stay on one login (codex-rs `storage_file.rs`, `storage_commit.rs`; checked with
  0.169.1). Turns stay in `~/.codex` in these cases:
  - a thread whose Codex thread is already there (`.jsonl` or `.jsonl.zst`), so its
    conversation goes on. A thread already in Brigade's home stays there whatever changed since;
  - a login kept in the keyring (`cli_auth_credentials_store` other than `file`), which Codex
    keys by its home's path;
  - Windows, where a link needs rights the person may not have.

  Codex's state database (which the person's apps list threads from) stays in Brigade's home too:
  a turn there gets `CODEX_SQLITE_HOME`, and Brigade's patch of the Codex bridge starts app-server
  with `--config sqlite_home=…` (`BRIGADE_CODEX_SQLITE_HOME`), which wins over a `sqlite_home` in
  the person's config.toml, even one added after the thread started. An administrator's exact
  `sqlite_home` requirement (`/etc/codex/requirements.toml`, or a managed profile on a Mac) wins
  over it, as Codex means it to: there every home shares the database the organization chose,
  Brigade's threads included, as before Brigade had a home of its own. A side reply forks the turn's
  thread in the turn's home (`Live.codexHome`). Usage is read from
  both homes (`usage-logs.ts`).

## Antigravity

Antigravity (`apps/runner/src/harness/antigravity.ts`) is Google's own agent CLI, `agy`, driven over
the Agent Client Protocol (`agy acp`) by the AI SDK's ACP adapter (`@ai-sdk/harness-acp`). Like
Claude Code and Codex it runs as a child process under the adapter's bridge, as the teammate's
user on a cloud computer, and is handed over across a runner update.

- **Who has it.** Only where the `antigravity_harness` feature is open (docs/feature-flags.md): the
  teammate form offers it and the Accounts page Google accounts, the API refuses both without it
  (and on a runner older than `ANTIGRAVITY_PROTOCOL`), and a thread's spec is made for it only then.
  It is open to Brigade's own workspace. Google's forum guidance allows a third-party ACP client on
  a personal Google AI plan only while a person drives the session: routines and background work
  go past that, and the member accepted the risk of a suspended account (19 Nov 2026).
- **The CLI.** Not in the runner's bundle (about 260 MB): the runner downloads Google's build for
  its platform at the version pinned in `AGY_RELEASE`, checks its SHA-512 (Google's release
  manifest's), and keeps it in `<install dir>/antigravity/<version>/agy`, readable by every
  teammate. It never updates itself (`AGY_CLI_DISABLE_AUTO_UPDATE`); to move to a new version,
  change `AGY_RELEASE` (the manifests are at
  `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<platform>.json`).
  Linux and macOS only: on a Windows runner its sign-in and turns fail, saying so.
- **Its home.** The ACP adapter starts an installed agent with a home of its own under its
  bootstrap folder, which Antigravity's shell commands would inherit. What it starts is a wrapper
  its install writes (`WRAPPER_INSTALL`), which gives Antigravity the teammate's own home
  (`AGY_BRIGADE_HOME`) and the account's folder for its state (`AGY_BRIGADE_GEMINI_DIR`, passed
  as `--gemini-dir`), then runs the pinned CLI (`AGY_BRIGADE_BIN`).
- **The Keychain, on a Mac.** On macOS, Antigravity keeps its Google login in the login Keychain
  (service `gemini`, account `antigravity`): one item for the whole Mac user, whatever
  `--gemini-dir` says, read before the folder's `antigravity-oauth-token`. So for an account
  signed in through Brigade, its sign-in and its turns run Antigravity in a home of its own with no
  Keychain (`keychainlessHome`: `.agy-home` in the account's folder; macOS finds a user's Keychain
  from `HOME`), where it saves and reads its folder's file as on Linux, and never touches the Mac's
  own login. The wrapper runs that home's own `agy` (`AGY_BRIGADE_BIN`), which moves there and
  starts the pinned CLI (`AGY_BRIGADE_REAL_BIN`): the wrapper's install script itself never
  changes, as the adapter keys each saved session on it (a change leaves parked threads unable to
  resume). Its shell commands get the person's home back: Antigravity runs them with `zsh -c` (or
  bash), which first read that home's `.zshenv` (`ZDOTDIR` is unset) or `BASH_ENV`, and these
  restore `HOME`, `ZDOTDIR` and `BASH_ENV`, then read the person's own. These files are written
  only when they change, and whole (renamed into place). Brigade's MCP
  servers get the person's `HOME` in their env. A machine account (the Mac's own login) runs as
  before, on the Keychain.
- **Accounts.** A Google account signs in through Brigade like a Claude or ChatGPT one: the runner
  runs `agy acp --login`, the dashboard opens Google's page and the person pastes the code back. Its
  login is one file, `antigravity-oauth-token`, in the account's folder, readable by the runner
  alone and backed up with the others (`ACCOUNT_LOGIN_FILES`). Each turn copies it into the folder
  Antigravity runs on: the teammate's `~/.accounts/<id>/.gemini` on a cloud computer, the
  account's own on a member's machine. A Google refresh token is not spent when used, so every
  copy stays signed in, and a copy holding the same login is left as it is. A sign-in runs in a
  folder of its own (`.signing-in`), so a failed, cancelled or repeated one never touches the
  conversations a member's machine keeps in the account's `.gemini`. Removing the account is
  recorded first (`antigravity-removed/<id>` in the runner's folder): nothing new starts on it,
  its sessions and side runs are stopped and waited for (`holdAccount`), then its login and each
  teammate's copy go, and only then the record, retried hourly until all are gone. The account's folder is never shared with the
  teammates' group, restored from a backup included. A member machine's own `~/.gemini` login is
  used as it is (a machine account), and said signed out once it is gone. The email comes from the
  login; the plan is not known. Project briefs are never written with a Google account.
- **Models.** Gemini models only (`HARNESS_MODELS.antigravity`): Google offers its other models to
  its own and a few named editors' clients. Default is Gemini 3.8 Flash, the model `agy` starts on.
  The thread's effort goes on the model's id (`antigravityModelId`: `gemini-3.8-flash-low`), at
  the nearest level the model has (`HarnessModel.efforts`). Which models an account has is
  Google's: Gemini 4 Neon was not offered to a Google AI Pro account on 19 Nov 2026, and a turn on
  it fails with Google's "Unknown model ID" until it is.
- **Tools.** Brigade's tools reach it through the adapter's MCP server; Antigravity names an MCP
  tool `mcp_<server>_<tool>` and adds a `toolSummary` to its input, which `resolveHostToolCall`
  strips. The browser is an MCP server of its own, started by Antigravity. Instructions are in
  `AGENTS.md` and skills in `.agents/skills`, which Antigravity reads, and the teammate's own
  instructions in its system prompt (`_meta.antigravity.systemPrompt.append`).
- **Asks.** As on Codex, a ticket or question opens and returns at once (`asksWithoutWaiting`),
  and the person's answer comes as a message; its turns run commands and edit files without
  asking (`allow-all`). The ACP adapter continues a turn frozen on a person only under the bridge it
  ran under, which a parked session no longer has, so a turn never waits on one.
- **What it lacks next to Claude Code.** No side replies (a message steers the running turn); no
  usage limits read (Google's quota errors are recognised as out of
  usage); no per-response token log (the turn's totals are counted); Windows.

## Pi

Pi (`@ai-sdk/harness-pi`, `apps/runner/src/harness/pi.ts`) runs inside the runner, not as a CLI of
its own. Its file tools and shell go through the thread's sandbox, as the teammate's Linux user.

- **Installed on first use.** The runner's bundle doesn't carry Pi: its dependencies (pi-coding-agent,
  the OpenAI, Google and AWS SDKs) would take the bundle past the 25 MiB a Worker asset may be, and
  the API serves the bundle as one (#888's deploy failed on it). The bundle carries Pi's manifest and
  lockfile (`apps/runner/pi`); the first turn on Pi installs exactly that tree with the runner's own
  pnpm (`--frozen-lockfile`, which checks each package's integrity) beside the runner, in
  `<install dir>/pi/<lockfile hash>`, where updates leave it (`apps/runner/src/pi-package.ts`). In
  the repository the devDependency's copy is used. To move Pi to a new version, change both
  `apps/runner/package.json`'s devDependency and `apps/runner/pi/package.json`, then
  `pnpm install --lockfile-only --ignore-workspace` in `apps/runner/pi`; CI's Runner bundle job
  checks the bundle's size and runs Pi's tests on an install made as runners make it.
- **Who has it.** Only where the `pi_harness` feature is open (docs/feature-flags.md): the teammate
  form offers it, the API accepts it, and a thread's spec is made for it. It is open to Brigade's
  own workspace only, to benchmark Pi against Claude Code and Codex.
- **Which accounts.** Pi runs on the same accounts as Claude Code and Codex, chosen and switched
  the same way (its model's login: `loginOf`), and on OpenRouter accounts for OpenRouter's models
  (below). It calls the providers' APIs as Claude Code and Codex
  do, which the providers do not allow another client to: they may suspend a login Pi runs on. The
  member accepted that risk for the benchmark (16 Nov 2026), after an earlier version kept Pi to
  accounts named "Pi".
- **Tokens.** Pi never refreshes or writes a login. Before each request it reads the access token
  the login holds now (`loginCredentials`): a cloud computer's Claude token from `claude
setup-token` (it never expires), else Claude Code's `.credentials.json` (an expired one fails the
  turn until Claude Code refreshes it), and Codex's `auth.json`, which Codex itself refreshes when
  it is about to expire (`refreshCodexLogin`: `codex app-server`, `account/read` with
  `refreshToken`). Refresh tokens rotate, so one refresher per login keeps Claude Code and Codex
  signed in, and Brigade's backup of the login (`account-backups.ts`) the live copy.
- **Tools.** Brigade's own tools are the agent's tools, as for the other harnesses. The teammate's
  browser is an MCP server Pi's own client starts (as the teammate's user, with no environment of
  the runner's): its tools keep Claude Code's names (`mcp__browser__browser_click`), and its
  screenshots reach the model as images. Skills are written in `.agents/skills` and listed to Pi.
  Pi reads no AGENTS.md or CLAUDE.md: Brigade's instructions are its system prompt.
- **OpenRouter accounts.** With `pi_harness`, a member adds an OpenRouter account under Accounts
  (`Account.provider` `openrouter`, from `OPENROUTER_PROTOCOL` on): an API key they pay OpenRouter
  for, which only Pi runs on. Its "sign-in" is the key pasted where another account's code is
  (`account.login.prompt` with flow `paste`, the URL OpenRouter's keys page): the runner checks it
  with OpenRouter (`GET /api/v1/key`), names the account by the key's label, and keeps it in the
  account's folder as `openrouter-api-key`, 0600 in a 0700 folder, never shared with the teammates'
  group and backed up like the other logins (`apps/runner/src/openrouter.ts`). A refused key fails
  the sign-in and leaves the account's key as it was. Pi reads it in the runner for each request,
  so it never reaches the teammate's sandbox, environment or files; a turn on a cloud computer gets
  no linked account folder (`prepare`). Its models are `HARNESS_MODELS.pi`'s `openrouter/…` ids
  (OpenRouter's own id after the prefix, each in Pi's own OpenRouter catalog, which Pi only runs a
  model from), with the thinking levels that catalog gives them. Runs beside its turns (titles,
  memory) stay on Pi, on the teammate's own model: a key or its OpenRouter account can be limited
  to some models. Out of credits (`Insufficient credits`, `requires more credits`, `Key limit
exceeded`) counts as out of usage; a key with a spending limit shows it as the `key_limit` usage
  window, read from OpenRouter after each turn. Project briefs are never written with one. A
  teammate row never holds `openrouter`: the database's `Harness` enum names both what runs a
  teammate and an account's login, so the API reads a teammate's as a `TeammateHarness`
  (`teammateHarness`) where it builds its spec.
- **OpenAI-compatible endpoints.** Likewise with `pi_harness`, from `ENDPOINT_PROTOCOL` on (on a
  cloud computer, from `ENDPOINT_CLOUD_PROTOCOL` on: the API adds none there, nor starts a turn on
  one, with an older runner, which refused them there). An account (`Account.provider`
  `endpoint`) for any API that speaks OpenAI's chat completions (Together, Groq, DeepInfra, a
  member's vLLM or Ollama). It is added by its address (`AddAccount.baseUrl`, `EndpointUrl`:
  https, http only for localhost, never a login, query or fragment), which the API keeps in
  `Account.endpoint` with the models it lists, and hands the runner at its sign-in
  (`account.login.start`'s `baseUrl`). The person pastes its key ("No key needed" sends `none`, for
  a local server): the runner lists the endpoint's models with it (`GET <address>/models`, OpenAI's
  `{ data: [{ id }] }`, 300 at most), keeps address, key and models as `endpoint.json`, 0600 in a
  0700 folder, backed up like the other logins (`apps/runner/src/endpoint.ts`), and sends the models
  back (`account.login.done`'s `models`). The models list is read up to 2 MiB, and the file keeps
  its first models only when all of them would pass 60 KB (`fitted`), so that it, and its key,
  stays within a backup's 64 KiB a file.
  - **How the runner calls it** (`apps/runner/src/endpoint-net.ts`). Every call to an endpoint goes
    through `endpointRequest`, which follows no redirect (an endpoint cannot send the runner on to
    another address). On a cloud computer, whose runner reaches what its teammates may not (the
    computer itself, its private networks, the provider's metadata), it goes only to a public
    address: by the address's text (`reachable`: never localhost, `.internal`, nor a private,
    loopback or link-local IP), and by the addresses the connection itself resolves the name to
    (`guardedLookup`), so a name that answers a public address when checked and a private one when
    connected (DNS rebinding) is refused. `reachableNow`, before each Pi session, says so at once
    rather than at each request. On a cloud computer only https addresses pass, which keeps the
    computer's plain-http services out too.
  - **Pi calls the runner's relay, not the endpoint** (`apps/runner/src/endpoint-relay.ts`). Pi's
    OpenAI client follows redirects and resolves names itself, so its provider for the account
    (`endpoint-<account id>`: OpenAI's chat completions, the endpoint's models with Pi's defaults for
    context and output) is at a relay the runner starts for the account on its own loopback
    (`127.0.0.1`, a port of the system's choosing), and Pi's credential is the relay's token, random
    for each relay, not the key. The relay takes only that token, GET and POST, and paths under the
    endpoint's address; it reads the key from the account's file at each request, makes the request
    through `endpointRequest`, refuses a redirect, and streams the answer back with only the headers
    Pi needs. A teammate's commands on a cloud computer run in their thread's own network, which
    does not reach the runner's loopback; where they share it, they lack the token.
  - **Who can read the key.** On a member's own computer, commands run as the member, as the
    runner does, so they could read the key (the dashboard says so where it asks for it); on a
    cloud computer only the runner reads it, and neither Pi nor a teammate ever holds it.
  - **Its models** are not `HARNESS_MODELS`': a teammate's is `endpoint/<account id>/<the
endpoint's id>` (`endpointModel`), so it names the endpoint it runs on, and `usableAccounts`
    takes that account only (given the model), never another endpoint, which may not have it; with
    that account gone, the thread says it has no account. The dashboard lists the person's
    endpoints' models under Pi (`apps/web/lib/endpoint-models.ts`). On the cloud computer, only a
    public https address works: an Ollama on the member's own computer is not reachable from there.
- **What it lacks next to Claude Code.** No side replies (a message steers the running turn); no
  usage limits read (Google's quota errors are recognised as out of
  usage); no per-response token log (the turn's totals are counted); Windows.

## Pi

Pi (`@ai-sdk/harness-pi`, `apps/runner/src/harness/pi.ts`) runs inside the runner, not as a CLI of
its own. Its file tools and shell go through the thread's sandbox, as the teammate's Linux user.

- **Installed on first use.** The runner's bundle doesn't carry Pi: its dependencies (pi-coding-agent,
  the OpenAI, Google and AWS SDKs) would take the bundle past the 25 MiB a Worker asset may be, and
  the API serves the bundle as one (#888's deploy failed on it). The bundle carries Pi's manifest and
  lockfile (`apps/runner/pi`); the first turn on Pi installs exactly that tree with the runner's own
  pnpm (`--frozen-lockfile`, which checks each package's integrity) beside the runner, in
  `<install dir>/pi/<lockfile hash>`, where updates leave it (`apps/runner/src/pi-package.ts`). In
  the repository the devDependency's copy is used. To move Pi to a new version, change both
  `apps/runner/package.json`'s devDependency and `apps/runner/pi/package.json`, then
  `pnpm install --lockfile-only --ignore-workspace` in `apps/runner/pi`; CI's Runner bundle job
  checks the bundle's size and runs Pi's tests on an install made as runners make it.
- **Who has it.** Only where the `pi_harness` feature is open (docs/feature-flags.md): the teammate
  form offers it, the API accepts it, and a thread's spec is made for it. It is open to Brigade's
  own workspace only, to benchmark Pi against Claude Code and Codex.
- **Which accounts.** Pi runs on the same accounts as Claude Code and Codex, chosen and switched
  the same way (its model's login: `loginOf`), and on OpenRouter accounts for OpenRouter's models
  (below). It calls the providers' APIs as Claude Code and Codex
  do, which the providers do not allow another client to: they may suspend a login Pi runs on. The
  member accepted that risk for the benchmark (16 Nov 2026), after an earlier version kept Pi to
  accounts named "Pi".
- **Tokens.** Pi never refreshes or writes a login. Before each request it reads the access token
  the login holds now (`loginCredentials`): a cloud computer's Claude token from `claude
setup-token` (it never expires), else Claude Code's `.credentials.json` (an expired one fails the
  turn until Claude Code refreshes it), and Codex's `auth.json`, which Codex itself refreshes when
  it is about to expire (`refreshCodexLogin`: `codex app-server`, `account/read` with
  `refreshToken`). Refresh tokens rotate, so one refresher per login keeps Claude Code and Codex
  signed in, and Brigade's backup of the login (`account-backups.ts`) the live copy.
- **Tools.** Brigade's own tools are the agent's tools, as for the other harnesses. The teammate's
  browser is an MCP server Pi's own client starts (as the teammate's user, with no environment of
  the runner's): its tools keep Claude Code's names (`mcp__browser__browser_click`), and its
  screenshots reach the model as images. Skills are written in `.agents/skills` and listed to Pi.
  Pi reads no AGENTS.md or CLAUDE.md: Brigade's instructions are its system prompt.
- **OpenRouter accounts.** With `pi_harness`, a member adds an OpenRouter account under Accounts
  (`Account.provider` `openrouter`, from `OPENROUTER_PROTOCOL` on): an API key they pay OpenRouter
  for, which only Pi runs on. Its "sign-in" is the key pasted where another account's code is
  (`account.login.prompt` with flow `paste`, the URL OpenRouter's keys page): the runner checks it
  with OpenRouter (`GET /api/v1/key`), names the account by the key's label, and keeps it in the
  account's folder as `openrouter-api-key`, 0600 in a 0700 folder, never shared with the teammates'
  group and backed up like the other logins (`apps/runner/src/openrouter.ts`). A refused key fails
  the sign-in and leaves the account's key as it was. Pi reads it in the runner for each request,
  so it never reaches the teammate's sandbox, environment or files; a turn on a cloud computer gets
  no linked account folder (`prepare`). Its models are `HARNESS_MODELS.pi`'s `openrouter/…` ids
  (OpenRouter's own id after the prefix, each in Pi's own OpenRouter catalog, which Pi only runs a
  model from), with the thinking levels that catalog gives them. Runs beside its turns (titles,
  memory) stay on Pi, on the teammate's own model: a key or its OpenRouter account can be limited
  to some models. Out of credits (`Insufficient credits`, `requires more credits`, `Key limit
exceeded`) counts as out of usage; a key with a spending limit shows it as the `key_limit` usage
  window, read from OpenRouter after each turn. Project briefs are never written with one. A
  teammate row never holds `openrouter`: the database's `Harness` enum names both what runs a
  teammate and an account's login, so the API reads a teammate's as a `TeammateHarness`
  (`teammateHarness`) where it builds its spec.
- **OpenAI-compatible endpoints.** Likewise with `pi_harness`, from `ENDPOINT_PROTOCOL` on, and
  only on a member's own computer for now: Pi's requests to an endpoint go through an OpenAI
  client that follows redirects, which the runner cannot hold to its address rules, and a cloud
  computer's runner reaches what its teammates may not (the API refuses adding one there, and the
  runner refuses signing in and running one there: `ON_CLOUD`). An
  account (`Account.provider` `endpoint`) for any API that speaks OpenAI's chat completions
  (Together, Groq, DeepInfra, a member's vLLM or Ollama). It is added by its address
  (`AddAccount.baseUrl`, `EndpointUrl`: https, http only for localhost, never a login, query or
  fragment), which the API keeps in `Account.endpoint` with the models it lists, and hands the
  runner at its sign-in (`account.login.start`'s `baseUrl`). The person pastes its key ("No key
  needed" sends `none`, for a local server): the runner lists the endpoint's models with it
  (`GET <address>/models`, OpenAI's `{ data: [{ id }] }`, 300 at most), keeps address, key and
  models as `endpoint.json`, 0600 in a 0700 folder, backed up like the other logins
  (`apps/runner/src/endpoint.ts`), and sends the models back (`account.login.done`'s `models`). On
  a cloud computer the runner never calls the computer itself nor a private, loopback or link-local
  address: by the address's text (`reachable`), and by every address its name resolves to, before
  the models list and before each Pi session on it (`reachableNow`); https there keeps a name that
  resolves elsewhere since from a handshake with the computer's plain-http services (its metadata).
  The models list is read up to 2 MiB, and the file keeps its first models only when all of them
  would pass 60 KB (`fitted`), so that it, and its key, stays within a backup's 64 KiB a file. On a
  member's own computer, commands run as the member, as the runner does, so they could read the
  key (the dashboard says so where it asks for it); on a cloud computer only the runner reads it. Its models are not
  `HARNESS_MODELS`': a teammate's is `endpoint/<account id>/<the endpoint's id>`
  (`endpointModel`), so it names the endpoint it runs on, and `usableAccounts` takes that account
  only (given the model), never another endpoint, which may not have it; with that account gone,
  the thread says it has no account. Pi gets a provider of the account's own (`endpoint-<account
id>`: its address, OpenAI's chat completions, its models with Pi's defaults for context and
  output), and its key from the runner as for OpenRouter. The dashboard lists the person's
  endpoints' models under Pi (`apps/web/lib/endpoint-models.ts`).
- **What it lacks next to Claude Code.** No sub-agents (the Agent tool) nor background tasks; no
  question tool of its own (`ask_user` is Brigade's, as for Codex); no side replies while it works
  (a message is steered into the turn instead); no prompt suggestions; no hand-over on a runner
  update (its turn continues after the restart from what it said so far); no usage limits read
  during a turn on a Claude login (a Codex login's are read after it); a usage-limit refusal may
  not be recognised as one, so the turn fails rather than pause. Context compaction is Pi's own.

## Benchmark

Each `turn.started` event says the turn's `harness` and `model`, and each `turn.completed` its
`toolCalls` and `toolErrors`. Tokens are in `TokenUsage`, by thread and teammate. One row per turn,
to compare harnesses on the same work:

```sql
WITH started AS (
  SELECT e."sessionId", e.seq, e.at, e.data->>'teammateId' AS teammate,
         coalesce(e.data->>'harness', t.harness::text) AS harness,
         coalesce(e.data->>'model', t.model, 'default') AS model
  FROM "SessionEvent" e
  JOIN "Teammate" t ON t.id = e.data->>'teammateId'
  WHERE e.type = 'turn.started' AND e.at > now() - interval '14 days'
),
turns AS (
  SELECT s.*, x.type AS ended, x.at AS ended_at, x.data AS end_data
  FROM started s
  LEFT JOIN LATERAL (
    SELECT type, at, data FROM "SessionEvent" n
    WHERE n."sessionId" = s."sessionId" AND n.seq > s.seq
      AND n.type IN ('turn.completed', 'error', 'turn.started')
    ORDER BY n.seq LIMIT 1
  ) x ON true
)
SELECT harness, model,
  count(*) AS turns,
  count(*) FILTER (WHERE ended = 'error') AS failed,
  round(avg(extract(epoch FROM ended_at - at)) FILTER (WHERE ended = 'turn.completed')) AS avg_seconds,
  sum((end_data->>'toolCalls')::int) AS tool_calls,
  sum((end_data->>'toolErrors')::int) AS tool_errors,
  sum(u.input) AS input_tokens, sum(u.output) AS output_tokens
FROM turns
LEFT JOIN LATERAL (
  SELECT sum("inputTokens") AS input, sum("outputTokens") AS output FROM "TokenUsage" k
  WHERE k."sessionId" = turns."sessionId" AND k."teammateId" = turns.teammate
    AND k.at >= turns.at AND k.at <= coalesce(turns.ended_at, now()) AND NOT k.replaced
) u ON true
GROUP BY harness, model
ORDER BY harness, model;
```

A turn that paused on a person (a ticket, an approval) ends with `turn.completed` and goes on in a
new `turn.started`: each run of it counts as a turn. Turns before this change have no `harness` on
their event; the query takes the teammate's present one. A Claude login's usage limits are in
Settings › Usage, per account: with Pi on an account of its own, that account's line is Pi's.
