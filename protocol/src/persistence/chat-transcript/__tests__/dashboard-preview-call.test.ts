import { describe, expect, it } from "vitest";
import { dashboardPreviewRequestId } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";

type Call = Parameters<typeof dashboardPreviewRequestId>[0];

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

describe("which tool calls draw a preview card", () => {
  it.each(["traycer_dashboard", "mcp__traycer_a2a__traycer_dashboard"])(
    "draws one for a finished change that names its request, as %s",
    (toolName) => {
      expect(dashboardPreviewRequestId({ ...finished, toolName })).toBe(
        "request-1",
      );
    },
  );

  it.each<{ readonly what: string; readonly call: Call }>([
    {
      what: "a change made only to be looked at",
      call: {
        ...finished,
        inputDetail: fields({ action: "change", preview: "true" }),
      },
    },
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
    expect(dashboardPreviewRequestId(call)).toBeNull();
  });
});
