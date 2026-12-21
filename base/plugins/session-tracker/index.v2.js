import { Plugin } from "@opencode/plugin";
import { renderTable } from "../lib/render-table.js";

// OpenCode 2.x entrypoint (V2 plugin SDK). Mirrors V1 index.js semantics
// (token_summary tool + usage/command accounting) without zod: tool args are
// plain JSON Schema objects. The V1 helpers below are duplicated on purpose —
// V1 index.js must stay
// untouched (Kilo/V1 consumers keep it until #277 retires the V1 line).
// ponytail: debt — V2 helpers duplicate frozen V1 index.js; extract shared
// pure helpers when #277 retires the V1 line.

/**
 * In-memory session tracker.
 *
 * Each session keeps:
 *  - per-agent token totals (input, output, reasoning, cache read/write, cost)
 *  - per-tool invocation counts
 *  - per-command (shell) invocation counts
 */
const sessions = new Map();

/** Pending agent name per session, populated by the "context" session hook. */
const pendingAgent = new Map();

function getSession(sessionID) {
  let session = sessions.get(sessionID);
  if (!session) {
    session = {
      agents: new Map(),
      tools: new Map(),
      commands: new Map(),
    };
    sessions.set(sessionID, session);
  }
  return session;
}

function getAgent(session, agent) {
  const key = agent || "unknown";
  let record = session.agents.get(key);
  if (!record) {
    record = {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    };
    session.agents.set(key, record);
  }
  return record;
}

function accumulateTokens(session, agent, tokens = {}, cost = 0) {
  const cache = tokens.cache || {};
  const record = getAgent(session, agent);
  record.input += tokens.input || 0;
  record.output += tokens.output || 0;
  record.reasoning += tokens.reasoning || 0;
  record.cacheRead += cache.read || 0;
  record.cacheWrite += cache.write || 0;
  record.cost += typeof cost === "number" ? cost : 0;
}

function agentTotal(record) {
  return (
    record.input +
    record.output +
    record.reasoning +
    record.cacheRead +
    record.cacheWrite
  );
}

function sessionTotal(session) {
  let total = 0;
  for (const record of session.agents.values()) {
    total += agentTotal(record);
  }
  return total;
}

function sessionCost(session) {
  let cost = 0;
  for (const record of session.agents.values()) {
    cost += record.cost;
  }
  return cost;
}

function sortByCountDescThenName(map) {
  return [...map.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });
}

function formatCurrency(value) {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 6,
    maximumFractionDigits: 6,
  });
}

function renderSummary(sessionID, session) {
  if (session.agents.size === 0) {
    return `## Session Token Summary\n\nNo token usage recorded for this session.`;
  }

  const total = sessionTotal(session);
  const cost = sessionCost(session);

  const agentRows = [];
  for (const [name, record] of session.agents) {
    const agentTokens = agentTotal(record);
    const pct = total > 0 ? ((agentTokens / total) * 100).toFixed(1) : "0.0";
    const cache = record.cacheRead + record.cacheWrite;
    agentRows.push([
      name,
      record.input.toLocaleString(),
      record.output.toLocaleString(),
      record.reasoning.toLocaleString(),
      `${cache.toLocaleString()} (${record.cacheRead.toLocaleString()} read / ${record.cacheWrite.toLocaleString()} write)`,
      agentTokens.toLocaleString(),
      `${pct}%`,
    ]);
  }

  // Sort agents by token total descending, then by name.
  agentRows.sort((a, b) => {
    const totalA = parseInt(a[5].replace(/,/g, ""), 10);
    const totalB = parseInt(b[5].replace(/,/g, ""), 10);
    if (totalB !== totalA) return totalB - totalA;
    return a[0].localeCompare(b[0]);
  });

  const toolRows = sortByCountDescThenName(session.tools).map(([name, count]) => [
    name,
    count.toLocaleString(),
  ]);

  const commandRows = sortByCountDescThenName(session.commands).map(
    ([name, count]) => [name, count.toLocaleString()],
  );

  const parts = [
    "## Session Token Summary",
    "",
    `**Session ID:** ${sessionID}`,
    "",
    `**Total tokens:** ${total.toLocaleString()}`,
    "",
    "### Token breakdown by agent",
    "",
    renderTable(
      ["Agent", "Input", "Output", "Reasoning", "Cache", "Total", "%"],
      agentRows,
    ),
    "",
    `**Estimated cost:** $${formatCurrency(cost)}`,
    "",
    "### Tool invocations",
    "",
  ];

  if (toolRows.length > 0) {
    parts.push(renderTable(["Tool", "Invocations"], toolRows));
  } else {
    parts.push("No tool invocations recorded.");
  }

  parts.push("", "### Command invocations", "");

  if (commandRows.length > 0) {
    parts.push(renderTable(["Command", "Invocations"], commandRows));
  } else {
    parts.push("No command invocations recorded.");
  }

  return parts.join("\n");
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
        const session = getSession(event.sessionID);
        session.commands.set(
          wayforgeCommand,
          (session.commands.get(wayforgeCommand) || 0) + 1,
        );
        return;
      }
      const text = event?.prompt?.text || "";
      const match = /^\/([^\s/]+)/.exec(text);
      if (event?.sessionID && match) {
        const session = getSession(event.sessionID);
        session.commands.set(
          match[1],
          (session.commands.get(match[1]) || 0) + 1,
        );
      }
    });

    // Accumulate token usage from session events.
    const controller = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          signal: controller.signal,
        })) {
          const data = event?.data;
          const sessionID = data?.sessionID;
          if (!sessionID) continue;
          if (event.type === "session.step.ended" && data.tokens) {
            const agent = pendingAgent.get(sessionID) || "unknown";
            accumulateTokens(getSession(sessionID), agent, data.tokens, data.cost);
          }
        }
      } catch {
        // Aborted or stream errors are expected on unload.
      }
    })();

    return () => controller.abort();
  },
});
