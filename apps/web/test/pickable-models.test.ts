import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Account } from '../lib/api'
import { endpointModels, pickableModels } from '../lib/pickable-models'

test('Pi offers each endpoint separately alongside OpenRouter, without subscription models', () => {
  const local = {
    id: 'a',
    provider: 'endpoint',
    label: 'Local',
    status: 'ready',
    endpoint: { baseUrl: 'http://localhost:8000/v1', models: ['vendor/demo'] },
  } as Account
  const endpoints = endpointModels([
    local,
    { ...local, id: 'b', label: 'Remote' },
    { ...local, id: 'c', status: 'signing_in' },
  ])
  assert.deepEqual(pickableModels('pi', endpoints, []), [])
  for (const feature of ['pi_api_keys', 'pi_harness']) {
    const models = pickableModels('pi', endpoints, [feature])
    assert.ok(models.some((m) => m.id.startsWith('openrouter/')))
    assert.deepEqual(
      models.filter((m) => !m.id.startsWith('openrouter/')),
      [
        { id: 'endpoint/a/vendor/demo', label: 'vendor/demo', description: 'On Local' },
        { id: 'endpoint/b/vendor/demo', label: 'vendor/demo', description: 'On Remote' },
      ],
    )
  }
})
