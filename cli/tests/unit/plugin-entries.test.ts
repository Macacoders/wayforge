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
