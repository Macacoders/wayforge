import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { pluginEntriesFor } from '../../src/lib/layout.js'

const PONYTAIL_DIR = path.resolve(
	import.meta.dirname,
	'../../../base/plugins/ponytail',
)

vi.mock('@opencode/plugin', () => ({
	Plugin: { define: (definition: unknown) => definition },
}))

vi.mock('../../../base/plugins/ponytail/ponytail-config.js', () => ({
	getMode: vi.fn(() => 'full'),
	setMode: vi.fn(),
	isValidMode: (mode: string) =>
		['off', 'lite', 'full', 'ultra'].includes(mode),
}))

vi.mock('../../../base/plugins/ponytail/ponytail-instructions.js', () => ({
	buildInstructions: vi.fn(
		(mode: string) => `## Ponytail Reuse-First Discipline (${mode})`,
	),
}))

vi.mock('gpt-tokenizer', () => ({
	encode: (text: string) => text.split(/\s+/).filter(Boolean),
}))

import v2Plugin from '../../../base/plugins/ponytail/ponytail.v2.mjs'
import tokenCounterV2 from '../../../base/plugins/token-counter/index.v2.js'
import sessionTrackerV2 from '../../../base/plugins/session-tracker/index.v2.js'
import wayforgeUpdateV2 from '../../../base/plugins/wayforge-update/index.v2.js'
import {
	getMode,
	setMode,
} from '../../../base/plugins/ponytail/ponytail-config.js'

const mockedGetMode = vi.mocked(getMode)
const mockedSetMode = vi.mocked(setMode)

interface HookRegistry {
	context?: (event: unknown) => Promise<unknown>
	prompt?: (event: unknown) => Promise<unknown>
}

function makeContext() {
	const hooks: HookRegistry = {}
	const ctx = {
		session: {
			hook: async (name: string, fn: HookRegistry['context']) => {
				hooks[name as keyof HookRegistry] = fn
			},
		},
	}
	return { ctx, hooks }
}

describe('ponytail plugin entries', () => {
	it('opencode descriptor entry is a directory under base/plugins/ponytail', () => {
		const entries = pluginEntriesFor('opencode')
		const entry = entries.find((e) => e.endsWith('/ponytail'))
		expect(entry).toBe('./.agents/plugins/ponytail')
		expect(existsSync(PONYTAIL_DIR)).toBe(true)
		expect(existsSync(path.join(PONYTAIL_DIR, 'ponytail.mjs'))).toBe(true)
	})

	it('package.json keeps main and adds exports["."] pointing at an existing V2 file', async () => {
		const pkg = JSON.parse(
			await readFile(path.join(PONYTAIL_DIR, 'package.json'), 'utf8'),
		)
		expect(pkg.main).toBe('ponytail.mjs')
		expect(pkg.exports['.']).toBe('./ponytail.v2.mjs')
		expect(pkg.peerDependencies['@opencode-ai/plugin']).toBe('>=1.15.0')
		expect(pkg.peerDependencies['@opencode/plugin']).toBe('>=2')
		expect(existsSync(path.join(PONYTAIL_DIR, 'ponytail.v2.mjs'))).toBe(
			true,
		)
	})

	it('V2 file contains Plugin.define and a stable id', async () => {
		const source = await readFile(
			path.join(PONYTAIL_DIR, 'ponytail.v2.mjs'),
			'utf8',
		)
		expect(source).toContain('Plugin.define')
		expect(source).toContain('id: "wayforge.ponytail"')
	})

	it('V1 entrypoint does not import @opencode/plugin', async () => {
		const source = await readFile(
			path.join(PONYTAIL_DIR, 'ponytail.mjs'),
			'utf8',
		)
		expect(source).not.toContain('@opencode/plugin')
	})
})

describe('ponytail V2 setup with mock context', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mockedGetMode.mockReturnValue('full')
	})

	it('registers context and prompt hooks', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		expect(typeof hooks.context).toBe('function')
		expect(typeof hooks.prompt).toBe('function')
	})

	it('context hook pushes instructions once when heading is absent', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		const event = { system: [{ type: 'text', text: 'base prompt' }] }

		await hooks.context!(event)
		expect(event.system).toHaveLength(2)
		expect(event.system[1]).toEqual({
			type: 'text',
			text: '## Ponytail Reuse-First Discipline (full)',
		})

		// Second invocation must not duplicate the heading.
		await hooks.context!(event)
		expect(event.system).toHaveLength(2)
	})

	it('context hook does not inject when mode is off', async () => {
		mockedGetMode.mockReturnValue('off')
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		const event = { system: [{ type: 'text', text: 'base prompt' }] }
		await hooks.context!(event)
		expect(event.system).toHaveLength(1)
	})

	it('prompt hook switches the mode for /ponytail <mode>', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		await hooks.prompt!({ prompt: { text: '/ponytail ultra please' } })
		expect(mockedSetMode).toHaveBeenCalledWith('ultra')
	})

	it('prompt hook ignores non-ponytail prompts and invalid modes', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		await hooks.prompt!({ prompt: { text: 'just a normal prompt' } })
		expect(mockedSetMode).not.toHaveBeenCalled()
		await hooks.prompt!({ prompt: { text: '/ponytail bogus' } })
		expect(mockedSetMode).not.toHaveBeenCalled()
	})
})

const TOKEN_COUNTER_DIR = path.resolve(
	import.meta.dirname,
	'../../../base/plugins/token-counter',
)

describe('token-counter plugin entries', () => {
	it('opencode descriptor entry is a directory under base/plugins/token-counter', () => {
		const entries = pluginEntriesFor('opencode')
		const entry = entries.find((e) => e.endsWith('/token-counter'))
		expect(entry).toBe('./.agents/plugins/token-counter')
		expect(existsSync(TOKEN_COUNTER_DIR)).toBe(true)
		expect(existsSync(path.join(TOKEN_COUNTER_DIR, 'index.js'))).toBe(true)
	})

	it('package.json keeps main, adds exports["."], and declares both SDK peers', async () => {
		const pkg = JSON.parse(
			await readFile(
				path.join(TOKEN_COUNTER_DIR, 'package.json'),
				'utf8',
			),
		)
		expect(pkg.main).toBe('index.js')
		expect(pkg.exports['.']).toBe('./index.v2.js')
		expect(pkg.peerDependencies['@opencode-ai/plugin']).toBe('>=1.15.0')
		expect(pkg.peerDependencies['@opencode/plugin']).toBe('>=2')
		expect(pkg.dependencies['gpt-tokenizer']).toBe('^3.4.0')
		expect(existsSync(path.join(TOKEN_COUNTER_DIR, 'index.v2.js'))).toBe(
			true,
		)
	})

	it('V2 file contains Plugin.define and a stable id', async () => {
		const source = await readFile(
			path.join(TOKEN_COUNTER_DIR, 'index.v2.js'),
			'utf8',
		)
		expect(source).toContain('Plugin.define')
		expect(source).toContain('id: "wayforge.token-counter"')
	})

	it('V1 entrypoint does not import @opencode/plugin', async () => {
		const source = await readFile(
			path.join(TOKEN_COUNTER_DIR, 'index.js'),
			'utf8',
		)
		expect(source).not.toContain('@opencode/plugin')
	})
})

describe('token-counter V2 setup with mock context', () => {
	function makeToolContext(directory: string) {
		const added: Array<Record<string, unknown>> = []
		const ctx = {
			location: { directory },
			tool: {
				transform: async (
					fn: (editor: { add: (t: unknown) => void }) => void,
				) => {
					fn({ add: (t) => added.push(t as Record<string, unknown>) })
				},
			},
		}
		return { ctx, added }
	}

	it('registers count_tokens through tool.transform with JSON schema', async () => {
		const { ctx, added } = makeToolContext('/tmp/base')
		await tokenCounterV2.setup(ctx as never)
		expect(added).toHaveLength(1)
		const tool = added[0]!
		expect(tool.name).toBe('count_tokens')
		expect(tool.options).toEqual({ codemode: false })
		const input = tool.input as Record<string, unknown>
		expect(input.type).toBe('object')
		expect(input.additionalProperties).toBe(false)
		expect(input.required).toEqual(['paths'])
		const props = input.properties as Record<string, unknown>
		expect(props.paths).toMatchObject({
			type: 'array',
			items: { type: 'string' },
		})
		expect(props.encoding).toMatchObject({
			type: 'string',
			default: 'cl100k_base',
		})
	})

	it('execute counts tokens using the captured directory', async () => {
		const { ctx, added } = makeToolContext(TOKEN_COUNTER_DIR)
		await tokenCounterV2.setup(ctx as never)
		const tool = added[0]!
		const execute = tool.execute as (
			input: unknown,
		) => Promise<{ content: string }>
		const result = await execute({ paths: ['package.json'] })
		expect(result.content).toContain('package.json')
		expect(result.content).toContain('Encoding: cl100k_base')
	})
})

const SESSION_TRACKER_DIR = path.resolve(
	import.meta.dirname,
	'../../../base/plugins/session-tracker',
)

describe('session-tracker plugin entries', () => {
	it('opencode descriptor entry is a directory under base/plugins/session-tracker', () => {
		const entries = pluginEntriesFor('opencode')
		const entry = entries.find((e) => e.endsWith('/session-tracker'))
		expect(entry).toBe('./.agents/plugins/session-tracker')
		expect(existsSync(SESSION_TRACKER_DIR)).toBe(true)
		expect(existsSync(path.join(SESSION_TRACKER_DIR, 'index.js'))).toBe(
			true,
		)
	})

	it('package.json keeps main, adds exports["."], and declares both SDK peers', async () => {
		const pkg = JSON.parse(
			await readFile(
				path.join(SESSION_TRACKER_DIR, 'package.json'),
				'utf8',
			),
		)
		expect(pkg.main).toBe('index.js')
		expect(pkg.exports['.']).toBe('./index.v2.js')
		expect(pkg.peerDependencies['@opencode-ai/plugin']).toBe('>=1.15.0')
		expect(pkg.peerDependencies['@opencode/plugin']).toBe('>=2')
		expect(existsSync(path.join(SESSION_TRACKER_DIR, 'index.v2.js'))).toBe(
			true,
		)
	})

	it('V2 file contains Plugin.define and a stable id', async () => {
		const source = await readFile(
			path.join(SESSION_TRACKER_DIR, 'index.v2.js'),
			'utf8',
		)
		expect(source).toContain('Plugin.define')
		expect(source).toContain('id: "wayforge.session-tracker"')
	})

	it('V1 entrypoint does not import @opencode/plugin', async () => {
		const source = await readFile(
			path.join(SESSION_TRACKER_DIR, 'index.js'),
			'utf8',
		)
		expect(source).not.toContain('@opencode/plugin')
	})
})

describe('session-tracker V2 setup with mock context', () => {
	interface TrackerRegistry {
		context?: (event: unknown) => Promise<unknown>
		prompt?: (event: unknown) => Promise<unknown>
		'execute.after'?: (event: unknown) => Promise<unknown>
	}

	function makeTrackerContext(events: Array<unknown> = []) {
		const hooks: TrackerRegistry = {}
		const added: Array<Record<string, unknown>> = []
		const subscriptions: Array<{ signal?: AbortSignal }> = []
		const ctx = {
			session: {
				hook: async (
					name: string,
					fn: (event: unknown) => Promise<unknown>,
				) => {
					hooks[name as keyof TrackerRegistry] = fn
				},
			},
			tool: {
				transform: async (
					fn: (editor: { add: (t: unknown) => void }) => void,
				) => {
					fn({ add: (t) => added.push(t as Record<string, unknown>) })
				},
				hook: async (
					name: string,
					fn: (event: unknown) => Promise<unknown>,
				) => {
					hooks[name as keyof TrackerRegistry] = fn
				},
			},
			event: {
				subscribe: (options: { signal?: AbortSignal }) => {
					subscriptions.push(options)
					return (async function* () {
						for (const event of events) {
							yield event
						}
						// Then stays pending until abort.
					})()
				},
			},
		}
		return { ctx, hooks, added, subscriptions }
	}

	it('registers the token_summary tool with JSON schema and codemode off', async () => {
		const { ctx, added } = makeTrackerContext()
		const cleanup = await sessionTrackerV2.setup(ctx as never)
		expect(typeof cleanup).toBe('function')
		expect(added).toHaveLength(1)
		const tool = added[0]!
		expect(tool.name).toBe('token_summary')
		expect(tool.options).toEqual({ codemode: false })
		expect(tool.input).toEqual({
			type: 'object',
			properties: {},
			additionalProperties: false,
		})
	})

	it('context hook captures the pending agent per session', async () => {
		const { ctx, hooks, added } = makeTrackerContext([
			{
				type: 'session.step.ended',
				data: {
					sessionID: 's-agent',
					tokens: {
						input: 100,
						output: 50,
						reasoning: 0,
						cache: { read: 0, write: 0 },
					},
					cost: 0.01,
				},
			},
		])
		await sessionTrackerV2.setup(ctx as never)
		await hooks.context!({ sessionID: 's-agent', agent: 'build' })
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		await vi.waitFor(async () => {
			const result = await execute({}, { sessionID: 's-agent' })
			expect(result.content).toContain('build')
		})
	})

	it('execute.after hook counts tool invocations', async () => {
		const { ctx, hooks, added } = makeTrackerContext([
			{
				type: 'session.step.ended',
				data: {
					sessionID: 's-tools',
					tokens: {
						input: 100,
						output: 50,
						reasoning: 0,
						cache: { read: 0, write: 0 },
					},
					cost: 0.01,
				},
			},
		])
		await sessionTrackerV2.setup(ctx as never)
		await hooks['execute.after']!({ sessionID: 's-tools', tool: 'read' })
		await hooks['execute.after']!({ sessionID: 's-tools', tool: 'read' })
		await hooks['execute.after']!({ sessionID: 's-tools', tool: 'bash' })
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		await vi.waitFor(async () => {
			const result = await execute({}, { sessionID: 's-tools' })
			expect(result.content).toContain('read')
			expect(result.content).toContain('bash')
		})
	})

	it('prompt hook counts commands detected via leading /name', async () => {
		const { ctx, hooks, added } = makeTrackerContext([
			{
				type: 'session.step.ended',
				data: {
					sessionID: 's-cmds',
					tokens: {
						input: 100,
						output: 50,
						reasoning: 0,
						cache: { read: 0, write: 0 },
					},
					cost: 0.01,
				},
			},
		])
		await sessionTrackerV2.setup(ctx as never)
		await hooks.prompt!({
			sessionID: 's-cmds',
			prompt: { text: '/compact now' },
		})
		await hooks.prompt!({
			sessionID: 's-cmds',
			prompt: { text: 'plain text' },
		})
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		await vi.waitFor(async () => {
			const result = await execute({}, { sessionID: 's-cmds' })
			expect(result.content).toContain('compact')
		})
	})

	it('subscribes to session events and cleanup aborts the subscription', async () => {
		const { ctx, subscriptions } = makeTrackerContext()
		const cleanup = await sessionTrackerV2.setup(ctx as never)
		expect(subscriptions).toHaveLength(1)
		expect(subscriptions[0]!.signal?.aborted).toBe(false)
		cleanup!()
		expect(subscriptions[0]!.signal?.aborted).toBe(true)
	})
})

const WAYFORGE_UPDATE_DIR = path.resolve(
	import.meta.dirname,
	'../../../base/plugins/wayforge-update',
)

describe('wayforge-update plugin entries', () => {
	it('opencode descriptor entry is a directory under base/plugins/wayforge-update', () => {
		const entries = pluginEntriesFor('opencode')
		const entry = entries.find((e) => e.endsWith('/wayforge-update'))
		expect(entry).toBe('./.agents/plugins/wayforge-update')
		expect(existsSync(WAYFORGE_UPDATE_DIR)).toBe(true)
		expect(existsSync(path.join(WAYFORGE_UPDATE_DIR, 'index.js'))).toBe(
			true,
		)
	})

	it('package.json keeps main, adds exports["."], and declares the V2 peer', async () => {
		const pkg = JSON.parse(
			await readFile(
				path.join(WAYFORGE_UPDATE_DIR, 'package.json'),
				'utf8',
			),
		)
		expect(pkg.main).toBe('index.js')
		expect(pkg.exports['.']).toBe('./index.v2.js')
		expect(pkg.peerDependencies['@opencode/plugin']).toBe('>=2')
		expect(pkg.peerDependencies['@opencode-ai/plugin']).toBeUndefined()
		expect(existsSync(path.join(WAYFORGE_UPDATE_DIR, 'index.v2.js'))).toBe(
			true,
		)
	})

	it('V2 file contains Plugin.define and a stable id', async () => {
		const source = await readFile(
			path.join(WAYFORGE_UPDATE_DIR, 'index.v2.js'),
			'utf8',
		)
		expect(source).toContain('Plugin.define')
		expect(source).toContain('id: "wayforge.update"')
	})

	it('V1 entrypoints do not import @opencode/plugin', async () => {
		for (const file of ['index.js', 'kilo.js', 'core.js']) {
			const source = await readFile(
				path.join(WAYFORGE_UPDATE_DIR, file),
				'utf8',
			)
			expect(source).not.toContain('@opencode/plugin')
		}
	})
})

describe('wayforge-update V2 setup with mock context', () => {
	function makeUpdateContext(events: Array<unknown> = []) {
		const subscriptions: Array<{ signal?: AbortSignal }> = []
		const ctx = {
			event: {
				subscribe: (options: { signal?: AbortSignal }) => {
					subscriptions.push(options)
					return (async function* () {
						for (const event of events) {
							yield event
						}
					})()
				},
			},
		}
		return { ctx, subscriptions }
	}

	it('subscribes with a signal and cleanup aborts the subscription', async () => {
		const { ctx, subscriptions } = makeUpdateContext()
		const cleanup = await wayforgeUpdateV2.setup(ctx as never)
		expect(typeof cleanup).toBe('function')
		expect(subscriptions).toHaveLength(1)
		expect(subscriptions[0]!.signal?.aborted).toBe(false)
		cleanup!()
		expect(subscriptions[0]!.signal?.aborted).toBe(true)
	})

	it('ignores non-session.created events', async () => {
		const fetchMock = vi.fn() as unknown as typeof fetch
		vi.stubGlobal('fetch', fetchMock)
		const { ctx } = makeUpdateContext([
			{ type: 'message.updated', data: {} },
		])
		await wayforgeUpdateV2.setup(ctx as never)
		await new Promise((resolve) => setTimeout(resolve, 10))
		expect(fetchMock).not.toHaveBeenCalled()
		vi.unstubAllGlobals()
	})
})

describe('shipped plugin inventory', () => {
	const BASE_PLUGINS = path.resolve(
		import.meta.dirname,
		'../../../base/plugins',
	)
	const PLUGINS = [
		'ponytail',
		'session-tracker',
		'token-counter',
		'wayforge-update',
	]

	it('descriptor retains four entries per runtime', () => {
		expect(pluginEntriesFor('opencode')).toHaveLength(4)
		expect(pluginEntriesFor('kilocode')).toHaveLength(4)
	})

	it('every opencode entry is a plugin directory with a wired V2 entrypoint', async () => {
		for (const name of PLUGINS) {
			const dir = path.join(BASE_PLUGINS, name)
			const entry = pluginEntriesFor('opencode').find((e) =>
				e.endsWith(`/${name}`),
			)
			expect(entry, name).toBe(`./.agents/plugins/${name}`)
			expect(existsSync(dir), name).toBe(true)

			const pkg = JSON.parse(
				await readFile(path.join(dir, 'package.json'), 'utf8'),
			)
			expect(pkg.main, name).toBeTruthy()

			const v2File = pkg.exports?.['.']
			expect(v2File, name).toBeTruthy()
			const v2Path = path.join(dir, v2File)
			expect(existsSync(v2Path), name).toBe(true)

			const source = await readFile(v2Path, 'utf8')
			expect(source).toContain('Plugin.define')
			expect(source).toMatch(/id:\s*"wayforge\./)
		}
	})

	it('every kilocode entry is an existing file', () => {
		for (const entry of pluginEntriesFor('kilocode')) {
			const relative = entry.replace('./.agents/plugins/', '')
			expect(existsSync(path.join(BASE_PLUGINS, relative)), entry).toBe(
				true,
			)
		}
	})

	it('V1 entrypoints never import @opencode/plugin', async () => {
		const v1Files = [
			'ponytail/ponytail.mjs',
			'session-tracker/index.js',
			'token-counter/index.js',
			'wayforge-update/index.js',
			'wayforge-update/kilo.js',
			'wayforge-update/core.js',
		]
		for (const file of v1Files) {
			const source = await readFile(path.join(BASE_PLUGINS, file), 'utf8')
			expect(source).not.toContain('@opencode/plugin')
		}
	})
})
