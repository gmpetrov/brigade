import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ScheduleOperation } from '@brigade/contracts'
import { boardTools, type ScheduleCaller } from '../src/harness/tools.js'

// read_board (docs/board.md, Read by teammates): the Board, or one thread's sub-threads, read
// from the API (apps/api/src/board-calls.ts). Every thread has it but a playbook's run.
const options = { toolCallId: 'call-1', messages: [] } as never

test("every thread but a playbook's run gets read_board", () => {
  const nothing: ScheduleCaller = async () => ''
  assert.deepEqual(Object.keys(boardTools(nothing, { playbook: false })), ['read_board'])
  assert.deepEqual(boardTools(nothing, { playbook: true }), {})
})

test('read_board asks the API, with a project or a thread only when given', async () => {
  const sent: Parameters<ScheduleCaller>[0][] = []
  const tools = boardTools(
    async (call) => {
      sent.push(call)
      return { needsYou: [] }
    },
    { playbook: false },
  )
  assert.deepEqual(await tools.read_board!.execute!({}, options), { needsYou: [] })
  await tools.read_board!.execute!({ project: 'Web', threadId: '' }, options)
  await tools.read_board!.execute!({ threadId: 'thread-1' }, options)
  assert.deepEqual(
    sent.map((s) => ScheduleOperation.parse(s.operation)),
    [
      { name: 'read_board' },
      { name: 'read_board', project: 'Web' },
      { name: 'read_board', threadId: 'thread-1' },
    ],
  )
  assert.equal(sent[0]!.toolName, 'read_board')
})

test('an API from before read_board says so, rather than "try again differently"', async () => {
  // What an older API answers a call it cannot read (apps/api/src/hub/runner-messages.ts).
  const old: ScheduleCaller = async () => {
    throw new Error(
      'Brigade could not read this call (operation.name: Invalid input). Try again differently.',
    )
  }
  await assert.rejects(boardTools(old, { playbook: false }).read_board!.execute!({}, options), {
    message: /does not have read_board yet: it is older than this computer's runner/,
  })
  const down: ScheduleCaller = async () => {
    throw new Error('The API did not answer in time')
  }
  await assert.rejects(boardTools(down, { playbook: false }).read_board!.execute!({}, options), {
    message: 'The API did not answer in time',
  })
})
