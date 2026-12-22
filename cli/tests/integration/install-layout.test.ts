import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'fs-extra'
import os from 'os'
import path from 'path'
import { doInstall } from '../../src/commands/install.js'
import { uninstallCommand } from '../../src/commands/uninstall.js'
import { readManagedManifest } from '../../src/lib/manifest.js'
import {
	configFileFor,
	expectPointer,
	installOptions,
	mockExit,
	pointerRootFor,
	seedLegacyConfig,
	seedLegacyInstall,
	sourceDir,
} from '../helpers/install.js'
import type { Runtime } from '../../src/types.js'
import { parseGeneratedConfig } from '../helpers/schema.js'

const RUNTIMES: Runtime[] = ['opencode', 'kilocode']

function installThroughCli(repo: string, providers: string): void {
	const result = spawnSync(
		process.execPath,
		[
			path.join(sourceDir, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
			path.join(sourceDir, 'cli', 'src', 'index.ts'),
			'install',
			'--repo',
			repo,
			'--providers',
			providers,
			'--skip-node-check',
			'--no-track',
		],
		{
			cwd: sourceDir,
			encoding: 'utf8',
			env: { ...process.env, WAYFORGE_HOME: sourceDir },
		},
	)

	expect(result.error).toBeUndefined()
	expect(result.status, result.stderr).toBe(0)
}

describe('install layout integration', () => {
	let tmpDir: string
	let repo: string
	let logs: string[]

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayforge-integration-'))
		repo = path.join(tmpDir, 'repo')
		fs.mkdirpSync(repo)
		vi.stubEnv('WAYFORGE_HOME', sourceDir)
		vi.stubEnv('WAYFORGE_OPENCODE_VERSION', '2.2.5')
		logs = []
		vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
			logs.push(args.map((arg) => String(arg)).join(' '))
		})
	})

	afterEach(() => {
		vi.unstubAllEnvs()
		vi.restoreAllMocks()
		fs.removeSync(tmpDir)
	})

	describe.each(RUNTIMES)('%s runtime', (runtime) => {
		it('installs the .agents tree, generated config, and pointers', async () => {
			await doInstall(installOptions(repo, runtime))

			for (const category of [
				'agents',
				'commands',
				'skills',
				'plugins',
			]) {
				expect(
					fs
						.statSync(path.join(repo, '.agents', category))
						.isDirectory(),
				).toBe(true)
			}
			expect(fs.pathExistsSync(path.join(repo, 'AGENTS.md'))).toBe(true)
			expect(
				fs.pathExistsSync(
					path.join(repo, '.agents', 'agents', 'planner.md'),
				),
			).toBe(true)
			expect(
				fs.pathExistsSync(
					path.join(repo, '.agents', 'commands', 'init.md'),
				),
			).toBe(true)
			expect(
				fs.pathExistsSync(
					path.join(repo, '.agents', 'skills', 'intent', 'SKILL.md'),
				),
			).toBe(true)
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

			const config = fs.readFileSync(
				path.join(repo, configFileFor(runtime)),
				'utf8',
			)
			if (runtime === 'opencode') {
				const parsed = parseGeneratedConfig(config) as Record<string, unknown>
				expect(parsed.plugins).toEqual([
					'./.agents/plugins/ponytail',
					'./.agents/plugins/wayforge-commands',
				])
				expect(parsed.skills).toEqual(['./.agents/skills'])
			} else {
				expect(config).toContain(
					'"plugin": ["./.agents/plugins/ponytail/ponytail.mjs"]',
				)
				expect(config).toContain(
					'"skills": { "paths": ["./.agents/skills"] }',
				)
			}
			expect(config).not.toContain('.opencode/')

			const pointerRoot = pointerRootFor(runtime)
			expectPointer(repo, `${pointerRoot}/agents`, '.agents/agents')
			if (runtime === 'kilocode') {
				expectPointer(repo, `${pointerRoot}/commands`, '.agents/commands')
			}

			const otherRoot = runtime === 'opencode' ? '.kilo' : '.opencode'
			expect(fs.pathExistsSync(path.join(repo, otherRoot))).toBe(false)

			const manifest = readManagedManifest(repo)
			expect(manifest).toContain('.agents/agents/planner.md')
			expect(manifest).toContain('.agents/commands/init.md')
			expect(manifest).toContain('.agents/skills/intent/SKILL.md')
			expect(manifest).toContain('.agents/plugins/ponytail/ponytail.mjs')
			expect(manifest).toContain(`${pointerRoot}/agents`)
			if (runtime === 'kilocode') {
				expect(manifest).toContain(`${pointerRoot}/commands`)
			}
			expect(manifest).not.toContain('.opencode/agents/planner.md')
		})

		it('is idempotent across reinstalls', async () => {
			await doInstall(installOptions(repo, runtime))
			const configBefore = fs.readFileSync(
				path.join(repo, configFileFor(runtime)),
				'utf8',
			)
			const manifestBefore = readManagedManifest(repo).sort()

			await doInstall(installOptions(repo, runtime))

			expect(
				fs.readFileSync(
					path.join(repo, configFileFor(runtime)),
					'utf8',
				),
			).toBe(configBefore)
			const manifestAfter = readManagedManifest(repo)
			expect(manifestAfter.sort()).toEqual(manifestBefore)
			for (const pointerRel of [
				`${pointerRootFor(runtime)}/agents`,
				...(runtime === 'kilocode'
					? [`${pointerRootFor(runtime)}/commands`]
					: []),
			]) {
				expect(
					manifestAfter.filter((entry) => entry === pointerRel),
				).toHaveLength(1)
			}
		})
	})

	it('installs the claude runtime without config or pointer files', async () => {
		await doInstall(installOptions(repo, 'claude'))

		expect(
			fs.pathExistsSync(
				path.join(repo, '.agents', 'agents', 'planner.md'),
			),
		).toBe(true)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.agents', 'skills', 'intent', 'SKILL.md'),
			),
		).toBe(true)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.agents', 'commands', 'init.md'),
			),
		).toBe(true)
		expect(fs.pathExistsSync(path.join(repo, 'AGENTS.md'))).toBe(true)

		const claudeMemory = fs.readFileSync(
			path.join(repo, 'CLAUDE.md'),
			'utf8',
		)
		expect(claudeMemory).toContain('@AGENTS.md')

		expect(fs.pathExistsSync(path.join(repo, 'opencode.jsonc'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, 'kilo.jsonc'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.opencode'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.kilo'))).toBe(false)

		const manifest = readManagedManifest(repo)
		expect(manifest).toContain('CLAUDE.md')
		expect(manifest).toContain('.agents/agents/planner.md')
		expect(manifest).toContain('.claude/agents/planner.md')

		const claudeAgentsDir = path.join(repo, '.claude', 'agents')
		for (const name of [
			'planner',
			'delivery',
			'research',
			'code',
			'troubleshooter',
			'architect',
		]) {
			const agentFile = path.join(claudeAgentsDir, `${name}.md`)
			expect(fs.pathExistsSync(agentFile)).toBe(true)
			const content = fs.readFileSync(agentFile, 'utf8')
			expect(content).toContain(`name: ${name}`)
			expect(content).toMatch(/^tools: /m)
			expect(content).toContain('model: inherit')
			expect(content).not.toMatch(/^mode: /m)
			expect(content).not.toMatch(/^permission: /m)
			expect(content).not.toMatch(/^temperature: /m)
			expect(content).not.toMatch(/\ntask: /)
		}

		const codeAgent = fs.readFileSync(
			path.join(claudeAgentsDir, 'code.md'),
			'utf8',
		)
		expect(codeAgent).toContain('permissionMode: acceptEdits')

		const architectAgent = fs.readFileSync(
			path.join(claudeAgentsDir, 'architect.md'),
			'utf8',
		)
		expect(architectAgent).toContain('disallowedTools:')
		expect(architectAgent).toMatch(/^tools: (?!.*NotebookEdit)/m)

		const colliding = [
			'intent',
			'plan',
			'triage',
			'ponytail',
			'ponytail-audit',
			'ponytail-debt',
			'ponytail-gain',
			'ponytail-help',
			'ponytail-review',
		]
		const commandOnly = [
			'init',
			'issue',
			'memory',
			'load-plan',
			'implement-task',
			'review-task',
		]
		const skillOnly = [
			'ai-memory',
			'create-skill',
			'memory-maintenance',
			'shared-task',
		]

		const commandFiles = fs
			.readdirSync(path.join(repo, '.claude', 'commands'))
			.sort()
		expect(commandFiles).toEqual(
			[...commandOnly].sort().map((name) => `${name}.md`),
		)

		const skillEntries = fs
			.readdirSync(path.join(repo, '.claude', 'skills'))
			.sort()
		expect(skillEntries).toEqual([...colliding, ...skillOnly].sort())

		for (const name of colliding) {
			expect(
				fs.pathExistsSync(
					path.join(repo, '.claude', 'commands', `${name}.md`),
				),
			).toBe(false)
			const content = fs.readFileSync(
				path.join(repo, '.claude', 'skills', name, 'SKILL.md'),
				'utf8',
			)
			expect(content).toContain('$ARGUMENTS')
			expect(content).toContain('## Additional scope or clarification')
			expect(content).toMatch(/^Act as the \w+ agent\./m)
		}

		for (const name of commandOnly) {
			expect(
				fs.pathExistsSync(path.join(repo, '.claude', 'skills', name)),
			).toBe(false)
			const content = fs.readFileSync(
				path.join(repo, '.claude', 'commands', `${name}.md`),
				'utf8',
			)
			expect(content).toContain('$ARGUMENTS')
			expect(content).toMatch(/^Act as the \w+ agent\./m)
		}

		for (const name of skillOnly) {
			expectPointer(
				repo,
				`.claude/skills/${name}`,
				`.agents/skills/${name}`,
			)
		}

		const finalManifest = readManagedManifest(repo)
		expect(finalManifest).toContain('.claude/skills/intent/SKILL.md')
		expect(finalManifest).toContain('.claude/commands/init.md')
	})

	it('accepts a Claude model alias and rejects provider models for claude', async () => {
		await doInstall(installOptions(repo, 'claude', { model: 'sonnet' }))
		expect(fs.pathExistsSync(path.join(repo, 'CLAUDE.md'))).toBe(true)
		expect(
			fs
				.readFileSync(
					path.join(repo, '.claude', 'agents', 'planner.md'),
					'utf8',
				)
				.includes('model: sonnet'),
		).toBe(true)

		mockExit()
		await expect(
			doInstall(
				installOptions(path.join(tmpDir, 'repo-model'), 'claude', {
					model: 'openai/gpt-6-sol',
				}),
			),
		).rejects.toThrow('process.exit:1')

		await expect(
			doInstall(
				installOptions(path.join(tmpDir, 'repo-small'), 'claude', {
					smallModel: 'openai/gpt-5.6-luna',
				}),
			),
		).rejects.toThrow('process.exit:1')
	})

	it('generates both configs and pointer sets for a mixed install', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		await doInstall(installOptions(repo, 'kilocode'))

		expect(fs.pathExistsSync(path.join(repo, 'opencode.jsonc'))).toBe(true)
		expect(fs.pathExistsSync(path.join(repo, 'kilo.jsonc'))).toBe(true)

		expectPointer(repo, '.opencode/agents', '.agents/agents')
		expectPointer(repo, '.kilo/agents', '.agents/agents')
		expectPointer(repo, '.kilo/commands', '.agents/commands')

		const manifest = readManagedManifest(repo)
		for (const pointerRel of [
			'.opencode/agents',
			'.kilo/agents',
			'.kilo/commands',
		]) {
			expect(manifest).toContain(pointerRel)
			expect(
				manifest.filter((entry) => entry === pointerRel),
			).toHaveLength(1)
		}
	})

	it.each([
		{
			providers: 'free-tier',
			enabledProviders: ['opencode'],
			providerBlocks: [] as string[],
		},
		{
			providers: 'openai,github-copilot',
			enabledProviders: ['opencode', 'openai', 'github-copilot'],
			providerBlocks: ['"openai":', '"github-copilot":'],
		},
	])(
		'installs an OpenCode config for $providers providers through the CLI',
		async ({ providers, enabledProviders, providerBlocks }) => {
			installThroughCli(repo, providers)

			const config = fs.readFileSync(
				path.join(repo, configFileFor('opencode')),
				'utf8',
			)
			const parsed = parseGeneratedConfig(config) as Record<string, unknown>
			expect(parsed.enabled_providers).toEqual(enabledProviders)
			expect(
				fs.pathExistsSync(path.join(repo, '.agents', 'agents')),
			).toBe(true)
			expect(
				fs.pathExistsSync(
					path.join(repo, '.agents', 'commands', 'init.md'),
				),
			).toBe(true)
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
			expectPointer(repo, '.opencode/agents', '.agents/agents')

			const manifest = readManagedManifest(repo)
			expect(manifest).toContain('.agents/agents/planner.md')
			expect(manifest).toContain('.opencode/agents')
			expect(manifest).not.toContain('.opencode/commands')
			for (const providerBlock of providerBlocks) {
				expect(config).toContain(providerBlock)
			}
		},
	)

	it('installs the openai-compatible provider through the CLI', () => {
		installThroughCli(repo, 'openai-compatible')

		const config = fs.readFileSync(
			path.join(repo, configFileFor('opencode')),
			'utf8',
		)
		const parsed = parseGeneratedConfig(config) as Record<string, unknown>
		expect(parsed.enabled_providers).toEqual([
			'opencode',
			'openai-compatible',
		])
		expect(config).toContain('"openai-compatible":')
		for (const model of [
			'kimi-k2.6',
			'kimi-k2.5',
			'gpt-5.6-luna',
			'kimi-k2.7-code',
		]) {
			expect(config).toContain(`"${model}": {`)
		}
		expect(config).toContain('"model": "openai-compatible/kimi-k2.6"')
		expect(config).toContain('"small_model": "openai-compatible/kimi-k2.5"')
	})

	it('migrates a seeded legacy install into the .agents layout', async () => {
		seedLegacyInstall(repo, [
			'.opencode/agents/planner.md',
			'.opencode/commands/init.md',
			'.opencode/skills/intent/SKILL.md',
			'.opencode/plugins/ponytail/ponytail.mjs',
		])
		seedLegacyConfig(repo, 'opencode')

		await doInstall(installOptions(repo, 'opencode'))

		const manifest = readManagedManifest(repo)
		expect(manifest).toContain('.agents/agents/planner.md')
		expect(manifest).toContain('.agents/commands/init.md')
		expect(manifest).not.toContain('.opencode/agents/planner.md')
		expect(manifest).not.toContain('.opencode/commands/init.md')
		expect(
			logs.some((line) =>
				line.includes(
					'removed legacy managed path: .opencode/agents/planner.md',
				),
			),
		).toBe(true)

		expectPointer(repo, '.opencode/agents', '.agents/agents')

		const agentsDir = path.join(repo, '.agents', 'agents')
		const agentFiles = fs
			.readdirSync(agentsDir)
			.filter((name) => name.endsWith('.md'))
		expect(agentFiles).toHaveLength(6)
		for (const name of agentFiles) {
			const content = fs.readFileSync(path.join(agentsDir, name), 'utf8')
			expect(content).toContain('permission:')
			expect(content).toContain('"rm -rf*": deny')
		}

		const config = fs.readFileSync(
			path.join(repo, configFileFor('opencode')),
			'utf8',
		)
		const parsed = parseGeneratedConfig(config) as Record<string, unknown>
		expect(parsed.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])
		expect(parsed.skills).toEqual(['./.agents/skills'])
	})

	it('uninstall removes the .agents tree, pointers, and manifest', async () => {
		await doInstall(installOptions(repo, 'opencode'))

		uninstallCommand({ repo, dryRun: false })

		expect(fs.pathExistsSync(path.join(repo, '.agents'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.opencode', 'agents'))).toBe(
			false,
		)
		expect(
			fs.pathExistsSync(path.join(repo, '.opencode', 'commands')),
		).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			false,
		)
		expect(fs.pathExistsSync(path.join(repo, 'AGENTS.md'))).toBe(false)
	})

	it('reinstalls claude idempotently', async () => {
		await doInstall(installOptions(repo, 'claude'))
		const manifestBefore = readManagedManifest(repo).sort()
		const plannerPath = path.join(repo, '.claude', 'agents', 'planner.md')
		const plannerBefore = fs.readFileSync(plannerPath, 'utf8')

		await doInstall(installOptions(repo, 'claude'))

		const manifestAfter = readManagedManifest(repo)
		expect(manifestAfter.sort()).toEqual(manifestBefore)
		expect(new Set(manifestAfter).size).toBe(manifestAfter.length)
		expect(fs.readFileSync(plannerPath, 'utf8')).toBe(plannerBefore)
	})

	it('force reinstall restores an edited claude generated file', async () => {
		await doInstall(installOptions(repo, 'claude'))
		const plannerPath = path.join(repo, '.claude', 'agents', 'planner.md')
		fs.writeFileSync(plannerPath, '# user edited\n')

		await doInstall(installOptions(repo, 'claude', { force: true }))

		const content = fs.readFileSync(plannerPath, 'utf8')
		expect(content).toContain('name: planner')
		expect(content).not.toContain('# user edited')
	})

	it('preserves an unmanaged user-authored claude file across reinstalls', async () => {
		await doInstall(installOptions(repo, 'claude'))
		const userFile = path.join(repo, '.claude', 'agents', 'user.md')
		fs.writeFileSync(userFile, '# user agent\n')

		await doInstall(installOptions(repo, 'claude'))

		expect(fs.readFileSync(userFile, 'utf8')).toBe('# user agent\n')
	})

	it('claude dry-run writes nothing', async () => {
		await doInstall(installOptions(repo, 'claude', { dryRun: true }))

		expect(fs.pathExistsSync(path.join(repo, 'CLAUDE.md'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.claude'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.agents'))).toBe(false)
		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			false,
		)
	})

	it('uninstall removes the claude surface and preserves user files', async () => {
		await doInstall(installOptions(repo, 'claude'))
		const userFile = path.join(repo, '.claude', 'agents', 'user.md')
		fs.writeFileSync(userFile, '# user agent\n')

		uninstallCommand({ repo, dryRun: false })

		expect(fs.pathExistsSync(path.join(repo, 'CLAUDE.md'))).toBe(false)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.claude', 'agents', 'planner.md'),
			),
		).toBe(false)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.claude', 'commands', 'init.md'),
			),
		).toBe(false)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.claude', 'skills', 'intent', 'SKILL.md'),
			),
		).toBe(false)
		expect(
			fs.pathExistsSync(
				path.join(repo, '.claude', 'skills', 'ai-memory'),
			),
		).toBe(false)
		expect(fs.readFileSync(userFile, 'utf8')).toBe('# user agent\n')
		expect(fs.pathExistsSync(path.join(repo, '.wayforge-managed'))).toBe(
			false,
		)
	})

	it('isolates mixed opencode and claude installs', async () => {
		await doInstall(installOptions(repo, 'opencode'))
		const configPath = path.join(repo, 'opencode.jsonc')
		const configBefore = fs.readFileSync(configPath, 'utf8')
		expectPointer(repo, '.opencode/agents', '.agents/agents')

		await doInstall(installOptions(repo, 'claude'))

		expect(fs.readFileSync(configPath, 'utf8')).toBe(configBefore)
		expectPointer(repo, '.opencode/agents', '.agents/agents')
		expect(fs.pathExistsSync(path.join(repo, '.kilo'))).toBe(false)

		const claudeMemory = fs.readFileSync(
			path.join(repo, 'CLAUDE.md'),
			'utf8',
		)
		const claudePlanner = fs.readFileSync(
			path.join(repo, '.claude', 'agents', 'planner.md'),
			'utf8',
		)

		await doInstall(installOptions(repo, 'opencode', { force: true }))

		expect(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8')).toBe(
			claudeMemory,
		)
		expect(
			fs.readFileSync(
				path.join(repo, '.claude', 'agents', 'planner.md'),
				'utf8',
			),
		).toBe(claudePlanner)

		await doInstall(installOptions(repo, 'claude', { force: true }))

		expect(fs.readFileSync(configPath, 'utf8')).toBe(configBefore)
		expectPointer(repo, '.opencode/agents', '.agents/agents')
	})
})
