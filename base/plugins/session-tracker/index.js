import { tool } from "@opencode-ai/plugin/tool";
import { createSessionTracker } from "../lib/session-summary.js";

const { getSession, accumulateTokens, renderSummary } = createSessionTracker();

/** Pending agent name per session, populated by `chat.params` hook. */
const pendingAgent = new Map();

export async function server(input) {
  return {
    tool: {
      token_summary: tool({
        description:
          "Return a structured token usage summary for the current session, including per-agent token totals, tool invocation counts, and command invocation counts.",
        args: tool.schema.object({}),
        async execute(args, ctx) {
          const sessionID = ctx.sessionID;
          const session = getSession(sessionID);
          return renderSummary(sessionID, session);
        },
      }),
    },
    // ── Hooks ───────────────────────────────────────────────────────
    event: async ({ event }) => {
      if (!event || !event.properties) return;
      const payload = event.properties;
      const { sessionID } = payload;
      if (!sessionID) return;

      const session = getSession(sessionID);

      switch (event.type) {
        // Capture agent from step-start events (may arrive as part updates)
        case "message.updated": {
          const info = payload.info;
          if (info?.role === "assistant" && info.tokens) {
            const agent = pendingAgent.get(sessionID) || info.agent || "unknown";
            accumulateTokens(session, agent, info.tokens, info.cost);
          }
          break;
        }
        case "message.part.updated": {
          const part = payload.part;
          // StepFinishPart has tokens and cost
          if (part?.type === "step-finish" && part.tokens) {
            const agent = pendingAgent.get(sessionID) || "unknown";
            accumulateTokens(session, agent, part.tokens, part.cost);
          }
          break;
        }
      }
    },

    // Capture agent before each LLM call
    "chat.params": async (input, output) => {
      if (input.agent && input.sessionID) {
        pendingAgent.set(input.sessionID, input.agent);
      }
    },

    // Count tool invocations
    "tool.execute.after": async (input, output) => {
      if (input.sessionID && input.tool) {
        const session = getSession(input.sessionID);
        session.tools.set(input.tool, (session.tools.get(input.tool) || 0) + 1);
      }
    },

    // Count command invocations
    "command.execute.before": async (input, output) => {
      if (input.sessionID && input.command) {
        const session = getSession(input.sessionID);
        session.commands.set(input.command, (session.commands.get(input.command) || 0) + 1);
      }
    },
  };
}
