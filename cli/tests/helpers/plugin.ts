import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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
