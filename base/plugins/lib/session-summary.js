import { renderTable } from "./render-table.js";

export const TOKEN_SUMMARY_DESCRIPTION =
  "Return a structured token usage summary for the current session, including per-agent token totals, tool invocation counts, and command invocation counts.";

/**
 * Create a stateful session tracker shared by the V1 and V2 session-tracker
 * entrypoints. Each tracker keeps:
 *  - per-agent token totals (input, output, reasoning, cache read/write, cost)
 *  - per-tool invocation counts
 *  - per-command (shell) invocation counts
 */
export function createSessionTracker() {
  const sessions = new Map();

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

  /** Remove one session's accumulated state (session.deleted cleanup). */
  function deleteSession(sessionID) {
    if (sessionID) {
      sessions.delete(sessionID);
    }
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

  function countTool(session, tool) {
    session.tools.set(tool, (session.tools.get(tool) || 0) + 1);
  }

  function countCommand(session, command) {
    session.commands.set(command, (session.commands.get(command) || 0) + 1);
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

  function sortDescThenName(entries, sortValue) {
    return [...entries].sort(
      (a, b) => sortValue(b) - sortValue(a) || a[0].localeCompare(b[0]),
    );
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

    // Sort agents by token total descending, then by name.
    const agentRows = sortDescThenName(
      [...session.agents.entries()].map(([name, record]) => [
        name,
        record,
        agentTotal(record),
      ]),
      ([, , tokens]) => tokens,
    ).map(([name, record, tokens]) => {
      const pct = total > 0 ? ((tokens / total) * 100).toFixed(1) : "0.0";
      const cache = record.cacheRead + record.cacheWrite;
      return [
        name,
        record.input.toLocaleString(),
        record.output.toLocaleString(),
        record.reasoning.toLocaleString(),
        `${cache.toLocaleString()} (${record.cacheRead.toLocaleString()} read / ${record.cacheWrite.toLocaleString()} write)`,
        tokens.toLocaleString(),
        `${pct}%`,
      ];
    });

    const toolRows = sortDescThenName(
      session.tools.entries(),
      ([, count]) => count,
    ).map(([name, count]) => [name, count.toLocaleString()]);

    const commandRows = sortDescThenName(
      session.commands.entries(),
      ([, count]) => count,
    ).map(([name, count]) => [name, count.toLocaleString()]);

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

  return {
    getSession,
    deleteSession,
    accumulateTokens,
    countTool,
    countCommand,
    renderSummary,
  };
}
