import { Plugin } from "@opencode/plugin";
import { createNotifier } from "./core.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics:
// fire-and-forget update check on session.created, gated by the affirmative
// WAYFORGE_UPDATE_CHECK env var inside core.js. Limitation: the V2 server
// plugin context has no toast surface, so the notifier runs with client: null
// (toast delivery is unavailable; gate/cache/fetch/egress logic is unchanged).
export default Plugin.define({
  id: "wayforge.update",
  async setup(ctx) {
    const notifier = createNotifier({ client: null });
    const controller = new AbortController();

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: controller.signal,
        })) {
          if (!event || event.type !== "session.created") continue;
          // Fire-and-forget: session creation must never wait on the network.
          // checkAndNotify swallows its own errors, so the promise is safe to
          // leave unobserved.
          void notifier.checkAndNotify();
        }
      } catch {
        // Aborted or stream errors are expected on unload.
      }
    })();

    return () => controller.abort();
  },
});
