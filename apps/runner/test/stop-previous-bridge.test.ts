import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stopPreviousBridge } from '@ai-sdk/harness/utils'

// harness 1.0.196 stops the bridge a failed attach leaves behind (stopPreviousBridge): the pid
// in bridge-meta.json, its command line naming the thread's state folder, and its descendants.
// Brigade's patch reads that pid's start time before and after its command line, and signals
// only the process that kept it: a bridge that exited meanwhile, its pid taken by another
// process, is left alone, and so are that process's children.

const DIR = '/home/riley/.ai-sdk-harness/.agent-runs/thread-1/bridge'
const BRIDGE = 4242

type Listing = Record<number, { parent: number; start: string }>

/** A computer whose process list changes as `listings` say, one per listing read, the last kept. */
function computer(listings: Listing[], commandLine = `node bridge.mjs --state ${DIR}`) {
  const signalled: string[] = []
  let read = 0
  const sandbox = {
    readTextFile: async () =>
      JSON.stringify({ type: 'claude-code', port: 50921, state: 'waiting', pid: BRIDGE }),
    run: async ({ command }: { command: string }) => {
      if (command.startsWith('kill ')) {
        signalled.push(command)
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (command.includes('/cmdline')) return { exitCode: 0, stdout: commandLine, stderr: '' }
      const listing = listings[Math.min(read++, listings.length - 1)]!
      const stdout = Object.entries(listing)
        .map(([pid, p]) => `${pid} ${p.parent} S ${p.start}`)
        .join('\n')
      return { exitCode: 0, stdout: stdout + '\n', stderr: '' }
    },
  }
  return { sandbox, signalled }
}

const BRIDGE_START = 'Sat Nov 28 12:38:53 2026'
const bridge: Listing = {
  [BRIDGE]: { parent: 1, start: BRIDGE_START },
  4300: { parent: BRIDGE, start: 'Sat Nov 28 12:38:54 2026' },
}

test('the bridge and what it started are stopped, once it is gone', async () => {
  const { sandbox, signalled } = computer([bridge, bridge, bridge, {}])
  await stopPreviousBridge({
    sandbox: sandbox as never,
    bridgeStateDir: DIR,
    bridgeType: 'claude-code',
    gracePeriodMs: 50,
  })
  assert.deepEqual(signalled, [`kill -TERM ${BRIDGE} 4300`])
})

test('a pid another process took while the command line was read is left alone', async () => {
  // The bridge exits after the first listing; a process started later gets its pid, with a
  // child of its own.
  const reused: Listing = {
    [BRIDGE]: { parent: 1, start: 'Sat Nov 28 14:01:00 2026' },
    5000: { parent: BRIDGE, start: 'Sat Nov 28 14:01:01 2026' },
  }
  const { sandbox, signalled } = computer([bridge, reused])
  await stopPreviousBridge({
    sandbox: sandbox as never,
    bridgeStateDir: DIR,
    bridgeType: 'claude-code',
    gracePeriodMs: 50,
  })
  assert.deepEqual(signalled, [])
})

test('a process that changed before a signal is not sent it', async () => {
  // Listed as the bridge's, then gone and its pid reused before TERM: nothing is signalled.
  const reused: Listing = { [BRIDGE]: { parent: 1, start: 'Sat Nov 28 14:01:00 2026' } }
  const { sandbox, signalled } = computer([bridge, bridge, reused])
  await stopPreviousBridge({
    sandbox: sandbox as never,
    bridgeStateDir: DIR,
    bridgeType: 'claude-code',
    gracePeriodMs: 50,
  })
  assert.deepEqual(signalled, [])
})
