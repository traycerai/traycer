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
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  formatSandboxDate,
  formatSandboxTime,
  SANDBOX_DEFAULT_IDLE_MINUTES,
  SANDBOX_ROW_FILTER_NONE,
  sandboxClockLine,
  sandboxFailedChatLine,
  sandboxDestroyAllIdleOffered,
  sandboxIdlePolicyLine,
  sandboxRestingPolicyLine,
  sandboxReleasedChatLine,
  sandboxFilterCount,
  sandboxFrozenClock,
  sandboxPeriodRefusal,
  sandboxDestroyAllIdleTarget,
  sandboxesAwakePrice,
  sortSandboxRows,
  unstartedAutomationsMatches,
  type SandboxRowFilter,
  sandboxAgentSessionName,
  sandboxRegionLabel,
  sandboxSessionPills,
  sandboxDestroyedLine,
  sandboxKeptByLabel,
  sandboxShapeAndCostLine,
  sandboxStartedByLabel,
  sandboxRowActions,
  sandboxRowShapeAndCostLine,
  sandboxRowMatches,
  sandboxPodLabels,
  sandboxVisibleName,
  sandboxSessionsLine,
  sandboxSupportReferenceLine,
  type SandboxRowAction,
  type SandboxPageConfiguration,
  sandboxTodayCost,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxIdleTag } from "@/lib/sandboxes/sandbox-status-row";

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
    menu: ["open-terminal", "rename", "stop", "destroy"],
  },
  {
    // The guest is fine; the environment's settings are what did not apply.
    name: "awake, environment settings did not apply",
    summary: { state: "awake", guestConfigured: true },
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: true,
    primary: "retry-applying",
    menu: ["open-terminal", "rename", "stop", "destroy"],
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

  it("offers Destroy all idle on the Asleep segment alone", () => {
    const offered = (segment: SandboxRowFilter["segment"]) =>
      sandboxDestroyAllIdleOffered({ ...SANDBOX_ROW_FILTER_NONE, segment });
    expect(offered("all")).toBe(false);
    expect(offered("awake")).toBe(false);
    expect(offered("asleep")).toBe(true);
  });

  it("destroys as idle the suspended and stopped rows that are not Automations", () => {
    const taken = HOST_SANDBOX_STATES.filter((state) =>
      sandboxDestroyAllIdleTarget(sandboxSummaryFixture({ state })),
    );
    expect(taken).toEqual(["suspended", "stopped"]);
    for (const state of taken) {
      expect(
        sandboxDestroyAllIdleTarget(
          sandboxSummaryFixture({ kind: "automation", state }),
        ),
      ).toBe(false);
    }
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

describe("sandboxClockLine", () => {
  const teamConfiguration: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-1",
    teamName: "Acme",
    environmentId: "env-acme",
  };

  it.each([
    {
      name: "Personal",
      configuration: { kind: "personal" },
      wakePayer: null,
      expected: "Your credits ran out.",
    },
    {
      name: "a team with an unknown payer",
      configuration: teamConfiguration,
      wakePayer: null,
      expected: "Acme's credits ran out.",
    },
    {
      name: "a team whose payer is the viewer",
      configuration: teamConfiguration,
      wakePayer: { userId: "viewer", displayName: "Me" },
      expected: "Acme's credits ran out.",
    },
    {
      name: "a team whose payer is another member",
      configuration: teamConfiguration,
      wakePayer: { userId: "payer", displayName: "Priya" },
      expected: "Acme's credits ran out.",
    },
    {
      name: "a team whose other payer has no name",
      configuration: teamConfiguration,
      wakePayer: { userId: "payer", displayName: null },
      expected: "Acme's credits ran out.",
    },
  ] as const)(
    "names whose credits ran out for $name",
    ({ configuration, wakePayer, expected }) => {
      expect(
        sandboxClockLine({
          summary: sandboxSummaryFixture({
            state: "suspended",
            frozen: true,
            frozenAt: null,
            wakePayer,
          }),
          configuration,
          credits: configuration,
          cost: null,
          wakeString: null,
          viewerUserId: "viewer",
          reachability: { unreachable: false, lastContactAt: null },
          now: NOW,
        }),
      ).toBe(expected);
    },
  );

  it("states the idle stop for an awake Automations row on its own period", () => {
    expect(
      sandboxClockLine({
        summary: sandboxSummaryFixture({
          state: "awake",
          kind: "automation",
          idleMinutes: 45,
        }),
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: null,
        wakeString: null,
        viewerUserId: null,
        reachability: { unreachable: false, lastContactAt: null },
        now: NOW,
      }),
    ).toBe("stops after 45 idle min · files kept · the next shell starts it");
  });

  it.each(["released", "suspended", "stopped"] as const)(
    "reads a %s Automations row with its state word and kept files",
    (state) => {
      expect(
        sandboxClockLine({
          summary: sandboxSummaryFixture({ state, kind: "automation" }),
          configuration: { kind: "personal" },
          credits: { kind: "personal" },
          cost: null,
          wakeString: null,
          viewerUserId: null,
          reachability: { unreachable: false, lastContactAt: null },
          now: NOW,
        }),
      ).toBe(
        `${{ released: "Not running", suspended: "Suspended", stopped: "Stopped" }[state]} · files kept · the next shell starts it`,
      );
    },
  );

  it("keeps the ordinary stopping line for Automations while updating", () => {
    const common = {
      configuration: { kind: "personal" } as const,
      credits: { kind: "personal" } as const,
      cost: null,
      wakeString: null,
      viewerUserId: null,
      reachability: { unreachable: false, lastContactAt: null },
      now: NOW,
    };
    const stoppingLine = sandboxClockLine({
      ...common,
      summary: sandboxSummaryFixture({
        state: "stopping",
        kind: "automation",
        updating: false,
      }),
    });

    expect(stoppingLine).toBe(
      "Stopping · files kept · the next shell starts it",
    );
    expect(
      sandboxClockLine({
        ...common,
        summary: sandboxSummaryFixture({
          state: "stopping",
          kind: "automation",
          updating: true,
        }),
      }),
    ).toBe(stoppingLine);
  });

  it("names whose settings did not apply and the support reference on an awake row", () => {
    expect(
      sandboxClockLine({
        summary: sandboxSummaryFixture({
          state: "awake",
          displayName: "Build box",
          guestConfigured: false,
          failureCode: "envelope-delivery:x",
        }),
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: null,
        wakeString: null,
        viewerUserId: null,
        reachability: { unreachable: false, lastContactAt: null },
        now: NOW,
      }),
    ).toBe("Personal's settings didn't apply · SBX-0520");
  });

  it("reads a failed row by its time and mapped support reference", () => {
    expect(
      sandboxClockLine({
        summary: sandboxSummaryFixture({
          state: "failed",
          failureCode: "create:kube-create-service-account",
          lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
        }),
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: null,
        wakeString: null,
        viewerUserId: null,
        reachability: { unreachable: false, lastContactAt: null },
        now: NOW,
      }),
    ).toBe(
      "Couldn't start at 11:01 · The sandbox service couldn't start it. · SBX-0412",
    );
  });

  it("reads a create whose image failed verification by that sentence and its reference", () => {
    const summary = sandboxSummaryFixture({
      state: "failed",
      failureCode: "firecracker-node-template-mismatch",
      lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
    });
    expect(
      sandboxClockLine({
        summary,
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: null,
        wakeString: null,
        viewerUserId: null,
        reachability: { unreachable: false, lastContactAt: null },
        now: NOW,
      }),
    ).toBe(
      "The sandbox image failed verification. It couldn't start. · SBX-0512",
    );
    expect(sandboxFailedChatLine(summary)).toBe(
      "Couldn't start " +
        summary.displayName +
        " at 11:01. The sandbox image failed verification. · SBX-0512",
    );
  });

  it("copies the support reference with the sandbox id, or the id alone with none", () => {
    expect(sandboxSupportReferenceLine("create:x", "sbx_1")).toBe(
      "SBX-0412 · sbx_1",
    );
    expect(sandboxSupportReferenceLine("zzz", "sbx_1")).toBe("sbx_1");
  });

  it.each([false, true])(
    "reads the server's destroy before reachability or frozen=%s",
    (frozen) => {
      expect(
        sandboxClockLine({
          summary: sandboxSummaryFixture({ state: "destroying", frozen }),
          configuration: { kind: "personal" },
          credits: { kind: "personal" },
          cost: null,
          wakeString: null,
          viewerUserId: null,
          reachability: { unreachable: true, lastContactAt: NOW - 60_000 },
          now: NOW,
        }),
      ).toBe("Pending.");
    },
  );

  it("names no last contact when the host has none on record (0)", () => {
    const line = (lastContactAt: number) =>
      sandboxClockLine({
        summary: sandboxSummaryFixture({ state: "awake" }),
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: null,
        wakeString: null,
        viewerUserId: null,
        reachability: { unreachable: true, lastContactAt },
        now: NOW,
      });
    expect(line(0)).toBe("Running, but Traycer can't connect");
    expect(line(NOW - 360_000)).toMatch(/last contact 6 min ago$/);
  });
});

describe("a released sandbox's line in its chat", () => {
  it("says the released Automations row's own line with the sandbox as its subject", () => {
    const row = sandboxClockLine({
      summary: sandboxSummaryFixture({
        kind: "automation",
        displayName: "e2e-auto",
        state: "released",
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: null,
      wakeString: null,
      viewerUserId: null,
      reachability: { unreachable: false, lastContactAt: null },
      now: NOW,
    });

    expect(sandboxReleasedChatLine("e2e-auto")).toBe(
      "e2e-auto is not running · files kept · the next shell starts it",
    );
    expect(row).toBe("Not running · files kept · the next shell starts it");
  });
});

describe("sandboxClockLine, a resting row", () => {
  // Local times, so the clock reads the same in any zone.
  const SINCE = new Date(2026, 9, 25, 9, 49).getTime();
  const DESTROY_AT = new Date(2026, 10, 1, 9, 49).getTime();
  const CLOCK_NOW = new Date(2026, 9, 25, 14, 0).getTime();
  const cost = (todayMillicredits: number): SandboxCost => ({
    sandboxId: "sbx-1",
    currentRateMillicreditsPerHour: 4,
    state: "suspended",
    frozen: false,
    charged: {
      computeMillicredits: 0,
      storageMillicredits: 0,
      sinceCreatedAt: SINCE,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits,
    todayAwakeMs: null,
    history: [],
    keptFilesMillicredits: null,
  });
  const line = (
    summary: Partial<SandboxSummary>,
    todayMillicredits: number,
  ): string =>
    sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "suspended",
        restingSince: SINCE,
        ...summary,
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: cost(todayMillicredits),
      wakeString: "Suspend keeps memory",
      viewerUserId: null,
      reachability: { unreachable: false, lastContactAt: null },
      now: CLOCK_NOW,
    });

  it("promises the next wake and dates the removal in the reader's locale", () => {
    expect(line({ destroyAt: DESTROY_AT }, 50)).toBe(
      `Suspended since 09:49 · Suspend keeps memory · resumes on your next action · Will be removed on ${formatSandboxDate(DESTROY_AT, false)} · storage uses your credits · $0.05 today`,
    );
  });

  it("leaves the destroy clause out until its date is known", () => {
    const waiting = line(
      { destroyAt: null, destroyAfterRestingMinutes: 10_080 },
      50,
    );
    expect(waiting).toBe(
      "Suspended since 09:49 · Suspend keeps memory · resumes on your next action · storage uses your credits · $0.05 today",
    );
    expect(waiting).not.toContain("kept until you destroy it");
  });

  it("says kept until you destroy it only for a row that rests forever", () => {
    expect(
      line({ destroyAt: null, destroyAfterRestingMinutes: null }, 50),
    ).toBe(
      "Suspended since 09:49 · Suspend keeps memory · resumes on your next action · kept until you destroy it · storage uses your credits · $0.05 today",
    );
  });

  it("drops the destroy clause for a withdrawn row, which would otherwise read as resting forever", () => {
    expect(
      line(
        {
          destroyAt: null,
          destroyAfterRestingMinutes: null,
          withdrawalEndsAt: Date.UTC(2026, 11, 1),
        },
        50,
      ),
    ).toBe(
      "Suspended since 09:49 · Suspend keeps memory · resumes on your next action · storage uses your credits · $0.05 today",
    );
  });

  it("dates a stopped row's destroy unless it is started", () => {
    expect(line({ state: "stopped", destroyAt: DESTROY_AT }, 0)).toBe(
      `Stopped since 09:49 · Will be removed on ${formatSandboxDate(DESTROY_AT, false)} · storage uses your credits`,
    );
  });

  it("reads a day's cost below a cent as under $0.01", () => {
    expect(line({ destroyAt: DESTROY_AT }, 3)).toMatch(
      / · under \$0\.01 today$/,
    );
  });

  describe("across midnight", () => {
    // Tuesday 23:53, local.
    const TUESDAY_NIGHT = new Date(2026, 9, 27, 23, 53).getTime();
    const sinceAt = (now: number): string =>
      sandboxClockLine({
        summary: sandboxSummaryFixture({
          state: "suspended",
          restingSince: TUESDAY_NIGHT,
          destroyAt: null,
          destroyAfterRestingMinutes: null,
        }),
        configuration: { kind: "personal" },
        credits: { kind: "personal" },
        cost: cost(0),
        wakeString: "Suspend keeps memory",
        viewerUserId: null,
        reachability: { unreachable: false, lastContactAt: null },
        now,
      }).split(" · ")[0];

    it("keeps the clock time within the last 24 hours, past midnight", () => {
      expect(sinceAt(new Date(2026, 9, 28, 0, 0, 22).getTime())).toBe(
        "Suspended since 23:53",
      );
    });

    it("names the day with the time beyond 24 hours", () => {
      expect(sinceAt(new Date(2026, 9, 29, 0, 10).getTime())).toBe(
        "Suspended since Tue 23:53",
      );
    });

    it("dates it with the time from six days on", () => {
      expect(sinceAt(new Date(2026, 10, 3, 0, 10).getTime())).toBe(
        "Suspended since Oct 27 23:53",
      );
    });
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

  it("reads a ledger's day below a cent as under $0.01 so far and a cent or more in dollars", () => {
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
    expect(sandboxTodayCost(awake, cost(3), 0)).toBe("under $0.01 so far");
    expect(sandboxTodayCost(awake, cost(20), 0)).toBe("$0.02 today");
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

    expect(sandboxRowShapeAndCostLine(summary, null)).toBe(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44 an hour while awake",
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
    expect(line).not.toContain("paid by");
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

describe("who a row names", () => {
  const hidden = { userId: "other", displayName: null };

  it("omits a starter or keeper the server does not name", () => {
    expect(
      sandboxStartedByLabel(
        sandboxSummaryFixture({ createdBy: hidden }),
        "viewer",
      ),
    ).toBeNull();
    expect(
      sandboxStartedByLabel(
        sandboxSummaryFixture({
          createdBy: { userId: "viewer", displayName: null },
        }),
        "viewer",
      ),
    ).toBe("Started by you");
    expect(
      sandboxKeptByLabel(sandboxSummaryFixture({ keptBy: hidden }), "viewer"),
    ).toBeNull();
    expect(
      sandboxKeptByLabel(
        sandboxSummaryFixture({
          keptBy: { userId: "viewer", displayName: null },
        }),
        "viewer",
      ),
    ).toBe("Kept by you");
  });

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

describe("a stopped row's clock, by who stopped it", () => {
  const SINCE = new Date(2026, 9, 25, 9, 49).getTime();
  const operation = (
    overrides: Partial<SandboxOperation>,
  ): SandboxOperation => ({
    at: SINCE,
    fromState: "awake",
    state: "stopped",
    cause: "verb",
    outcomeCause: "verb",
    outcomeDetail: null,
    actor: { userId: "u-me", displayName: "Me" },
    gesture: null,
    ...overrides,
  });
  const leadOf = (overrides: Partial<SandboxSummary>): string =>
    sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "stopped",
        restingSince: SINCE,
        ...overrides,
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      reachability: { unreachable: false, lastContactAt: null },
      now: new Date(2026, 9, 25, 14, 0).getTime(),
    }).split(" since ")[0];
  const lead = (stopped: SandboxOperation | null): string =>
    leadOf({ operation: stopped });

  it("says Stopped by you for the viewer's own stop, and by the member's name for another's", () => {
    expect(lead(operation({}))).toBe("Stopped by you");
    expect(
      lead(operation({ actor: { userId: "u-priya", displayName: "Priya" } })),
    ).toBe("Stopped by Priya");
  });

  it("says Stopped after a failed wake for a wake rolled back to stopped", () => {
    expect(
      lead(
        operation({
          fromState: "suspended",
          cause: "wake",
          outcomeCause: "failure",
          actor: null,
        }),
      ),
    ).toBe("Stopped after a failed wake");
  });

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

  it("says Stopped unexpectedly for a stop its node's deletion caused", () => {
    expect(
      lead(
        operation({
          cause: "failure",
          outcomeCause: "failure",
          outcomeDetail: "node-deleted",
          actor: null,
        }),
      ),
    ).toBe("Stopped unexpectedly");
  });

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

  it("leads a stopped row whose start was refused for image verification with that sentence", () => {
    const line = sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "stopped",
        restingSince: SINCE,
        failureCode: "start:firecracker-node-template-mismatch",
        operation: operation({
          fromState: "stopped",
          cause: "wake",
          outcomeCause: "failure",
          actor: null,
        }),
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      reachability: { unreachable: false, lastContactAt: null },
      now: new Date(2026, 9, 25, 14, 0).getTime(),
    });
    expect(
      line.startsWith(
        "The sandbox image failed verification. The sandbox was stopped. · Stopped after a failed wake since ",
      ),
    ).toBe(true);
  });

  it("leads a stopped row carrying the bare image-verification code with the stopped sentence", () => {
    const line = sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "stopped",
        restingSince: SINCE,
        failureCode: "firecracker-node-template-mismatch",
        operation: operation({ actor: null, cause: "idle" }),
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: null,
      wakeString: null,
      viewerUserId: "u-me",
      reachability: { unreachable: false, lastContactAt: null },
      now: new Date(2026, 9, 25, 14, 0).getTime(),
    });
    expect(
      line.startsWith(
        "The sandbox image failed verification. The sandbox was stopped. · Stopped since ",
      ),
    ).toBe(true);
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

describe("sandboxClockLine, an awake row's day from the ledger", () => {
  const cost = (
    todayMillicredits: number,
    todayAwakeMs: number | null,
  ): SandboxCost => ({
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
    todayAwakeMs,
    history: [],
    keptFilesMillicredits: null,
  });
  const line = (ledger: SandboxCost): string =>
    sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "awake",
        burst: false,
        lastTransitionAt: NOW - 60_000,
      }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: ledger,
      wakeString: null,
      viewerUserId: null,
      reachability: { unreachable: false, lastContactAt: null },
      now: NOW,
    });

  const movingLine = (
    state: "resuming" | "starting",
    todayAwakeMs: number | null,
    resumePending: boolean,
  ): string =>
    sandboxClockLine({
      summary: sandboxSummaryFixture({ state, burst: false }),
      configuration: { kind: "personal" },
      credits: { kind: "personal" },
      cost: cost(300, todayAwakeMs),
      wakeString: null,
      viewerUserId: null,
      reachability: { unreachable: false, lastContactAt: null },
      now: NOW,
      resumePending,
    });

  it("reads the ledger's awake time, not the time since the last wake, beside the day's cost", () => {
    const text = line(cost(300, 3_600_000));

    expect(text).toContain("Awake 1 h today");
    expect(text).toContain("$0.30 today");
  });

  it("an older server's null duration hides it without repeating the state pill", () => {
    expect(line(cost(300, null))).toBe(
      `$0.30 today · suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    );
  });

  it.each([
    [
      "resuming",
      `Awake 12 min today · $0.30 today · suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    ],
    [
      "starting",
      `Awake 12 min today · $0.30 today · suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    ],
  ] as const)(
    "reads the ledger's awake time while %s without a pending action",
    (state, expected) => {
      expect(movingLine(state, 12 * 60_000, false)).toBe(expected);
    },
  );

  it.each([
    [
      "resuming",
      `$0.30 today · suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    ],
    [
      "starting",
      `$0.30 today · suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
    ],
  ] as const)(
    "omits the already-visible state word while %s when the ledger has no duration",
    (state, expected) => {
      expect(movingLine(state, null, false)).toBe(expected);
    },
  );

  it("keeps the pending resume fence ahead of the ledger duration", () => {
    expect(movingLine("resuming", 12 * 60_000, true)).toBe("Pending.");
  });
});

describe("team credits in the resource line", () => {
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

    expect(sandboxRowShapeAndCostLine(growing, team)).toBe(
      "Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44 an hour while awake · uses Acme's credits",
    );
  });

  it("names the team's credits whether another member paid last or no payer is named", () => {
    expect(sandboxShapeAndCostLine(summary, team)).toBe(CREDITS);
    expect(sandboxShapeAndCostLine(summary, team)).not.toContain("paid by");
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
    expect(sandboxShapeAndCostLine(unnamed, team)).not.toContain("a member");
    expect(
      sandboxShapeAndCostLine({ ...unnamed, state: "suspended" }, team),
    ).toBe(CREDITS);
    expect(
      sandboxShapeAndCostLine({ ...unnamed, state: "stopped" }, team),
    ).not.toContain("waking it makes you the payer");
    expect(sandboxShapeAndCostLine({ ...unnamed, state: "awake" }, team)).toBe(
      CREDITS,
    );
    const restingClock = sandboxClockLine({
      summary: sandboxSummaryFixture({
        state: "suspended",
        wakePayer: { userId: "payer", displayName: null },
      }),
      configuration: team,
      credits: team,
      cost: null,
      wakeString: null,
      viewerUserId: "other",
      reachability: { unreachable: false, lastContactAt: null },
      now: 1_791_100_000_000,
    });
    expect(restingClock).toContain("storage uses Acme's credits");
    expect(restingClock).not.toContain("a member");
    expect(
      sandboxClockLine({
        summary: sandboxSummaryFixture({
          state: "suspended",
          wakePayer: { userId: "payer", displayName: null },
        }),
        configuration: team,
        credits: team,
        cost: null,
        wakeString: null,
        viewerUserId: "payer",
        reachability: { unreachable: false, lastContactAt: null },
        now: 1_791_100_000_000,
      }),
    ).toContain("storage uses Acme's credits");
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

describe("a row's credits are not the page's", () => {
  const ACME: SandboxPageConfiguration = {
    kind: "team",
    teamId: "team-acme",
    teamName: "Acme",
    environmentId: "env-acme",
  };
  const PERSONAL: SandboxPageConfiguration = { kind: "personal" };

  function clock(
    summary: Partial<SandboxSummary>,
    credits: SandboxPageConfiguration | null,
  ): string {
    return sandboxClockLine({
      summary: sandboxSummaryFixture(summary),
      configuration: PERSONAL,
      credits,
      cost: null,
      wakeString: null,
      viewerUserId: "viewer",
      reachability: { unreachable: false, lastContactAt: null },
      now: NOW,
    });
  }

  it("names no cause for a frozen row whose owner is not known", () => {
    const frozen = {
      state: "suspended",
      frozen: true,
      frozenAt: null,
    } as const;

    expect(clock(frozen, PERSONAL)).toBe("Your credits ran out.");
    expect(clock(frozen, null)).toBe("");
  });

  it("names the storage credits of the row's owner, not the page's, and none while it is not known", () => {
    const stopped = { state: "stopped" } as const;

    expect(clock(stopped, ACME)).toContain("storage uses Acme's credits");
    expect(clock(stopped, PERSONAL)).toContain("storage uses your credits");
    expect(clock(stopped, null)).not.toContain("storage uses");
  });

  it("states what an Automations host is for and costs by its owner, and only what it cannot run while that is not known", () => {
    const automations = sandboxSummaryFixture({ kind: "automation" });
    const unpriced = sandboxSummaryFixture({
      kind: "automation",
      priceMcPerHour: null,
    });

    expect(sandboxRowShapeAndCostLine(automations, PERSONAL)).toBe(
      "Runs your long-running shells · agents can't run here · $0.12 an hour while awake · uses your credits",
    );
    expect(sandboxRowShapeAndCostLine(unpriced, PERSONAL)).toBe(
      "Runs your long-running shells · agents can't run here · no charge",
    );
    expect(sandboxRowShapeAndCostLine(automations, ACME)).toBe(
      "Runs Acme's long-running shells · agents can't run here · uses Acme's shared credits, not a member's allowance",
    );
    expect(sandboxRowShapeAndCostLine(automations, null)).toBe(
      "agents can't run here",
    );
  });

  it("leaves the funding clause off a priced row whose owner is not known", () => {
    const priced = sandboxSummaryFixture({ burst: false });

    expect(sandboxRowShapeAndCostLine(priced, PERSONAL)).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses your credits",
    );
    expect(sandboxRowShapeAndCostLine(priced, null)).toBe(
      "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake",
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
    const shown = new Date(at).getTime();
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockImplementation(
      function offset(this: Date): number {
        return this.getTime() === shown ? -330 : 0;
      },
    );
    expect(formatSandboxTime(at)).toBe("17:30");
    expect(formatSandboxDate(at, true)).toBe("Jun 15 at 17:30");
  });
});
