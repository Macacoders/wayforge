import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFile, mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import fs from 'node:fs'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { pluginEntriesFor } from '../../src/lib/layout.js'

vi.mock('@opencode/plugin', () => ({
	Plugin: { define: (definition: unknown) => definition },
}))

vi.mock(
	'../../../base/plugins/ponytail/ponytail-instructions.js',
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import('../../../base/plugins/ponytail/ponytail-instructions.js')
			>()
		return {
			HEADING: actual.HEADING,
			buildInstructions: vi.fn(
				(mode: string) => `## ${actual.HEADING} (${mode})`,
			),
		}
	},
)

vi.mock('gpt-tokenizer', () => ({
	encode: (text: string) => text.split(/\s+/).filter(Boolean),
}))

import v2Plugin from '../../../base/plugins/ponytail/ponytail.v2.mjs'
import tokenCounterV2 from '../../../base/plugins/token-counter/index.v2.js'
import sessionTrackerV2 from '../../../base/plugins/session-tracker/index.v2.js'
import wayforgeUpdateV2 from '../../../base/plugins/wayforge-update/index.v2.js'
import wayforgeCommandsV2, {
	parseTemplate,
} from '../../../base/plugins/wayforge-commands/index.v2.js'
import { getMode } from '../../../base/plugins/ponytail/ponytail-config.js'

/**
 * Point the real ponytail-config state file at a temp home so tests exercise
 * the production module instead of a drifting mock.
 */
async function setupPonytailHome() {
	const ponytailHome = await mkdtemp(
		path.join(os.tmpdir(), 'wayforge-ponytail-'),
	)
	vi.spyOn(os, 'homedir').mockReturnValue(ponytailHome)
	vi.stubEnv('PONYTAIL_DEFAULT_MODE', '')
	return ponytailHome
}

async function teardownPonytailHome(ponytailHome: string) {
	vi.mocked(os.homedir).mockRestore()
	vi.unstubAllEnvs()
	await rm(ponytailHome, { recursive: true, force: true })
}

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

function makeEventSource(events: Array<unknown> = []) {
	const subscriptions: Array<{ signal?: AbortSignal }> = []
	const event = {
		subscribe: (options: { signal?: AbortSignal }) => {
			subscriptions.push(options)
			return (async function* () {
				for (const event of events) {
					yield event
				}
				// Then stays pending until abort.
			})()
		},
	}
	return { event, subscriptions }
}

function makeTransform(added: Array<Record<string, unknown>>) {
	return async (fn: (editor: { add: (t: unknown) => void }) => void) => {
		fn({ add: (t) => added.push(t as Record<string, unknown>) })
	}
}

describe('ponytail V2 setup with mock context', () => {
	let ponytailHome = ''

	beforeEach(async () => {
		ponytailHome = await setupPonytailHome()
	})

	afterEach(async () => {
		await teardownPonytailHome(ponytailHome)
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
		vi.stubEnv('PONYTAIL_DEFAULT_MODE', 'off')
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
		expect(getMode()).toBe('ultra')
	})

	it('prompt hook ignores non-ponytail prompts and invalid modes', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		await hooks.prompt!({ prompt: { text: 'just a normal prompt' } })
		expect(getMode()).toBe('full')
		await hooks.prompt!({ prompt: { text: '/ponytail bogus' } })
		expect(getMode()).toBe('full')
	})

	it('ignores non-string metadata arguments and bare /ponytailx prompts', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		await hooks.prompt!({
			metadata: { wayforge: { command: 'ponytail', arguments: 123 } },
		})
		expect(getMode()).toBe('full')
		await hooks.prompt!({ prompt: { text: '/ponytailx ultra' } })
		expect(getMode()).toBe('full')
		await hooks.prompt!({ prompt: { text: '/ponytail' } })
		expect(getMode()).toBe('full')
	})

	it('context hook tolerates a system part without text', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		const event = { system: [{ type: 'text' }] }

		await hooks.context!(event)
		expect(event.system).toHaveLength(2)
		expect((event.system[1] as { text: string }).text).toContain(
			'Ponytail Reuse-First Discipline',
		)
	})
})

const TOKEN_COUNTER_DIR = path.resolve(
	import.meta.dirname,
	'../../../base/plugins/token-counter',
)

describe('token-counter V2 setup with mock context', () => {
	function makeToolContext(directory: string) {
		const added: Array<Record<string, unknown>> = []
		const ctx = {
			location: { directory },
			tool: {
				transform: makeTransform(added),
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

	it('execute reports only the encoding header when no supported files match', async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'wayforge-tok-'))
		try {
			await writeFile(path.join(root, 'image.png'), 'binary', 'utf8')
			const { ctx, added } = makeToolContext(root)
			await tokenCounterV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				input: unknown,
			) => Promise<{ content: string }>
			const result = await execute({ paths: ['image.png'] })
			expect(result.content).toBe('Encoding: cl100k_base')
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})

interface TrackerRegistry {
	context?: (event: unknown) => Promise<unknown>
	prompt?: (event: unknown) => Promise<unknown>
	'execute.after'?: (event: unknown) => Promise<unknown>
}

const STEP_ENDED = (sessionID: string) => ({
	type: 'session.step.ended',
	data: {
		sessionID,
		tokens: {
			input: 10,
			output: 5,
			reasoning: 0,
			cache: { read: 0, write: 0 },
		},
		cost: 0.01,
	},
})

function makeTrackerContext(events: Array<unknown> = []) {
	const hooks: TrackerRegistry = {}
	const added: Array<Record<string, unknown>> = []
	const { event, subscriptions } = makeEventSource(events)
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
			transform: makeTransform(added),
			hook: async (
				name: string,
				fn: (event: unknown) => Promise<unknown>,
			) => {
				hooks[name as keyof TrackerRegistry] = fn
			},
		},
		event,
	}
	return { ctx, hooks, added, subscriptions }
}

describe('session-tracker V2 setup with mock context', () => {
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
			STEP_ENDED('s-agent'),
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
			STEP_ENDED('s-tools'),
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
		const { ctx, hooks, added } = makeTrackerContext([STEP_ENDED('s-cmds')])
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

	it('token_summary on a fresh session reports no usage', async () => {
		const { ctx, added } = makeTrackerContext()
		await sessionTrackerV2.setup(ctx as never)
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		const result = await execute({}, { sessionID: 's-fresh' })
		expect(result.content).toContain(
			'No token usage recorded for this session.',
		)
	})

	it('accumulates step.ended tokens with reasoning, cache, and cost', async () => {
		const { ctx, added } = makeTrackerContext([
			{
				type: 'session.step.ended',
				data: {
					sessionID: 's-accum',
					tokens: {
						input: 10,
						output: 5,
						reasoning: 2,
						cache: { read: 3, write: 1 },
					},
					cost: 0.5,
				},
			},
		])
		await sessionTrackerV2.setup(ctx as never)
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		await vi.waitFor(async () => {
			const result = await execute({}, { sessionID: 's-accum' })
			expect(result.content).toContain('unknown')
			expect(result.content).toContain('21')
			expect(result.content).toContain('4 (3 read / 1 write)')
			expect(result.content).toMatch(/Estimated cost:\*\* \$0[.,]500000/)
		})
	})

	it('ignores events without sessionID and unknown event types', async () => {
		const { ctx, added } = makeTrackerContext([
			{ type: 'session.step.ended', data: { tokens: { input: 10 } } },
			{ type: 'message.updated', data: { sessionID: 's-nope' } },
		])
		await sessionTrackerV2.setup(ctx as never)
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		await vi.waitFor(async () => {
			const result = await execute({}, { sessionID: 's-nope' })
			expect(result.content).toContain(
				'No token usage recorded for this session.',
			)
		})
	})
})

describe('wayforge-update V2 setup with mock context', () => {
	function makeUpdateContext(events: Array<unknown> = []) {
		const { event, subscriptions } = makeEventSource(events)
		const ctx = { event }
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
		{
			name: 'ponytail',
			main: 'ponytail.mjs',
			v2File: './ponytail.v2.mjs',
			id: 'wayforge.ponytail',
			peers: {
				'@opencode-ai/plugin': '>=1.15.0',
				'@opencode/plugin': '>=2',
			},
			deps: {},
		},
		{
			name: 'wayforge-commands',
			main: null,
			v2File: './index.v2.js',
			id: 'wayforge.commands',
			peers: { '@opencode/plugin': '>=2' },
			deps: {},
		},
		{
			name: 'session-tracker',
			main: 'index.js',
			v2File: './index.v2.js',
			id: 'wayforge.session-tracker',
			peers: {
				'@opencode-ai/plugin': '>=1.15.0',
				'@opencode/plugin': '>=2',
			},
			deps: {},
		},
		{
			name: 'token-counter',
			main: 'index.js',
			v2File: './index.v2.js',
			id: 'wayforge.token-counter',
			peers: {
				'@opencode-ai/plugin': '>=1.15.0',
				'@opencode/plugin': '>=2',
			},
			deps: { 'gpt-tokenizer': '^3.4.0' },
		},
		{
			name: 'wayforge-update',
			main: 'index.js',
			v2File: './index.v2.js',
			id: 'wayforge.update',
			peers: { '@opencode/plugin': '>=2' },
			deps: {},
		},
	]

	it('descriptor retains five opencode and four kilocode entries', () => {
		expect(pluginEntriesFor('opencode')).toHaveLength(5)
		expect(pluginEntriesFor('kilocode')).toHaveLength(4)
	})

	it('every opencode entry is a plugin directory with a wired V2 entrypoint', async () => {
		for (const { name, main, v2File, id, peers, deps } of PLUGINS) {
			const dir = path.join(BASE_PLUGINS, name)
			const entry = pluginEntriesFor('opencode').find((e) =>
				e.endsWith(`/${name}`),
			)
			expect(entry, name).toBe(`./.agents/plugins/${name}`)
			expect(existsSync(dir), name).toBe(true)

			const pkg = JSON.parse(
				await readFile(path.join(dir, 'package.json'), 'utf8'),
			)
			expect(pkg.main, name).toBe(main ?? undefined)
			if (main) {
				expect(existsSync(path.join(dir, main)), name).toBe(true)
			}
			expect(pkg.exports?.['.'], name).toBe(v2File)
			expect(pkg.peerDependencies, name).toEqual(peers)
			expect(pkg.dependencies ?? {}, name).toEqual(deps)

			const v2Path = path.join(dir, v2File)
			expect(existsSync(v2Path), name).toBe(true)
			const source = await readFile(v2Path, 'utf8')
			expect(source, name).toContain('Plugin.define')
			expect(source, name).toContain(`id: "${id}"`)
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

describe('wayforge-commands V2 setup with mock context', () => {
	const TEMPLATE = [
		'---',
		'description: Test command description.',
		'agent: planner',
		'---',
		'',
		'Run the test command with:',
		'',
		'$ARGUMENTS',
	].join('\n')

	async function makeCommandsDir(
		files: Record<string, string>,
	): Promise<string> {
		const root = await mkdtemp(path.join(os.tmpdir(), 'wayforge-cmds-'))
		const dir = path.join(root, '.agents', 'commands')
		await mkdir(dir, { recursive: true })
		for (const [name, content] of Object.entries(files)) {
			await writeFile(path.join(dir, name), content, 'utf8')
		}
		return root
	}

	async function cleanupDir(root: string) {
		await rm(root, { recursive: true, force: true })
	}

	function makeCommandsContext(directory: string, withTransform = true) {
		const added: Array<Record<string, unknown>> = []
		const switched: Array<Record<string, unknown>> = []
		const prompted: Array<Record<string, unknown>> = []
		const ctx = {
			location: { directory },
			...(withTransform
				? {
						command: {
							transform: makeTransform(added),
						},
					}
				: {}),
			session: {
				switchAgent: async (options: unknown) => {
					switched.push(options as Record<string, unknown>)
				},
				prompt: async (options: unknown) => {
					prompted.push(options as Record<string, unknown>)
				},
			},
		}
		return { ctx, added, switched, prompted }
	}

	it('registers one command per .md template with name and description', async () => {
		const root = await makeCommandsDir({
			'alpha.md': TEMPLATE,
			'beta.md': TEMPLATE.replace('alpha', 'beta'),
			'notes.txt': 'ignored',
		})
		try {
			const { ctx, added } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			expect(added).toHaveLength(2)
			const names = added.map((c) => c.name).sort()
			expect(names).toEqual(['alpha', 'beta'])
			expect(added[0]!.description).toBe('Test command description.')
			expect(typeof added[0]!.execute).toBe('function')
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute replaces $ARGUMENTS with prompt.text and attaches wayforge metadata', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({
				sessionID: 's1',
				prompt: {
					text: 'extra args',
					files: ['a.ts'],
					agents: ['code'],
				},
				delivery: 'chat',
			})
			expect(prompted).toHaveLength(1)
			const submitted = prompted[0]!
			expect(submitted.text).toContain('Run the test command with:')
			expect(submitted.text).toContain('extra args')
			expect(submitted.text).not.toContain('$ARGUMENTS')
			expect(submitted.sessionID).toBe('s1')
			expect(submitted.delivery).toBe('chat')
			// Attachments preserved via spread of the incoming prompt.
			expect(submitted.files).toEqual(['a.ts'])
			expect(submitted.agents).toEqual(['code'])
			expect(submitted.metadata).toEqual({
				wayforge: { command: 'alpha', arguments: 'extra args' },
			})
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute appends non-empty arguments after a blank line when the template has no placeholder', async () => {
		const root = await makeCommandsDir({
			'plain.md': TEMPLATE.replace('\n\n$ARGUMENTS', ''),
		})
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({
				sessionID: 's2',
				prompt: { text: 'appended args' },
			})
			const submitted = prompted[0]!
			expect(submitted.text).toBe(
				'Run the test command with:\n\nappended args',
			)
			expect(submitted.metadata).toEqual({
				wayforge: { command: 'plain', arguments: 'appended args' },
			})
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute switches the session agent when frontmatter declares agent:', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added, switched, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({ sessionID: 's3', prompt: { text: '' } })
			expect(switched).toEqual([{ sessionID: 's3', agent: 'planner' }])
			expect(prompted).toHaveLength(1)
		} finally {
			await cleanupDir(root)
		}
	})

	it('fails safe when the commands directory is missing', async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'wayforge-empty-'))
		try {
			const { ctx, added } = makeCommandsContext(root)
			await expect(
				wayforgeCommandsV2.setup(ctx as never),
			).resolves.toEqual({})
			expect(added).toHaveLength(0)
		} finally {
			await cleanupDir(root)
		}
	})

	it('fails safe when ctx.command.transform is missing', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added } = makeCommandsContext(root, false)
			await expect(
				wayforgeCommandsV2.setup(ctx as never),
			).resolves.toEqual({})
			expect(added).toHaveLength(0)
		} finally {
			await cleanupDir(root)
		}
	})

	it('skips malformed templates without crashing setup', async () => {
		const root = await makeCommandsDir({
			'good.md': TEMPLATE,
			'bad.md': 'no frontmatter here',
			'empty.md': '---\ndescription: only frontmatter\n---\n',
		})
		try {
			const { ctx, added } = makeCommandsContext(root)
			await expect(
				wayforgeCommandsV2.setup(ctx as never),
			).resolves.toEqual({})
			expect(added).toHaveLength(1)
			expect(added[0]!.name).toBe('good')
		} finally {
			await cleanupDir(root)
		}
	})

	it('handles CRLF templates without leaking carriage returns', async () => {
		const root = await makeCommandsDir({
			'crlf.md': TEMPLATE.replace(/\n/g, '\r\n'),
		})
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			expect(added).toHaveLength(1)
			expect(added[0]!.description).not.toContain('\r')
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({
				sessionID: 's-crlf',
				prompt: { text: 'args here' },
			})
			const submitted = prompted[0]!
			expect(submitted.text).not.toContain('\r')
			expect(submitted.text).toContain('Run the test command with:')
			expect(submitted.text).toContain('args here')
		} finally {
			await cleanupDir(root)
		}
	})

	it('skips templates with missing or empty description and unclosed frontmatter', async () => {
		const root = await makeCommandsDir({
			'good.md': TEMPLATE,
			'nodesc.md': '---\nagent: planner\n---\n\nBody text.\n',
			'emptydesc.md': '---\ndescription:\n---\n\nBody text.\n',
			'unclosed.md': '---\ndescription: never closed\n\nBody text.\n',
		})
		try {
			const { ctx, added } = makeCommandsContext(root)
			await expect(
				wayforgeCommandsV2.setup(ctx as never),
			).resolves.toEqual({})
			expect(added).toHaveLength(1)
			expect(added[0]!.name).toBe('good')
		} finally {
			await cleanupDir(root)
		}
	})

	it('replaces every $ARGUMENTS placeholder', async () => {
		const multi = [
			'---',
			'description: Multi placeholder.',
			'---',
			'',
			'First $ARGUMENTS then $ARGUMENTS',
		].join('\n')
		const root = await makeCommandsDir({ 'multi.md': multi })
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({ sessionID: 's-multi', prompt: { text: 'abc' } })
			expect(prompted[0]!.text).toBe('First abc then abc')
		} finally {
			await cleanupDir(root)
		}
	})

	it('submits the body unchanged when args are whitespace-only and there is no placeholder', async () => {
		const plain = [
			'---',
			'description: Plain body.',
			'---',
			'',
			'Plain body',
		].join('\n')
		const root = await makeCommandsDir({ 'plain.md': plain })
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({ sessionID: 's-plain', prompt: { text: '   ' } })
			expect(prompted[0]!.text).toBe('Plain body')
		} finally {
			await cleanupDir(root)
		}
	})

	it('does not switch the agent when frontmatter has no agent:', async () => {
		const noAgent = [
			'---',
			'description: No agent declared.',
			'---',
			'',
			'Body $ARGUMENTS',
		].join('\n')
		const root = await makeCommandsDir({ 'noagent.md': noAgent })
		try {
			const { ctx, added, switched, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({ sessionID: 's-noagent', prompt: { text: 'x' } })
			expect(switched).toHaveLength(0)
			expect(prompted).toHaveLength(1)
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute is non-fatal when session.prompt throws', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added } = makeCommandsContext(root)
			ctx.session.prompt = async () => {
				throw new Error('prompt boom')
			}
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await expect(
				execute({ sessionID: 's-throw', prompt: { text: 'x' } }),
			).resolves.toBeUndefined()
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute is non-fatal when session.switchAgent throws and skips the prompt', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added, prompted } = makeCommandsContext(root)
			ctx.session.switchAgent = async () => {
				throw new Error('switch boom')
			}
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await expect(
				execute({ sessionID: 's-switch-throw', prompt: { text: 'x' } }),
			).resolves.toBeUndefined()
			expect(prompted).toHaveLength(0)
		} finally {
			await cleanupDir(root)
		}
	})

	it('setup is non-fatal when ctx.command.transform throws', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const ctx = {
				location: { directory: root },
				command: {
					transform: async () => {
						throw new Error('transform boom')
					},
				},
				session: {
					switchAgent: async () => {},
					prompt: async () => {},
				},
			}
			await expect(
				wayforgeCommandsV2.setup(ctx as never),
			).resolves.toEqual({})
		} finally {
			await cleanupDir(root)
		}
	})

	it('execute does nothing without a sessionID', async () => {
		const root = await makeCommandsDir({ 'alpha.md': TEMPLATE })
		try {
			const { ctx, added, switched, prompted } = makeCommandsContext(root)
			await wayforgeCommandsV2.setup(ctx as never)
			const execute = added[0]!.execute as (
				context: unknown,
			) => Promise<void>
			await execute({ prompt: { text: 'x' } })
			expect(switched).toHaveLength(0)
			expect(prompted).toHaveLength(0)
		} finally {
			await cleanupDir(root)
		}
	})
})

describe('base/commands template invariants', () => {
	const BASE_COMMANDS = path.resolve(
		import.meta.dirname,
		'../../../base/commands',
	)

	it('every shipped template parses with description, agent, $ARGUMENTS, and no marker', () => {
		const files = readdirSync(BASE_COMMANDS).filter((f) =>
			f.endsWith('.md'),
		)
		expect(files.length).toBeGreaterThan(0)
		for (const file of files) {
			const full = path.join(BASE_COMMANDS, file)
			const source = readFileSync(full, 'utf8')
			const parsed = parseTemplate(full)
			expect(parsed, file).toBeTruthy()
			expect(parsed!.description, file).toBeTruthy()
			expect(parsed!.agent, file).toBeTruthy()
			expect(parsed!.body, file).toContain('$ARGUMENTS')
			expect(source, file).not.toContain('<!-- wayforge-command')
		}
	})
})

describe('ponytail V2 prompt hook with wayforge metadata', () => {
	let ponytailHome = ''

	beforeEach(async () => {
		ponytailHome = await setupPonytailHome()
	})

	afterEach(async () => {
		await teardownPonytailHome(ponytailHome)
	})

	it('sets the mode from metadata for valid modes', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		for (const mode of ['lite', 'full', 'ultra', 'off']) {
			await hooks.prompt!({
				metadata: {
					wayforge: {
						command: 'ponytail',
						arguments: `${mode} please`,
					},
				},
			})
			expect(getMode()).toBe(mode)
		}
	})

	it('ignores invalid or absent mode in metadata arguments', async () => {
		const { ctx, hooks } = makeContext()
		await v2Plugin.setup(ctx as never)
		await hooks.prompt!({
			metadata: {
				wayforge: { command: 'ponytail', arguments: 'bogus mode' },
			},
		})
		await hooks.prompt!({
			metadata: { wayforge: { command: 'ponytail', arguments: '' } },
		})
		await hooks.prompt!({
			metadata: { wayforge: { command: 'other', arguments: 'ultra' } },
		})
		expect(getMode()).toBe('full')
	})

	it('keeps the raw leading-slash fallback when metadata is absent', async () => {
		const writeSpy = vi.spyOn(fs, 'writeFileSync')
		try {
			const { ctx, hooks } = makeContext()
			await v2Plugin.setup(ctx as never)
			await hooks.prompt!({ prompt: { text: '/ponytail ultra please' } })
			expect(getMode()).toBe('ultra')
			await hooks.prompt!({ prompt: { text: 'just a normal prompt' } })
			expect(getMode()).toBe('ultra')
			expect(writeSpy).toHaveBeenCalledTimes(1)
		} finally {
			writeSpy.mockRestore()
		}
	})
})

describe('session-tracker V2 prompt hook with wayforge metadata', () => {
	function commandCount(
		added: Array<Record<string, unknown>>,
		sessionID: string,
		name: string,
	): Promise<number> {
		const execute = added[0]!.execute as (
			input: unknown,
			context: { sessionID: string },
		) => Promise<{ content: string }>
		return vi.waitFor(async () => {
			const result = await execute({}, { sessionID })
			const match = new RegExp(`${name}\\s*\\|\\s*(\\d+)`).exec(
				result.content,
			)
			return match ? parseInt(match[1]!, 10) : 0
		})
	}

	it('counts commands from wayforge metadata', async () => {
		const { ctx, hooks, added } = makeTrackerContext([STEP_ENDED('s-meta')])
		await sessionTrackerV2.setup(ctx as never)
		await hooks.prompt!({
			sessionID: 's-meta',
			prompt: { text: 'anything' },
			metadata: { wayforge: { command: 'ponytail', arguments: 'ultra' } },
		})
		await hooks.prompt!({
			sessionID: 's-meta',
			prompt: { text: 'anything' },
			metadata: { wayforge: { command: 'ponytail', arguments: 'lite' } },
		})
		expect(await commandCount(added, 's-meta', 'ponytail')).toBe(2)
	})

	it('counts once when a prompt carries both metadata and a leading /name', async () => {
		const { ctx, hooks, added } = makeTrackerContext([STEP_ENDED('s-both')])
		await sessionTrackerV2.setup(ctx as never)
		await hooks.prompt!({
			sessionID: 's-both',
			prompt: { text: '/ponytail ultra' },
			metadata: { wayforge: { command: 'ponytail', arguments: 'ultra' } },
		})
		expect(await commandCount(added, 's-both', 'ponytail')).toBe(1)
	})

	it('keeps the leading /name fallback when metadata is absent', async () => {
		const { ctx, hooks, added } = makeTrackerContext([
			STEP_ENDED('s-fallback'),
		])
		await sessionTrackerV2.setup(ctx as never)
		await hooks.prompt!({
			sessionID: 's-fallback',
			prompt: { text: '/compact now' },
		})
		expect(await commandCount(added, 's-fallback', 'compact')).toBe(1)
	})
})
