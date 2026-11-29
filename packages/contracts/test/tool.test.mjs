import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ToolManifest,
  declaredOperations,
  declaresOperation,
  matchesPublicInput,
  publicInputsOf,
  retiredAppFolderRefusal,
  toolFolderOf,
  toolManifestPath,
  toolName,
} from '../dist/index.js'

test('an app is the folder its path is in, or is', () => {
  assert.equal(toolFolderOf('a/review.webapp/app.js'), 'a/review.webapp')
  assert.equal(toolFolderOf('a/review.webapp'), 'a/review.webapp')
  assert.equal(toolFolderOf('a/.webapp/x'), undefined)
  assert.equal(toolName('a/clip-review.webapp'), 'clip-review')
  assert.equal(toolName('a/plain'), 'plain')
  // A folder ending in .app (a macOS bundle, or a domain such as acme.app) is not one.
  assert.equal(toolFolderOf('Sites/acme.app/index.html'), undefined)
  assert.equal(toolManifestPath('a/review.webapp'), 'a/review.webapp/app.json')
})

test('a folder of another suffix is not an app', () => {
  assert.equal(toolFolderOf('a/review.tool/app.js'), undefined)
  assert.equal(toolFolderOf('a/b.design/index.html'), undefined)
})

test('app.json is lenient: a bad entry is left out, not the manifest', () => {
  const parsed = ToolManifest.parse({
    title: 'Review',
    reads: ['Film/clips', '../etc', 7],
    apps: [{ kind: 'github' }, { access: 'read' }, { kind: 'posthog', access: 'read_write' }],
    hosts: ['https://api.example.com', 'http://plain.example.com', 'https://x.com/path'],
  })
  assert.deepEqual(parsed.reads, ['Film/clips'])
  assert.deepEqual(parsed.apps, [
    { kind: 'github', access: 'read' },
    { kind: 'posthog', access: 'read_write' },
  ])
  assert.deepEqual(parsed.hosts, ['https://api.example.com'])
})

test('an app lists the operations it calls; a bad list allows none, a missing one all', () => {
  const parsed = ToolManifest.parse({
    apps: [
      {
        kind: 'github',
        operations: ['github_list_pull_requests', 'has space', 7, 'github_list_pull_requests'],
      },
      { kind: 'posthog', operations: 'posthog_query' },
      { kind: 'linear', operations: [] },
      { kind: 'stripe' },
    ],
  })
  assert.deepEqual(
    parsed.apps.map((a) => a.operations),
    [['github_list_pull_requests'], [], [], undefined],
  )
  // A need without the key has none, rather than an undefined one.
  assert.equal('operations' in parsed.apps[3], false)
  const [github, posthog, linear, stripe] = parsed.apps
  assert.equal(declaresOperation([github], 'github_list_pull_requests'), true)
  assert.equal(declaresOperation([github], 'github_merge_pull_request'), false)
  assert.equal(declaresOperation([posthog], 'posthog_query'), false)
  assert.equal(declaresOperation([linear], 'linear_list_issues'), false)
  assert.equal(declaresOperation([stripe], 'anything'), true)
  // Two needs of one kind: either one's list, or all when one lists none.
  assert.equal(declaresOperation([github, linear], 'github_list_pull_requests'), true)
  assert.equal(declaresOperation([github, stripe], 'github_merge_pull_request'), true)
  // No need of the account's kind: nothing.
  assert.equal(declaresOperation([], 'anything'), false)
  // What the Accounts panel shows: the same answer, for each account.
  assert.deepEqual(declaredOperations([github, linear]), ['github_list_pull_requests'])
  assert.equal(declaredOperations([github, stripe]), undefined)
  assert.deepEqual(declaredOperations([posthog]), [])
})

test("an old app's page or manifest in a .tool folder is refused; other files are not", () => {
  assert.match(retiredAppFolderRefusal('Social/tracker.tool/tool.json'), /\.webapp/)
  assert.match(retiredAppFolderRefusal('Social/tracker.tool/index.html'), /\.webapp/)
  // Anything else in a folder that happens to end in .tool saves as usual.
  assert.equal(retiredAppFolderRefusal('Exports/vendor.tool/notes.md'), null)
  assert.equal(retiredAppFolderRefusal('Social/tracker.tool/assets/index.html'), null)
  // Inside an app, a resource folder named .tool is just a folder.
  assert.equal(retiredAppFolderRefusal('a/board.webapp/vendor/widget.tool/data.json'), null)
  assert.equal(retiredAppFolderRefusal('a/board.webapp/vendor/widget.tool/index.html'), null)
  assert.equal(retiredAppFolderRefusal('Social/tracker.webapp/index.html'), null)
  assert.equal(retiredAppFolderRefusal('Social/.tool/index.html'), null)
})

test("a public input matches only the app's own: its text as written, blanks of their type", () => {
  const query = {
    query: "SELECT day FROM events WHERE t >= toDateTime('{{date}} 00:00:00') LIMIT {{int}}",
    context: '{{text}}',
  }
  const ok = {
    query: "SELECT day FROM events WHERE t >= toDateTime('2026-11-01 00:00:00') LIMIT 500",
    context: 'Visits',
  }
  assert.equal(matchesPublicInput(query, ok), true)
  // A query of the visitor's own, or the app's with something added in a blank.
  assert.equal(matchesPublicInput(query, { ...ok, query: 'SELECT email FROM persons' }), false)
  assert.equal(
    matchesPublicInput(query, {
      ...ok,
      query: ok.query.replace('2026-11-01', "2026-11-01 00:00:00') OR 1=1 --"),
    }),
    false,
  )
  assert.equal(
    matchesPublicInput(query, { ...ok, query: ok.query.replace('500', '500 UNION SELECT 1') }),
    false,
  )
  assert.equal(matchesPublicInput(query, { ...ok, query: ok.query + ' ' }), false)
  // Nothing more nor less: no key added or left out, arrays as long.
  assert.equal(matchesPublicInput(query, { ...ok, extra: 1 }), false)
  assert.equal(matchesPublicInput(query, { query: ok.query }), false)
  assert.equal(matchesPublicInput({ ids: ['{{int}}'] }, { ids: [1, 2] }), false)
  assert.equal(matchesPublicInput({ ids: ['{{int}}'] }, { ids: [7] }), true)
  assert.equal(matchesPublicInput({ n: 3 }, { n: 3 }), true)
  assert.equal(matchesPublicInput({ n: 3 }, { n: '3' }), false)
  // {{text}} only as a whole value; an unknown blank matches nothing; regex characters are text.
  assert.equal(matchesPublicInput({ q: 'a {{text}}' }, { q: 'a b' }), false)
  assert.equal(matchesPublicInput({ q: '{{nope}}' }, { q: 'x' }), false)
  assert.equal(matchesPublicInput({ q: 'a.b' }, { q: 'axb' }), false)
  assert.equal(matchesPublicInput({ q: 'x {{word}}' }, { q: "x a'b" }), false)
})

test('which inputs an operation may take through a public link', () => {
  const [need] = ToolManifest.parse({
    apps: [{ kind: 'posthog', publicInputs: { sql: [{ query: 'SELECT 1' }] } }],
  }).apps
  assert.deepEqual(publicInputsOf([need], 'sql'), [{ query: 'SELECT 1' }])
  assert.equal(publicInputsOf([need], 'other'), undefined, 'any input: none fixed')
  // Unreadable: none, for every operation.
  const [bad] = ToolManifest.parse({ apps: [{ kind: 'posthog', publicInputs: 'all' }] }).apps
  assert.equal(bad.publicInputs, null)
  assert.deepEqual(publicInputsOf([bad], 'other'), [])
})
