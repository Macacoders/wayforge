import { Plugin } from "@opencode/plugin";
import { createSessionTracker } from "../lib/session-summary.js";
import { subscribeEvents } from "../lib/subscribe-events.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics
// (token_summary tool + usage/command accounting) without zod: tool args are
// plain JSON Schema objects.

const { getSession, accumulateTokens, renderSummary } = createSessionTracker();

/** Pending agent name per session, populated by the "context" session hook. */
const pendingAgent = new Map();

function countCommand(sessionID, name) {
  const session = getSession(sessionID);
  session.commands.set(name, (session.commands.get(name) || 0) + 1);
}

// Hook mapping per OpenCode 2.x plugin docs:
// - "chat.params" -> session "context" hook (readonly agent + sessionID).
// - "tool.execute.after" -> tool "execute.after" hook (tool name at event.tool).
// - "command.execute.before" -> session "prompt" hook. Commands submitted by
//   the wayforge-commands V2 plugin carry prompt-admission metadata at
//   `event.metadata.wayforge.command`; other commands are detected by a
//   leading `/name` in the prompt text (fallback only, so a prompt with both
//   metadata and a leading /name is counted once).
// - "event" -> ctx.event.subscribe; token usage comes from the
//   "session.step.ended" event (fires once per model request with cumulative
//   per-request tokens and cost).
export default Plugin.define({
  id: "wayforge.session-tracker",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "token_summary",
        description:
          "Return a structured token usage summary for the current session, including per-agent token totals, tool invocation counts, and command invocation counts.",
        options: { codemode: false },
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        async execute(_input, context) {
          const sessionID = context?.sessionID;
          const session = getSession(sessionID);
          return { content: renderSummary(sessionID, session) };
        },
      });
    });

    // Capture the active agent before each LLM call.
    await ctx.session.hook("context", async (event) => {
      if (event?.sessionID && event?.agent) {
        pendingAgent.set(event.sessionID, event.agent);
      }
    });

    // Count tool invocations.
    await ctx.tool.hook("execute.after", async (event) => {
      if (event?.sessionID && event?.tool) {
        const session = getSession(event.sessionID);
        session.tools.set(
          event.tool,
          (session.tools.get(event.tool) || 0) + 1,
        );
      }
    });

    // Count command invocations. Prefer prompt-admission metadata from the
    // wayforge-commands V2 plugin ({ wayforge: { command } }); fall back to a
    // leading /name in the prompt text only when metadata is absent, so a
    // prompt carrying both is counted once.
    await ctx.session.hook("prompt", async (event) => {
      const wayforgeCommand = event?.metadata?.wayforge?.command;
      if (event?.sessionID && wayforgeCommand) {
        countCommand(event.sessionID, wayforgeCommand);
        return;
      }
      const text = event?.prompt?.text || "";
      const match = /^\/([^\s/]+)/.exec(text);
      if (event?.sessionID && match) {
        countCommand(event.sessionID, match[1]);
      }
    });

    // Accumulate token usage from session events.
    return subscribeEvents(ctx, (event) => {
      const data = event?.data;
      const sessionID = data?.sessionID;
      if (!sessionID) return;
      if (event.type === "session.step.ended" && data.tokens) {
        const agent = pendingAgent.get(sessionID) || "unknown";
        accumulateTokens(getSession(sessionID), agent, data.tokens, data.cost);
      }
    });
  },
});
