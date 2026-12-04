import assert from 'node:assert/strict'
import { test } from 'node:test'

// The alert's text alone (src/computer-abuse.ts): its module reads the API's config.
process.env.DATABASE_URL ??= 'postgresql://localhost:1/none'
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
process.env.VAULT_KEY ??= Buffer.alloc(32).toString('base64')
const { abuseAlert } = await import('../src/computer-abuse.js')

const quiet = { smtp: 0, metadata: 0, scan: 0, mining: 0 }

test('an abuse alert names the workspace and what was stopped, and is critical', () => {
  const alert = abuseAlert(
    {
      type: 'abuse',
      blocked: { ...quiet, smtp: 12 },
      miners: [
        {
          user: 'bt-ada',
          pid: 42,
          command: './xmrig -o pool:3333',
          evidence: 'name',
          killed: true,
        },
      ],
      cpu: [],
    },
    'cmcomputer',
    'Acme',
  )
  assert.equal(alert.key, 'abuse:cmcomputer')
  assert.equal(alert.severity, 'critical')
  assert.match(alert.title, /Acme/)
  assert.match(alert.detail, /port 25\): 12 packet/)
  assert.match(alert.detail, /bt-ada pid 42 \(killed\): \.\/xmrig/)
  assert.doesNotMatch(alert.detail, /CPU kept/)
})

test('CPU kept for long alone is a warning', () => {
  const alert = abuseAlert(
    {
      type: 'abuse',
      blocked: quiet,
      miners: [],
      cpu: [{ user: 'bt-ada', share: 0.93, minutes: 45 }],
    },
    'cmcomputer',
    'Acme',
  )
  assert.equal(alert.severity, 'warning')
  assert.match(alert.detail, /bt-ada: 93% of all cores for 45 min/)
})

test("a pool only in a process's arguments is a warning, and says it was left running", () => {
  const alert = abuseAlert(
    {
      type: 'abuse',
      blocked: quiet,
      miners: [
        {
          user: 'bt-ada',
          pid: 7,
          command: './tool stratum+tcp://p:1',
          evidence: 'arguments',
          killed: false,
        },
      ],
      cpu: [],
    },
    'cmcomputer',
    'Acme',
  )
  assert.equal(alert.severity, 'warning')
  assert.match(alert.detail, /left running/)
})

test('a report names the threads that called tools on the computer then', () => {
  const alert = abuseAlert(
    { type: 'abuse', blocked: { ...quiet, scan: 33443 }, miners: [], cpu: [] },
    'cmcomputer',
    'Acme',
    {
      at: new Date('2026-12-03T14:54:35Z'),
      threads: [
        { id: 'cmscan', title: 'Check the site for flaws', teammate: 'Ada', tools: 6 },
        { id: 'cmother', title: 'Write a post', teammate: 'Bob', tools: 2 },
      ],
    },
  )
  assert.equal(alert.severity, 'critical')
  assert.match(alert.detail, /Report at 2026-12-03 14:54 UTC:\nStopped by the egress limits/)
  assert.match(alert.detail, /network scan makes: 33443 packet/)
  assert.match(
    alert.detail,
    /- "Check the site for flaws" \(cmscan\), Ada: 6 tool call\(s\)\n- "Write a post"/,
  )
})

test('a report with no thread at work says so', () => {
  const alert = abuseAlert(
    { type: 'abuse', blocked: { ...quiet, smtp: 1 }, miners: [], cpu: [] },
    'cmcomputer',
    'Acme',
  )
  assert.match(alert.detail, /No thread called tools on the computer/)
})

test('while the alert is open, earlier reports stay in its detail, newest first', () => {
  const first = abuseAlert(
    { type: 'abuse', blocked: { ...quiet, scan: 33443 }, miners: [], cpu: [] },
    'cmcomputer',
    'Acme',
    {
      at: new Date('2026-12-03T14:54:35Z'),
    },
  )
  const second = abuseAlert(
    { type: 'abuse', blocked: { ...quiet, smtp: 28 }, miners: [], cpu: [] },
    'cmcomputer',
    'Acme',
    {
      at: new Date('2026-12-03T15:04:37Z'),
      earlier: first.detail,
    },
  )
  // The scan the first report counted is still told, after the later report of a few mails.
  assert.match(
    second.detail,
    /15:04 UTC:\nStopped[^]*port 25\): 28 packet[^]*14:54 UTC:\nStopped[^]*scan makes: 33443 packet/,
  )
  assert.equal(second.detail.match(/Workspace: Acme/g)?.length, 1)
  assert.equal(second.detail.match(/What to do/g)?.length, 1)
  // A detail written before reports had their time keeps nothing it cannot place.
  const old = abuseAlert(
    { type: 'abuse', blocked: { ...quiet, smtp: 1 }, miners: [], cpu: [] },
    'cmcomputer',
    'Acme',
    {
      earlier: 'Workspace: Acme. Computer: cmcomputer.\n\nStopped by the egress limits…',
    },
  )
  assert.equal(old.detail.match(/Stopped by/g)?.length, 1)
})
