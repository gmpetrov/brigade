import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ThreadSpec } from '@brigade/contracts'
import { asSchema, jsonSchema, tool } from 'ai'
import { fitted, listModelsWithLimits, parseModelLimits } from '../src/endpoint.js'
import { capTextOutput, capToolOutput, TOOL_OUTPUTS_DIR } from '../src/harness/output-cap.js'
import {
  DEFAULT_ENDPOINT_CONTEXT_WINDOW,
  endpointProvider,
  toolOutputGuard,
} from '../src/harness/pi.js'
import { withCodexNamespace } from '../src/harness/tools.js'
import { builtinSkills, instructions } from '../src/instructions.js'
import { layerMemory } from '../src/memory-layers.js'

const sampleSpec = (overrides: Partial<ThreadSpec> = {}): ThreadSpec =>
  ({
    sessionId: 's-ctx-1',
    starter: true,
    origin: 'member',
    teammate: {
      id: 'neon',
      name: 'Neon',
      harness: 'antigravity',
      kind: 'teammate',
      instructions: '',
    },
    connectors: [],
    fallbacks: [],
    harnesses: ['claude_code', 'codex', 'pi', 'antigravity'],
    skills: Array.from({ length: 12 }, (_, i) => ({
      name: `skill-${i}`,
      description: `Skill ${i} description`,
      instructions: 'Do the thing.',
      files: [],
      refs: [],
    })),
    items: [],
    designSystems: [],
    themes: true,
    missions: true,
    machine: true,
    devices: true,
    git: { token: 't', url: 'https://example.com', email: 'a@b.c', name: 'Neon' },
    projects: Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      name: `Project ${i}`,
      brief: 'Long project description that repeats background details. '.repeat(6),
      folder: `Projects/Project ${i}`,
      repositories: [`org/repo-${i}`],
    })),
    project: {
      id: 'p0',
      name: 'Project 0',
      brief: 'Main project brief.',
      memory: '',
      folder: 'Projects/Project 0',
      repositories: ['org/repo-0'],
      connections: [],
      reviewPolicy: 'teammate',
    },
    library: 'read',
    libraryFolders: [],
    ...overrides,
  }) as unknown as ThreadSpec

test('instructions stay compact (< 24 KB with memory) and place memory near the top so Antigravity never truncates it', () => {
  const memoryText = Array.from(
    { length: 20 },
    (_, i) => `- Core fact ${i}: important workspace rule.`,
  ).join('\n')
  const memory = {
    dir: '/home/bt-test/threads/s-ctx-1',
    workspace: layerMemory(memoryText, 'workspace'),
    project: layerMemory(memoryText, 'project'),
    teammate: layerMemory('- Remember to run tests.', 'teammate'),
  }
  const text = instructions(sampleSpec(), memory, '/var/lib/brigade/library/ws', { ready: true })

  // Must stay well under Antigravity's 24 KB rule-file truncation limit.
  assert.ok(
    Buffer.byteLength(text) < 20_000,
    `expected instructions < 20 KB, got ${Buffer.byteLength(text)} bytes`,
  )
  // Memory must appear near the top (well before the 24 KB mark and before static workflow prose).
  const memIdx = text.indexOf('## Workspace memory')
  const codeIdx = text.indexOf('## Code')
  assert.ok(
    memIdx > 0 && memIdx < codeIdx,
    'memory should appear before static code/workflow sections',
  )
  // Duplicate workspace skill list is omitted from AGENTS.md (skills are loaded from .agents/skills).
  assert.doesNotMatch(text, /skill-0.*skill-1/)
  // Compact project listing omits other projects' long briefs inside a project thread.
  assert.doesNotMatch(text, /Long project description that repeats/)
  // Consolidated workflow rules live in the on-demand brigade-workflows built-in skill.
  const skills = builtinSkills(sampleSpec(), '/var/lib/brigade/library/ws')
  assert.ok(skills.some((s) => s.name === 'brigade-workflows'))
})

test('withCodexNamespace tags deferred tools with x-codex-namespace while keeping core tools eager', () => {
  const make = (name: string) =>
    tool({
      description: name,
      inputSchema: jsonSchema({ type: 'object', properties: { q: { type: 'string' } } }),
      execute: async () => 'ok',
    })
  const group = { search_workspace: make('search'), save_to_library: make('save') }
  const deferred = withCodexNamespace(
    group,
    { name: 'brigade_library', description: 'Library tools' },
    true,
    new Set(['search_workspace']),
  )
  const searchSchema = asSchema(deferred.search_workspace!.inputSchema).jsonSchema as Record<
    string,
    unknown
  >
  const saveSchema = asSchema(deferred.save_to_library!.inputSchema).jsonSchema as Record<
    string,
    unknown
  >
  assert.equal(searchSchema['x-codex-namespace'], undefined)
  assert.deepEqual(saveSchema['x-codex-namespace'], {
    name: 'brigade_library',
    description: 'Library tools',
  })
  // When defer is false, tools are returned untouched.
  assert.equal(
    withCodexNamespace(group, { name: 'brigade_library', description: 'Library tools' }, false),
    group,
  )
})

test('parseModelLimits and endpointProvider respect per-model context windows and default safely to 64k', async () => {
  assert.deepEqual(parseModelLimits({ id: 'a', context_length: 32768, max_output_tokens: 4096 }), {
    contextWindow: 32768,
    maxTokens: 4096,
  })
  assert.deepEqual(parseModelLimits({ id: 'b', max_model_len: 16384 }), { contextWindow: 16384 })
  assert.equal(parseModelLimits({ id: 'c' }), undefined)

  const discovered = await listModelsWithLimits(
    'http://localhost:11434/v1',
    'none',
    (async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'qwen-32k', context_length: 32768, max_tokens: 4096 }, { id: 'bare-model' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch,
  )
  assert.deepEqual(discovered.models, ['bare-model', 'qwen-32k'])
  assert.deepEqual(discovered.limits, { 'qwen-32k': { contextWindow: 32768, maxTokens: 4096 } })

  const provider = endpointProvider({
    baseUrl: 'http://127.0.0.1:9999/v1',
    key: 'tok',
    name: 'localhost:11434',
    models: discovered.models,
    limits: discovered.limits,
  })
  const byId = new Map(provider.models.map((m) => [m.id, m]))
  assert.equal(byId.get('qwen-32k')?.contextWindow, 32768)
  assert.equal(byId.get('qwen-32k')?.maxTokens, 4096)
  assert.equal(byId.get('bare-model')?.contextWindow, DEFAULT_ENDPOINT_CONTEXT_WINDOW)
  assert.equal(byId.get('bare-model')?.maxTokens, 16384)

  // fitted() prunes limits for dropped models and drops limits before trimming models if huge.
  const bigModels = Array.from({ length: 260 }, (_, i) => `org/${'m'.repeat(280)}-${i}`)
  const fit = fitted({
    baseUrl: 'http://localhost:11434/v1',
    key: 'none',
    models: bigModels,
    limits: Object.fromEntries(bigModels.map((m) => [m, { contextWindow: 32768 }])),
  })
  assert.ok(fit.models.length > 0 && fit.models.length < bigModels.length)
  assert.equal(fit.limits, undefined)
})

test('capToolOutput and capTextOutput spool oversized results to .brigade-tool-outputs/ and preserve small ones', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'brigade-cap-'))
  try {
    const small = { rows: [1, 2, 3] }
    assert.deepEqual(await capToolOutput(small, { workDir, toolName: 'posthog_query' }), small)

    const huge = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'x'.repeat(100) })) }
    const capped = (await capToolOutput(huge, {
      workDir,
      toolName: 'posthog_query',
      maxChars: 2_000,
    })) as { truncated: boolean; savedTo: string; preview: string; totalChars: number }
    assert.equal(capped.truncated, true)
    assert.ok(capped.savedTo.startsWith(`${TOOL_OUTPUTS_DIR}/posthog_query-`))
    assert.ok(capped.preview.length <= 2_200)
    const onDisk = JSON.parse(await readFile(join(workDir, capped.savedTo), 'utf8'))
    assert.deepEqual(onDisk, huge)

    // Pi toolOutputGuard caps huge text blocks while keeping image blocks untouched.
    let handler: ((event: any) => Promise<any>) | undefined
    const ext = toolOutputGuard({ workDir, maxChars: 1_500 })
    ext(
      {
        on: (name: string, fn: any) => {
          if (name === 'tool_result') handler = fn
        },
      } as any,
      {} as any,
    )
    assert.ok(handler)
    const img = { type: 'image', data: 'abc', mimeType: 'image/png' }
    const res = await handler!({
      type: 'tool_result',
      toolName: 'mcp__browser__browser_snapshot',
      content: [{ type: 'text', text: 'line\n'.repeat(2_000) }, img],
    })
    assert.ok(res?.content)
    assert.equal(res.content[1], img)
    assert.ok(res.content[0].text.length <= 1_700)
    assert.match(res.content[0].text, /\.brigade-tool-outputs\/mcp__browser__browser_snapshot-/)

    const smallText = await capTextOutput('short', { workDir, toolName: 'test', maxChars: 1_000 })
    assert.equal(smallText.truncated, false)
    assert.equal(smallText.text, 'short')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})
