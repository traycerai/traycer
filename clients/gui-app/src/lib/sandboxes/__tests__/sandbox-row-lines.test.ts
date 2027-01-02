import { BOOKED_MAC_ROW } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { setMobileApp } from "@/lib/mobile-app";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SandboxCost,
  SandboxOperation,
  SandboxPod,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { HOST_SANDBOX_STATES } from "@traycer/protocol/host/host-status";
import {
  agentSessionFixture,
  liveSessionReport,
  sandboxCostFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  formatSandboxDate,
  formatSandboxTime,
  SANDBOX_DEFAULT_IDLE_MINUTES,
  SANDBOX_ROW_FILTER_NONE,
  sandboxFailedChatLine,
  sandboxIdlePolicyLine,
  sandboxRestingPolicyLine,
  sandboxReleasedChatLine,
  sandboxFilterCount,
  sandboxFrozenClock,
  sandboxPeriodRefusal,
  sandboxRowSelectable,
  sandboxesAwakePrice,
  sortSandboxRows,
  unstartedAutomationsMatches,
  type SandboxRowFilter,
  sandboxAgentSessionName,
  sandboxRegionLabel,
  sandboxSessionPills,
  sandboxDestroyedLine,
  sandboxShapeAndCostLine,
  sandboxShapeLine,
  sandboxRowActions,
  sandboxRowCost,
  sandboxRowMenu,
  sandboxRowPurpose,
  sandboxRowStatus,
  sandboxGiveAnotherLabel,
  formatSandboxUtcDay,
  sandboxRowMatches,
  sandboxPodLabels,
  sandboxVisibleName,
  sandboxSessionsLine,
  sandboxSupportReferenceLine,
  type SandboxRowAction,
  type SandboxRowCost,
  type SandboxRowMenuRuns,
  type SandboxRowPurpose,
  type SandboxRowOutcome,
  type SandboxRowStatus,
  type SandboxRowStatusInput,
  type SandboxPageConfiguration,
  sandboxTodayCost,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxCardOffer,
  sandboxIdleTag,
} from "@/lib/sandboxes/sandbox-status-row";

const NOW = 1_791_100_000_000;

interface MatrixCase {
  readonly name: string;
  readonly summary: Partial<SandboxSummary>;
  readonly unreachable: boolean;
  readonly frozenOffersAddCredits: boolean;
  readonly settingsFailed: boolean;
  readonly primary: SandboxRowAction | null;
  readonly menu: readonly SandboxRowAction[];
}

const AWAKE_MENU: readonly SandboxRowAction[] = [
  "open-tab",
  "open-terminal",
  "rename",
  "idle-settings",
  "stop",
  "destroy",
];

const MATRIX: readonly MatrixCase[] = [
  {
    name: "awake",
    summary: { state: "awake" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "suspend",
    menu: AWAKE_MENU,
  },
  {
    name: "awake agent",
    summary: { state: "awake", burst: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "keep",
    menu: AWAKE_MENU,
  },
  {
    name: "stopped agent",
    summary: { state: "stopped", burst: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "start",
    menu: ["rename", "idle-settings", "destroy"],
  },
  {
    name: "awake agent, kept",
    summary: {
      state: "awake",
      burst: false,
      keptBy: { userId: "u-priya", displayName: "Priya" },
    },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "suspend",
    menu: AWAKE_MENU,
  },
  {
    name: "suspended",
    summary: { state: "suspended" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "resume",
    menu: ["open-tab", "open-terminal", "rename", "idle-settings", "destroy"],
  },
  {
    name: "stopped",
    summary: { state: "stopped" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "start",
    menu: ["rename", "idle-settings", "destroy"],
  },
  {
    name: "frozen",
    summary: { state: "suspended", frozen: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "resume",
    menu: ["rename", "destroy"],
  },
  {
    name: "frozen, viewer's own credits short",
    summary: { state: "suspended", frozen: true },
    unreachable: false,
    frozenOffersAddCredits: true,
    settingsFailed: false,
    primary: "add-credits",
    menu: ["rename", "destroy"],
  },
  {
    name: "failed",
    summary: { state: "failed" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "retry",
    menu: ["destroy"],
  },
  {
    // Its Retry would create a kept sandbox in place of the agent's.
    name: "failed agent",
    summary: { state: "failed", burst: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: null,
    menu: ["destroy"],
  },
  {
    name: "awake but unreachable",
    summary: { state: "awake" },
    unreachable: true,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "stop",
    menu: ["rename", "destroy"],
  },
  {
    name: "awake, settings did not apply",
    summary: { state: "awake", guestConfigured: false },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "suspend", "stop", "destroy"],
  },
  {
    // The guest is fine; the environment's settings are what did not apply.
    name: "awake, environment settings did not apply",
    summary: { state: "awake", guestConfigured: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: true,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "suspend", "stop", "destroy"],
  },
  {
    name: "awake agent, settings did not apply",
    summary: { state: "awake", burst: true, setupBuild: false },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: true,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "stop", "destroy"],
  },
  {
    name: "awake setup build, settings did not apply",
    summary: {
      state: "awake",
      burst: true,
      setupBuild: true,
      guestConfigured: false,
    },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "stop", "destroy"],
  },
  {
    name: "kept setup build, settings did not apply",
    summary: { state: "awake", burst: false, setupBuild: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: true,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "stop", "destroy"],
  },
  {
    name: "awake but unreachable, settings did not apply",
    summary: { state: "awake", guestConfigured: false },
    unreachable: true,
    frozenOffersAddCredits: false,
    settingsFailed: true,
    primary: "stop",
    menu: ["rename", "destroy"],
  },
  {
    name: "automations",
    summary: { state: "awake", kind: "automation" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "open-terminal",
    menu: ["rename"],
  },
  {
    name: "released automations",
    summary: { state: "stopped", kind: "automation" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: "open-terminal",
    menu: ["rename"],
  },
  {
    name: "suspending",
    summary: { state: "suspending" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: null,
    menu: ["destroy"],
  },
  {
    name: "resuming",
    summary: { state: "resuming" },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
    primary: null,
    menu: [],
  },
];

describe("sandboxRowActions (Flow 6 matrix)", () => {
  it("keeps Stop on the live status card when the guest is not configured", () => {
    const summary = sandboxSummaryFixture({
      state: "awake",
      guestConfigured: false,
    });
    expect(sandboxCardOffer(summary, false).rest).toBe("stop");
  });

  it.each(MATRIX)("$name", (row) => {
    expect(
      sandboxRowActions({
        summary: sandboxSummaryFixture(row.summary),
        unreachable: row.unreachable,
        frozenOffersAddCredits: row.frozenOffersAddCredits,
        settingsFailed: row.settingsFailed,
      }),
    ).toEqual({ primary: row.primary, menu: row.menu });
  });
});

describe("a Mac's row", () => {
  const actionsOf = (summary: Partial<SandboxSummary>) =>
    sandboxRowActions({
      summary: sandboxSummaryFixture({ os: "macos", ...summary }),
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    });

  it.each([
    { name: "awake", summary: { state: "awake" } },
    { name: "suspended", summary: { state: "suspended" } },
    { name: "stopped", summary: { state: "stopped" } },
    {
      name: "awake and not configured",
      summary: { state: "awake", guestConfigured: false },
    },
  ] as const)(
    "offers no Suspend or idle settings when $name",
    ({ summary }) => {
      const { primary, menu } = actionsOf(summary);
      expect([primary, ...menu]).not.toContain("suspend");
      expect([primary, ...menu]).not.toContain("idle-settings");
      expect(menu).toContain("destroy");
    },
  );

  const workCutoffAtMs = new Date(2027, 0, 3, 18).getTime();
  const paidUntilMs = workCutoffAtMs + 300_000;
  const covered = { state: "covered", workCutoffAtMs, paidUntilMs } as const;
  const booking = {
    ...BOOKED_MAC_ROW.booking,
    workCutoffAt: workCutoffAtMs,
    paidUntil: paidUntilMs,
    autoRenew: false,
  };
  const stopped = {
    ...BOOKED_MAC_ROW,
    state: "stopped",
    booking,
    macCost: covered,
  } as const;
  function start(row: SandboxSummary, now: number) {
    return sandboxRowActions({
      summary: row,
      now,
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    }).primary;
  }
  it("requires a matching active booking before the work cutoff to offer Start", () => {
    const now = workCutoffAtMs - 1;
    expect(start(stopped, now)).toBe("start");
    expect(start(stopped, workCutoffAtMs)).toBeNull();
    const mismatch = {
      ...stopped,
      booking: { ...booking, sandboxId: "another" },
    };
    expect(start(mismatch, now)).toBeNull();
    expect(statusOf(mismatch, { now }).next).toBeNull();
    expect(statusOf(stopped, { now }).next?.text).toBe(
      "Booked until 3 Jan, 18:05",
    );
    expect(
      statusOf(
        {
          ...stopped,
          state: "awake",
          booking: { ...booking, autoRenew: true },
        },
        { now },
      ).next?.text,
    ).toBe("Booked until 3 Jan, 18:05 · renews");
    expect(sandboxRowCost(stopped, null, null)).toEqual({
      figure: "—",
      hourly: false,
    });
  });
  it("does not infer a stop from the clock or reuse an expired end", () => {
    const ending = {
      ...stopped,
      macCost: { ...covered, state: "ending" },
    } as const;
    expect(statusOf(ending, { now: workCutoffAtMs }).next?.text).toBe(
      "Work has stopped. Paid until 3 Jan, 18:05.",
    );
    expect(
      statusOf({ ...ending, state: "awake" }, { now: workCutoffAtMs }).next
        ?.text,
    ).toBe("Booked until 3 Jan, 18:05");
    expect(statusOf(ending, { now: paidUntilMs }).next).toBeNull();
  });
  it("prices only confirmed retention in the app's units", () => {
    const now = paidUntilMs;
    const keptUntilMs = new Date(2027, 0, 10, 18, 5).getTime();
    const kept = sandboxSummaryFixture({
      os: "macos",
      state: "stopped",
      destroyAt: keptUntilMs,
      macCost: { state: "kept", keptUntilMs, diskHourlyMc: 16 },
    });
    expect(statusOf(kept, { now }).next?.text).toBe(
      "Booking ended · Disk kept until 10 Jan · $0.02/h",
    );
    expect(start(kept, now)).toBeNull();
    expect(statusOf(kept, { now: keptUntilMs }).next).toBeNull();
    expect(
      statusOf({ ...kept, macCost: { state: "uncertain" } }, { now }).next,
    ).toBeNull();
    expect(sandboxRestingPolicyLine(kept)).toBeNull();
    expect(sandboxIdlePolicyLine(kept)).toBeNull();
    setMobileApp(true);
    try {
      expect(statusOf(kept, { now }).next?.text).toBe(
        "Booking ended · Disk kept until 10 Jan · 0.02 credits/h",
      );
    } finally {
      setMobileApp(false);
    }
  });

  it("names the system", () => {
    expect(sandboxShapeLine(sandboxSummaryFixture({ os: "macos" }))).toMatch(
      /^macOS · /,
    );
  });

  it("has no idle tag, having no idle suspend", () => {
    const row = sandboxSummaryFixture({
      os: "macos",
      state: "awake",
      idleMinutes: 10,
    });
    expect(sandboxIdleTag(row, row.idleMinutes)).toBeNull();
  });
});

describe("sandboxRowSelectable", () => {
  it.each([
    { name: "awake", summary: { state: "awake" } },
    { name: "creating", summary: { state: "creating" } },
    { name: "suspending", summary: { state: "suspending" } },
    { name: "stopping", summary: { state: "stopping" } },
    { name: "suspended", summary: { state: "suspended" } },
    { name: "stopped", summary: { state: "stopped" } },
    { name: "failed", summary: { state: "failed" } },
    { name: "out of credits", summary: { state: "suspended", frozen: true } },
  ] as const)("can tick a row that is $name", ({ summary }) => {
    expect(sandboxRowSelectable(sandboxSummaryFixture(summary))).toBe(true);
  });

  it.each([
    { name: "resuming", summary: { state: "resuming" } },
    { name: "starting", summary: { state: "starting" } },
    {
      name: "waiting for a machine",
      summary: {
        state: "starting",
        // Out of credits offers Destroy whatever the state: only the wait holds it.
        frozen: true,
        wakeOperationId: "operation-1",
        capacityWait: { operationId: "operation-1", since: 1_791_000_020_000 },
      },
    },
    { name: "destroying", summary: { state: "destroying" } },
    { name: "an Automations host", summary: { kind: "automation" } },
    {
      name: "a team pod",
      summary: { kind: "automation", environmentId: "env-team" },
    },
  ] as const)("cannot tick a row that is $name", ({ summary }) => {
    expect(sandboxRowSelectable(sandboxSummaryFixture(summary))).toBe(false);
  });
});

describe("sandboxRowActions, the Automations row", () => {
  const actionsOf = (summary: Partial<SandboxSummary>) =>
    sandboxRowActions({
      summary: sandboxSummaryFixture({ kind: "automation", ...summary }),
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    });

  it.each(["awake", "released", "starting", "creating"] as const)(
    "makes Open terminal the primary and Rename the whole menu while %s",
    (state) => {
      expect(actionsOf({ state })).toEqual({
        primary: "open-terminal",
        menu: ["rename"],
      });
    },
  );

  it("makes Retry the primary and Rename the whole menu once it failed", () => {
    expect(actionsOf({ state: "failed" })).toEqual({
      primary: "retry",
      menu: ["rename"],
    });
  });
});

describe("sandbox row filters", () => {
  const agent = sandboxSummaryFixture({
    id: "a",
    displayName: "Agent Box",
    burst: true,
    state: "suspended",
    createdByTaskId: "task-77",
    createdByTaskTitle: "Release Notes",
  });
  const mine = sandboxSummaryFixture({ id: "m", state: "awake" });

  it("counts the groups off their default", () => {
    expect(sandboxFilterCount(SANDBOX_ROW_FILTER_NONE)).toBe(0);
    expect(
      sandboxFilterCount({
        ...SANDBOX_ROW_FILTER_NONE,
        segment: "asleep",
        nothingRunning: true,
        kind: "agent",
        startedBy: "agent",
        search: "x",
      }),
    ).toBe(2);
  });

  it("matches name, task id, and task title searches without case sensitivity", () => {
    const only = (patch: Partial<typeof SANDBOX_ROW_FILTER_NONE>) =>
      [agent, mine]
        .filter((row) =>
          sandboxRowMatches(
            row,
            false,
            { ...SANDBOX_ROW_FILTER_NONE, ...patch },
            null,
          ),
        )
        .map((row) => row.id);
    expect(only({})).toEqual(["a", "m"]);
    expect(only({ kind: "agent" })).toEqual(["a"]);
    expect(only({ segment: "awake" })).toEqual(["m"]);
    expect(only({ startedBy: "agent" })).toEqual(["a"]);
    expect(only({ search: " agent box " })).toEqual(["a"]);
    expect(only({ search: "TASK-77" })).toEqual(["a"]);
    expect(only({ search: "rElEaSe nOtEs" })).toEqual(["a"]);
    expect(only({ search: "no-such-match" })).toEqual([]);
  });

  it("keeps only rows with nothing running once asked to", () => {
    const summary = sandboxSummaryFixture({ state: "awake" });
    const filter = { ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true };
    expect(sandboxRowMatches(summary, true, filter, null)).toBe(true);
    expect(sandboxRowMatches(summary, false, filter, null)).toBe(false);
  });

  it("keeps the unstarted Automations host among the asleep, never as awake or idle with nothing running", () => {
    const matches = (patch: Partial<SandboxRowFilter>) =>
      unstartedAutomationsMatches({ ...SANDBOX_ROW_FILTER_NONE, ...patch });
    expect(matches({ segment: "asleep" })).toBe(true);
    expect(matches({ segment: "awake" })).toBe(false);
    expect(matches({ nothingRunning: true })).toBe(false);
  });
});

describe("what the Sandboxes page means by awake", () => {
  const waiting = sandboxSummaryFixture({
    id: "waiting-for-machine",
    state: "resuming",
    wakeOperationId: "operation-1",
    capacityWait: { operationId: "operation-1", since: 1_791_000_020_000 },
    lastActivityAt: 100,
  });

  it("splits every row into exactly one of Awake and Asleep", () => {
    const rows = [
      ...HOST_SANDBOX_STATES.map((state) =>
        sandboxSummaryFixture({ id: state, state }),
      ),
      sandboxSummaryFixture({ id: "frozen", state: "awake", frozen: true }),
      waiting,
    ];
    const inSegment = (segment: SandboxRowFilter["segment"]) =>
      rows
        .filter((row) =>
          sandboxRowMatches(
            row,
            false,
            { ...SANDBOX_ROW_FILTER_NONE, segment },
            null,
          ),
        )
        .map((row) => row.id);
    expect(inSegment("awake")).toEqual(["awake", "resuming", "starting"]);
    expect(inSegment("asleep")).toEqual([
      "creating",
      "suspending",
      "suspended",
      "stopping",
      "stopped",
      "destroying",
      "destroyed",
      "failed",
      "released",
      "frozen",
      "waiting-for-machine",
    ]);
  });

  it("sorts resuming and starting rows with the awake, and a row waiting for a machine with the asleep", () => {
    const row = (state: SandboxSummary["state"], lastActivityAt: number) =>
      sandboxSummaryFixture({ id: state, state, lastActivityAt });
    const sorted = sortSandboxRows([
      row("suspended", 90),
      row("awake", 1),
      waiting,
      row("starting", 3),
      row("resuming", 2),
    ]);
    expect(sorted.map((item) => item.id)).toEqual([
      "starting",
      "resuming",
      "awake",
      "waiting-for-machine",
      "suspended",
    ]);
  });

  it("adds up what the awake rows cost an hour, from starting sizes to the most they grow to", () => {
    const fixed = sandboxSummaryFixture({ id: "fixed" });
    const growing = sandboxSummaryFixture({
      id: "growing",
      priceMcPerHour: {
        awakeMc: 500,
        suspendedMc: 4,
        stoppedMc: 2,
        offer: { startAwakeMc: 140, ceilingAwakeMc: 1440 },
      },
    });
    const unpriced = sandboxSummaryFixture({
      id: "unpriced",
      priceMcPerHour: null,
    });
    const asleep = sandboxSummaryFixture({ id: "asleep", state: "suspended" });
    expect(sandboxesAwakePrice([fixed, growing, asleep])).toBe("$0.26–$1.56");
    expect(sandboxesAwakePrice([fixed, growing, unpriced, asleep])).toBe(
      "from $0.26–$1.56",
    );
    expect(sandboxesAwakePrice([fixed, unpriced, asleep])).toBe("from $0.12");
  });

  it("has no hourly sum where nothing awake is priced, and $0.00 where nothing is awake", () => {
    const unpriced = sandboxSummaryFixture({
      id: "unpriced",
      priceMcPerHour: null,
    });
    const asleep = sandboxSummaryFixture({
      id: "asleep",
      state: "suspended",
      priceMcPerHour: null,
    });
    expect(sandboxesAwakePrice([unpriced, asleep])).toBeNull();
    expect(sandboxesAwakePrice([asleep])).toBe("$0.00");
  });
});

describe("sandboxSessionsLine and sandboxPeriodRefusal", () => {
  it("never reads a zero without a report", () => {
    expect(sandboxSessionsLine({ kind: "unknown" }, NOW)).toBe(
      "Sessions unknown · no report yet",
    );
    expect(
      sandboxSessionsLine(
        liveSessionReport(
          {
            agents: [agentSessionFixture({})],
            terminals: [
              terminalSessionFixture({ sessionId: "t1" }),
              terminalSessionFixture({ sessionId: "t2" }),
              terminalSessionFixture({ sessionId: "t3" }),
            ],
          },
          true,
        ),
        NOW,
      ),
    ).toBe("4 sessions running");
    expect(
      sandboxSessionsLine({ kind: "stale", count: 4, at: NOW - 120_000 }, NOW),
    ).toMatch(/^Sessions as of /);
  });

  it("reads a stale report with no time as unknown, never an age since 1970", () => {
    expect(sandboxSessionsLine({ kind: "stale", count: 4, at: 0 }, NOW)).toBe(
      "Sessions unknown · no report yet",
    );
  });

  it("refuses an idle period under 2 minutes instead of clamping it", () => {
    expect(sandboxPeriodRefusal("idle", { value: "1", unit: "minutes" })).toBe(
      "At least 2 minutes.",
    );
    expect(
      sandboxPeriodRefusal("idle", { value: "2", unit: "minutes" }),
    ).toBeNull();
    expect(sandboxPeriodRefusal("idle", { value: "", unit: "days" })).toBe(
      "Enter a whole number.",
    );
  });

  it("refuses a number too large to save", () => {
    expect(
      sandboxPeriodRefusal("resting", {
        value: "9".repeat(309),
        unit: "days",
      }),
    ).toBe("Enter a whole number.");
    expect(
      sandboxPeriodRefusal("resting", {
        value: String(Number.MAX_SAFE_INTEGER),
        unit: "days",
      }),
    ).toBe("Enter a whole number.");
  });
});

// Local times, so dates and midnights read the same in any zone.
const LATE_EVENING = new Date(2026, 9, 25, 23, 30).getTime();
const AFTER_MIDNIGHT = new Date(2026, 9, 26, 0, 15).getTime();
const DESTROY_AT = new Date(2026, 10, 1, 9, 49).getTime();
const FROZEN_AT = new Date(2026, 9, 9, 12, 0).getTime();
const FROZEN_REMOVAL = new Date(2026, 10, 8, 12, 0).getTime();

const PLATFORM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-platform",
  teamName: "Platform",
  environmentId: "env-platform",
};

function statusOf(
  summary: Partial<SandboxSummary>,
  input: Partial<Omit<SandboxRowStatusInput, "summary">>,
): SandboxRowStatus {
  return sandboxRowStatus({
    summary: sandboxSummaryFixture({ idleMinutes: 10, ...summary }),
    outcome: null,
    sessions: { kind: "unknown" },
    unreachable: false,
    resumePending: false,
    setupFailed: null,
    credits: { kind: "personal" },
    payerLost: false,
    viewerUserId: "u-me",
    now: LATE_EVENING,
    ...input,
  });
}

const plain = (text: string) => ({ text, tone: "plain" }) as const;
const warning = (text: string) => ({ text, tone: "warning" }) as const;
const destructive = (text: string) => ({ text, tone: "destructive" }) as const;

const SUSPENDS = plain("Suspends after 10 min idle");

function reading(
  dot: SandboxRowStatus["dot"],
  state: SandboxRowStatus["state"],
  next: SandboxRowStatus["next"],
): SandboxRowStatus {
  return { dot, state, next, role: null };
}

function sessionsOf(agents: number): SandboxRowStatusInput["sessions"] {
  return liveSessionReport(
    {
      agents: Array.from({ length: agents }, (_, index) =>
        agentSessionFixture({ sessionId: `chat-${index}` }),
      ),
      terminals: [],
    },
    agents > 0,
  );
}

function stoppedBy(overrides: Partial<SandboxOperation>): SandboxOperation {
  return sandboxOperationFixture({
    fromState: "awake",
    state: "stopped",
    ...overrides,
  });
}

function waitingIn(state: "resuming" | "starting"): Partial<SandboxSummary> {
  return {
    state,
    wakeOperationId: "operation-1",
    capacityWait: { operationId: "operation-1", since: 1_791_000_020_000 },
  };
}

describe("sandboxRowStatus", () => {
  it.each([
    {
      name: "awake with one session",
      summary: {},
      input: { sessions: sessionsOf(1) },
      expected: reading("awake", plain("1 session running"), SUSPENDS),
    },
    {
      name: "awake with several sessions",
      summary: {},
      input: { sessions: sessionsOf(3) },
      expected: reading("awake", plain("3 sessions running"), SUSPENDS),
    },
    {
      name: "awake with nothing running",
      summary: {},
      input: { sessions: sessionsOf(0) },
      expected: reading("awake", plain("Nothing running"), SUSPENDS),
    },
    {
      name: "awake with no report",
      summary: {},
      input: {},
      expected: reading("awake", plain("Awake"), SUSPENDS),
    },
    {
      name: "an agent's awake sandbox",
      summary: { burst: true },
      input: {},
      expected: reading("awake", plain("Awake"), SUSPENDS),
    },
    {
      name: "a setup build's awake sandbox",
      summary: { burst: true, setupBuild: true },
      input: {},
      expected: reading(
        "awake",
        plain("Awake"),
        plain("Removed when the setup build ends"),
      ),
    },
    {
      name: "awake and not reachable",
      summary: { lastActivityAt: LATE_EVENING - 360_000 },
      input: { unreachable: true },
      expected: reading(
        "warning",
        warning("Can't connect"),
        plain("Last contact 6 min ago"),
      ),
    },
    {
      name: "awake and not reachable with no contact on record",
      summary: { lastActivityAt: 0 },
      input: { unreachable: true },
      expected: reading("warning", warning("Can't connect"), null),
    },
    {
      name: "awake with setup failed, counted",
      summary: { failureCode: "envelope-delivery:x" },
      input: { setupFailed: { applied: 2, total: 5 } },
      expected: reading(
        "failed",
        destructive("Setup failed"),
        plain("2 of 5 settings applied · SBX-0520"),
      ),
    },
    {
      name: "awake with setup failed and no count",
      summary: {},
      input: { setupFailed: { applied: 0, total: 0 } },
      expected: reading(
        "failed",
        destructive("Setup failed"),
        plain("SBX-0520"),
      ),
    },
    {
      name: "an Automations host with setup failed",
      summary: { kind: "automation" },
      input: { setupFailed: { applied: 1, total: 2 } },
      expected: reading(
        "failed",
        destructive("Setup failed"),
        plain("1 of 2 settings applied · SBX-0520"),
      ),
    },
    {
      name: "a Resume whose host has not answered",
      summary: {},
      input: { resumePending: true, sessions: sessionsOf(1) },
      expected: reading("moving", plain("Resuming…"), SUSPENDS),
    },
    {
      name: "creating",
      summary: { state: "creating" },
      input: {},
      expected: reading("moving", plain("Creating…"), SUSPENDS),
    },
    {
      name: "suspending",
      summary: { state: "suspending" },
      input: {},
      expected: reading("moving", plain("Suspending…"), SUSPENDS),
    },
    {
      name: "resuming",
      summary: { state: "resuming" },
      input: {},
      expected: reading("moving", plain("Resuming…"), SUSPENDS),
    },
    {
      name: "starting",
      summary: { state: "starting" },
      input: {},
      expected: reading("moving", plain("Starting…"), SUSPENDS),
    },
    {
      name: "stopping",
      summary: { state: "stopping" },
      input: {},
      expected: reading("moving", plain("Stopping…"), SUSPENDS),
    },
    {
      name: "being destroyed",
      summary: { state: "destroying" },
      input: {},
      expected: reading("moving", plain("Destroying…"), null),
    },
    {
      name: "a frozen sandbox being destroyed on an unreachable host",
      summary: { state: "destroying", frozen: true },
      input: { unreachable: true },
      expected: reading("moving", plain("Destroying…"), null),
    },
    {
      name: "updating",
      summary: {
        state: "stopping",
        kind: "automation",
        updating: true,
        idleMinutes: 45,
      },
      input: {},
      expected: reading(
        "moving",
        plain("Updating…"),
        plain("Stops after 45 min idle"),
      ),
    },
    {
      name: "suspended with a removal date",
      summary: {
        state: "suspended",
        destroyAt: DESTROY_AT,
        destroyAfterRestingMinutes: 10_080,
      },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        plain(`Removed on ${formatSandboxDate(DESTROY_AT, false)}`),
      ),
    },
    {
      name: "suspended and removed after the next local midnight",
      summary: {
        state: "suspended",
        destroyAt: new Date(2026, 9, 26, 23, 45).getTime(),
        destroyAfterRestingMinutes: 10_080,
      },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        plain("Removed tomorrow"),
      ),
    },
    {
      name: "suspended and removed two midnights on, under 48 hours away",
      summary: {
        state: "suspended",
        destroyAt: new Date(2026, 9, 27, 0, 15).getTime(),
      },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        plain(
          `Removed on ${formatSandboxDate(new Date(2026, 9, 27, 0, 15).getTime(), false)}`,
        ),
      ),
    },
    {
      name: "suspended inside its warning lead",
      summary: {
        state: "suspended",
        destroyAt: AFTER_MIDNIGHT,
        destroyAfterRestingMinutes: 10_080,
      },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        warning("Removed tomorrow"),
      ),
    },
    {
      name: "suspended and kept until destroyed",
      summary: { state: "suspended", destroyAfterRestingMinutes: null },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        plain("Kept until you destroy it"),
      ),
    },
    {
      name: "stopped by the viewer",
      summary: { state: "stopped", operation: stoppedBy({}) },
      input: {},
      expected: reading(
        "resting",
        plain("Stopped by you"),
        plain("Kept until you destroy it"),
      ),
    },
    {
      name: "stopped by a named member",
      summary: {
        state: "stopped",
        operation: stoppedBy({
          actor: { userId: "u-priya", displayName: "Priya" },
        }),
      },
      input: {},
      expected: reading(
        "resting",
        plain("Stopped by Priya"),
        plain("Kept until you destroy it"),
      ),
    },
    {
      name: "stopped unexpectedly",
      summary: {
        state: "stopped",
        operation: stoppedBy({
          cause: "failure",
          outcomeCause: "failure",
          outcomeDetail: "node-deleted",
          actor: null,
        }),
      },
      input: {},
      expected: reading(
        "resting",
        plain("Stopped unexpectedly"),
        plain("Kept until you destroy it"),
      ),
    },
    {
      name: "stopped after a failed wake",
      summary: {
        state: "stopped",
        operation: stoppedBy({
          fromState: "suspended",
          cause: "wake",
          outcomeCause: "failure",
          actor: null,
        }),
      },
      input: {},
      expected: reading(
        "resting",
        plain("Stopped after a failed wake"),
        plain("Kept until you destroy it"),
      ),
    },
    {
      name: "out of credits on Personal",
      summary: { state: "suspended", frozen: true, frozenAt: FROZEN_AT },
      input: {},
      expected: reading(
        "warning",
        warning("Out of credits"),
        plain(`Removed on ${formatSandboxDate(FROZEN_REMOVAL, false)}`),
      ),
    },
    {
      name: "out of credits on a team",
      summary: { state: "suspended", frozen: true, frozenAt: FROZEN_AT },
      input: { credits: PLATFORM },
      expected: reading(
        "warning",
        warning("Out of credits"),
        plain("Platform's credits ran out"),
      ),
    },
    {
      name: "failed to start with a known reference",
      summary: {
        state: "failed",
        failureCode: "create:kube-create-service-account",
      },
      input: {},
      expected: reading(
        "failed",
        destructive("Failed to start"),
        plain("SBX-0412"),
      ),
    },
    {
      name: "failed to start with no known reference",
      summary: { state: "failed", failureCode: "zzz" },
      input: {},
      expected: reading("failed", destructive("Failed to start"), null),
    },
    {
      name: "waiting for a machine to resume",
      summary: waitingIn("resuming"),
      input: {},
      expected: {
        dot: "moving",
        state: plain("Waiting for a machine"),
        next: plain("Resumes when one is free"),
        role: "status",
      },
    },
    {
      name: "waiting for a machine to start",
      summary: waitingIn("starting"),
      input: {},
      expected: {
        dot: "moving",
        state: plain("Waiting for a machine"),
        next: plain("Starts when one is free"),
        role: "status",
      },
    },
    {
      name: "awake Automations",
      summary: { kind: "automation", idleMinutes: 45 },
      input: { sessions: sessionsOf(2) },
      expected: reading(
        "awake",
        plain("Awake"),
        plain("Stops after 45 min idle"),
      ),
    },
    {
      name: "released Automations",
      summary: { kind: "automation", state: "released" },
      input: {},
      expected: reading(
        "resting",
        plain("Not running"),
        plain("The next shell starts it"),
      ),
    },
    {
      name: "stopped Automations",
      summary: { kind: "automation", state: "stopped" },
      input: {},
      expected: reading(
        "resting",
        plain("Stopped"),
        plain("The next shell starts it"),
      ),
    },
    {
      name: "failed Automations",
      summary: { kind: "automation", state: "failed" },
      input: {},
      expected: reading("failed", destructive("Failed to start"), null),
    },
    {
      name: "a withdrawn sandbox",
      summary: {
        state: "suspended",
        withdrawalEndsAt: Date.UTC(2026, 11, 1),
      },
      input: {},
      expected: reading(
        "resting",
        plain("Suspended"),
        plain(`Removed on ${formatSandboxUtcDay(Date.UTC(2026, 11, 1))}`),
      ),
    },
  ] satisfies readonly {
    readonly name: string;
    readonly summary: Partial<SandboxSummary>;
    readonly input: Partial<Omit<SandboxRowStatusInput, "summary">>;
    readonly expected: SandboxRowStatus;
  }[])("reads $name", ({ summary, input, expected }) => {
    expect(statusOf(summary, input)).toEqual(expected);
  });

  it.each([
    { action: "suspend", word: "Suspending…" },
    { action: "resume", word: "Resuming…" },
    { action: "start", word: "Starting…" },
    { action: "stop", word: "Stopping…" },
    { action: "destroy", word: "Destroying…" },
    { action: "retry", word: "Retrying…" },
    { action: "retry-applying", word: "Applying…" },
    { action: "repair-setup", word: "Repairing…" },
    { action: "cancel-wait", word: "Cancelling…" },
  ] as const)("announces a pending $action", ({ action, word }) => {
    expect(statusOf({}, { outcome: { kind: "pending", action } })).toEqual({
      dot: "moving",
      state: plain(word),
      next: SUSPENDS,
      role: "status",
    });
  });

  it.each([
    {
      name: "a failed verb",
      summary: {},
      input: {
        outcome: {
          kind: "failed",
          verb: "suspend",
          reference: "SBX-0601",
          reason: null,
        },
      },
      expected: {
        dot: "awake",
        state: destructive("Couldn't suspend"),
        next: plain("SBX-0601"),
        role: "alert",
      },
    },
    {
      name: "a failed cancel of the wait",
      summary: waitingIn("resuming"),
      input: { outcome: { kind: "cancel-failed" } },
      expected: {
        dot: "moving",
        state: destructive("Couldn't cancel the wait"),
        next: plain("Resumes when one is free"),
        role: "alert",
      },
    },
    {
      name: "settings that failed to apply again",
      summary: {},
      input: {
        outcome: { kind: "applying-failed" },
        setupFailed: { applied: 2, total: 5 },
      },
      expected: {
        dot: "failed",
        state: destructive("Setup failed"),
        next: plain("2 of 5 settings applied · SBX-0520"),
        role: "alert",
      },
    },
    {
      name: "an Automations host that did not start again",
      summary: { kind: "automation", state: "failed" },
      input: {
        outcome: { kind: "retry-failed", reason: "No machine took it." },
      },
      expected: {
        dot: "failed",
        state: destructive("Failed to start"),
        next: plain("No machine took it."),
        role: "alert",
      },
    },
    {
      name: "a skipped Destroy",
      summary: {},
      input: {
        outcome: { kind: "destroy-skipped", reason: "It is busy." },
      },
      expected: {
        dot: "awake",
        state: plain("Awake"),
        next: plain("Skipped · It is busy."),
        role: "status",
      },
    },
  ] satisfies readonly {
    readonly name: string;
    readonly summary: Partial<SandboxSummary>;
    readonly input: {
      readonly outcome: SandboxRowOutcome;
      readonly setupFailed?: SandboxRowStatusInput["setupFailed"];
    };
    readonly expected: SandboxRowStatus;
  }[])("puts $name over the row's state", ({ summary, input, expected }) => {
    expect(statusOf(summary, input)).toEqual(expected);
  });

  it.each([
    { name: "the viewer", wakePayer: { userId: "u-me", displayName: "Me" } },
    {
      name: "another member",
      wakePayer: { userId: "payer", displayName: "Priya" },
    },
    {
      name: "a payer with no name",
      wakePayer: { userId: "payer", displayName: null },
    },
  ])(
    "names the team whose credits ran out with $name as the wake payer",
    ({ wakePayer }) => {
      expect(
        statusOf(
          { state: "suspended", frozen: true, wakePayer },
          { credits: PLATFORM },
        ).next,
      ).toEqual(plain("Platform's credits ran out"));
    },
  );

  it("dates a frozen row's removal, with no cause, while whose credits it uses is unknown", () => {
    expect(
      statusOf(
        { state: "suspended", frozen: true, frozenAt: FROZEN_AT },
        { credits: null },
      ).next,
    ).toEqual(plain(`Removed on ${formatSandboxDate(FROZEN_REMOVAL, false)}`));
  });

  it("reads a create whose image failed verification by its reference on the row and that sentence in its chat", () => {
    const summary = {
      state: "failed",
      failureCode: "firecracker-node-template-mismatch",
      lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
    } as const;

    expect(statusOf(summary, {}).next).toEqual(plain("SBX-0512"));
    expect(sandboxFailedChatLine(sandboxSummaryFixture(summary))).toBe(
      "Couldn't start build-box at 11:01. The sandbox image failed verification. · SBX-0512",
    );
  });

  it("copies the support reference with the sandbox id, or the id alone with none", () => {
    expect(sandboxSupportReferenceLine("create:x", "sbx_1")).toBe(
      "SBX-0412 · sbx_1",
    );
    expect(sandboxSupportReferenceLine("zzz", "sbx_1")).toBe("sbx_1");
  });
});

interface MenuCase {
  readonly name: string;
  readonly summary: Partial<SandboxSummary>;
  readonly unreachable: boolean;
  readonly frozenOffersAddCredits: boolean;
  /** The settings repair the host knows, on a row whose setup failed. */
  readonly settings: "retry-applying" | "repair-setup" | null;
  readonly setupFailed: boolean;
  readonly failedVerb: "suspend" | "resume" | "destroy" | null;
  readonly suspendAnyway: boolean;
  readonly addCredits: "before-retry" | "after-retry" | null;
  readonly menu: readonly (readonly string[])[];
}

const MENU_CASE = {
  unreachable: false,
  frozenOffersAddCredits: false,
  settings: null,
  setupFailed: false,
  failedVerb: null,
  suspendAnyway: false,
  addCredits: null,
} as const;

const AWAKE_GROUPS = [
  ["Rename", "Idle settings…", "Stop"],
  ["Destroy"],
] as const;
const RESTING_GROUP = ["Rename", "Idle settings…"] as const;
const MOVING_MENU = [["Destroy"]] as const;

const MENUS: readonly MenuCase[] = [
  {
    ...MENU_CASE,
    name: "awake",
    summary: {},
    menu: [["Suspend", "Open terminal", "New task here"], ...AWAKE_GROUPS],
  },
  {
    ...MENU_CASE,
    name: "an agent's awake sandbox",
    summary: { burst: true },
    menu: [
      ["Keep this sandbox", "Open terminal", "New task here"],
      ...AWAKE_GROUPS,
    ],
  },
  {
    ...MENU_CASE,
    name: "a setup build's sandbox",
    summary: { burst: true, setupBuild: true },
    menu: [["Open terminal", "New task here"], ...AWAKE_GROUPS],
  },
  {
    ...MENU_CASE,
    name: "setup failed, with Retry applying",
    summary: {},
    setupFailed: true,
    settings: "retry-applying",
    menu: [
      ["Retry applying"],
      ["Open terminal", "Suspend", "Stop", "Choose another host"],
      ["Rename"],
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "setup failed, with Repair setup",
    summary: { guestConfigured: false },
    setupFailed: true,
    settings: "repair-setup",
    menu: [
      ["Repair setup"],
      ["Open terminal", "Suspend", "Stop", "Choose another host"],
      ["Rename"],
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "setup failed, with no repair",
    summary: { guestConfigured: false },
    setupFailed: true,
    menu: [
      ["Open terminal", "Suspend", "Stop", "Choose another host"],
      ["Rename"],
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "not reachable",
    summary: {},
    unreachable: true,
    menu: [["Stop"], ["Rename"], ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "suspended",
    summary: { state: "suspended" },
    menu: [
      ["Resume", "Open terminal", "New task here"],
      RESTING_GROUP,
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "stopped",
    summary: { state: "stopped" },
    menu: [["Start"], RESTING_GROUP, ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "suspended inside its warning lead",
    summary: {
      state: "suspended",
      destroyAt: AFTER_MIDNIGHT,
      destroyAfterRestingMinutes: 10_080,
    },
    menu: [
      ["Give it another 7 days"],
      ["Resume", "Open terminal", "New task here"],
      RESTING_GROUP,
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "stopped inside its warning lead",
    summary: {
      state: "stopped",
      destroyAt: AFTER_MIDNIGHT,
      destroyAfterRestingMinutes: 10_080,
    },
    menu: [["Give it another 7 days"], ["Start"], RESTING_GROUP, ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "out of credits with Add credits",
    summary: { state: "suspended", frozen: true },
    frozenOffersAddCredits: true,
    menu: [["Add credits ↗"], ["Rename"], ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "out of credits without Add credits",
    summary: { state: "suspended", frozen: true },
    menu: [["Resume"], ["Rename"], ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "failed",
    summary: { state: "failed" },
    menu: [["Retry"], ["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "an agent's failed sandbox",
    summary: { state: "failed", burst: true },
    menu: [["Destroy"]],
  },
  {
    ...MENU_CASE,
    name: "creating",
    summary: { state: "creating" },
    menu: MOVING_MENU,
  },
  {
    ...MENU_CASE,
    name: "suspending",
    summary: { state: "suspending" },
    menu: MOVING_MENU,
  },
  {
    ...MENU_CASE,
    name: "stopping",
    summary: { state: "stopping" },
    menu: MOVING_MENU,
  },
  {
    ...MENU_CASE,
    name: "resuming",
    summary: { state: "resuming" },
    menu: [],
  },
  {
    ...MENU_CASE,
    name: "starting",
    summary: { state: "starting" },
    menu: [],
  },
  {
    ...MENU_CASE,
    name: "being destroyed",
    summary: { state: "destroying" },
    menu: [],
  },
  {
    ...MENU_CASE,
    name: "awake Automations",
    summary: { kind: "automation" },
    menu: [["Open terminal"], ["Rename"]],
  },
  {
    ...MENU_CASE,
    name: "Automations after a failed start",
    summary: { kind: "automation", state: "failed" },
    menu: [["Retry"], ["Rename"]],
  },
  {
    ...MENU_CASE,
    name: "after a failed Suspend",
    summary: {},
    failedVerb: "suspend",
    menu: [
      ["Retry suspend"],
      ["Open terminal", "New task here"],
      ...AWAKE_GROUPS,
    ],
  },
  {
    ...MENU_CASE,
    name: "after a Suspend refused as busy",
    summary: {},
    failedVerb: "suspend",
    suspendAnyway: true,
    menu: [
      ["Retry suspend", "Suspend anyway"],
      ["Open terminal", "New task here"],
      ...AWAKE_GROUPS,
    ],
  },
  {
    ...MENU_CASE,
    name: "after a Resume refused for credits",
    summary: { state: "suspended" },
    failedVerb: "resume",
    addCredits: "before-retry",
    menu: [
      ["Add credits ↗", "Retry resume"],
      ["Open terminal", "New task here"],
      RESTING_GROUP,
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "after a Resume refused for credits, once Retry leads",
    summary: { state: "suspended" },
    failedVerb: "resume",
    addCredits: "after-retry",
    menu: [
      ["Retry resume", "Add credits ↗"],
      ["Open terminal", "New task here"],
      RESTING_GROUP,
      ["Destroy"],
    ],
  },
  {
    ...MENU_CASE,
    name: "after a failed Destroy",
    summary: { state: "suspended" },
    failedVerb: "destroy",
    menu: [
      ["Retry destroy"],
      ["Resume", "Open terminal", "New task here"],
      RESTING_GROUP,
    ],
  },
];

function menuRun(): void {}

/** A row that can run everything a menu can list. */
const EVERY_RUN: Required<SandboxRowMenuRuns> = {
  suspend: menuRun,
  "suspend-anyway": menuRun,
  resume: menuRun,
  start: menuRun,
  stop: menuRun,
  keep: menuRun,
  retry: menuRun,
  "retry-failed": menuRun,
  "retry-applying": menuRun,
  "repair-setup": menuRun,
  "add-credits": menuRun,
  "change-payer": menuRun,
  "open-tab": menuRun,
  "open-terminal": menuRun,
  "choose-another-host": menuRun,
  rename: menuRun,
  "idle-settings": menuRun,
  "give-another": menuRun,
  "cancel-wait": menuRun,
  destroy: menuRun,
};

describe("sandboxRowMenu", () => {
  it("leaves out an action the row has nothing to run for", () => {
    const actions = sandboxRowActions({
      summary: sandboxSummaryFixture({}),
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    });
    const offered = (runs: SandboxRowMenuRuns) =>
      sandboxRowMenu({
        actions,
        failedVerb: null,
        addCredits: null,
        giveAnother: null,
        setupFailed: false,
        runs,
      }).map((group) => group.map((entry) => entry.label));
    // What a row with nothing failed can run.
    const healthy = {
      ...EVERY_RUN,
      "suspend-anyway": null,
      "choose-another-host": null,
    };

    expect(offered(healthy)[0]).toEqual([
      "Suspend",
      "Open terminal",
      "New task here",
    ]);
    expect(offered({ ...healthy, "open-terminal": null })[0]).toEqual([
      "Suspend",
      "New task here",
    ]);
  });

  it.each(MENUS)("offers, group by group: $name", (row) => {
    const summary = sandboxSummaryFixture(row.summary);
    const actions = sandboxRowActions({
      summary,
      unreachable: row.unreachable,
      frozenOffersAddCredits: row.frozenOffersAddCredits,
      settingsFailed: row.setupFailed,
    });

    expect(
      sandboxRowMenu({
        // The row offers whichever repair its host knows.
        actions:
          actions.primary === "retry-applying"
            ? { primary: row.settings, menu: actions.menu }
            : actions,
        failedVerb: row.failedVerb,
        addCredits: row.addCredits,
        giveAnother: sandboxGiveAnotherLabel(summary, LATE_EVENING),
        setupFailed: row.setupFailed,
        runs: {
          ...EVERY_RUN,
          "suspend-anyway": row.suspendAnyway ? menuRun : null,
          "choose-another-host": row.setupFailed ? menuRun : null,
        },
      }).map((group) => group.map((entry) => entry.label)),
    ).toEqual(row.menu);
  });
});

describe("sandboxRowPurpose", () => {
  const personal: SandboxPageConfiguration = { kind: "personal" };

  it.each([
    {
      name: "Personal with a task",
      configuration: personal,
      summary: {
        createdByTaskTitle: "Release Notes",
        createdByAgentName: "Planner",
      },
      expected: { starter: null, purpose: "Release Notes" },
    },
    {
      name: "Personal with only an agent",
      configuration: personal,
      summary: { createdByAgentName: "Planner" },
      expected: { starter: null, purpose: "Created by Planner" },
    },
    {
      name: "Personal with neither",
      configuration: personal,
      summary: {},
      expected: { starter: null, purpose: null },
    },
    {
      name: "a team row the viewer started",
      configuration: PLATFORM,
      summary: {
        createdBy: { userId: "u-me", displayName: null },
        createdByTaskTitle: "Release Notes",
      },
      expected: { starter: "You", purpose: "Release Notes" },
    },
    {
      name: "a team row another member started",
      configuration: PLATFORM,
      summary: { createdBy: { userId: "u-priya", displayName: "Priya" } },
      expected: { starter: "Priya", purpose: null },
    },
    {
      name: "a team row a member with no name started",
      configuration: PLATFORM,
      summary: { createdBy: { userId: "u-hidden", displayName: null } },
      expected: { starter: null, purpose: null },
    },
    {
      name: "a team row an agent started",
      configuration: PLATFORM,
      summary: { burst: true, createdByAgentName: "Planner" },
      expected: { starter: "Planner", purpose: null },
    },
    {
      name: "a team row an agent with no name started",
      configuration: PLATFORM,
      summary: { burst: true },
      expected: { starter: "An agent", purpose: null },
    },
    {
      name: "Automations on Personal",
      configuration: personal,
      summary: { kind: "automation" },
      expected: {
        starter: null,
        purpose: "Built in, for your long-running shells",
      },
    },
    {
      name: "Automations on a team",
      configuration: PLATFORM,
      summary: { kind: "automation" },
      expected: {
        starter: null,
        purpose: "Built in, for the team's long-running shells",
      },
    },
  ] satisfies readonly {
    readonly name: string;
    readonly configuration: SandboxPageConfiguration;
    readonly summary: Partial<SandboxSummary>;
    readonly expected: SandboxRowPurpose;
  }[])("says whose and what for on $name", (row) => {
    expect(
      sandboxRowPurpose(
        sandboxSummaryFixture(row.summary),
        row.configuration,
        "u-me",
      ),
    ).toEqual(row.expected);
  });
});

describe("sandboxRowCost", () => {
  const rate = (figure: string) => ({ figure, hourly: true });
  const amount = (figure: string) => ({ figure, hourly: false });

  it.each([
    {
      name: "an awake rate",
      summary: {},
      credits: { kind: "personal" },
      today: 50,
      expected: rate("$0.12"),
    },
    {
      name: "a growing size's range",
      summary: {
        priceMcPerHour: {
          awakeMc: 263,
          suspendedMc: 7,
          stoppedMc: 7,
          offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
        },
      },
      credits: { kind: "personal" },
      today: 0,
      expected: rate("$0.14–$1.44"),
    },
    {
      name: "an awake row with no price",
      summary: { priceMcPerHour: null },
      credits: { kind: "personal" },
      today: 50,
      expected: amount("—"),
    },
    {
      name: "unmetered personal Automations",
      summary: { kind: "automation", priceMcPerHour: null },
      credits: { kind: "personal" },
      today: 0,
      expected: amount("Free"),
    },
    {
      name: "a team's unpriced Automations",
      summary: { kind: "automation", priceMcPerHour: null },
      credits: PLATFORM,
      today: 0,
      expected: amount("—"),
    },
    {
      name: "a resting row's day",
      summary: { state: "suspended" },
      credits: { kind: "personal" },
      today: 50,
      expected: amount("$0.05 today"),
    },
    {
      name: "a resting row's day below a cent",
      summary: { state: "suspended" },
      credits: { kind: "personal" },
      today: 3,
      expected: amount("under $0.01 today"),
    },
    {
      name: "a resting row with nothing today",
      summary: { state: "stopped" },
      credits: { kind: "personal" },
      today: 0,
      expected: amount("—"),
    },
    {
      name: "a row waiting for a machine",
      summary: waitingIn("resuming"),
      credits: { kind: "personal" },
      today: 50,
      expected: amount("$0.05 today"),
    },
  ] satisfies readonly {
    readonly name: string;
    readonly summary: Partial<SandboxSummary>;
    readonly credits: SandboxPageConfiguration;
    readonly today: number;
    readonly expected: SandboxRowCost;
  }[])("figures $name", ({ summary, credits, today, expected }) => {
    expect(
      sandboxRowCost(
        sandboxSummaryFixture(summary),
        credits,
        sandboxCostFixture({ todayMillicredits: today }),
      ),
    ).toEqual(expected);
  });
});

describe("a released sandbox's line in its chat", () => {
  it("names the sandbox, its kept files and what starts it", () => {
    expect(sandboxReleasedChatLine("e2e-auto")).toBe(
      "e2e-auto is not running · files kept · the next shell starts it",
    );
  });
});

describe("sandboxIdleTag", () => {
  const cases = [
    {
      label: "failed nonburst setup build",
      summary: { state: "failed", setupBuild: true },
      expected: "Removed when the setup build ends",
    },
    {
      label: "awake setup build",
      summary: { state: "awake", setupBuild: true },
      expected: "Removed when the setup build ends",
    },
    {
      label: "suspended setup build",
      summary: { state: "suspended", setupBuild: true },
      expected: null,
    },
    {
      label: "ordinary awake sandbox",
      summary: { state: "awake", setupBuild: false },
      expected: null,
    },
  ] satisfies readonly {
    readonly label: string;
    readonly summary: Pick<SandboxSummary, "state" | "setupBuild">;
    readonly expected: string | null;
  }[];

  it.each(cases)(
    "chooses the status tag with a null idle period for $label",
    ({ summary, expected }) => {
      const row = sandboxSummaryFixture({
        ...summary,
        burst: false,
        idleMinutes: null,
      });
      expect(sandboxIdleTag(row, row.idleMinutes)).toBe(expected);
    },
  );
});

describe("sandboxIdlePolicyLine", () => {
  it("gives a withdrawn non-burst row the idle clause alone, never the burst sentence", () => {
    expect(
      sandboxIdlePolicyLine(
        sandboxSummaryFixture({
          idleMinutes: null,
          burst: false,
          destroyAfterRestingMinutes: null,
          withdrawalEndsAt: Date.UTC(2026, 11, 1),
        }),
      ),
    ).toBe(`Suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`);
  });

  it("gives a withdrawn agent's row the idle clause alone, and keeps a failed one's own sentence: the guard does not swallow it", () => {
    const withdrawn = {
      idleMinutes: null,
      burst: true,
      withdrawalEndsAt: Date.UTC(2026, 11, 1),
    };
    expect(sandboxIdlePolicyLine(sandboxSummaryFixture(withdrawn))).toBe(
      `Suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    );
    expect(
      sandboxIdlePolicyLine(
        sandboxSummaryFixture({ ...withdrawn, state: "failed" }),
      ),
    ).toBe(
      `destroys itself after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle minutes · files on it are lost then`,
    );
  });

  it("gives an ordinary row its idle period and idle days, with the server's default idle minutes", () => {
    expect(
      sandboxIdlePolicyLine(
        sandboxSummaryFixture({
          idleMinutes: null,
          burst: false,
          destroyAfterRestingMinutes: 10_080,
          withdrawalEndsAt: null,
        }),
      ),
    ).toBe(
      `Suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min · destroyed after 7 days suspended or stopped`,
    );
  });
});

describe("a failed agent's sandbox's resting line", () => {
  const DESTROY_AT = Date.UTC(2027, 0, 15, 12);

  describe.each([
    { name: "setup build's", setupBuild: true },
    { name: "ordinary", setupBuild: false },
  ] as const)("a failed agent's $name row", ({ setupBuild }) => {
    it.each([
      { period: "a 7-day period", row: { destroyAfterRestingMinutes: 10_080 } },
      { period: "no period", row: { destroyAfterRestingMinutes: null } },
      {
        period: "a removal date",
        row: { destroyAfterRestingMinutes: 10_080, destroyAt: DESTROY_AT },
      },
    ] as const)("makes no resting promise with $period", ({ row }) => {
      expect(
        sandboxRestingPolicyLine(
          sandboxSummaryFixture({
            burst: true,
            setupBuild,
            state: "failed",
            ...row,
          }),
        ),
      ).toBeNull();
    });
  });

  it.each([null, "boot-timeout", "stop:provider-error"])(
    "gives a failed setup build's sandbox its build lifetime (%s)",
    (failureCode) => {
      const build = sandboxSummaryFixture({
        state: "failed",
        burst: true,
        setupBuild: true,
        failureCode,
      });
      expect(sandboxIdlePolicyLine(build)).toBe(
        "Removed when the setup build ends",
      );
      expect(sandboxIdlePolicyLine({ ...build, setupBuild: false })).toContain(
        "destroys itself after",
      );
    },
  );

  it("still reads its own idle sentence", () => {
    expect(
      sandboxIdlePolicyLine(
        sandboxSummaryFixture({
          idleMinutes: null,
          burst: true,
          setupBuild: false,
          state: "failed",
          destroyAfterRestingMinutes: 10_080,
        }),
      ),
    ).toBe(
      `destroys itself after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle minutes · files on it are lost then`,
    );
  });
});

describe("sandboxFrozenClock", () => {
  it("dates the removal thirty days after the freeze", () => {
    const frozenAt = new Date(2026, 9, 9, 12, 0).getTime();
    const destroyAt = new Date(2026, 10, 8, 12, 0).getTime();
    const clock = sandboxFrozenClock(frozenAt);

    expect(clock).toBe(
      `Will be removed on ${formatSandboxDate(destroyAt, false)}`,
    );
  });
});

describe("sandboxRegionLabel", () => {
  it("renders the label the server sends, never the region id", () => {
    expect(
      sandboxRegionLabel(
        sandboxSummaryFixture({
          region: "us-west-3",
          regionLabel: "United States (West)",
        }),
      ),
    ).toBe("United States (West)");
  });

  it("is null for a row with no label or an empty one", () => {
    expect(
      sandboxRegionLabel(
        sandboxSummaryFixture({ region: "us-west-3", regionLabel: null }),
      ),
    ).toBeNull();
    expect(
      sandboxRegionLabel(
        sandboxSummaryFixture({ region: "us-west-3", regionLabel: "" }),
      ),
    ).toBeNull();
  });
});

describe("sandboxTodayCost", () => {
  const awake = sandboxSummaryFixture({ state: "awake" });

  it("says less than a cent in the first minute after a wake, never $0.00", () => {
    // $0.12 an hour for one minute is a fifth of a cent.
    expect(sandboxTodayCost(awake, null, 60_000)).toBe("under $0.01 so far");
  });

  const cost = (todayMillicredits: number): SandboxCost => ({
    sandboxId: "sbx-1",
    currentRateMillicreditsPerHour: 120,
    state: "awake",
    frozen: false,
    charged: {
      computeMillicredits: 0,
      storageMillicredits: 0,
      sinceCreatedAt: NOW,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits,
    todayAwakeMs: null,
    history: [],
    keptFilesMillicredits: null,
  });

  it("reads a ledger's day below a cent as under $0.01 so far and a cent or more in dollars", () => {
    expect(sandboxTodayCost(awake, cost(3), 0)).toBe("under $0.01 so far");
    expect(sandboxTodayCost(awake, cost(20), 0)).toBe("$0.02 today");
  });

  it("shows posted cost but no estimate while waiting for capacity", () => {
    const waiting = sandboxSummaryFixture(waitingIn("starting"));
    expect(sandboxTodayCost(waiting, cost(20), 0)).toBe("$0.02 today");
    expect(sandboxTodayCost(waiting, null, 30 * 60_000)).toBeNull();
  });

  it("says the accrual once it reaches a cent", () => {
    expect(sandboxTodayCost(awake, null, 30 * 60_000)).toBe("$0.06 so far");
  });

  it("uses today's ledger total for a size that grows across a day rollover", () => {
    // Grown to 4/8: two hours at its current rate would read `$0.53 so far`.
    const twoHoursMs = 2 * 60 * 60_000;
    const growing = sandboxSummaryFixture({
      state: "awake",
      diskMb: 51_200,
      grows: { cpus: 16, memoryMb: 65_536 },
      priceMcPerHour: {
        awakeMc: 263,
        suspendedMc: 7,
        stoppedMc: 7,
        offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
      },
    });
    const ledger: SandboxCost = {
      sandboxId: "sbx-1",
      currentRateMillicreditsPerHour: 263,
      state: "awake",
      frozen: false,
      charged: {
        computeMillicredits: 5_000,
        storageMillicredits: 1_000,
        sinceCreatedAt: NOW,
      },
      pendingMillicredits: 500,
      segments: [],
      todayMillicredits: 0,
      todayAwakeMs: null,
      history: [],
      keptFilesMillicredits: null,
    };

    expect(sandboxTodayCost(growing, ledger, twoHoursMs)).toBe(
      "under $0.01 so far",
    );
    expect(sandboxTodayCost(growing, null, twoHoursMs)).toBeNull();
    expect(
      sandboxTodayCost(
        growing,
        { ...ledger, todayMillicredits: 3 },
        twoHoursMs,
      ),
    ).toBe("under $0.01 so far");
  });
});

describe("sandboxShapeAndCostLine", () => {
  it("shows a growing size's full range in the row", () => {
    // Grown to 4/8: the range still starts at the start's rate.
    const summary = sandboxSummaryFixture({
      state: "awake",
      diskMb: 51_200,
      grows: { cpus: 16, memoryMb: 65_536 },
      priceMcPerHour: {
        awakeMc: 263,
        suspendedMc: 7,
        stoppedMc: 7,
        offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
      },
    });

    expect(sandboxShapeAndCostLine(summary, { kind: "personal" })).toBe(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44 an hour while awake · uses your credits",
    );
  });

  it("puts the agent and its task on an agent sandbox's shape line", () => {
    const line = sandboxShapeAndCostLine(
      sandboxSummaryFixture({
        burst: true,
        createdByAgentId: "agent-1",
        createdByAgentName: "Planner",
        createdByTaskTitle: "Sandbox setup",
      }),
      { kind: "personal" },
    );
    expect(line).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · created by Planner for Sandbox setup",
    );
    expect(
      sandboxShapeAndCostLine(
        sandboxSummaryFixture({
          burst: true,
          createdByAgentId: "agent-1",
          createdByAgentName: "Planner",
          createdByTaskTitle: null,
        }),
        { kind: "personal" },
      ),
    ).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · created by Planner",
    );
  });

  it("keeps the task on a kept row, which is not burst", () => {
    const kept = sandboxSummaryFixture({
      burst: false,
      createdByAgentId: "agent-1",
      createdByAgentName: "Planner",
      createdByTaskTitle: "Sandbox setup",
    });
    expect(sandboxShapeAndCostLine(kept, { kind: "personal" })).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses your credits · created by Planner for Sandbox setup",
    );
    expect(
      sandboxShapeAndCostLine(
        sandboxSummaryFixture({
          burst: false,
          createdByTaskTitle: "Sandbox setup",
        }),
        { kind: "personal" },
      ),
    ).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses your credits · for Sandbox setup",
    );
  });
});

describe("who a destroyed sandbox's line names", () => {
  const hidden = { userId: "other", displayName: null };

  it("omits an unnamed destroyer", () => {
    const at = new Date(2026, 9, 25, 11, 1).getTime();
    expect(
      sandboxDestroyedLine(
        { name: "e2e-sbx-win2", at, actor: hidden },
        "viewer",
      ),
    ).toBe("e2e-sbx-win2 was destroyed at 11:01.");
    expect(
      sandboxDestroyedLine(
        {
          name: "e2e-sbx-win2",
          at,
          actor: { userId: "other", displayName: "Priya" },
        },
        "viewer",
      ),
    ).toBe("e2e-sbx-win2 was destroyed by Priya at 11:01.");
  });
});

describe("a stopped row's state line, by who stopped it", () => {
  const operation = (overrides: Partial<SandboxOperation>): SandboxOperation =>
    stoppedBy({ at: new Date(2026, 9, 25, 9, 49).getTime(), ...overrides });
  const leadOf = (overrides: Partial<SandboxSummary>): string =>
    statusOf({ state: "stopped", ...overrides }, {}).state.text;
  const lead = (stopped: SandboxOperation | null): string =>
    leadOf({ operation: stopped });

  it.each([
    {
      name: "the viewer suspended",
      cause: "verb",
      actor: { userId: "u-me", displayName: "Me" },
    },
    { name: "the idle rule suspended", cause: "idle", actor: null },
  ])(
    "says only Stopped for an awake sandbox $name that landed stopped by a failure",
    ({ cause, actor }) => {
      expect(lead(operation({ cause, outcomeCause: "failure", actor }))).toBe(
        "Stopped",
      );
    },
  );

  it("says Stopped unexpectedly for a node-loss failure code with no operation on the row", () => {
    expect(leadOf({ operation: null, failureCode: "node-deleted" })).toBe(
      "Stopped unexpectedly",
    );
  });

  it.each([
    {
      name: "the provider lost it",
      summary: {
        operation: operation({
          fromState: "suspended",
          cause: "failure",
          outcomeCause: "failure",
          outcomeDetail: "provider-lost",
          actor: null,
        }),
      },
    },
    {
      name: "the reconciler found the provider had lost it",
      summary: {
        operation: operation({
          fromState: "suspended",
          cause: "reconcile",
          outcomeCause: "reconcile",
          outcomeDetail: "provider-lost",
          actor: null,
        }),
      },
    },
    {
      name: "a provider-loss failure code with no operation on the row",
      summary: { operation: null, failureCode: "provider-lost" },
    },
  ])("says Stopped unexpectedly when $name", ({ summary }) => {
    expect(leadOf(summary)).toBe("Stopped unexpectedly");
  });

  it.each([
    { name: "the operation's detail", failureCode: null },
    { name: "the row's failure code too", failureCode: "node-deleted" },
  ])(
    "says Stopped after a failed wake for a Start that failed back to stopped whose node was deleted ($name), as History does",
    ({ failureCode }) => {
      expect(
        leadOf({
          failureCode,
          operation: operation({
            fromState: "stopped",
            outcomeCause: "failure",
            outcomeDetail: "node-deleted",
          }),
        }),
      ).toBe("Stopped after a failed wake");
    },
  );

  it("guard: says Stopped for a Start cancelled while it waited", () => {
    expect(
      leadOf({
        failureCode: "capacity-wait-cancelled",
        operation: operation({
          fromState: "stopped",
          outcomeCause: "failure",
          outcomeDetail: "capacity-wait-cancelled",
        }),
      }),
    ).toBe("Stopped");
  });

  it("says Stopped for the system's own stop or a row no operation has moved", () => {
    expect(lead(operation({ actor: null, cause: "idle" }))).toBe("Stopped");
    expect(lead(null)).toBe("Stopped");
  });

  it("says Stopped when the member who stopped it has no name", () => {
    expect(
      lead(operation({ actor: { userId: "u-hidden", displayName: null } })),
    ).toBe("Stopped");
  });
});

describe("the sessions list as pills", () => {
  it("names a terminal agent not renamed Terminal agent, and a chat the host sends no name for Agent", () => {
    const chat = agentSessionFixture({ sessionId: "c1", name: null });
    const terminalAgent = agentSessionFixture({
      kind: "terminal-agent",
      sessionId: "ta1",
      name: null,
    });
    expect(sandboxAgentSessionName(chat)).toBeNull();
    expect(sandboxAgentSessionName(terminalAgent)).toBe("Terminal agent");
    expect(
      sandboxAgentSessionName(agentSessionFixture({ name: "Planner" })),
    ).toBe("Planner");
    expect(
      sandboxSessionPills(
        liveSessionReport(
          { agents: [chat, terminalAgent], terminals: [] },
          false,
        ),
      ).map((pill) => pill.label),
    ).toEqual(["Agent", "Terminal agent"]);
  });

  it("lists agents first, marks an agent mid-turn as working, and gives a terminal its name or Terminal", () => {
    expect(
      sandboxSessionPills(
        liveSessionReport(
          {
            agents: [
              agentSessionFixture({
                sessionId: "c1",
                name: "Planner",
                working: true,
              }),
            ],
            terminals: [
              terminalSessionFixture({ sessionId: "t1", name: null }),
              terminalSessionFixture({ sessionId: "t2", name: "build" }),
            ],
          },
          true,
        ),
      ),
    ).toEqual([
      { key: "agent:c1", label: "Planner", working: true },
      { key: "terminal:t1", label: "Terminal", working: false },
      { key: "terminal:t2", label: "build", working: false },
    ]);
  });

  it("has no pills without a live list", () => {
    expect(sandboxSessionPills({ kind: "unknown" })).toEqual([]);
    expect(sandboxSessionPills({ kind: "stale", count: 2, at: 1_000 })).toEqual(
      [],
    );
  });
});

describe("team credits in the shape and cost line", () => {
  const team: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-a",
    teamName: "Acme",
    environmentId: null,
  };
  const summary = sandboxSummaryFixture({
    state: "awake",
    wakePayer: { userId: "payer", displayName: "Priya" },
    priceMcPerHour: { awakeMc: 210, suspendedMc: 1, stoppedMc: 1 },
  });
  const HOURLY = "Linux · 2 vCPU · 4 GB · $0.21 an hour while awake";
  const CREDITS = `${HOURLY} · uses Acme's credits`;

  it("shows a growing shape's range on a team row", () => {
    const growing = sandboxSummaryFixture({
      state: "awake",
      diskMb: 51_200,
      grows: { cpus: 16, memoryMb: 65_536 },
      priceMcPerHour: {
        awakeMc: 263,
        suspendedMc: 7,
        stoppedMc: 7,
        offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
      },
    });

    expect(sandboxShapeAndCostLine(growing, team)).toBe(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44 an hour while awake · uses Acme's credits",
    );
  });

  it("names the team's credits whether another member paid last or no payer is named", () => {
    expect(sandboxShapeAndCostLine(summary, team)).toBe(CREDITS);
    expect(sandboxShapeAndCostLine({ ...summary, wakePayer: null }, team)).toBe(
      CREDITS,
    );
  });
  it("keeps the same team credit line on suspended and stopped rows", () => {
    expect(
      sandboxShapeAndCostLine({ ...summary, state: "suspended" }, team),
    ).toBe(CREDITS);
    expect(
      sandboxShapeAndCostLine({ ...summary, state: "stopped" }, team),
    ).toBe(CREDITS);
  });
  it("uses the team's name when the wake payer has no display name", () => {
    const unnamed = {
      ...summary,
      wakePayer: { userId: "payer", displayName: null },
    };
    expect(sandboxShapeAndCostLine(unnamed, team)).toBe(CREDITS);
    expect(
      sandboxShapeAndCostLine({ ...unnamed, state: "suspended" }, team),
    ).toBe(CREDITS);
    expect(
      sandboxShapeAndCostLine({ ...unnamed, state: "stopped" }, team),
    ).not.toContain("waking it makes you the payer");
  });
  it("keeps team credits on frozen rows and preserves personal credits", () => {
    expect(
      sandboxShapeAndCostLine(
        { ...summary, state: "suspended", frozen: true },
        team,
      ),
    ).toBe(`${HOURLY} · uses Acme's credits`);
    expect(
      sandboxShapeAndCostLine(
        { ...summary, state: "suspended" },
        { kind: "personal" },
      ),
    ).toBe(
      "Linux · 2 vCPU · 4 GB · $0.21 an hour while awake · uses your credits",
    );
  });
  describe("an agent-created team row", () => {
    const CREATOR = "created by Planner for Sandbox setup";
    const agentRow = (overrides: Partial<SandboxSummary>): SandboxSummary => ({
      ...summary,
      burst: true,
      createdByAgentId: "agent-1",
      createdByAgentName: "Planner",
      createdByTaskTitle: "Sandbox setup",
      ...overrides,
    });

    it.each(["suspended", "stopped"] as const)(
      "puts the creator on a %s burst row",
      (state) => {
        expect(sandboxShapeAndCostLine(agentRow({ state }), team)).toBe(
          `${HOURLY} · ${CREATOR}`,
        );
      },
    );

    it("keeps the creator on awake and personal rows", () => {
      expect(sandboxShapeAndCostLine(agentRow({ state: "awake" }), team)).toBe(
        `${HOURLY} · ${CREATOR}`,
      );
      expect(
        sandboxShapeAndCostLine(agentRow({ state: "suspended" }), {
          kind: "personal",
        }),
      ).toBe(`${HOURLY} · ${CREATOR}`);
    });
  });
  describe("a resting team row the server does not price", () => {
    const SHAPE = "Linux · 2 vCPU · 4 GB";
    const unpriced = (overrides: Partial<SandboxSummary>): SandboxSummary => ({
      ...summary,
      priceMcPerHour: null,
      ...overrides,
    });

    it("names the creator without inventing a rate", () => {
      expect(
        sandboxShapeAndCostLine(
          unpriced({
            state: "suspended",
            burst: true,
            createdByAgentId: "agent-1",
            createdByAgentName: "Planner",
            createdByTaskTitle: "Sandbox setup",
          }),
          team,
        ),
      ).toBe(`${SHAPE} · created by Planner for Sandbox setup`);
    });

    it("leaves an unpriced stopped row at its shape", () => {
      expect(
        sandboxShapeAndCostLine(unpriced({ state: "stopped" }), team),
      ).toBe(SHAPE);
    });

    it("leaves a personal resting row as the shape alone when no rate is available", () => {
      expect(
        sandboxShapeAndCostLine(unpriced({ state: "suspended" }), {
          kind: "personal",
        }),
      ).toBe(SHAPE);
    });
  });
});

describe("the Automations shape and cost line", () => {
  const ACME: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-acme",
    teamName: "Acme",
    environmentId: "env-acme",
  };
  const PERSONAL: SandboxPageConfiguration = { kind: "personal" };

  it("states what an Automations host is for and costs by its owner", () => {
    const automations = sandboxSummaryFixture({ kind: "automation" });
    const unpriced = sandboxSummaryFixture({
      kind: "automation",
      priceMcPerHour: null,
    });

    expect(sandboxShapeAndCostLine(automations, PERSONAL)).toBe(
      "Runs your long-running shells · agents can't run here · $0.12 an hour while awake · uses your credits",
    );
    expect(sandboxShapeAndCostLine(unpriced, PERSONAL)).toBe(
      "Runs your long-running shells · agents can't run here · no charge",
    );
    expect(sandboxShapeAndCostLine(automations, ACME)).toBe(
      "Runs Acme's long-running shells · agents can't run here · uses Acme's shared credits, not a member's allowance",
    );
  });
});

describe("team pod names", () => {
  const ENV = "env_team";
  function pod(id: string, displayName: string): SandboxSummary {
    return sandboxSummaryFixture({
      id,
      displayName,
      kind: "automation",
      environmentId: ENV,
    });
  }
  function slot(sandbox: SandboxSummary, ordinal: number): SandboxPod {
    return { sandbox, ordinal, liveShells: 0, headroom: 4 };
  }

  it("collapses whitespace the way a label renders", () => {
    expect(sandboxVisibleName("  Night \t  shift  ")).toBe("Night shift");
  });

  it("numbers pods by their slot in the environment's list, keeping gaps", () => {
    const first = pod("pod-a-aaaaaa", "Automations");
    const third = pod("pod-b-bbbbbb", "Automations");
    const labels = sandboxPodLabels(
      [first, third],
      [slot(first, 0), slot(third, 2)],
    );
    expect(labels.get(first.id)).toBe("Automations (Pod 1)");
    expect(labels.get(third.id)).toBe("Automations (Pod 3)");
  });

  it("gives a pod its name alone while the pod list does not name it, and no ordinary row a label", () => {
    const only = pod("pod-a-aaaaaa", "Automations");
    const ordinary = sandboxSummaryFixture({ id: "sbx_o", displayName: "box" });
    const labels = sandboxPodLabels([only, ordinary], null);
    expect(labels.get(only.id)).toBe("Automations");
    expect(labels.has(ordinary.id)).toBe(false);
  });

  it("ends a pod's label by its id when an ordinary row already reads as it", () => {
    const only = pod("pod-a-111111", "Auto");
    const ordinary = sandboxSummaryFixture({
      id: "sbx_o",
      displayName: "Auto (Pod 1)",
    });
    const labels = sandboxPodLabels([only, ordinary], [slot(only, 0)]);
    expect(labels.get(only.id)).toBe("Auto (Pod ending in 111111)");
    expect(labels.has(ordinary.id)).toBe(false);
  });

  it("lengthens the id endings of two unnumbered pods of one name until they differ", () => {
    const one = pod("pod_1_zzzzzz", "Auto");
    const two = pod("pod_2_zzzzzz", "Auto");
    const labels = sandboxPodLabels([one, two], null);
    expect(labels.get(one.id)).toBe("Auto (Pod ending in 1_zzzzzz)");
    expect(labels.get(two.id)).toBe("Auto (Pod ending in 2_zzzzzz)");
  });

  it("copies a pod's ending label with (2) when another row already reads as it", () => {
    const only = pod("pod-a-111111", "Auto");
    const sameName = sandboxSummaryFixture({
      id: "sbx_o1",
      displayName: "Auto",
    });
    const reserved = sandboxSummaryFixture({
      id: "sbx_o2",
      displayName: "Auto (Pod ending in 111111)",
    });
    const labels = sandboxPodLabels([only, sameName, reserved], null);
    expect(labels.get(only.id)).toBe("Auto (Pod ending in 111111) (2)");
  });

  it("keeps a numbered label against an unnumbered pod named the same", () => {
    const numbered = pod("pod-a-aaaaaa", "Auto");
    const plain = pod("pod-b-bbbbbb", "Auto (Pod 2)");
    const labels = sandboxPodLabels([numbered, plain], [slot(numbered, 1)]);
    expect(labels.get(numbered.id)).toBe("Auto (Pod 2)");
    expect(labels.get(plain.id)).toBe("Auto (Pod 2) (Pod ending in bbbbbb)");
  });

  it("searches a pod by its name as it renders, and an ordinary row by what was typed", () => {
    const search = { ...SANDBOX_ROW_FILTER_NONE, search: " night   shift " };
    expect(
      sandboxRowMatches(pod("pod-a", "Night shift"), false, search, null),
    ).toBe(true);
    expect(
      sandboxRowMatches(
        sandboxSummaryFixture({ displayName: "Night shift" }),
        false,
        search,
        null,
      ),
    ).toBe(false);
  });
});

describe("sandbox times across a time-zone change", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("shows a time in the zone the computer is in now, not the one it was in at the first format", () => {
    const at = Date.UTC(2026, 5, 15, 12, 0);
    vi.stubEnv("TZ", "Asia/Kolkata");
    expect(formatSandboxTime(at)).toBe("17:30");
    expect(formatSandboxDate(at, true)).toBe("Jun 15 at 17:30");

    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(formatSandboxTime(at)).toBe("05:00");
    expect(formatSandboxDate(at, true)).toBe("Jun 15 at 05:00");
  });

  it("reads a time in the offset its own day has, when 1 January and 1 July share another", () => {
    const at = Date.UTC(2026, 5, 15, 12, 0);
    vi.stubEnv("TZ", "UTC");
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockImplementation(
      function offset(this: Date): number {
        return this.getTime() === at ? -330 : 0;
      },
    );
    expect(formatSandboxTime(at)).toBe("17:30");
    expect(formatSandboxDate(at, true)).toBe("Jun 15 at 17:30");
  });
});
