import { describe, expect, it } from "vitest";
import {
  proposedRowWords,
  rowProvider,
  triggerRowLine,
} from "@/components/chat/segments/trigger-row-words";
import type { TriggerDraft } from "@/hooks/bot-triggers/bot-trigger-model";
import type { BotTriggerScopeOption } from "@/hooks/bot-triggers/use-bot-connector-options";

const INCIDENT: TriggerDraft = { kind: "incident.triggered", parameters: {} };
const NAMES: readonly BotTriggerScopeOption[] = [
  { key: "service:P1", label: "Checkout" },
  { key: "service:P2", label: "Search" },
];
const PROPOSAL = {
  catalogueId: "pagerduty",
  scopeKey: "all",
  scopeLabel: "All services",
  eventKind: "incident.triggered",
  filters: {},
  reason: "Watch for new incidents.",
  installSnapshot: { state: "disconnected" as const },
  dismissed: false,
};

function line(
  scopeKey: string,
  triggers: readonly TriggerDraft[],
): string | null {
  return triggerRowLine(
    "pagerduty",
    { scopeKey, triggers },
    {
      descriptor: null,
      list: { options: NAMES, whole: null },
      priorities: null,
    },
  );
}

function incident(parameters: TriggerDraft["parameters"]): TriggerDraft {
  return { ...INCIDENT, parameters };
}

describe("the words of a PagerDuty trigger's row", () => {
  it("says all services, the event in words, and both urgencies", () => {
    expect(line("all", [INCIDENT])).toBe(
      "All services · Incident triggered · High and low urgency",
    );
  });

  it("names the one service a trigger is kept to", () => {
    expect(line("service:P1", [INCIDENT])).toBe(
      "Checkout · Incident triggered · High and low urgency",
    );
  });

  it("names each of several services, and shows no id", () => {
    const words = line("all", [incident({ serviceIds: ["P1", "P2"] })]);

    expect(words).toContain("Checkout");
    expect(words).toContain("Search");
    expect(words).not.toMatch(/P1|P2|All services/);
  });

  it("counts a place whose name isn't known, never showing its id", () => {
    expect(line("service:PZZ9", [INCIDENT])).toBe(
      "1 service · Incident triggered · High and low urgency",
    );
  });

  it("counts an id kept as the proposal's legacy place label", () => {
    expect(
      proposedRowWords({
        ...PROPOSAL,
        scopeKey: "service:PZZ9",
        scopeLabel: "service:PZZ9",
      })?.line,
    ).toBe("1 service · Incident triggered · High and low urgency");
  });

  it("says every event of a trigger that has several", () => {
    const words = line("all", [
      INCIDENT,
      { kind: "incident.resolved", parameters: {} },
    ]);

    expect(words).toContain("Incident triggered");
    expect(words).toContain("Incident resolved");
  });

  it.each([
    { urgencies: ["high"], words: "High urgency" },
    { urgencies: ["low"], words: "Low urgency" },
    { urgencies: ["high", "low"], words: "High and low urgency" },
  ])("says “$words” for $urgencies", ({ urgencies, words }) => {
    expect(line("all", [incident({ urgencies })])).toBe(
      `All services · Incident triggered · ${words}`,
    );
  });

  it("has no row for a service whose triggers read as an event with filters", () => {
    expect(rowProvider("sentry")).toBeNull();
    expect(
      triggerRowLine(
        "sentry",
        { scopeKey: "all", triggers: [INCIDENT] },
        {
          descriptor: null,
          list: { options: [], whole: null },
          priorities: null,
        },
      ),
    ).toBeNull();
    expect(
      proposedRowWords({
        catalogueId: "sentry",
        scopeKey: "all",
        scopeLabel: "All projects",
        eventKind: "issue.created",
        filters: {},
        reason: "Watch for new errors.",
        installSnapshot: { state: "disconnected" },
        dismissed: false,
      }),
    ).toBeNull();
  });
});
