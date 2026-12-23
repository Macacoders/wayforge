import { Plugin } from "@opencode/plugin";
import {
  applyCommandMode,
  applyMode,
  clearMode,
  getMode,
} from "./ponytail-config.js";
import { buildInstructions, HEADING } from "./ponytail-instructions.js";
import { subscribeEvents } from "../lib/subscribe-events.js";

/** Wrap a hook body so plugin errors never reach the host. */
function safeHook(fn) {
  return async (event) => {
    try {
      await fn(event);
    } catch {
      // ignore hook errors; plugin stays non-fatal
    }
  };
}

// Hook event shapes per OpenCode 2.x plugin docs:
// - "context" event exposes a mutable `system: SystemPart[]` array.
// - "prompt" event exposes the prompt text at `event.prompt.text` and, for
//   commands registered by the wayforge-commands plugin, prompt-admission
//   metadata at `event.metadata.wayforge.{command,arguments}`.
// Both events carry the session identifier; mode overrides are scoped to that
// session in memory and never persisted. Mode selection prefers the metadata
// contract (wayforge-commands V2) and falls back to a raw leading
// `/ponytail <mode>` in the prompt text.
export default Plugin.define({
  id: "wayforge.ponytail",
  async setup(ctx) {
    const session = ctx?.session;
    if (!session || typeof session.hook !== "function") {
      return {};
    }

    try {
      await session.hook(
        "context",
        safeHook(async (event) => {
          const mode = getMode(event?.sessionID);
          const instructions = buildInstructions(mode);
          if (!instructions) return;

          const system = event?.system;
          if (!Array.isArray(system)) return;

          const already = system.some((part) =>
            part?.text?.includes(HEADING),
          );
          if (already) return;

          system.push({ type: "text", text: instructions });
        }),
      );

      await session.hook(
        "prompt",
        safeHook(async (event) => {
          // Metadata path: commands submitted by wayforge-commands carry
          // { wayforge: { command, arguments } } on the prompt admission.
          const wayforge = event?.metadata?.wayforge;
          if (wayforge?.command === "ponytail") {
            applyMode(
              typeof wayforge.arguments === "string"
                ? wayforge.arguments
                : "",
              event?.sessionID,
            );
            return;
          }

          // Raw fallback: a leading /ponytail <mode> in the prompt text.
          applyCommandMode(event?.prompt?.text, event?.sessionID);
        }),
      );

      const stopEvents = subscribeEvents(ctx, (event) => {
        if (event?.type !== "session.deleted") return;
        const data = event?.data;
        clearMode(data?.sessionID ?? data?.info?.id);
      });
      return stopEvents;
    } catch {
      // ignore setup errors; plugin stays non-fatal
    }
    return {};
  },
});
