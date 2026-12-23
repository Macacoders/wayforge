import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

/** Track temp dirs created by one test file and remove them in `cleanup`. */
export function createTempDirTracker(): {
	make(prefix: string): Promise<string>
	cleanup(): Promise<void>
} {
	const dirs: string[] = []
	return {
		async make(prefix) {
			const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
			dirs.push(dir)
			return dir
		},
		async cleanup() {
			const pending = dirs.splice(0)
			await Promise.all(
				pending.map((dir) => rm(dir, { recursive: true, force: true })),
			)
		},
	}
}

/** Fake event stream subscription for V2 plugin context mocks. */
export function makeEventSource(events: Array<unknown> = []) {
	const subscriptions: Array<{ signal?: AbortSignal }> = []
	const event = {
		subscribe: (options: { signal?: AbortSignal }) => {
			subscriptions.push(options)
			return (async function* () {
				for (const item of events) {
					yield item
				}
			})()
		},
	}
	return { event, subscriptions }
}

/** Point the ponytail state file at a temp home and clear its env override. */
export async function createPonytailHome(): Promise<string> {
	const home = await mkdtemp(path.join(os.tmpdir(), 'wayforge-ponytail-'))
	vi.spyOn(os, 'homedir').mockReturnValue(home)
	vi.stubEnv('PONYTAIL_DEFAULT_MODE', '')
	return home
}

/** Restore homedir/env stubs and remove the temp home. */
export async function destroyPonytailHome(home: string): Promise<void> {
	vi.mocked(os.homedir).mockRestore()
	vi.unstubAllEnvs()
	await rm(home, { recursive: true, force: true })
}
