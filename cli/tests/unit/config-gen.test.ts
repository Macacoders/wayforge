import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs-extra'
import os from 'os'
import path from 'path'
import type { MockInstance } from 'vitest'
import { ManifestContext } from '../../src/lib/context.js'
import {
	buildAgentBlockJson,
	buildEnabledProvidersJson,
	buildProviderBlockJson,
	generateOpenCodeJsonc,
	isRuntimeConfigStale,
	readFragment,
	syncGeneratedOpenCodeJsonc,
	type GenerateOptions,
} from '../../src/lib/config-gen.js'
import {
	parseProviders,
	resolveDefaultModels,
	validateFreeTierRuntime,
	validateModelOverride,
} from '../../src/lib/providers.js'
import type { Provider, Runtime } from '../../src/types.js'
import {
	expectValidOpenCodeV2Config,
	parseGeneratedConfig,
} from '../helpers/schema.js'

/**
 * Parse a generated OpenCode config, validate it against the vendored V2
 * schema, and assert the native V2 shape plus the invariants shared by every
 * generated config. Returns the parsed config for provider/model assertions.
 */
function expectOpenCodeV2Shape(
	content: string,
): Record<string, Record<string, unknown>> {
	const config = parseGeneratedConfig(content) as Record<
		string,
		Record<string, unknown>
	>
	expectValidOpenCodeV2Config(config)
	expect(config.agents).toBeDefined()
	expect(config.providers).toBeDefined()
	expect(config.plugins).toEqual([
		'./.agents/plugins/ponytail',
		'./.agents/plugins/wayforge-commands',
	])
	expect(config.permissions).toEqual([
		{ action: 'skill', resource: '*', effect: 'allow' },
	])
	expect(config.skills).toEqual(['./.agents/skills'])
	for (const key of ['agent', 'provider', 'plugin', 'permission']) {
		expect(config[key]).toBeUndefined()
	}
	expect(config.enabled_providers).toBeDefined()
	expect(config.default_agent).toBe('planner')
	expect(config.share).toBe('disabled')
	return config
}

// Probe symlink capability once (Windows without Developer Mode/admin lacks it).
const canSymlink = (() => {
	try {
		const d = fs.mkdtempSync(
			path.join(os.tmpdir(), 'wayforge-symlink-probe-'),
		)
		const t = path.join(d, 'target')
		fs.writeFileSync(t, 'probe')
		fs.symlinkSync(t, path.join(d, 'link'))
		fs.removeSync(d)
		return true
	} catch {
		return false
	}
})()

const sourceDir = path.resolve(__dirname, '../../..')
const RUNTIMES: Runtime[] = ['opencode', 'kilocode']

function makeCtx(dryRun = false, force = false): ManifestContext {
	return new ManifestContext(dryRun, force, false)
}

function makeOpts(
	runtime: Runtime,
	selected: Provider[],
	overrides: Partial<
		Omit<GenerateOptions, 'runtime' | 'selected' | 'sourceDir'>
	> = {},
): GenerateOptions {
	return {
		runtime,
		selected,
		sourceDir,
		...overrides,
	}
}

describe('parseProviders', () => {
	it('parses a single provider', () => {
		expect(parseProviders('openai')).toEqual(['openai'])
	})

	it('parses comma-separated providers and preserves order', () => {
		expect(
			parseProviders('openai,github-copilot,openai-compatible'),
		).toEqual(['openai', 'github-copilot', 'openai-compatible'])
	})

	it('trims whitespace around tokens', () => {
		expect(parseProviders(' openai , github-copilot ')).toEqual([
			'openai',
			'github-copilot',
		])
	})

	it('deduplicates providers keeping first occurrence', () => {
		expect(parseProviders('openai,github-copilot,openai')).toEqual([
			'openai',
			'github-copilot',
		])
	})

	it('exits on unknown provider', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() => parseProviders('openai,unknown')).toThrow('process.exit')
		exitSpy.mockRestore()
	})

	it('rejects the removed laberit provider id', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() => parseProviders('laberit')).toThrow('process.exit')
		exitSpy.mockRestore()
	})
})

describe('resolveDefaultModels', () => {
	it('returns openai defaults as fallback', () => {
		expect(resolveDefaultModels(['openai'])).toEqual({
			model: 'openai/gpt-6-sol',
			smallModel: 'openai/gpt-5.6-luna',
		})
	})

	it('returns openai+openai-compatible fallback (openai defaults)', () => {
		expect(resolveDefaultModels(['openai', 'openai-compatible'])).toEqual({
			model: 'openai/gpt-6-sol',
			smallModel: 'openai/gpt-5.6-luna',
		})
	})

	it('returns github-copilot only defaults', () => {
		expect(resolveDefaultModels(['github-copilot'])).toEqual({
			model: 'github-copilot/gpt-5.4',
			smallModel: 'github-copilot/gpt-5.3-codex',
		})
	})

	it('returns openai+github-copilot mixed defaults', () => {
		expect(resolveDefaultModels(['openai', 'github-copilot'])).toEqual({
			model: 'openai/gpt-6-sol',
			smallModel: 'github-copilot/gemini-3.5-flash',
		})
	})

	it('returns openai-compatible only defaults', () => {
		expect(resolveDefaultModels(['openai-compatible'])).toEqual({
			model: 'openai-compatible/kimi-k2.6',
			smallModel: 'openai-compatible/kimi-k2.5',
		})
	})

	it('returns opencode-go only defaults', () => {
		expect(resolveDefaultModels(['opencode-go'])).toEqual({
			model: 'opencode-go/deepseek-v4.1-flash',
			smallModel: 'opencode-go/muse-spark-1.3-contributor',
		})
	})

	it('returns opencode-go+openai-compatible combo defaults (either order)', () => {
		expect(
			resolveDefaultModels(['opencode-go', 'openai-compatible']),
		).toEqual({
			model: 'opencode-go/deepseek-v4.1-flash',
			smallModel: 'opencode-go/muse-spark-1.3-contributor',
		})
		expect(
			resolveDefaultModels(['openai-compatible', 'opencode-go']),
		).toEqual({
			model: 'opencode-go/deepseek-v4.1-flash',
			smallModel: 'opencode-go/muse-spark-1.3-contributor',
		})
	})

	it('returns empty strings for free-tier only', () => {
		expect(resolveDefaultModels(['free-tier'])).toEqual({
			model: '',
			smallModel: '',
		})
	})
})

describe('validateFreeTierRuntime', () => {
	it('allows free-tier with opencode runtime', () => {
		expect(() =>
			validateFreeTierRuntime(['free-tier'], 'opencode'),
		).not.toThrow()
	})

	it('exits when free-tier is used with kilocode runtime', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() =>
			validateFreeTierRuntime(['free-tier'], 'kilocode'),
		).toThrow('process.exit')
		exitSpy.mockRestore()
	})
})

describe('validateModelOverride', () => {
	it('passes when override is undefined', () => {
		expect(() =>
			validateModelOverride(undefined, '--model', ['openai']),
		).not.toThrow()
	})

	it('passes for valid provider/model override', () => {
		expect(() =>
			validateModelOverride('openai/gpt-5.5', '--model', ['openai']),
		).not.toThrow()
	})

	it('exits when override lacks slash', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() =>
			validateModelOverride('openai-gpt-5.5', '--model', ['openai']),
		).toThrow('process.exit')
		exitSpy.mockRestore()
	})

	it('exits when override provider is not selected', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() =>
			validateModelOverride('github-copilot/gpt-5.4', '--model', [
				'openai',
			]),
		).toThrow('process.exit')
		exitSpy.mockRestore()
	})
})

describe('readFragment', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayforge-frag-test-'))
	})

	afterEach(() => {
		fs.removeSync(tmpDir)
	})

	it('readFragment normalizes CRLF input to LF and strips one trailing newline', () => {
		const fragmentDir = path.join(tmpDir, 'base', 'config', 'providers')
		fs.mkdirpSync(fragmentDir)
		fs.writeFileSync(
			path.join(fragmentDir, 'sample.jsonc'),
			'{\r\n  "provider": "sample"\r\n}\r\n',
			'utf8',
		)

		const result = readFragment(tmpDir, 'providers/sample.jsonc')

		expect(result).not.toContain('\r')
		expect(result).toBe('{\n  "provider": "sample"\n}')
	})
})

describe('buildEnabledProvidersJson', () => {
	it('includes opencode runtime provider first', () => {
		expect(buildEnabledProvidersJson(['openai'], 'opencode')).toBe(
			'"opencode", "openai"',
		)
	})

	it('omits opencode runtime provider for kilocode', () => {
		expect(buildEnabledProvidersJson(['openai'], 'kilocode')).toBe(
			'"openai"',
		)
	})

	it('skips free-tier', () => {
		expect(
			buildEnabledProvidersJson(['free-tier', 'openai'], 'opencode'),
		).toBe('"opencode", "openai"')
	})
})

describe('buildProviderBlockJson', () => {
	it('reads opencode provider block for opencode runtime', () => {
		const block = buildProviderBlockJson(
			['free-tier'],
			'opencode',
			sourceDir,
		)
		expect(block).toContain('"opencode":')
	})

	it('returns empty string for kilocode runtime with free-tier', () => {
		const block = buildProviderBlockJson(
			['free-tier'],
			'kilocode',
			sourceDir,
		)
		expect(block).toBe('')
	})

	// The openai-compatible fragment is runtime-agnostic and read verbatim for
	// both runtimes; a single `env` name keeps the provider key-injection path
	// active.
	for (const runtime of RUNTIMES) {
		it(`emits unified env-based openai-compatible block for ${runtime}`, () => {
			const block = buildProviderBlockJson(
				['openai-compatible'],
				runtime,
				sourceDir,
			)
			// Exact array text guards the env.length === 1 key-injection rule.
			expect(block).toContain('"openai-compatible":')
			expect(block).toContain('"env": ["OPENAI_API_KEY"]')
			expect(block).toContain('"${OPENAI_BASE_URL}"')
			expect(block).toContain('"kimi-k2.6"')
			expect(block).toContain('"Kimi K2.6"')
			expect(block).toContain('"kimi-k2.5"')
			expect(block).toContain('"Kimi K2.5"')
			expect(block).toContain('"gpt-5.6-luna"')
			expect(block).toContain('"kimi-k2.7-code"')
			expect(block).toContain('"Kimi K2.7 Code"')
			// Neutral keys map to the endpoint's real model IDs via `id`.
			expect(block).toContain('"id": "laberit-ai-preview"')
			expect(block).toContain('"id": "laberit-ai"')
			expect(block).toContain('"id": "laberit-gpt-5.6-luna"')
			expect(block).toContain('"id": "laberit-kimi-k2.7-code"')
			expect(block).not.toContain('{env:')
			expect(block).not.toContain('{file:')
		})
	}

	it('produces identical openai-compatible block text for both runtimes', () => {
		// The opencode runtime prepends the "opencode" free-provider fragment;
		// openai-compatible is the last fragment in both cases, so compare from
		// its key on.
		const compatibleSlice = (runtime: Runtime) => {
			const block = buildProviderBlockJson(
				['openai-compatible'],
				runtime,
				sourceDir,
			)
			return block.slice(block.indexOf('"openai-compatible": {'))
		}
		expect(compatibleSlice('opencode')).toBe(compatibleSlice('kilocode'))
	})

	it('joins multiple provider fragments with comma-newline', () => {
		const block = buildProviderBlockJson(
			['openai', 'github-copilot'],
			'opencode',
			sourceDir,
		)
		expect(block).toContain('"opencode":')
		expect(block).toContain('"openai":')
		expect(block).toContain('"github-copilot":')
		// Bash joins fragments with ",\n"; each fragment preserves its indentation.
		// Boundary between fragments: "},\n    " (closing brace + comma + newline + indent)
		expect(block.match(/},\n    "/g)?.length).toBeGreaterThanOrEqual(2)
	})

	it('omits textVerbosity for opencode-go glm-5.3-flash but keeps other model options', () => {
		const block = buildProviderBlockJson(
			['opencode-go'],
			'opencode',
			sourceDir,
		)
		const opencodeGo = JSON.parse(`{${block}}`)['opencode-go']

		expect(opencodeGo.models['glm-5.3-flash'].options).toEqual({
			reasoningEffort: 'medium',
		})
		expect(
			opencodeGo.models['deepseek-v4.1-flash'].options.textVerbosity,
		).toBe('medium')
		expect(opencodeGo.models['mimo-v2.6-flash'].options.textVerbosity).toBe(
			'low',
		)
		expect(
			opencodeGo.models['muse-spark-1.3-contributor'].options
				.textVerbosity,
		).toBe('low')
	})
})

describe('buildAgentBlockJson', () => {
	it('returns hidden agent entries for free-tier only', () => {
		const block = buildAgentBlockJson(['free-tier'], sourceDir, 'opencode')
		expect(block).toContain('"build":')
		expect(block).toContain('"hidden": true')
	})

	it('selects openai-only agent block', () => {
		const block = buildAgentBlockJson(['openai'], sourceDir, 'opencode')
		expect(block).toContain('"planner":')
		expect(block).toContain('"model": "openai/gpt-6-sol"')
	})

	it('selects mixed agent block for openai+github-copilot', () => {
		const block = buildAgentBlockJson(
			['openai', 'github-copilot'],
			sourceDir,
			'opencode',
		)
		expect(block).toContain('"planner":')
	})

	it('selects github-copilot-only agent block', () => {
		const block = buildAgentBlockJson(
			['github-copilot'],
			sourceDir,
			'opencode',
		)
		expect(block).toContain('"planner":')
	})

	it('selects openai-compatible-only agent block', () => {
		const block = buildAgentBlockJson(
			['openai-compatible'],
			sourceDir,
			'opencode',
		)
		expect(block).toContain('"planner":')
		expect(block).toContain('"model": "openai-compatible/kimi-k2.6"')
		expect(block).toContain('"model": "openai-compatible/kimi-k2.5"')
		expect(block).toContain('"steps": 16')
		expect(block).not.toContain('"model": "openai/')
	})

	it('selects opencode-go+openai-compatible combo agent block', () => {
		const block = buildAgentBlockJson(
			['opencode-go', 'openai-compatible'],
			sourceDir,
			'opencode',
		)
		expect(block).toContain('"planner":')
		expect(block).toContain('"model": "opencode-go/glm-5.3-flash"')
		expect(block).toContain('"steps": 16')
		expect(block).not.toContain('"model": "openai/')
	})

	it('returns kilocode hidden agents for kilocode runtime', () => {
		const block = buildAgentBlockJson(['openai'], sourceDir, 'kilocode')
		expect(block).toContain('"plan":')
		expect(block).toContain('"general":')
		expect(block).toContain('"explore":')
		expect(block).toContain('"debug":')
		expect(block).toContain('"orchestrator":')
		expect(block).toContain('"ask":')
		expect(block).toContain('"hidden": true')
		expect(block).not.toContain('"build":')
	})

	it('returns opencode hidden agents for opencode runtime', () => {
		const block = buildAgentBlockJson(['openai'], sourceDir, 'opencode')
		expect(block).toContain('"build":')
		expect(block).toContain('"general":')
		expect(block).toContain('"explore":')
		expect(block).toContain('"plan":')
		expect(block).toContain('"hidden": true')
		expect(block).not.toContain('"ask":')
	})
})

describe('agent block step floors', () => {
	const agentBlockFragments = [
		'balanced-github-copilot-only-agent-block.jsonc',
		'balanced-openai-only-agent-block.jsonc',
		'balanced-openai-github-copilot-agent-block.jsonc',
		'balanced-opencode-go-only-agent-block.jsonc',
		'balanced-opencode-go-openai-compatible-agent-block.jsonc',
		'free-tier-agent-block.jsonc',
		'balanced-openai-compatible-only-agent-block.jsonc',
	]

	it.each(agentBlockFragments)(
		'gives code at least 16 steps in %s',
		(file) => {
			const fragment = readFragment(sourceDir, `agents/${file}`)
			const parsed = JSON.parse(`{${fragment}}`)
			expect(parsed.agent.code.steps).toBeGreaterThanOrEqual(16)
		},
	)

	it('keeps openai-compatible-only code model on kimi-k2.5', () => {
		const fragment = readFragment(
			sourceDir,
			'agents/balanced-openai-compatible-only-agent-block.jsonc',
		)
		const parsed = JSON.parse(`{${fragment}}`)
		expect(parsed.agent.code.model).toBe('openai-compatible/kimi-k2.5')
	})
})

describe('generateOpenCodeJsonc', () => {
	it('generates free-tier opencode config with hidden agent entries', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['free-tier']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual(['opencode'])
		expect(config).not.toHaveProperty('model')
		expect(config).not.toHaveProperty('small_model')
		expect(config.providers['opencode']).toBeDefined()
		expect(config.agents['build']).toEqual({ hidden: true })
		expect(content).toContain(
			'"$schema": "https://opencode.ai/config.json"',
		)
	})

	it('generates openai-only config', () => {
		const content = generateOpenCodeJsonc(makeOpts('opencode', ['openai']))
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual(['opencode', 'openai'])
		expect(config.model).toBe('openai/gpt-6-sol')
		expect(config.small_model).toBe('openai/gpt-5.6-luna')
		expect(config.agents['planner']).toBeDefined()
		// Built-in providers keep only V2-accepted fields.
		expect(config.providers['openai']['models']).toHaveProperty('gpt-6-sol')
		expect(config.providers['openai']).not.toHaveProperty('npm')
		expect(config.providers['openai']).not.toHaveProperty('options')
		expect(config.agents['planner']['model']).toBe('openai/gpt-6-sol')
	})

	it('generates github-copilot-only config', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['github-copilot']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual(['opencode', 'github-copilot'])
		expect(config.model).toBe('github-copilot/gpt-5.4')
		expect(config.small_model).toBe('github-copilot/gpt-5.3-codex')
	})

	it('generates openai+github-copilot mixed config', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['openai', 'github-copilot']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual([
			'opencode',
			'openai',
			'github-copilot',
		])
		expect(config.model).toBe('openai/gpt-6-sol')
		expect(config.small_model).toBe('github-copilot/gemini-3.5-flash')
	})

	it('generates opencode-go-only config', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['opencode-go']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual(['opencode', 'opencode-go'])
		expect(config.model).toBe('opencode-go/deepseek-v4.1-flash')
		expect(config.small_model).toBe(
			'opencode-go/muse-spark-1.3-contributor',
		)
		// Model `id` -> `modelID`, model `options` -> `settings`.
		const glm = config.providers['opencode-go']['models'][
			'glm-5.3-flash'
		] as Record<string, unknown>
		expect(glm['settings']).toEqual({ reasoningEffort: 'medium' })
		expect(glm).not.toHaveProperty('id')
		expect(glm).not.toHaveProperty('options')
	})

	it('generates openai-compatible-only config', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['openai-compatible']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual([
			'opencode',
			'openai-compatible',
		])
		expect(config.model).toBe('openai-compatible/kimi-k2.6')
		expect(config.small_model).toBe('openai-compatible/kimi-k2.5')
		const provider = config.providers['openai-compatible'] as Record<
			string,
			unknown
		>
		// npm -> package with aisdk: prefix; options -> settings/headers.
		expect(provider['package']).toBe('aisdk:@ai-sdk/openai-compatible')
		expect(provider['settings']).toEqual({
			baseURL: '${OPENAI_BASE_URL}',
		})
		expect(provider['headers']).toEqual({
			'Content-Type': 'application/json',
		})
		expect(provider).not.toHaveProperty('npm')
		expect(provider).not.toHaveProperty('options')
		// Model `id` -> `modelID`; `name`/`limit` preserved.
		const kimi = provider['models']['kimi-k2.6'] as Record<string, unknown>
		expect(kimi['modelID']).toBe('laberit-ai-preview')
		expect(kimi['name']).toBe('Kimi K2.6')
		expect(kimi['limit']).toEqual({ context: 262144, output: 16384 })
		expect(kimi).not.toHaveProperty('id')
	})

	it('generates opencode-go+openai-compatible combo config', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['opencode-go', 'openai-compatible']),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.enabled_providers).toEqual([
			'opencode',
			'opencode-go',
			'openai-compatible',
		])
		expect(config.model).toBe('opencode-go/deepseek-v4.1-flash')
		expect(config.small_model).toBe(
			'opencode-go/muse-spark-1.3-contributor',
		)
		expect(config.providers['opencode-go']).toBeDefined()
		expect(config.providers['openai-compatible']).toBeDefined()
		expect(
			config.providers['opencode-go']['models'][
				'muse-spark-1.3-contributor'
			],
		).toBeDefined()
	})

	it('uses kilocode schema for kilocode runtime', () => {
		const content = generateOpenCodeJsonc(makeOpts('kilocode', ['openai']))
		expect(content).toContain(
			'"$schema": "https://app.kilo.ai/config.json"',
		)
		expect(content).toContain('"enabled_providers": ["openai"]')
	})

	it('generates kilocode config with kilocode hidden agents', () => {
		const content = generateOpenCodeJsonc(makeOpts('kilocode', ['openai']))
		expect(content).toContain('"plan":')
		expect(content).toContain('"general":')
		expect(content).toContain('"explore":')
		expect(content).toContain('"debug":')
		expect(content).toContain('"orchestrator":')
		expect(content).toContain('"ask":')
		expect(content).toContain('"hidden": true')
		expect(content).not.toContain('"build":')
	})

	it('generates the exact kilocode V1 output', () => {
		const content = generateOpenCodeJsonc(makeOpts('kilocode', ['openai']))
		expect(content).toBe(`// Generated by wayforge bootstrap
{
  "$schema": "https://app.kilo.ai/config.json",
  "enabled_providers": ["openai"],
  "model": "openai/gpt-6-sol",
  "small_model": "openai/gpt-5.6-luna",
  "default_agent": "planner",
  "share": "disabled",
  "agent": {
    "planner": {
      "model": "openai/gpt-6-sol",
      "steps": 20
    },
    "delivery": {
      "model": "openai/gpt-6-luna",
      "steps": 20
    },
    "research": {
      "model": "openai/gpt-5.6-luna",
      "steps": 15
    },
    "code": {
      "model": "openai/gpt-5.6-terra",
      "steps": 16
    },
    "troubleshooter": {
      "model": "openai/gpt-6-sol",
      "steps": 10
    },
    "architect": {
      "model": "openai/gpt-6-sol",
      "steps": 10
    },
    "plan": {
      "hidden": true
    },
    "general": {
      "hidden": true
    },
    "explore": {
      "hidden": true
    },
    "debug": {
      "hidden": true
    },
    "orchestrator": {
      "hidden": true
    },
    "ask": {
      "hidden": true
    }
  },
  "provider": {
    "openai": {
      "models": {
        "gpt-6-sol": {
          "options": {
            "reasoningEffort": "medium",
            "textVerbosity": "medium"
          }
        },
        "gpt-6-luna": {
          "options": {
            "reasoningEffort": "low",
            "textVerbosity": "low"
          }
        },
        "gpt-5.6-terra": {
          "options": {
            "reasoningEffort": "low",
            "textVerbosity": "low"
          }
        },
        "gpt-5.6-luna": {
          "options": {
            "reasoningEffort": "low",
            "textVerbosity": "low"
          }
        }
      }
    }
  },
  "plugin": ["./.agents/plugins/ponytail/ponytail.mjs"],
  "skills": { "paths": ["./.agents/skills"] },
  "permission": {
    "skill": {
      "*": "allow"
    }
  }
}
`)
	})

	it('applies model overrides', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['openai'], {
				modelOverride: 'openai/gpt-5.4',
				smallModelOverride: 'openai/gpt-5.4-mini',
			}),
		)
		const config = expectOpenCodeV2Shape(content)
		expect(config.model).toBe('openai/gpt-5.4')
		expect(config.small_model).toBe('openai/gpt-5.4-mini')
	})

	it('applies model overrides even for free-tier (validation happens upstream)', () => {
		const content = generateOpenCodeJsonc(
			makeOpts('opencode', ['free-tier'], {
				modelOverride: 'openai/gpt-5.5',
				smallModelOverride: 'openai/gpt-5.4-mini',
			}),
		)
		// Overrides are applied by generateOpenCodeJsonc.
		// validateModelOverride() should be called BEFORE generation to reject
		// overrides from non-enabled providers (Phase 4 install command).
		const config = expectOpenCodeV2Shape(content)
		expect(config.model).toBe('openai/gpt-5.5')
		expect(config.small_model).toBe('openai/gpt-5.4-mini')
	})

	it('exits when free-tier is combined with kilocode runtime', () => {
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
			throw new Error('process.exit')
		})
		expect(() =>
			generateOpenCodeJsonc(makeOpts('kilocode', ['free-tier'])),
		).toThrow('process.exit')
		exitSpy.mockRestore()
	})

	for (const runtime of RUNTIMES) {
		it(`emits no env/file references for ${runtime} across all providers`, () => {
			// Generation concatenates per-provider fragments, so one combination
			// containing every fragment (including openai-compatible) guards the
			// global invariant.
			const content = generateOpenCodeJsonc(
				makeOpts(runtime, [
					'openai',
					'github-copilot',
					'openai-compatible',
					'opencode-go',
				]),
			)
			expect(content).not.toContain('{env:')
			expect(content).not.toContain('{file:')
			// Strip the single-line generated header comment, then the rest must
			// parse as strict JSON (no JSONC comments/refs leaked into output).
			const json = content.slice(content.indexOf('\n') + 1)
			expect(() => JSON.parse(json)).not.toThrow()
		})
	}
})

describe('syncGeneratedOpenCodeJsonc', () => {
	let tmpDir: string
	let repo: string

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayforge-cfg-test-'))
		repo = path.join(tmpDir, 'repo')
		fs.mkdirpSync(repo)
	})

	afterEach(() => {
		fs.removeSync(tmpDir)
	})

	it('writes opencode.jsonc for opencode runtime', () => {
		syncGeneratedOpenCodeJsonc(
			repo,
			'opencode',
			makeOpts('opencode', ['free-tier']),
			makeCtx(),
		)
		const dst = path.join(repo, 'opencode.jsonc')
		expect(fs.pathExistsSync(dst)).toBe(true)
		const content = fs.readFileSync(dst, 'utf8')
		expect(content).toContain('// Generated by wayforge bootstrap')
		expect(content).toContain('"opencode": {')
		const parsed = parseGeneratedConfig(content) as Record<string, unknown>
		expect(parsed.plugins).toEqual([
			'./.agents/plugins/ponytail',
			'./.agents/plugins/wayforge-commands',
		])
		expect(parsed.skills).toEqual(['./.agents/skills'])
	})

	it('writes kilo.jsonc for kilocode runtime', () => {
		syncGeneratedOpenCodeJsonc(
			repo,
			'kilocode',
			makeOpts('kilocode', ['openai']),
			makeCtx(),
		)
		const dst = path.join(repo, 'kilo.jsonc')
		expect(fs.pathExistsSync(dst)).toBe(true)
		const content = fs.readFileSync(dst, 'utf8')
		expect(content).toContain('// Generated by wayforge bootstrap')
		expect(content).toContain('"skills": { "paths": ["./.agents/skills"] }')
	})

	it('writes a missing target config without force when the other runtime config exists', () => {
		fs.writeFileSync(path.join(repo, 'opencode.jsonc'), 'existing')
		syncGeneratedOpenCodeJsonc(
			repo,
			'kilocode',
			makeOpts('kilocode', ['openai']),
			makeCtx(),
		)
		const dst = path.join(repo, 'kilo.jsonc')
		expect(fs.pathExistsSync(dst)).toBe(true)
		expect(fs.readFileSync(dst, 'utf8')).toContain(
			'// Generated by wayforge bootstrap',
		)
		expect(fs.readFileSync(path.join(repo, 'opencode.jsonc'), 'utf8')).toBe(
			'existing',
		)
	})

	it('skips existing file without force', () => {
		const dst = path.join(repo, 'opencode.jsonc')
		fs.writeFileSync(dst, 'existing')
		syncGeneratedOpenCodeJsonc(
			repo,
			'opencode',
			makeOpts('opencode', ['free-tier']),
			makeCtx(),
		)
		expect(fs.readFileSync(dst, 'utf8')).toBe('existing')
	})

	it('overwrites existing file with force', () => {
		const dst = path.join(repo, 'opencode.jsonc')
		fs.writeFileSync(dst, 'existing')
		syncGeneratedOpenCodeJsonc(
			repo,
			'opencode',
			makeOpts('opencode', ['free-tier']),
			makeCtx(false, true),
		)
		const content = fs.readFileSync(dst, 'utf8')
		expect(content).toContain('// Generated by wayforge bootstrap')
	})

	it.skipIf(!canSymlink)('skips existing symlink without force', () => {
		const dst = path.join(repo, 'opencode.jsonc')
		fs.writeFileSync(path.join(tmpDir, 'target.jsonc'), 'symlink-target')
		fs.symlinkSync(path.join(tmpDir, 'target.jsonc'), dst)
		syncGeneratedOpenCodeJsonc(
			repo,
			'opencode',
			makeOpts('opencode', ['free-tier']),
			makeCtx(),
		)
		expect(fs.readlinkSync(dst)).toBe(path.join(tmpDir, 'target.jsonc'))
	})

	it.skipIf(!canSymlink)('replaces existing symlink with force', () => {
		const dst = path.join(repo, 'opencode.jsonc')
		fs.writeFileSync(path.join(tmpDir, 'target.jsonc'), 'symlink-target')
		fs.symlinkSync(path.join(tmpDir, 'target.jsonc'), dst)
		syncGeneratedOpenCodeJsonc(
			repo,
			'opencode',
			makeOpts('opencode', ['free-tier']),
			makeCtx(false, true),
		)
		expect(fs.pathExistsSync(dst)).toBe(true)
		expect(fs.lstatSync(dst).isSymbolicLink()).toBe(false)
		const content = fs.readFileSync(dst, 'utf8')
		expect(content).toContain('// Generated by wayforge bootstrap')
	})
})

describe('isRuntimeConfigStale', () => {
	let tmpDir: string

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wayforge-stale-test-'))
	})

	afterEach(() => {
		fs.removeSync(tmpDir)
	})

	function writeManagedConfig(content: string): string {
		const file = path.join(tmpDir, 'config.jsonc')
		fs.writeFileSync(file, `// Generated by wayforge bootstrap\n${content}`)
		return file
	}

	const V2_CONFIG = `{
  "agents": {},
  "providers": {},
  "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands"],
  "permissions": {},
  "skills": []
}`

	it('returns false for a missing file for both runtimes', () => {
		const missing = path.join(tmpDir, 'missing.jsonc')
		expect(isRuntimeConfigStale('opencode', missing)).toBe(false)
		expect(isRuntimeConfigStale('kilocode', missing)).toBe(false)
	})

	it('returns false for a non-managed file for both runtimes', () => {
		const file = path.join(tmpDir, 'unmanaged.jsonc')
		fs.writeFileSync(file, `{ "agents": {} }`)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
		expect(isRuntimeConfigStale('kilocode', file)).toBe(false)
	})

	it('returns true for a managed opencode config containing .opencode/', () => {
		const file = writeManagedConfig(
			`{ "plugin": ["./.opencode/plugins/ponytail"] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true for a managed opencode config without skills', () => {
		const file = writeManagedConfig(`{ "agents": {} }`)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns false for a complete V2-shaped opencode config', () => {
		const file = writeManagedConfig(V2_CONFIG)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
	})

	for (const key of ['agents', 'providers', 'plugins', 'permissions']) {
		it(`returns true when opencode config is missing "${key}"`, () => {
			const keys = [
				'agents',
				'providers',
				'plugins',
				'permissions',
			].filter((k) => k !== key)
			const body = keys
				.map((k) => (k === 'plugins' ? `"${k}": []` : `"${k}": {}`))
				.join(', ')
			const file = writeManagedConfig(`{ ${body}, "skills": [] }`)
			expect(isRuntimeConfigStale('opencode', file)).toBe(true)
		})
	}

	for (const key of ['agent', 'provider', 'plugin', 'permission']) {
		it(`returns true when opencode config has singular "${key}"`, () => {
			const file = writeManagedConfig(`{ "${key}": {}, "skills": [] }`)
			expect(isRuntimeConfigStale('opencode', file)).toBe(true)
		})
	}

	it('does not flag plural keys as singular keys', () => {
		const file = writeManagedConfig(
			`{ "permissions": {}, "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands"], "agents": {}, "providers": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
	})

	it('returns false for a managed kilo V1-shaped config', () => {
		const file = writeManagedConfig(
			`{ "agent": {}, "provider": {}, "plugin": [], "permission": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('kilocode', file)).toBe(false)
	})

	it('returns true for a managed kilo config containing .opencode/', () => {
		const file = writeManagedConfig(
			`{ "plugin": ["./.opencode/plugins/ponytail"], "skills": [] }`,
		)
		expect(isRuntimeConfigStale('kilocode', file)).toBe(true)
	})

	it('returns true for a managed kilo config without skills', () => {
		const file = writeManagedConfig(`{ "agent": {} }`)
		expect(isRuntimeConfigStale('kilocode', file)).toBe(true)
	})

	it('does not flag a nested permission key inside the agents block', () => {
		const file = writeManagedConfig(
			`{ "agents": { "permission": {} }, "providers": {}, "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands"], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
	})

	it('does not flag a string value containing the permission key text', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands"], "permissions": {}, "skills": [], "note": "legacy \\"permission\\": key" }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
	})

	it('returns true when opencode plugins list is empty', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": [], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true when opencode plugins list has only the ponytail entry', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": ["./.agents/plugins/ponytail"], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns false when opencode plugins list has both default entries', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands"], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(false)
	})

	it('returns true when a default plugins list also contains a non-string entry', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": ["./.agents/plugins/ponytail", "./.agents/plugins/wayforge-commands", 42], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true for unparsable managed JSON containing "skills"', () => {
		const file = writeManagedConfig(`{ "skills": [], "agents": {}`)
		expect(() => isRuntimeConfigStale('opencode', file)).not.toThrow()
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true for trailing comment after valid V2 JSON', () => {
		const file = writeManagedConfig(`${V2_CONFIG}\n// trailing comment`)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true for non-object JSON containing "skills"', () => {
		for (const content of [`["skills"]`, `"skills"`]) {
			const file = writeManagedConfig(content)
			expect(() => isRuntimeConfigStale('opencode', file)).not.toThrow()
			expect(isRuntimeConfigStale('opencode', file)).toBe(true)
		}
	})

	it('returns true for non-object JSON literals like null, true, and numbers', () => {
		for (const content of [`null`, `true`, `42`]) {
			const file = writeManagedConfig(content)
			expect(() => isRuntimeConfigStale('opencode', file)).not.toThrow()
			expect(isRuntimeConfigStale('opencode', file)).toBe(true)
		}
	})

	it('returns true when plugins is not an array', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": {}, "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true when plugins entries are not strings', () => {
		const file = writeManagedConfig(
			`{ "agents": {}, "providers": {}, "plugins": [{ "name": "ponytail" }], "permissions": {}, "skills": [] }`,
		)
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})

	it('returns true for a header-only managed file', () => {
		const file = writeManagedConfig('')
		expect(isRuntimeConfigStale('opencode', file)).toBe(true)
	})
})
