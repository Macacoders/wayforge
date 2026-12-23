import {
  applyCommandMode,
  applyMode,
  getMode,
} from "./ponytail-config.js";
import { buildInstructions, HEADING } from "./ponytail-instructions.js";

export async function server() {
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

    "experimental.chat.system.transform": async (input, output) => {
      try {
        const instructions = buildInstructions(getMode(input?.sessionID));
        if (!instructions) {
          return;
        }

        const system = output?.system;
        if (!Array.isArray(system)) {
          return;
        }

        if (
          system.some(
            (part) =>
              typeof part === "string" && part.includes(HEADING),
          )
        ) {
          return;
        }

        system.push(instructions);
      } catch {
        // ignore transform errors
      }
    },

    "command.execute.before": async (input) => {
      try {
        // Official V1 hook contract passes the command name and arguments
        // separately: { command: "ponytail", arguments: "lite", sessionID }.
        if (input?.command === "ponytail") {
          applyMode(
            typeof input?.arguments === "string" ? input.arguments : "",
            input?.sessionID,
          );
          return;
        }
        // Raw-text fork/fallback: some hosts pass the full command text.
        if (
          typeof input?.command === "string" &&
          input.command.startsWith("/ponytail ")
        ) {
          applyCommandMode(input.command, input.sessionID);
        }
      } catch {
        // ignore command hook errors
      }
    },
  };
}
