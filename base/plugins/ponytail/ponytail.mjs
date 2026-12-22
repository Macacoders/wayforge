import { applyMode, getMode } from "./ponytail-config.js";
import { buildInstructions, HEADING } from "./ponytail-instructions.js";

export async function server(input) {
  const currentMode = getMode();

  return {
    config: async () => {
      try {
        return {
          skillsDir: "./.agents/skills",
        };
      } catch {
        return {};
      }
    },

    "experimental.chat.system.transform": async ({ system }) => {
      try {
        if (currentMode === "off") {
          return { system };
        }

        const instructions = buildInstructions(currentMode);
        if (!instructions) {
          return { system };
        }

        if (
          Array.isArray(system) &&
          system.some(
            (part) => part.text && part.text.includes(HEADING),
          )
        ) {
          return { system };
        }

        return {
          system: [
            ...system,
            { type: "text", text: instructions },
          ],
        };
      } catch {
        return { system };
      }
    },

    "command.execute.before": async (input, output) => {
      try {
        const match = (input.command || "").match(/^\/ponytail\s+(.*)$/);
        if (match) {
          applyMode(match[1]);
        }
      } catch {
        // ignore command hook errors
      }
    },
  };
}
