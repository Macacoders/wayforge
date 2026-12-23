import { Rpc } from "@opencode/plugin/rpc";

/**
 * Server <-> TUI RPC contract for the wayforge update notifier (OpenCode 2.x).
 *
 * The server part (index.v2.js) registers handlers for `check`/`ack`; the TUI
 * part (tui.js) calls them and owns toast display. Registrations are
 * location-scoped, so TUI calls must pass their location.
 */
export const UpdateRpc = Rpc.define({
  id: "wayforge.update",
  methods: {
    check: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          updateAvailable: { type: "boolean" },
          latestVersion: { type: "string" },
          installedVersion: { type: "string" },
          notifiedVersion: { type: "string" },
          message: { type: "string" },
        },
        required: [
          "updateAvailable",
          "latestVersion",
          "installedVersion",
          "notifiedVersion",
          "message",
        ],
        additionalProperties: false,
      },
    },
    ack: {
      input: {
        type: "object",
        properties: { version: { type: "string" } },
        required: ["version"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
