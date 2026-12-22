import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'fs-extra'
import os from 'os'
import path from 'path'
import { doInstall } from '../../src/commands/install.js'
import { generateOpenCodeJsonc } from '../../src/lib/config-gen.js'
import { readManagedManifest } from '../../src/lib/manifest.js'
import { MANAGED_OPENCODE_HEADER } from '../../src/lib/context.js'
import {
	captureLogs,
	configFileFor,
	symlinks,
	expectPointer,
	installOptions,
	mockExit,
	readAgentContents,
	seedLegacyConfig,
	seedLegacyInstall,
	sourceDir,
	stubOpenCodeV2,
} from '../helpers/install.js'
import {
	expectValidOpenCodeV2Config,
	parseGeneratedConfig,
} from '../helpers/schema.js'

/** Snapshot every file under root as relPath -> sha256 (symlinks by target). */
function snapshotFiles(root: string): Record<string, string> {
	const snapshot: Record<string, string> = {}
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir)) {
			const absolute = path.join(dir, entry)
			const relPath = path
				.relative(root, absolute)
				.split(path.sep)
				.join('/')
			const stats = fs.lstatSync(absolute)
			if (stats.isSymbolicLink()) {
				snapshot[relPath] = `link:${fs.readlinkSync(absolute)}`
				continue
			}
			if (stats.isDirectory()) {
				walk(absolute)
				continue
			}
			snapshot[relPath] = createHash('sha256')
				.update(fs.readFileSync(absolute))
				.digest('hex')
		}
	}
	walk(root)
	return snapshot
}

function seedRetiredCommandsPointer(repo: string): void {
	fs.mkdirpSync(path.join(repo, '.opencode'))
	fs.symlinkSync(
		path.join('..', '.agents', 'commands'),
		path.join(repo, '.opencode', 'commands'),
		'dir',
	)
	fs.appendFileSync(
		path.join(repo, '.wayforge-managed'),
		'- .opencode/commands\n',
	)
	fs.writeFileSync(
		path.join(repo, 'opencode.jsonc'),
		[
			MANAGED_OPENCODE_HEADER,
			JSON.stringify(
				{
					$schema: 'https://opencode.ai/config.json',
					plugins: ['./.agents/plugins/ponytail'],
				},
				null,
				2,
			),
			'',
		].join('\n'),
	)
}

describe('install v2 runtime integration', () => {
	let tmpDir: string
	let repo: string

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayforge-v2-'))
		repo = path.join(tmpDir, 'repo')
		fs.mkdirpSync(repo)
		vi.stubEnv('WAYFORGE_HOME', sourceDir)
		stubOpenCodeV2()
		captureLogs()
		mockExit()
	})

	afterEach(() => {
		vi.unstubAllEnvs()
		vi.restoreAllMocks()
		fs.removeSync(tmpDir)
	})

	it('performs a fresh opencode V2 install with native config keys', async () => {
		await doInstall(installOptions(repo, 'opencode'))

		const content = fs.readFileSync(
			path.join(repo, 'opencode.jsonc'),
			'utf8',
		)
		const config = parseGeneratedConfig(content) as Record<string, unknown>
		expectValidOpenCodeV2Config(config)
		expect(config.agents).toBeDefined()
		expect(config.providers).toBeDefined()
		expect(config.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])
		expect(config.permissions).toBeDefined()
		expect(config.skills).toEqual(['./.agents/skills'])
		expect(config.agent).toBeUndefined()
		expect(config.provider).toBeUndefined()
		expect(config.plugin).toBeUndefined()
		expect(config.permission).toBeUndefined()
		expect((config.agents as Record<string, unknown>).planner).toBeDefined()

		const agentContents = readAgentContents(repo)
		expect(Object.keys(agentContents).length).toBeGreaterThan(0)
		for (const content of Object.values(agentContents)) {
			expect(content).toContain('permission:')
			expect(content).not.toMatch(/^permissions:/m)
		}
		expect(agentContents['code.md']).not.toContain('temperature:')

		expectPointer(repo, '.opencode/agents', '.agents/agents')
		expect(fs.pathExistsSync(path.join(repo, '.agents', 'commands'))).toBe(
			true,
		)
		expect(
			fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
		).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.agents', 'skills'))).toBe(
			true,
		)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.agents', 'plugins', 'ponytail'),
			),
		).toBe(true)
		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			true,
		)
	})

	it('is idempotent across reinstalls by file hashes', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		const first = snapshotFiles(repo)

		await doInstall(installOptions(repo, 'opencode'))

		expect(snapshotFiles(repo)).toEqual(first)
	})

	it('regenerates a stale post-#227 V1-shaped managed config without force', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		fs.writeFileSync(
			path.join(repo, 'opencode.jsonc'),
			[
				MANAGED_OPENCODE_HEADER,
				JSON.stringify(
					{
						$schema: 'https://opencode.ai/config.json',
						enabled_providers: ['openai'],
						model: 'openai/gpt-6-sol',
						small_model: 'openai/gpt-5.6-luna',
						default_agent: 'planner',
						share: 'disabled',
						agent: {
							planner: {
								model: 'openai/gpt-6-sol',
								mode: 'primary',
							},
						},
						provider: { openai: { models: {} } },
						plugin: ['./.agents/plugins/ponytail/ponytail.mjs'],
						skills: { paths: ['./.agents/skills'] },
						permission: { skill: { '*': 'allow' } },
					},
					null,
					2,
				),
				'',
			].join('\n'),
		)

		await doInstall(installOptions(repo, 'opencode'))

		const content = fs.readFileSync(
			path.join(repo, 'opencode.jsonc'),
			'utf8',
		)
		const config = parseGeneratedConfig(content) as Record<string, unknown>
		expectValidOpenCodeV2Config(config)
		expect(config.agents).toBeDefined()
		expect(config.providers).toBeDefined()
		expect(config.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])
		expect(config.agent).toBeUndefined()
		expect(config.provider).toBeUndefined()
		expect(config.plugin).toBeUndefined()
		expect(config.permission).toBeUndefined()
	})

	it('migrates a legacy install into the V2 layout', async () => {
		seedLegacyInstall(repo, [
			'.opencode/agents/planner.md',
			'.opencode/commands/init.md',
			'.opencode/skills/intent/SKILL.md',
			'.opencode/plugins/ponytail/ponytail.mjs',
		])
		seedLegacyConfig(repo, 'opencode')

		await doInstall(installOptions(repo, 'opencode'))

		const content = fs.readFileSync(
			path.join(repo, 'opencode.jsonc'),
			'utf8',
		)
		const config = parseGeneratedConfig(content) as Record<string, unknown>
		expectValidOpenCodeV2Config(config)
		expect(config.agents).toBeDefined()
		expect(config.providers).toBeDefined()
		expect(config.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])

		expect(fs.pathExistsSync(path.join(repo, '.agents', 'agents'))).toBe(
			true,
		)
		expect(fs.pathExistsSync(path.join(repo, '.agents', 'commands'))).toBe(
			true,
		)
		expect(fs.pathExistsSync(path.join(repo, '.agents', 'skills'))).toBe(
			true,
		)
		expectPointer(repo, '.opencode/agents', '.agents/agents')
		expect(
			fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
		).toBe(false)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.opencode', 'plugins', 'ponytail'),
			),
		).toBe(false)
	})

	it('rejects a 1.x opencode runtime for a real install', async () => {
		vi.stubEnv('WAYFORGE_OPENCODE_VERSION', '1.19.6')

		await expect(
			doInstall(installOptions(repo, 'opencode')),
		).rejects.toThrow('process.exit:1')

		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			false,
		)
		expect(fs.pathExistsSync(path.join(repo, '.agents'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.opencode'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, 'opencode.jsonc'))).toBe(false)
	})

	it('rejects a 1.x opencode runtime for a dry-run install', async () => {
		vi.stubEnv('WAYFORGE_OPENCODE_VERSION', '1.19.6')

		await expect(
			doInstall(installOptions(repo, 'opencode', { dryRun: true })),
		).rejects.toThrow('process.exit:1')

		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			false,
		)
		expect(fs.pathExistsSync(path.join(repo, '.agents'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.opencode'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, 'opencode.jsonc'))).toBe(false)
	})

	it('installs the kilocode runtime with a V1 snapshot config', async () => {
		await doInstall(installOptions(repo, 'kilocode'))

		const expected = generateOpenCodeJsonc({
			runtime: 'kilocode',
			selected: ['openai'],
			sourceDir,
		})
		expect(
			fs.readFileSync(path.join(repo, 'kilo.jsonc'), 'utf8').trimEnd(),
		).toBe(expected.trimEnd())

		expectPointer(repo, '.kilo/agents', '.agents/agents')
		expectPointer(repo, '.kilo/commands', '.agents/commands')

		const agentContents = readAgentContents(repo)
		for (const content of Object.values(agentContents)) {
			expect(content).toContain('permission:')
			expect(content).not.toMatch(/^permissions:/m)
		}
		expect(
			fs.pathExistsSync(
				path.join(
					repo,
					'.agents',
					'plugins',
					'ponytail',
					'ponytail.mjs',
				),
			),
		).toBe(true)
	})

	it('installs the claude runtime without opencode or kilo artifacts', async () => {
		await doInstall(installOptions(repo, 'claude'))

		expect(fs.pathExistsSync(path.join(repo, 'opencode.jsonc'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, 'kilo.jsonc'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, 'CLAUDE.md'))).toBe(true)
		expect(fs.pathExistsSync(path.join(repo, '.claude', 'agents'))).toBe(
			true,
		)
	})

	it('installs opencode and kilocode together with isolated configs', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		await doInstall(installOptions(repo, 'kilocode'))

		const opencodeConfig = parseGeneratedConfig(
			fs.readFileSync(path.join(repo, 'opencode.jsonc'), 'utf8'),
		) as Record<string, unknown>
		expectValidOpenCodeV2Config(opencodeConfig)
		expect(opencodeConfig.agents).toBeDefined()
		expect(opencodeConfig.providers).toBeDefined()
		expect(opencodeConfig.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])

		const kiloConfig = parseGeneratedConfig(
			fs.readFileSync(path.join(repo, 'kilo.jsonc'), 'utf8'),
		) as Record<string, unknown>
		expect(kiloConfig.$schema).toBe('https://app.kilo.ai/config.json')
		expect(kiloConfig.plugin).toEqual([
			'./.agents/plugins/ponytail/ponytail.mjs',
		])
		expect(kiloConfig.skills).toEqual({ paths: ['./.agents/skills'] })
		expect(JSON.stringify(kiloConfig)).toContain('"permission":')
		expect(kiloConfig.plugins).toBeUndefined()
		expect(kiloConfig.agents).toBeUndefined()

		const agentContents = readAgentContents(repo)
		for (const content of Object.values(agentContents)) {
			expect(content).toContain('permission:')
			expect(content).not.toMatch(/^permissions:/m)
		}
		expectPointer(repo, '.opencode/agents', '.agents/agents')
		expect(
			fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
		).toBe(false)
		expectPointer(repo, '.kilo/agents', '.agents/agents')
		expectPointer(repo, '.kilo/commands', '.agents/commands')
	})

	it.skipIf(!symlinks)(
		'removes a retired commands pointer and refreshes a stale managed config without force',
		async () => {
			await doInstall(installOptions(repo, 'opencode'))
			seedRetiredCommandsPointer(repo)
			expect(readManagedManifest(repo)).toContain('.opencode/commands')
			const logs = captureLogs()

			await doInstall(installOptions(repo, 'opencode'))

			expect(
				logs.some((line) =>
					line.includes(
						'removed retired pointer: .opencode/commands',
					),
				),
			).toBe(true)
			expect(readManagedManifest(repo)).not.toContain(
				'.opencode/commands',
			)
			expect(
				fs.pathExistsSync(path.join(repo, '.agents', 'commands')),
			).toBe(true)
			expect(
				fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
			).toBe(false)
			const config = parseGeneratedConfig(
				fs.readFileSync(path.join(repo, 'opencode.jsonc'), 'utf8'),
			) as Record<string, unknown>
			expect(config.plugins).toEqual([
				'./.agents/plugins/ponytail',
				'./.agents/plugins/wayforge-commands',
			])
		},
	)

	it.skipIf(!symlinks)(
		'leaves a retired commands pointer untouched in a dry-run refresh',
		async () => {
			await doInstall(installOptions(repo, 'opencode'))
			seedRetiredCommandsPointer(repo)
			const configBefore = fs.readFileSync(
				path.join(repo, 'opencode.jsonc'),
				'utf8',
			)
			const logs = captureLogs()

			await doInstall(installOptions(repo, 'opencode', { dryRun: true }))

			expect(
				logs.some((line) =>
					line.includes(
						'DRY-RUN: would remove retired pointer: .opencode/commands',
					),
				),
			).toBe(true)
			expect(
				fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
			).toBe(true)
			expect(readManagedManifest(repo)).toContain('.opencode/commands')
			expect(
				fs.readFileSync(path.join(repo, 'opencode.jsonc'), 'utf8'),
			).toBe(configBefore)
		},
	)

	it('preserves an unmanaged real .opencode/commands directory and reports it as residual', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		fs.mkdirpSync(path.join(repo, '.opencode', 'commands'))
		fs.writeFileSync(
			path.join(repo, '.opencode', 'commands', 'custom.md'),
			'# user command\n',
		)
		fs.appendFileSync(
			path.join(repo, '.wayforge-managed'),
			'- .opencode/commands\n',
		)
		const logs = captureLogs()

		await doInstall(installOptions(repo, 'opencode'))

		expect(
			fs.readFileSync(
				path.join(repo, '.opencode', 'commands', 'custom.md'),
				'utf8',
			),
		).toBe('# user command\n')
		expect(
			logs.some((line) =>
				line.includes(
					'legacy .opencode content is not managed by wayforge',
				),
			),
		).toBe(true)
		expect(
			logs.some((line) =>
				line.includes('  - .opencode/commands/custom.md'),
			),
		).toBe(true)
		expect(
			logs.some((line) =>
				line.includes('removed retired pointer: .opencode/commands'),
			),
		).toBe(false)
	})

	it.skipIf(!symlinks)(
		'leaves a wrong-target .opencode/commands symlink untouched',
		async () => {
			await doInstall(installOptions(repo, 'opencode'))
			fs.mkdirpSync(path.join(repo, 'custom-commands'))
			fs.writeFileSync(
				path.join(repo, 'custom-commands', 'custom.md'),
				'# user command\n',
			)
			fs.mkdirpSync(path.join(repo, '.opencode'))
			fs.symlinkSync(
				path.join('..', 'custom-commands'),
				path.join(repo, '.opencode', 'commands'),
				'dir',
			)
			fs.appendFileSync(
				path.join(repo, '.wayforge-managed'),
				'- .opencode/commands\n',
			)
			const logs = captureLogs()

			await doInstall(installOptions(repo, 'opencode'))

			expect(
				fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
			).toBe(true)
			expect(
				fs.readFileSync(
					path.join(repo, '.opencode', 'commands', 'custom.md'),
					'utf8',
				),
			).toBe('# user command\n')
			expect(
				logs.some((line) => line.includes('removed retired pointer')),
			).toBe(false)
		},
	)

	it.skipIf(!symlinks)(
		'leaves an untracked correct-target .opencode/commands symlink untouched',
		async () => {
			await doInstall(installOptions(repo, 'opencode'))
			fs.mkdirpSync(path.join(repo, '.opencode'))
			fs.symlinkSync(
				path.join('..', '.agents', 'commands'),
				path.join(repo, '.opencode', 'commands'),
				'dir',
			)
			const logs = captureLogs()

			await doInstall(installOptions(repo, 'opencode'))

			expect(
				fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
			).toBe(true)
			expect(
				logs.some((line) => line.includes('removed retired pointer')),
			).toBe(false)
		},
	)

	it('removes a legacy permissions: block from a managed agent on refresh', async () => {
		await doInstall(installOptions(repo, 'opencode'))

		const planner = path.join(repo, '.agents', 'agents', 'planner.md')
		const seeded = fs
			.readFileSync(planner, 'utf8')
			.replace(
				/^(permission:\n(?:  .*\n)+)/m,
				'$1permissions:\n  edit: deny\n',
			)
		expect(seeded).toMatch(/^permissions:/m)
		fs.writeFileSync(planner, seeded)

		await doInstall(installOptions(repo, 'opencode'))

		const content = fs.readFileSync(planner, 'utf8')
		expect(content).toContain('permission:')
		expect(content).not.toMatch(/^permissions:/m)
		expect(content).not.toContain('edit: deny')
	})
})
