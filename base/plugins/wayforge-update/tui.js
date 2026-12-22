import { Plugin } from "@opencode/plugin/tui";
import { UpdateRpc } from "./rpc.js";

// OpenCode 2.x TUI part of wayforge-update. The server part owns gate, cache,
// and release fetch; this part asks it for status over RPC and shows the
// one-time toast. Dedupe lives in durable TUI storage plus the server cache
// `notifiedVersion` (`ack`). RPC registrations are location-scoped, so calls
// forward the TUI's location when available.

const TOAST_TITLE = "wayforge update";

export default Plugin.define({
  id: "wayforge.update.tui",
  setup(context) {
    const client = context?.client;
    const toast = context?.ui?.toast;
    if (!client || typeof client.rpc !== "function" || typeof toast?.show !== "function") {
      return;
    }

    const rpc = client.rpc(UpdateRpc);
    const location =
      context.location ?? context.data?.location?.default?.();
    const callOptions = location ? { location } : undefined;

    let storedState = null;
    let setStoredState = null;
    if (typeof context?.storage?.store === "function") {
      try {
        const [state, update] = context.storage.store("notified", {
          initial: { version: "" },
        });
        storedState = state;
        setStoredState = update;
      } catch {
        // Storage is optional; the local fallback still dedupes in-process.
      }
    }

    let shownVersion = "";
    let inFlight = false;

    async function notify() {
      if (inFlight) return;
      inFlight = true;
      try {
        const status = await rpc.check({}, callOptions);
        const latest = status?.latestVersion;
        if (!status?.updateAvailable || !latest || !status?.installedVersion) {
          return;
        }
        if (
          status.notifiedVersion === latest ||
          shownVersion === latest ||
          storedState?.version === latest
        ) {
          return;
        }
        toast.show({
          title: TOAST_TITLE,
          message: status.message,
          variant: "info",
        });
        shownVersion = latest;
        if (setStoredState) {
          try {
            await setStoredState((draft) => {
              draft.version = latest;
            });
          } catch {
            // Persistence is best-effort; shownVersion prevents repeats.
          }
        }
        try {
          await rpc.ack({ version: latest }, callOptions);
        } catch {
          // The server cache ack is best-effort.
        }
      } catch {
        // Notifier failures must never break the TUI.
      } finally {
        inFlight = false;
      }
    }

    const stop =
      typeof context?.data?.on === "function"
        ? context.data.on("session.created", () => {
            void notify();
          })
        : undefined;

    void notify();

    return () => {
      try {
        stop?.();
      } catch {
        // ignore unsubscribe failures
      }
    };
  },
});
