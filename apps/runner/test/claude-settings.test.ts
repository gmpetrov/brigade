import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLAUDE_SETTINGS, claudeSettingsEnv } from '../src/harness/claude-settings.js'

test("Claude Code's own schedules, memory and other sessions are off in Brigade", () => {
  for (const tool of ['CronCreate', 'ScheduleWakeup', 'ListAgents', 'Workflow', 'RemoteTrigger'])
    assert.ok(CLAUDE_SETTINGS.permissions.deny.includes(tool), tool)
  assert.equal(CLAUDE_SETTINGS.autoMemoryEnabled, false)
})

test("Claude Code's question tool is off: Brigade's ask_user asks instead (asksOpenAtOnce)", () => {
  // Claude Code gave up on an answer after 10 minutes while Brigade still waited on the person.
  assert.ok(CLAUDE_SETTINGS.permissions.deny.includes('AskUserQuestion'))
})

test('what Brigade relies on in Claude Code stays on, skills included', () => {
  const denied = new Set(CLAUDE_SETTINGS.permissions.deny)
  // Sub-agents (and SendMessage to go on with one), background work, skills, search.
  for (const tool of [
    'Agent',
    'SendMessage',
    'Bash',
    'Monitor',
    'TaskStop',
    'Skill',
    'ToolSearch',
    'ReportFindings',
  ])
    assert.ok(!denied.has(tool), tool)
  // A whole tool is denied by its bare name: "Bash(rm *)" would only ask before such commands.
  for (const rule of denied) assert.match(rule, /^\w+(\(statusline-setup\))?$/)
  // No skill is turned off: Claude Code would turn off any skill of that name, a member's too.
  assert.equal('skillOverrides' in CLAUDE_SETTINGS, false)
})

test('the settings reach the bridge as one JSON value', () => {
  const env = claudeSettingsEnv()
  // With the thread's own tools, which its sub-agents may not call (thread-tools.ts).
  assert.deepEqual(Object.keys(env).sort(), [
    'BRIGADE_CLAUDE_SETTINGS',
    'BRIGADE_THREAD_TOOLS',
    'CLAUDE_CODE_FORK_SUBAGENT',
  ])
  assert.deepEqual(JSON.parse(env.BRIGADE_CLAUDE_SETTINGS!), CLAUDE_SETTINGS)
})

test("Claude Code's privacy mod is off, which nobody could answer, and no other plugin is named", () => {
  // Turned off by name, the only one: the setting joins a member's own enabledPlugins.
  assert.deepEqual(CLAUDE_SETTINGS.enabledPlugins, { 'cc-plugin-privacy@builtin': false })
})

test('fork sub-agents stay off, as before Claude Code turned them on in SDK sessions', () => {
  assert.equal(claudeSettingsEnv().CLAUDE_CODE_FORK_SUBAGENT, '0')
})
