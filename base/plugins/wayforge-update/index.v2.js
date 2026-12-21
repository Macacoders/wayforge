import { Plugin } from "@opencode/plugin";
import { createNotifier } from "./core.js";
import { subscribeEvents } from "../lib/subscribe-events.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics:
// fire-and-forget update check on session.created, gated by the affirmative
// WAYFORGE_UPDATE_CHECK env var inside core.js. Limitation: the V2 server
// plugin context has no toast surface, so toast delivery is unavailable
// (gate/cache/fetch/egress logic is unchanged).
export default Plugin.define({
  id: "wayforge.update",
  async setup(ctx) {
    const notifier = createNotifier();

    return subscribeEvents(ctx, (event) => {
      if (event?.type !== "session.created") return;
      // Fire-and-forget: session creation must never wait on the network.
      // checkAndNotify swallows its own errors, so the promise is safe to
      // leave unobserved.
      void notifier.checkAndNotify();
    });
  },
});
