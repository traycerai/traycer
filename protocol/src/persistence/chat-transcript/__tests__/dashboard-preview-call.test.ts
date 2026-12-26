import { describe, expect, it } from "vitest";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";

type Call = Parameters<typeof dashboardPreviewCall>[0];

function fields(values: Readonly<Record<string, string>>): Call["inputDetail"] {
  return {
    kind: "fields",
    entries: Object.entries(values).map(([key, value]) => ({
      key,
      label: key,
      value,
    })),
  };
}

const finished: Call = {
  toolName: "traycer_dashboard",
  inputDetail: fields({ action: "change", requestId: "request-1" }),
  error: null,
  status: "completed",
};

const ASKED_IN_CHAT = {
  action: "change",
  preview: "true",
  operationId: "operation-1",
  requestId: "null",
};

describe("which tool calls draw a preview card", () => {
  it.each(["traycer_dashboard", "mcp__traycer_a2a__traycer_dashboard"])(
    "draws one for a finished change that names its request, as %s",
    (toolName) => {
      expect(dashboardPreviewCall({ ...finished, toolName })).toEqual({
        by: "request",
        requestId: "request-1",
      });
    },
  );

  it.each<{ readonly what: string; readonly edits: Record<string, string> }>([
    { what: "of a chart", edits: { widgets: '[{"source":"work"}]' } },
    {
      what: "that brings one tab back and removes another",
      edits: { tabs: '[{"op":"bringBack"},{"op":"remove"}]' },
    },
    {
      what: "that brings a tab back and changes a chart",
      edits: { tabs: '[{"op":"bringBack"}]', widgets: '[{"source":"work"}]' },
    },
    {
      what: "whose tab edits cannot be read",
      edits: { tabs: '[{"op":"bringBack"},' },
    },
  ])("draws one for a preview $what, asked for in the chat", ({ edits }) => {
    expect(
      dashboardPreviewCall({
        ...finished,
        inputDetail: fields({ ...ASKED_IN_CHAT, ...edits }),
      }),
    ).toEqual({ by: "operation", operationId: "operation-1" });
  });

  it.each<{ readonly what: string; readonly call: Call }>([
    {
      what: "a change nobody asked for",
      call: {
        ...finished,
        inputDetail: fields({ ...ASKED_IN_CHAT, preview: "false" }),
      },
    },
    ...[
      '[{"op":"bringBack","tabId":"usage"}]',
      '[ { "tabId": "usage", "op": "bringBack" } ]',
    ].map((tabs) => ({
      what: `a preview that only brings tabs back (${tabs}), which is saved at once`,
      call: {
        ...finished,
        inputDetail: fields({ ...ASKED_IN_CHAT, tabs, widgets: "null" }),
      },
    })),
    {
      what: "a change whose request was given as `null`",
      call: {
        ...finished,
        inputDetail: fields({ action: "change", requestId: "null" }),
      },
    },
    {
      what: "another action",
      call: {
        ...finished,
        inputDetail: fields({ action: "refuse", requestId: "request-1" }),
      },
    },
    {
      what: "another tool",
      call: { ...finished, toolName: "mcp__other__traycer_dashboard" },
    },
    { what: "a call that failed", call: { ...finished, error: "no" } },
    {
      what: "a call that was refused without a word",
      call: { ...finished, status: "errored" },
    },
    {
      what: "a call that still runs",
      call: { ...finished, status: "streaming" },
    },
  ])("draws none for $what", ({ call }) => {
    expect(dashboardPreviewCall(call)).toBeNull();
  });
});
