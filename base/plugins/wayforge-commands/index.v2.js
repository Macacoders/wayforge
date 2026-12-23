import fs from "node:fs";
import path from "node:path";
import { Plugin } from "@opencode/plugin";

// OpenCode 2.x-only plugin (V2 plugin SDK). Registers the wayforge command
// templates installed under `<workspace>/.agents/commands/*.md` through the
// native `ctx.command.transform` API. No V1 entrypoint exists: commands are a
// V2 capability (Kilo/V1 consumers keep their own command projection).
//
// Command execution contract:
// - `$ARGUMENTS` in the template body is replaced with the raw arguments
//   (`prompt.text`); when the body has no placeholder, non-empty arguments are
//   appended after a blank line.
// - Frontmatter `agent:` switches the session agent before submitting.
// - Model precedence mirrors native OpenCode commands: frontmatter `model:`
//   (provider/model[#variant]) overrides the selected agent's configured model,
//   which overrides the current session model. The resolved model is applied
//   with `ctx.session.switchModel` before the prompt.
// - The submission carries `metadata.wayforge.{command,arguments}` so prompt
//   hooks (ponytail mode, session-tracker counting) can react without parsing
//   the rendered text. Files/agents/skills on the prompt are preserved via
//   spread of the incoming prompt.

/**
 * Minimal frontmatter parser for command templates. Only `description`,
 * `agent`, and optional `model` are consumed; no YAML dependency. Returns null
 * for malformed files so setup can skip them without crashing.
 *
 * @param {string} file - Absolute path to a `.md` command template.
 * @returns {{ name: string, description: string, agent: string, model: string, body: string } | null}
 */
export function parseTemplate(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const lines = raw.split("\n");
    if (lines[0]?.trim() !== "---") {
      return null;
    }
    const close = lines.findIndex(
      (line, index) => index > 0 && line.trim() === "---",
    );
    if (close === -1) {
      return null;
    }
    const data = {};
    for (const line of lines.slice(1, close)) {
      const match = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (match) {
        data[match[1]] = match[2].trim();
      }
    }
    const name = path.basename(file, ".md");
    const description = data.description;
    const body = lines.slice(close + 1).join("\n").trim();
    if (!name || !description || !body) {
      return null;
    }
    return {
      name,
      description,
      agent: data.agent || "",
      model: data.model || "",
      body,
    };
  } catch {
    return null;
  }
}

/**
 * Parse an OpenCode model reference (`provider/model[#variant]`) into the
 * Model.Ref shape used by `ctx.session.switchModel`. Returns null for invalid
 * values so malformed frontmatter never switches the session model.
 */
export function parseModelRef(value) {
  if (typeof value !== "string") return null;
  const match = /^([^/#]+)\/([^#]+?)(?:#([^#]+))?$/.exec(value.trim());
  if (!match) return null;
  const [, providerID, id, variant] = match;
  return modelRef(providerID, id, variant);
}

/** Build a Model.Ref, including `variant` only when non-empty. */
function modelRef(providerID, id, variant) {
  return variant ? { providerID, id, variant } : { providerID, id };
}

/** Normalize an agent's configured model to Model.Ref. */
function normalizeAgentModel(model) {
  if (!model || typeof model !== "object") return null;
  const { providerID, id, variant } = model;
  if (typeof providerID !== "string" || !providerID) return null;
  if (typeof id !== "string" || !id) return null;
  return modelRef(providerID, id, typeof variant === "string" ? variant : "");
}

/**
 * Resolve the command's model with native precedence: explicit frontmatter
 * `model:` (invalid values do not fall back), otherwise the configured model
 * of the command's `agent:`, otherwise null (keep the current session model).
 */
async function resolveCommandModel(ctx, template) {
  if (template.model) return parseModelRef(template.model);
  if (!template.agent || typeof ctx?.agent?.get !== "function") return null;
  try {
    const result = await ctx.agent.get({ agentID: template.agent });
    return normalizeAgentModel(result?.data?.model);
  } catch {
    return null;
  }
}

/**
 * Execute a registered command: render the template, optionally switch the
 * session agent and model, and submit the prompt with wayforge metadata
 * attached. Switch failures are isolated: a throwing `switchAgent` or
 * `switchModel` never prevents the prompt from being submitted. Non-fatal on
 * any error.
 */
async function executeCommand(ctx, template, context) {
  try {
    const sessionID = context?.sessionID;
    const prompt = context?.prompt || {};
    const delivery = context?.delivery;
    const rawArgs = typeof prompt.text === "string" ? prompt.text : "";

    let text;
    if (template.body.includes("$ARGUMENTS")) {
      text = template.body.replaceAll("$ARGUMENTS", rawArgs);
    } else if (rawArgs.trim()) {
      text = `${template.body}\n\n${rawArgs}`;
    } else {
      text = template.body;
    }

    const canSwitchModel =
      sessionID && typeof ctx?.session?.switchModel === "function";
    const model = canSwitchModel
      ? await resolveCommandModel(ctx, template)
      : null;

    if (template.agent && sessionID && ctx?.session?.switchAgent) {
      try {
        await ctx.session.switchAgent({ sessionID, agent: template.agent });
      } catch (error) {
        console.warn(
          `[wayforge-commands] switchAgent failed for ${template.name} (session ${sessionID})`,
          error,
        );
        // switch failures are isolated; continue with model switch and prompt
      }
    }

    if (model) {
      try {
        await ctx.session.switchModel({ sessionID, model });
      } catch (error) {
        console.warn(
          `[wayforge-commands] switchModel failed for ${template.name} (session ${sessionID})`,
          error,
        );
        // switch failures are isolated; continue with prompt submission
      }
    }

    if (sessionID && ctx?.session?.prompt) {
      // Merge pre-existing plain-object prompt metadata; wayforge key wins.
      const base =
        prompt.metadata &&
        typeof prompt.metadata === "object" &&
        !Array.isArray(prompt.metadata)
          ? prompt.metadata
          : {};
      await ctx.session.prompt({
        ...prompt,
        sessionID,
        text,
        delivery,
        metadata: {
          ...base,
          wayforge: { command: template.name, arguments: rawArgs },
        },
      });
    }
  } catch {
    // ignore command execution errors; stay non-fatal
  }
}

export default Plugin.define({
  id: "wayforge.commands",
  async setup(ctx) {
    try {
      const directory = ctx?.location?.directory;
      if (!directory || typeof ctx?.command?.transform !== "function") {
        return {};
      }

      const commandsDir = path.join(directory, ".agents", "commands");
      const files = fs.existsSync(commandsDir)
        ? fs
            .readdirSync(commandsDir)
            .filter((file) => file.endsWith(".md"))
            .sort()
        : [];

      await ctx.command.transform((editor) => {
        for (const file of files) {
          const template = parseTemplate(path.join(commandsDir, file));
          if (!template) {
            continue;
          }
          editor.add({
            name: template.name,
            description: template.description,
            execute: (context) => executeCommand(ctx, template, context),
          });
        }
      });
    } catch {
      // ignore setup errors; plugin stays non-fatal
    }
    return {};
  },
});
