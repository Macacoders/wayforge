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

import v2Plugin from '../../../base/plugins/ponytail/ponytail.v2.mjs'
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
