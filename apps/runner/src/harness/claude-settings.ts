import { threadToolsEnv } from './thread-tools.js'

// What Brigade turns off in Claude Code. Claude Code ships its own ways of doing
// what Brigade does (schedules, memory, other sessions, cloud routines),
// which would work outside Brigade where nobody sees them, and each costs
// context on every turn. They go to Claude Code as settings above every
// settings file (the bridge's BRIGADE_CLAUDE_SETTINGS), so a member's own
// ~/.claude, on a Mac, keeps what it set and loses only these.

/** Claude Code's tools that Brigade does otherwise, by their names in Claude Code. */
const DENIED_TOOLS = [
  // Schedules and wake-ups: create_schedule and set_wakeup, which outlive the session.
  'CronCreate',
  'CronDelete',
  'CronList',
  'ScheduleWakeup',
  // Other Claude sessions on this computer, other threads': message_thread and child threads.
  // SendMessage stays, for the teammate's own sub-agents.
  'ListAgents',
  // Many agents on the member's subscription: sub-agents and child threads.
  'Workflow',
  // Claude's cloud routines and phone notifications, outside Brigade.
  'RemoteTrigger',
  'PushNotification',
  // A thread works on its own branch (checkout_repository).
  'EnterWorktree',
  'ExitWorktree',
  // Claude's own design sync, which Brigade does not show (designs are library files).
  'DesignSync',
  // Its status line agent, for a terminal Brigade has none of.
  'Agent(statusline-setup)',
  // Its question tool: Claude Code gives up on an answer after 10 minutes, while Brigade still
  // waits on the person, and the turn went on unseen until it hung. Brigade's ask_user asks
  // instead, and returns at once (asksOpenAtOnce in codex-asks.ts).
  'AskUserQuestion',
]

// Its bundled skills stay: Claude Code turns a skill off by its name, whatever it comes from,
// so turning one off would also turn off a skill of the same name a member or a repository
// has. Those that do what Brigade does (loop, schedule) find their tools turned off above.

/**
 * Claude Code's built-in mods that Brigade turns off, by name. Since 2.1.317 its privacy mod asks
 * before a shell or web call holds the signed-in account's email and may leave the computer (a
 * curl with the member's address, on a Mac signed in to their own Claude). A thread asks before
 * nothing, so nobody can answer: the call failed ("canUseTool callback is not provided"), where it
 * ran before. Settings join a member's own enabledPlugins, so theirs stay as they set them.
 */
const DISABLED_MODS = ['cc-plugin-privacy@builtin']

export const CLAUDE_SETTINGS = {
  // Memory is Brigade's (CLAUDE.md's memory sections); Claude Code's own would be a second one.
  autoMemoryEnabled: false,
  enabledPlugins: Object.fromEntries(DISABLED_MODS.map((name) => [name, false])),
  permissions: { deny: DENIED_TOOLS },
}

/**
 * Claude Code's environment for what no setting turns off. Fork sub-agents (an Agent call
 * with subagent_type "fork", which starts from the whole conversation), on by default in SDK
 * sessions since Claude Code 2.1.302, stay off as before it: turning them on is a choice of its own.
 */
const CLAUDE_ENV = { CLAUDE_CODE_FORK_SUBAGENT: '0' }

/**
 * The environment that gives a Claude Code session Brigade's settings, and the thread's own
 * tools its sub-agents may not call (thread-tools.ts).
 */
export const claudeSettingsEnv = (): Record<string, string> => ({
  ...CLAUDE_ENV,
  BRIGADE_CLAUDE_SETTINGS: JSON.stringify(CLAUDE_SETTINGS),
  ...threadToolsEnv(),
})
