import { Plugin } from "@opencode/plugin";
import { getMode, setMode, isValidMode } from "./ponytail-config.js";
import { buildInstructions } from "./ponytail-instructions.js";

const HEADING = "Ponytail Reuse-First Discipline";
const MODE_RE = /^\/ponytail\s+(lite|full|ultra|off)\b/;

// Hook event shapes per OpenCode 2.x plugin docs:
// - "context" event exposes a mutable `system: SystemPart[]` array.
// - "prompt" event exposes the prompt text at `event.prompt.text` and, for
//   commands registered by the wayforge-commands plugin, prompt-admission
//   metadata at `event.metadata.wayforge.{command,arguments}`.
// Mode selection prefers the metadata contract (wayforge-commands V2) and
// falls back to a raw leading `/ponytail <mode>` in the prompt text.
export default Plugin.define({
  id: "wayforge.ponytail",
  async setup(ctx) {
    try {
      const session = ctx && ctx.session;
      if (session && typeof session.hook === "function") {
        await session.hook("context", async (event) => {
          try {
            const mode = getMode();
            if (mode === "off") {
              return;
            }

            const instructions = buildInstructions(mode);
            if (!instructions) {
              return;
            }

            const system = event && event.system;
            if (!Array.isArray(system)) {
              return;
            }

            const already = system.some(
              (part) => part && part.text && part.text.includes(HEADING),
            );
            if (already) {
              return;
            }

            system.push({ type: "text", text: instructions });
          } catch {
            // ignore context hook errors
          }
        });

        await session.hook("prompt", async (event) => {
          try {
            // Metadata path: commands submitted by wayforge-commands carry
            // { wayforge: { command, arguments } } on the prompt admission.
            const wayforge = event && event.metadata && event.metadata.wayforge;
            if (wayforge && wayforge.command === "ponytail") {
              const args =
                typeof wayforge.arguments === "string"
                  ? wayforge.arguments
                  : "";
              const metaMatch = /^(lite|full|ultra|off)\b/.exec(args.trim());
              if (metaMatch && isValidMode(metaMatch[1])) {
                setMode(metaMatch[1]);
              }
              return;
            }

            // Raw fallback: a leading /ponytail <mode> in the prompt text.
            const text =
              (event && event.prompt && event.prompt.text) ||
              (event && event.text) ||
              "";
            const match = text.match(MODE_RE);
            if (match && isValidMode(match[1])) {
              setMode(match[1]);
            }
          } catch {
            // ignore prompt hook errors
          }
        });
      }
    } catch {
      // ignore setup errors; plugin stays non-fatal
    }
    return {};
  },
});
