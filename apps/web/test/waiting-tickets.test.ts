import assert from 'node:assert/strict'
import { test } from 'node:test'
import { waitingTicketsOf, type Me, type Ticket } from '../lib/api'

const me = { memberId: 'm1', role: 'owner' } as Me
const ticket = (id: string, title: string, payload: object, rootId = 'chat') =>
  ({
    id,
    type: 'projectTask' in payload ? 'question' : 'request',
    status: 'open',
    title,
    payload,
    session: {
      id: 'projectTask' in payload ? rootId : `s-${id}`,
      rootId,
      startedByMemberId: 'm1',
      projectId: 'p1',
      archivedAt: null,
      teammate: { id: 't1', name: 'Riley' },
    },
  }) as unknown as Ticket

test('a lead’s question that points at a ticket gives way to it, while it waits', () => {
  const question = ticket(
    'q',
    'Riley asks: Give me access. It is in the ticket "Create the plan".',
    {
      projectTask: { id: 'task', goal: 'Plan' },
    },
  )
  const real = ticket('r', 'Riley: Create the plan', { source: 'harness' })
  const ids = (list: Ticket[]) => waitingTicketsOf(list, me).map((t) => t.id)
  assert.deepEqual(ids([question, real]), ['r'])
  assert.deepEqual(ids([question]), ['q'])
  assert.deepEqual(ids([question, { ...real, status: 'resolved' }]), ['q'])
  // One of another thread of the project, outside the chat, may be for something else.
  assert.deepEqual(ids([question, ticket('r', real.title, real.payload, 'other')]), ['q', 'r'])
  assert.deepEqual(ids([question, { ...real, type: 'approval' }]), ['q', 'r'])
})
