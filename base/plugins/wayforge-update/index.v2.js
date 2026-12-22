import { Plugin } from "@opencode/plugin";
import { buildToastMessage, createNotifier } from "./core.js";
import { UpdateRpc } from "./rpc.js";
import { subscribeEvents } from "../lib/subscribe-events.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). The server part owns gate, cache,
// and release fetch. Toast delivery is owned by the sibling TUI part (tui.js),
// which calls the `wayforge.update` RPC contract; on non-TUI hosts the check
// still runs and caches silently.
export default Plugin.define({
  id: "wayforge.update",
  async setup(ctx) {
    const notifier = createNotifier();

    let rpcRegistration;
    if (typeof ctx?.rpc?.register === "function") {
      try {
        rpcRegistration = await ctx.rpc.register(UpdateRpc, {
          async check() {
            const status = await notifier.check();
            const available = Boolean(
              status.updateAvailable &&
                status.latestVersion &&
                status.installedVersion,
            );
            return {
              updateAvailable: available,
              latestVersion: status.latestVersion ?? "",
              installedVersion: status.installedVersion ?? "",
              notifiedVersion: status.notifiedVersion ?? "",
              message: available
                ? buildToastMessage(
                    status.latestVersion,
                    status.installedVersion,
                  )
                : "",
            };
          },
          async ack(input) {
            const ok = await notifier.ack(
              typeof input?.version === "string" ? input.version : "",
            );
            return { ok };
          },
        });
      } catch {
        // RPC is unavailable on older hosts; the server check still works.
      }
    }

    const stop = subscribeEvents(ctx, (event) => {
      if (event?.type !== "session.created") return;
      // Fire-and-forget: session creation must never wait on the network.
      // check() warms the cache without claiming the toast was delivered.
      void notifier.check();
    });

    return () => {
      stop();
      try {
        void rpcRegistration?.dispose?.();
      } catch {
        // ignore RPC cleanup failures
      }
    };
  },
});
