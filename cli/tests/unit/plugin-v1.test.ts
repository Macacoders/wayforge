import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

vi.mock('@opencode-ai/plugin/tool', () => {
	const chain = () => {
		const self = {
			describe: () => self,
			optional: () => self,
			default: () => self,
		}
		return self
	}
	const tool = (config: unknown) => config as never
	;(tool as Record<string, unknown>).schema = {
		string: () => chain(),
		array: () => chain(),
		object: () => chain(),
	}
	return { tool }
})

vi.mock('gpt-tokenizer', () => ({
	encode: (text: string) => text.split(/\s+/).filter(Boolean),
}))

import { server as ponytailServer } from '../../../base/plugins/ponytail/ponytail.mjs'
import { server as sessionTrackerServer } from '../../../base/plugins/session-tracker/index.js'
import { server as tokenCounterServer } from '../../../base/plugins/token-counter/index.js'
import { getMode } from '../../../base/plugins/ponytail/ponytail-config.js'
import { createTempDirTracker } from '../helpers/plugin.js'

const tempDirs = createTempDirTracker()
const makeTempDir = tempDirs.make

beforeEach(() => {
	vi.stubEnv('PONYTAIL_DEFAULT_MODE', '')
})

afterEach(async () => {
	vi.unstubAllEnvs()
	await tempDirs.cleanup()
})

describe('V1 ponytail plugin', () => {
	it('config returns the skills directory', async () => {
		const plugin = await ponytailServer({} as never)
		await expect(plugin.config()).resolves.toEqual({
			skillsDir: './.agents/skills',
		})
	})

	it('system transform appends instructions once and skips when heading present', async () => {
		const plugin = await ponytailServer({} as never)
		const transform = plugin['experimental.chat.system.transform']!
		const system = ['base prompt']

		await transform(
			{ sessionID: 'v1-transform' } as never,
			{ system } as never,
		)
		expect(system).toHaveLength(2)
		expect(system[1]).toContain('Ponytail Reuse-First Discipline')

		await transform(
			{ sessionID: 'v1-transform' } as never,
			{ system } as never,
		)
		expect(system).toHaveLength(2)
	})

	it('system transform returns the system unchanged in off mode', async () => {
		vi.stubEnv('PONYTAIL_DEFAULT_MODE', 'off')
		const plugin = await ponytailServer({} as never)
		const transform = plugin['experimental.chat.system.transform']!
		const system = ['base prompt']
		await transform({ sessionID: 'v1-off' } as never, { system } as never)
		expect(system).toEqual(['base prompt'])
	})

	it('system transform keeps mode overrides per session', async () => {
		const plugin = await ponytailServer({} as never)
		await plugin['command.execute.before']!(
			{
				command: 'ponytail',
				arguments: 'lite',
				sessionID: 'v1-lite',
			} as never,
			{} as never,
		)
		const transform = plugin['experimental.chat.system.transform']!

		const liteSystem = ['base prompt']
		await transform(
			{ sessionID: 'v1-lite' } as never,
			{ system: liteSystem } as never,
		)
		expect(liteSystem[1]).toContain('Prefer reuse over new code.')

		const fullSystem = ['base prompt']
		await transform(
			{ sessionID: 'v1-full' } as never,
			{ system: fullSystem } as never,
		)
		expect(fullSystem[1]).toContain('Ponytail Reuse-First Discipline')
	})

	it('command hook stores a valid /ponytail mode for that session only', async () => {
		const plugin = await ponytailServer({} as never)
		await plugin['command.execute.before']!(
			{
				command: 'ponytail',
				arguments: 'lite',
				sessionID: 'v1-cmd',
			} as never,
			{} as never,
		)
		expect(getMode('v1-cmd')).toBe('lite')
		expect(getMode('v1-other')).toBe('full')
	})

	it('command hook ignores invalid modes and unrelated commands', async () => {
		const plugin = await ponytailServer({} as never)
		const sessionID = 'v1-invalid'
		await plugin['command.execute.before']!(
			{ command: 'ponytail', arguments: 'bogus', sessionID } as never,
			{} as never,
		)
		expect(getMode(sessionID)).toBe('full')
		await plugin['command.execute.before']!(
			{ command: 'other', arguments: 'thing', sessionID } as never,
			{} as never,
		)
		expect(getMode(sessionID)).toBe('full')
	})

	it('command hook keeps the default mode when arguments are missing', async () => {
		const plugin = await ponytailServer({} as never)
		const sessionID = 'v1-no-args'
		await plugin['command.execute.before']!(
			{ command: 'ponytail', sessionID } as never,
			{} as never,
		)
		expect(getMode(sessionID)).toBe('full')
	})

	it('event clears the stored mode on session.deleted', async () => {
		const plugin = await ponytailServer({} as never)
		const sessionID = 'v1-deleted-mode'
		await plugin['command.execute.before']!(
			{ command: 'ponytail', arguments: 'lite', sessionID } as never,
			{} as never,
		)
		expect(getMode(sessionID)).toBe('lite')
		await plugin.event!({
			event: {
				type: 'session.deleted',
				properties: { info: { id: sessionID } },
			},
		} as never)
		expect(getMode(sessionID)).toBe('full')
	})
})

describe('V1 token-counter plugin', () => {
	it('exposes only the paths arg with cl100k_base in the description', async () => {
		const plugin = await tokenCounterServer({} as never)
		const countTokens = plugin.tool.count_tokens
		expect(Object.keys(countTokens.args)).toEqual(['paths'])
		expect(countTokens.description).toContain('cl100k_base')
	})

	it('execute counts supported files and skips unsupported and node_modules', async () => {
		const dir = await makeTempDir('wayforge-v1-tokens-')
		await writeFile(path.join(dir, 'a.md'), 'one two', 'utf8')
		await writeFile(path.join(dir, 'img.png'), 'binary', 'utf8')
		await mkdir(path.join(dir, 'node_modules'), { recursive: true })
		await writeFile(
			path.join(dir, 'node_modules', 'skip.md'),
			'skipped',
			'utf8',
		)

		const plugin = await tokenCounterServer({} as never)
		const result = await plugin.tool.count_tokens.execute(
			{ paths: ['.'] },
			{ directory: dir },
		)
		expect(result).toContain('a.md')
		expect(result).toContain('Total (1 files):')
		expect(result).toContain('Encoding: cl100k_base')
	})
})

describe('V1 session-tracker plugin', () => {
	function makeHooks(
		plugin: Awaited<ReturnType<typeof sessionTrackerServer>>,
	) {
		return {
			event: plugin.event as (input: {
				event?: unknown
			}) => Promise<void>,
			'chat.params': plugin['chat.params'] as (input: {
				agent?: string
				sessionID?: string
			}) => Promise<void>,
			'tool.execute.after': plugin['tool.execute.after'] as (input: {
				sessionID?: string
				tool?: string
			}) => Promise<void>,
			'command.execute.before': plugin[
				'command.execute.before'
			] as (input: {
				sessionID?: string
				command?: string
			}) => Promise<void>,
		}
	}

	function summaryFor(
		plugin: Awaited<ReturnType<typeof sessionTrackerServer>>,
		sessionID: string,
	): Promise<string> {
		return plugin.tool.token_summary.execute(
			{},
			{ sessionID },
		) as Promise<string>
	}

	it('returns a bare string placeholder for a fresh session', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const summary = await summaryFor(plugin, 'v1-fresh')
		// V1 returns a plain string, not { content }.
		expect(typeof summary).toBe('string')
		expect(summary).toContain('No token usage recorded for this session.')
	})

	it('accumulates tokens, tools, and commands across hooks', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const hooks = makeHooks(plugin)
		const sessionID = 'v1-full'

		await hooks['chat.params']!({ agent: 'planner', sessionID })
		await hooks.event!({
			event: {
				type: 'message.part.updated',
				properties: {
					sessionID,
					part: {
						type: 'step-finish',
						tokens: {
							input: 10,
							output: 5,
							reasoning: 2,
							cache: { read: 3, write: 1 },
						},
						cost: 0.5,
					},
				},
			},
		})
		await hooks['tool.execute.after']!({ sessionID, tool: 'read' })
		await hooks['tool.execute.after']!({ sessionID, tool: 'read' })
		await hooks['command.execute.before']!({
			sessionID,
			command: '/compact',
		})

		const summary = await summaryFor(plugin, sessionID)
		expect(summary).toContain('planner')
		expect(summary).toContain('21')
		expect(summary).toContain('read')
		expect(summary).toContain('/compact')
	})

	it('falls back to info.agent for message.updated without chat.params', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const hooks = makeHooks(plugin)
		const sessionID = 'v1-info-agent'

		await hooks.event!({
			event: {
				type: 'message.updated',
				properties: {
					sessionID,
					info: {
						role: 'assistant',
						agent: 'code',
						tokens: { input: 7, output: 3 },
					},
				},
			},
		})
		// Non-assistant and token-less messages are ignored.
		await hooks.event!({
			event: {
				type: 'message.updated',
				properties: {
					sessionID,
					info: { role: 'user', tokens: { input: 100 } },
				},
			},
		})
		await hooks.event!({
			event: {
				type: 'message.updated',
				properties: { sessionID, info: { role: 'assistant' } },
			},
		})

		const summary = await summaryFor(plugin, sessionID)
		expect(summary).toContain('code')
		expect(summary).toContain('**Total tokens:** 10')
		// Non-assistant / token-less messages contributed nothing.
		expect(summary).not.toContain('user')
	})

	it('attributes step-finish tokens to unknown without chat.params', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const hooks = makeHooks(plugin)
		const sessionID = 'v1-unknown'

		await hooks.event!({
			event: {
				type: 'message.part.updated',
				properties: {
					sessionID,
					part: {
						type: 'step-finish',
						tokens: { input: 4 },
					},
				},
			},
		})

		const summary = await summaryFor(plugin, sessionID)
		expect(summary).toContain('unknown')
		expect(summary).toContain('4')
	})

	it('clears session state on session.deleted', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const hooks = makeHooks(plugin)
		const sessionID = 'v1-deleted-tracker'
		await hooks['chat.params']!({ agent: 'planner', sessionID })
		await hooks.event!({
			event: {
				type: 'message.part.updated',
				properties: {
					sessionID,
					part: {
						type: 'step-finish',
						tokens: { input: 5 },
					},
				},
			},
		})
		expect(await summaryFor(plugin, sessionID)).toContain('planner')

		await hooks.event!({
			event: {
				type: 'session.deleted',
				properties: { info: { id: sessionID } },
			},
		})
		expect(await summaryFor(plugin, sessionID)).toContain(
			'No token usage recorded for this session.',
		)
	})

	it('event handler safely ignores malformed events', async () => {
		const plugin = await sessionTrackerServer({} as never)
		const hooks = makeHooks(plugin)
		await expect(hooks.event!({})).resolves.toBeUndefined()
		await expect(hooks.event!({ event: {} })).resolves.toBeUndefined()
	})
})
