import type { FactoryDashboardNotice } from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import {
  agentStatusText,
  offeredAgent,
} from "@/lib/factory-dashboard/dashboard-agent-offer";

function changeBy(agentId: string | null): FactoryDashboardNotice {
  return {
    changeSetId: `set-${agentId ?? "person"}`,
    at: 0,
    actor: { kind: agentId === null ? "person" : "bot", agentId },
    items: [
      {
        action: "changed",
        tabId: "work",
        tabTitle: "Work",
        widgetId: null,
        widgetTitle: null,
      },
    ],
    undoable: true,
  };
}

function offer(input: {
  readonly notices: readonly FactoryDashboardNotice[];
  readonly working: string | null;
  readonly lastWrittenChatId: string | null;
}) {
  return offeredAgent({
    chatIds: ["changer", "earlier-changer", "written", "first"],
    notices: input.notices,
    isWorking: (chatId) => chatId === input.working,
    lastWrittenChatId: input.lastWrittenChatId,
    fallbackChatId: "first",
  });
}

describe("whom the form offers first", () => {
  it("offers the agent that changed the dashboard last", () => {
    expect(
      offer({
        notices: [
          changeBy(null),
          changeBy("someone-unwritable"),
          changeBy("changer"),
          changeBy("earlier-changer"),
        ],
        working: null,
        lastWrittenChatId: "written",
      }),
    ).toEqual({ chatId: "changer", reason: "lastChange" });
  });

  it("offers the one last written to while that agent is working", () => {
    expect(
      offer({
        notices: [changeBy("changer")],
        working: "changer",
        lastWrittenChatId: "written",
      }),
    ).toEqual({ chatId: "written", reason: "lastWritten" });
  });

  it("offers the fallback when the one last written to is not there", () => {
    expect(
      offer({
        notices: [],
        working: null,
        lastWrittenChatId: "someone-unwritable",
      }),
    ).toEqual({ chatId: "first", reason: null });
  });

  it.each([
    {
      working: false,
      reason: "lastChange" as const,
      line: "Idle, made the last change here",
    },
    {
      working: false,
      reason: "lastWritten" as const,
      line: "Idle, the last one you wrote to",
    },
    { working: false, reason: null, line: "Idle" },
    {
      working: true,
      reason: "lastWritten" as const,
      line: "Working, starts after its current work",
    },
  ])("says “$line” under the agent", ({ working, reason, line }) => {
    expect(agentStatusText(working, reason)).toBe(line);
  });
});
