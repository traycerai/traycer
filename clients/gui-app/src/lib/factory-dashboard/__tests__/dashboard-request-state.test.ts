import type {
  FactoryDashboardRequest,
  FactoryDashboardRequestAbout,
} from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  asksForMissingMetric,
  EARLIER_RUN_MS,
  REQUEST_ANSWER_GRACE_MS,
  requestLabel,
  requestPhase,
} from "@/lib/factory-dashboard/dashboard-request-state";

const SENT_AT = 1_000_000;

const sent: FactoryDashboardRequest = {
  requestId: "request-1",
  about: { kind: "tab", tabId: "usage" },
  note: "Show tickets",
  agentId: "agent-canvas",
  state: "sent",
  reason: null,
  createdAt: SENT_AT,
  updatedAt: SENT_AT,
};

interface Run {
  readonly inDraft: boolean;
  readonly inQueue: boolean;
  readonly working: boolean;
  readonly runStartedAt: number | null;
  readonly idleSince: number | null;
  readonly now: number;
}

const idle: Run = {
  inDraft: false,
  inQueue: false,
  working: false,
  runStartedAt: null,
  idleSince: null,
  now: SENT_AT,
};

describe("where a request stands", () => {
  it.each<{
    readonly when: string;
    readonly run: Run;
    readonly phase: string;
  }>([
    {
      when: "the agent is still on work it began earlier",
      run: {
        ...idle,
        working: true,
        runStartedAt: SENT_AT - EARLIER_RUN_MS - 1,
      },
      phase: "queued",
    },
    {
      when: "the request's own run was on record before it was sent",
      run: { ...idle, working: true, runStartedAt: SENT_AT - EARLIER_RUN_MS },
      phase: "working",
    },
    {
      when: "the agent works and its computer does not say since when",
      run: { ...idle, working: true },
      phase: "working",
    },
    {
      when: "the agent has not begun within the grace time",
      run: { ...idle, now: SENT_AT + REQUEST_ANSWER_GRACE_MS - 1 },
      phase: "working",
    },
    {
      when: "the agent stayed idle for the grace time",
      run: { ...idle, now: SENT_AT + REQUEST_ANSWER_GRACE_MS },
      phase: "noPreview",
    },
    {
      when: "its message waits in a queue the idle agent does not begin",
      run: { ...idle, inQueue: true, now: SENT_AT + REQUEST_ANSWER_GRACE_MS },
      phase: "waiting",
    },
    {
      when: "its message waits in the queue of an agent at work",
      run: { ...idle, inQueue: true, working: true },
      phase: "queued",
    },
    {
      when: "the agent stopped only just now",
      run: {
        ...idle,
        idleSince: SENT_AT + 60_000,
        now: SENT_AT + 60_000 + REQUEST_ANSWER_GRACE_MS - 1,
      },
      phase: "working",
    },
  ])("reads as $phase when $when", ({ run, phase }) => {
    expect(requestPhase(sent, run)).toBe(phase);
  });

  it("is unsent only while this person's draft holds it", () => {
    const draft: FactoryDashboardRequest = { ...sent, state: "draft" };

    expect(requestPhase(draft, { ...idle, inDraft: true })).toBe("unsent");
    expect(requestPhase(draft, idle)).toBeNull();
  });

  it("is unsent again once a queued message is taken back to the draft", () => {
    expect(requestPhase(sent, { ...idle, inDraft: true, working: true })).toBe(
      "unsent",
    );
  });

  it("is failed once the agent said why, and silent once it ended", () => {
    expect(
      requestPhase(
        { ...sent, state: "failed", reason: "No." },
        { ...idle, working: true },
      ),
    ).toBe("failed");
    for (const state of ["preview", "kept", "discarded", "cancelled"] as const)
      expect(requestPhase({ ...sent, state }, idle)).toBeNull();
  });
});

describe("what a request's chip reads", () => {
  it.each<{
    readonly about: FactoryDashboardRequestAbout;
    readonly label: string;
  }>([
    { about: { kind: "tab", tabId: "usage" }, label: "Usage dashboard" },
    {
      about: { kind: "widget", tabId: "usage", widgetId: "tokens" },
      label: "Usage: Tokens",
    },
    {
      about: { kind: "widget", tabId: "usage", widgetId: "gone" },
      label: "Usage dashboard",
    },
    { about: { kind: "newTab", copyOf: null }, label: "New dashboard tab" },
  ])("reads “$label” for a $about.kind request", ({ about, label }) => {
    expect(requestLabel(about, BUILT_IN_TABS)).toBe(label);
  });
});

describe("a reason that offers to start recording", () => {
  it.each([
    "Nothing records support tickets.",
    "Deploy time is not tracked here.",
    "Deploy time isn't tracked here.",
    "We do not collect page views.",
    "Nobody has ever measured that.",
  ])("is one that says nobody records it: %s", (reason) => {
    expect(asksForMissingMetric(reason)).toBe(true);
  });

  it.each([
    "A tab can't hold more charts.",
    "That is not possible. The cost is recorded per day only.",
  ])("is not any other one: %s", (reason) => {
    expect(asksForMissingMetric(reason)).toBe(false);
  });
});
