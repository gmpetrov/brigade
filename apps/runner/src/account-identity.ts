// Who each account a turn ran on is signed in as, told to the API (account.identity): one
// subscription signed in on several computers then shows once in the usage menu, and its limits
// apply to all its logins. Read from the vendor's own CLI, never from its credentials: Claude's
// `auth status`, Codex's `account/read` (it calls no model and spends no usage). Read once a turn
// is over, never holding it up, and at most every few hours per account: a plan changes rarely.
import type { AccountRef, RunnerToApi } from '@brigade/contracts'
import { identity, type Identity } from './accounts.js'
import { readCodexIdentity } from './codex-usage.js'

/** One read per account at most this often. */
const EVERY_MS = 6 * 60 * 60_000

const readAt = new Map<string, number>()

type Send = (message: Extract<RunnerToApi, { type: 'account.identity' }>) => void

/**
 * Read who the account is signed in as and send it, unless read lately. Never rejects. `read` is
 * for tests.
 */
export async function reportIdentity(
  account: AccountRef,
  send: Send,
  read: (account: AccountRef) => Promise<Identity> = readIdentity,
  now = Date.now(),
): Promise<void> {
  if (account.provider === 'antigravity') return
  const key = `${account.source}:${account.id}`
  if (now - (readAt.get(key) ?? -Infinity) < EVERY_MS) return
  readAt.set(key, now)
  try {
    const found = await read(account)
    if (found.email || found.plan || found.org)
      send({ type: 'account.identity', accountId: account.id, ...found })
  } catch (error) {
    console.warn(
      `could not read who account ${account.id} is signed in as: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

const readIdentity = (account: AccountRef) =>
  account.provider === 'codex' ? readCodexIdentity(account) : identity(account)

/** Only for tests. */
export const forgetIdentityReads = () => readAt.clear()
