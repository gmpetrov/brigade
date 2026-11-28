import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { AccountRef } from '@brigade/contracts'
import { forgetIdentityReads, reportIdentity } from '../src/account-identity.js'

// Who an account a turn ran on is signed in as, told to the API after its turns, at most every
// few hours per account (account.identity).
const claude: AccountRef = { id: 'acct1', provider: 'claude_code', source: 'machine' }
const hour = 60 * 60_000

beforeEach(() => forgetIdentityReads())

test('told once, then again only hours later', async () => {
  const sent: unknown[] = []
  const send = (m: unknown) => void sent.push(m)
  let reads = 0
  const read = async () => (reads++, { email: 'ada@example.com', org: 'org-1' })
  await reportIdentity(claude, send, read, 0)
  await reportIdentity(claude, send, read, hour)
  assert.equal(reads, 1)
  assert.deepEqual(sent, [
    { type: 'account.identity', accountId: 'acct1', email: 'ada@example.com', org: 'org-1' },
  ])
  await reportIdentity(claude, send, read, 7 * hour)
  assert.equal(reads, 2)
  // Another account has its own.
  await reportIdentity({ ...claude, id: 'acct2' }, send, read, 7 * hour)
  assert.equal(reads, 3)
})

test('nothing told when the CLI names no one (a Claude token) or cannot say', async () => {
  const sent: unknown[] = []
  const send = (m: unknown) => void sent.push(m)
  await reportIdentity(claude, send, async () => ({}), 0)
  await reportIdentity(
    { ...claude, id: 'acct2' },
    send,
    () => Promise.reject(new Error('offline')),
    0,
  )
  await reportIdentity(
    { ...claude, id: 'g', provider: 'antigravity' },
    send,
    async () => ({ email: 'x@example.com' }),
    0,
  )
  assert.deepEqual(sent, [])
})
