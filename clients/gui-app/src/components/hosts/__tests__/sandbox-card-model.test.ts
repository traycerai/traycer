import { BOOKED_MAC_ROW } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { sandboxOperationFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HOST_SANDBOX_STATES,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxCardActions,
  sandboxCardIdleSettingsOffered,
  sandboxCardKeepOffered,
  sandboxFrozenLine,
  sandboxGuestConfigFailure,
  sandboxHeaderFailureLine,
  sandboxIdleRuleKnown,
  sandboxBilledPriceField,
  sandboxOperationalLine,
  sandboxSecretsReadiness,
  sandboxStaysOnLine,
  sandboxSuspendKeepsLine,
  sandboxTileOverlay,
  sandboxWithdrawalLine,
  type SandboxCardAction,
  type SandboxPriceField,
} from "@/components/hosts/sandbox-card-model";
import {
  HOST_HEALTH_TONE,
  type HostHealthState,
} from "@/components/settings/host-scope/host-health";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";

/** Every host health state, read off the exhaustive tone table. */
const HOST_HEALTH_STATES: readonly HostHealthState[] = Object.keys(
  HOST_HEALTH_TONE,
).filter((key): key is HostHealthState => key in HOST_HEALTH_TONE);

function summaryOf(overrides: Partial<SandboxSummary>): SandboxSummary {
  return {
    id: "sbx_1",
    hostId: "host-1",
    kind: "agent",
    provider: "firecracker",
    region: "us-east",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "build-box",
    state: "awake",
    updating: false,
    frozen: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1_791_000_000_000,
    lastTransitionAt: 1_791_000_010_000,
    lastActivityAt: null,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: null,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: null,
    environmentId: null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: null,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    operation: null,
    regionLabel: null,
    withdrawalEndsAt: null,
    ...overrides,
  };
}

const THAWED_ACTIONS: Record<HostSandboxState, readonly SandboxCardAction[]> = {
  creating: ["destroy"],
  awake: ["suspend", "stop", "destroy"],
  suspending: ["destroy"],
  suspended: ["resume", "destroy"],
  resuming: [],
  stopping: ["destroy"],
  stopped: ["start", "destroy"],
  starting: [],
  destroying: [],
  destroyed: [],
  failed: ["destroy"],
  released: [],
};

const TEAM_POD_ACTIONS: Record<HostSandboxState, readonly SandboxCardAction[]> =
  {
    ...THAWED_ACTIONS,
    awake: ["stop", "destroy"],
    released: ["start", "destroy"],
  };

describe("a Mac's card", () => {
  it("offers no Suspend while awake, and keeps the other verbs", () => {
    expect(
      sandboxCardActions(
        { state: "awake", frozen: false, teamOwned: false },
        summaryOf({ kind: "agent", os: "macos" }),
      ),
    ).toEqual(["stop", "destroy"]);
    expect(
      sandboxCardActions(
        { state: "awake", frozen: false, teamOwned: false },
        summaryOf({ kind: "agent", os: "windows" }),
      ),
    ).toEqual(["suspend", "stop", "destroy"]);
  });

  it.each(HOST_SANDBOX_STATES)("offers no Suspend when %s", (state) => {
    expect(
      sandboxCardActions(
        { state, frozen: false, teamOwned: false },
        summaryOf({ kind: "agent", os: "macos" }),
      ),
    ).not.toContain("suspend");
  });

  it("only offers Start on a current Mac before the work cutoff", () => {
    const summary = {
      ...BOOKED_MAC_ROW,
      state: "stopped",
      macCost: {
        state: "covered",
        paidUntilMs: BOOKED_MAC_ROW.booking.paidUntil,
        workCutoffAtMs: BOOKED_MAC_ROW.booking.workCutoffAt,
      },
    } as const;
    const actions = (now: number | void) =>
      sandboxCardActions(
        { state: "stopped", frozen: false, teamOwned: false },
        summary,
        now,
      );
    expect(actions()).not.toContain("start");
    expect(actions(summary.booking.workCutoffAt - 1)).toContain("start");
    expect(actions(summary.booking.workCutoffAt)).not.toContain("start");
  });

  it("has no idle rule to state", () => {
    const known = (os: SandboxSummary["os"]): boolean =>
      sandboxIdleRuleKnown({
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: summaryOf({ os }),
        teamOwned: false,
        ownerKind: "user",
      });

    expect(known("macos")).toBe(false);
    expect(known("linux")).toBe(true);
  });

  it.each(["awake", "suspended", "stopped"] as const)(
    "offers no idle settings when %s",
    (state) => {
      expect(
        sandboxCardIdleSettingsOffered(
          summaryOf({ os: "macos", state }),
          state,
          false,
        ),
      ).toBe(false);
      expect(
        sandboxCardIdleSettingsOffered(
          summaryOf({ os: "linux", state }),
          state,
          false,
        ),
      ).toBe(true);
    },
  );
});

describe("sandboxCardActions", () => {
  it("offers each state exactly the verbs the control plane accepts from it", () => {
    for (const state of HOST_SANDBOX_STATES) {
      expect(
        sandboxCardActions(
          { state, frozen: false, teamOwned: false },
          summaryOf({ kind: "agent", os: "linux" }),
        ),
      ).toEqual(THAWED_ACTIONS[state]);
    }
  });

  it("offers a frozen row Destroy and nothing else wherever its state has Destroy", () => {
    for (const state of [
      "creating",
      "awake",
      "suspending",
      "suspended",
      "stopping",
      "stopped",
      "failed",
    ] as const) {
      expect(
        sandboxCardActions(
          { state, frozen: true, teamOwned: false },
          summaryOf({ kind: "agent", os: "linux" }),
        ),
      ).toEqual(["destroy"]);
    }
  });

  it("offers a frozen row nothing where Destroy is unavailable", () => {
    for (const state of [
      "resuming",
      "starting",
      "destroying",
      "destroyed",
      "released",
    ] as const) {
      expect(
        sandboxCardActions(
          { state, frozen: true, teamOwned: false },
          summaryOf({ kind: "agent", os: "linux" }),
        ),
      ).toEqual([]);
    }
  });

  it("never offers a wake verb to a frozen row, which would only answer sandbox_frozen", () => {
    for (const state of HOST_SANDBOX_STATES) {
      const actions = sandboxCardActions(
        { state, frozen: true, teamOwned: false },
        summaryOf({ kind: "agent", os: "linux" }),
      );
      expect(actions).not.toContain("resume");
      expect(actions).not.toContain("start");
    }
  });

  it("offers the person's own Automations row no card action in any state, frozen or not", () => {
    for (const state of HOST_SANDBOX_STATES) {
      expect(
        sandboxCardActions(
          { state, frozen: false, teamOwned: false },
          summaryOf({ kind: "automation", os: "linux" }),
        ),
      ).toEqual([]);
      expect(
        sandboxCardActions(
          { state, frozen: true, teamOwned: false },
          summaryOf({ kind: "automation", os: "linux" }),
        ),
      ).toEqual([]);
    }
  });

  it("offers a team pod Stop and Start in place of suspend, with Destroy, in each state", () => {
    for (const state of HOST_SANDBOX_STATES) {
      expect(
        sandboxCardActions(
          { state, frozen: false, teamOwned: true },
          summaryOf({ kind: "automation", os: "linux" }),
        ),
      ).toEqual(TEAM_POD_ACTIONS[state]);
    }
  });

  it("offers a frozen team pod Destroy and nothing else wherever its state has Destroy", () => {
    for (const state of HOST_SANDBOX_STATES) {
      expect(
        sandboxCardActions(
          { state, frozen: true, teamOwned: true },
          summaryOf({ kind: "automation", os: "linux" }),
        ),
      ).toEqual(TEAM_POD_ACTIONS[state].includes("destroy") ? ["destroy"] : []);
    }
  });

  it("offers an unknown state nothing, frozen or not", () => {
    expect(
      sandboxCardActions(
        { state: null, frozen: false, teamOwned: false },
        summaryOf({ kind: "agent", os: "linux" }),
      ),
    ).toEqual([]);
    expect(
      sandboxCardActions(
        { state: null, frozen: true, teamOwned: false },
        summaryOf({ kind: "agent", os: "linux" }),
      ),
    ).toEqual([]);
  });
});

describe("sandboxHeaderFailureLine", () => {
  function lineOf(
    state: HostSandboxState,
    overrides: Partial<SandboxSummary> | null,
    frozen: boolean,
  ): string | null {
    return sandboxHeaderFailureLine({
      state,
      frozen,
      summary: overrides === null ? null : summaryOf({ state, ...overrides }),
    });
  }

  it("names the failure's support reference on a failed row, never its raw code, and falls back without one", () => {
    const failed = lineOf(
      "failed",
      { failureCode: "create:kube-create-service-account" },
      false,
    );
    expect(failed).toBe(
      "Failed to start · The sandbox service couldn't start it. · SBX-0412.",
    );
    expect(lineOf("failed", { failureCode: "OOM_BOOT" }, false)).toBe(
      "Failed to start.",
    );
    expect(lineOf("failed", { failureCode: null }, false)).toBe(
      "Failed to start.",
    );
    expect(lineOf("failed", null, false)).toBe("Failed to start.");
  });

  it("keeps the failed-to-start sentence for a failed row whose code needs an update", () => {
    expect(lineOf("failed", { failureCode: "chat-store-newer" }, false)).toBe(
      "Failed to start · The sandbox needs an update to open its saved agents. · SBX-0430.",
    );
  });

  it("says a newer-saved sandbox can't start until the next Traycer update", () => {
    expect(lineOf("stopped", { failureCode: "chat-store-newer" }, false)).toBe(
      "This sandbox's data was saved by a newer version of Traycer, so it can't start yet. Start it again after the next Traycer update.",
    );
  });

  it("heads a stopped row whose node was deleted with its own line", () => {
    const summary = summaryOf({
      state: "stopped",
      failureCode: "node-deleted",
    });

    expect(
      sandboxHeaderFailureLine({ state: "stopped", frozen: false, summary }),
    ).toBe("Stopped unexpectedly. Start brings it back as it was last saved.");
  });

  it("heads a stopped row its provider lost with the stop alone, promising nothing about Start", () => {
    const summary = summaryOf({
      state: "stopped",
      failureCode: "provider-lost",
    });

    expect(
      sandboxHeaderFailureLine({ state: "stopped", frozen: false, summary }),
    ).toBe("Stopped unexpectedly.");
  });

  it("names the support reference of a start that did not finish on a stopped row", () => {
    expect(lineOf("stopped", { failureCode: "start:x" }, false)).toBe(
      "The last start didn't finish (SBX-0508). Start tries again.",
    );
    expect(lineOf("stopped", { failureCode: "zzz" }, false)).toBe(
      "The last start didn't finish. Start tries again.",
    );
  });

  it("says the image failed verification, with no retry promise, for a create and a refused start", () => {
    expect(
      lineOf(
        "failed",
        { failureCode: "firecracker-node-template-mismatch" },
        false,
      ),
    ).toBe(
      "The sandbox image failed verification. It couldn't start. · SBX-0512.",
    );
    expect(
      lineOf(
        "stopped",
        { failureCode: "start:firecracker-node-template-mismatch" },
        false,
      ),
    ).toBe("The sandbox image failed verification. The sandbox was stopped.");
    expect(
      lineOf(
        "stopped",
        { failureCode: "firecracker-node-template-mismatch" },
        false,
      ),
    ).toBe("The sandbox image failed verification. The sandbox was stopped.");
  });

  it.each([
    ["stopped", "start:firecracker-node-unanswered"],
    ["suspended", "resume:firecracker-node-unanswered"],
  ] as const)(
    "tells a %s row whose wake went unanswered (%s) that it may still start",
    (state, failureCode) => {
      expect(lineOf(state, { failureCode }, false)).toBe(
        "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
      );
    },
  );

  it.each([
    [
      "stopped",
      "start:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Its files are safe.",
    ],
    ["suspended", "resume:firecracker-node-slot-unavailable", null],
  ] as const)(
    "distinguishes files still saving from plain no-room on a %s row (%s)",
    (state, failureCode, withoutFlag) => {
      expect(
        lineOf(
          state,
          {
            failureCode,
            operation: sandboxOperationFixture({
              state,
              outcomeCause: "failure",
              outcomeDetail: failureCode,
              filesStillSaving: true,
            }),
          },
          false,
        ),
      ).toBe(
        "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
      );
      expect(
        lineOf(
          state,
          {
            failureCode,
            operation: sandboxOperationFixture({
              state,
              outcomeCause: "failure",
              outcomeDetail: failureCode,
            }),
          },
          false,
        ),
      ).toBe(withoutFlag);
      expect(lineOf(state, { failureCode, operation: null }, false)).toBe(
        withoutFlag,
      );
    },
  );

  it("leaves a suspended row silent for unrelated, missing, cancelled or frozen failure codes", () => {
    expect(
      lineOf("suspended", { failureCode: "resume:provider-timeout" }, false),
    ).toBeNull();
    expect(
      lineOf("suspended", { failureCode: "suspend-unanswered" }, false),
    ).toBeNull();
    expect(
      lineOf(
        "suspended",
        { failureCode: "resume:firecracker-node-template-mismatch" },
        false,
      ),
    ).toBeNull();
    expect(
      lineOf(
        "suspended",
        {
          failureCode: "resume:firecracker-node-unanswered",
          operation: sandboxOperationFixture({
            fromState: "resuming",
            state: "suspended",
            outcomeCause: "failure",
            outcomeDetail: "capacity-wait-cancelled",
          }),
        },
        false,
      ),
    ).toBeNull();
    expect(lineOf("suspended", { failureCode: null }, false)).toBeNull();
    expect(
      lineOf(
        "suspended",
        { failureCode: "resume:firecracker-node-unanswered" },
        true,
      ),
    ).toBeNull();
  });

  it("says nothing for a stopped row with no failure code", () => {
    expect(lineOf("stopped", null, false)).toBeNull();
    expect(lineOf("stopped", { failureCode: null }, false)).toBeNull();
  });

  it("says nothing for a frozen row, failed or stopped", () => {
    expect(
      lineOf("failed", { failureCode: "chat-store-newer" }, true),
    ).toBeNull();
    expect(lineOf("stopped", { failureCode: "start:x" }, true)).toBeNull();
  });

  it.each([
    {
      label: "with the terminal operation",
      operation: sandboxOperationFixture({
        fromState: "starting",
        state: "stopped",
        outcomeCause: "failure",
        outcomeDetail: "capacity-wait-cancelled",
      }),
    },
    { label: "without operation enrichment", operation: null },
  ] as const)(
    "does not show a cancelled capacity wait as a failed start $label",
    ({ operation }) => {
      expect(
        lineOf(
          "stopped",
          { failureCode: "capacity-wait-cancelled", operation },
          false,
        ),
      ).toBeNull();
    },
  );
});

describe("sandboxOperationalLine", () => {
  const OPERATIONAL_LINE: Record<HostSandboxState, string | null> = {
    creating: "This takes about 10 seconds once there is room.",
    awake: null,
    suspending: null,
    suspended: "Resumes on your next action.",
    resuming: null,
    stopping: "Its disk is kept; running processes end.",
    stopped:
      "Disk kept, processes ended. Start boots it again; shells marked relaunch-on-restart come back.",
    starting: null,
    destroying: "Its disk is being deleted.",
    destroyed: "Its disk is gone.",
    failed: null,
    released: "Files kept. The next shell starts it.",
  };

  it.each(HOST_SANDBOX_STATES)("speaks the fixed line for %s", (state) => {
    expect(sandboxOperationalLine(state, false)).toBe(OPERATIONAL_LINE[state]);
  });

  it("speaks no line for an unknown state or a frozen sandbox", () => {
    expect(sandboxOperationalLine(null, false)).toBeNull();
    for (const state of HOST_SANDBOX_STATES) {
      expect(sandboxOperationalLine(state, true)).toBeNull();
    }
  });
});

describe("sandboxFrozenLine", () => {
  const BASE = "Out of credits. Top up to resume.";

  it("omits the date when the server did not say when the row froze", () => {
    expect(sandboxFrozenLine(null)).toBe(BASE);
  });

  it("names the day thirty days after frozenAt when it did", () => {
    const frozenAt = new Date(2026, 9, 9, 12, 0, 0).getTime();
    const line = sandboxFrozenLine(frozenAt);
    expect(line).toBe(
      `${BASE} Will be removed on ${formatSandboxDate(frozenDestroyAt(frozenAt), false)}.`,
    );
    // The line names the removal day without a time.
    expect(formatSandboxDate(frozenDestroyAt(frozenAt), false)).toBe(
      formatSandboxDate(new Date(2026, 10, 8, 12, 0, 0).getTime(), false),
    );
  });
});

describe("sandboxWithdrawalLine", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is null while no withdrawal is announced", () => {
    expect(sandboxWithdrawalLine(null, null)).toBeNull();
  });

  // The row's own destroy deadline takes precedence over the announced day.
  it("names no day once the row carries a destroy deadline of its own, keeping the rest of the sentence", () => {
    const endsAt = Date.UTC(2026, 11, 1);
    const withDeadline = sandboxWithdrawalLine(endsAt, Date.UTC(2026, 10, 8));

    expect(withDeadline).toBe(
      "This sandbox stops running and is rebuilt from your environment. Files outside the repository are lost.",
    );
    expect(sandboxWithdrawalLine(endsAt, null)).toContain("stops running on ");
  });

  // `withdrawalEndsAt` names a UTC calendar day. Pin a zone where the local
  // day differs so a local read fails even on UTC runners. Compute both dates
  // in the runtime locale to avoid assuming an English format.
  it("names the UTC day, never the runtime's own zone's day, pinned to a zone that is not UTC", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
      "America/Los_Angeles",
    );

    const endsAt = Date.UTC(2026, 11, 1);
    const dayOptions: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      year: "numeric",
    };
    const utcDay = new Date(endsAt).toLocaleDateString(undefined, {
      ...dayOptions,
      timeZone: "UTC",
    });
    const localDay = new Date(endsAt).toLocaleDateString(undefined, dayOptions);
    expect(utcDay).not.toBe(localDay);

    const line = sandboxWithdrawalLine(endsAt, null);
    expect(line).toContain(utcDay);
    expect(line).not.toContain(localDay);
  });
});

describe("sandboxStaysOnLine", () => {
  const line = (
    overrides: Partial<SandboxSummary>,
    state: HostSandboxState,
  ): string =>
    sandboxStaysOnLine(summaryOf({ ...overrides, state }), state, false, null);

  it("keeps an Automations row's files, and leaves a released one its period", () => {
    const automation = { kind: "automation", idleMinutes: 30 } as const;
    expect(line(automation, "awake")).toBe("Until 30 min idle · files kept");
    expect(line(automation, "released")).toBe("Until 30 min idle");
  });

  it("says what an idle sandbox comes to: asleep, then gone", () => {
    expect(line({ idleMinutes: 30 }, "awake")).toMatch(/^Until 30 min idle/);
    expect(line({ burst: true, idleMinutes: 30 }, "failed")).toBe(
      "Until 30 min idle, then destroyed",
    );
  });

  it("takes the 10-minute default when the row sets no idle period", () => {
    expect(line({ idleMinutes: null }, "awake")).toMatch(/^Until 10 min idle/);
  });

  it("words an hour boundary, a whole number of hours and a fractional one", () => {
    expect(line({ idleMinutes: 59 }, "awake")).toContain("59 min");
    expect(line({ idleMinutes: 60 }, "awake")).toContain("1 h");
    expect(line({ idleMinutes: 120 }, "awake")).toContain("2 h");
    expect(line({ idleMinutes: 90 }, "awake")).toContain("1.5 h");
  });

  it("names the day it is destroyed instead, once one is set", () => {
    expect(
      sandboxStaysOnLine(
        summaryOf({ state: "suspended" }),
        "suspended",
        false,
        "Jan 3 at 01:19",
      ),
    ).toBe("Destroyed on Jan 3 at 01:19");
  });
});

describe("sandboxSuspendKeepsLine", () => {
  it("states what each fidelity keeps and nothing for one this build does not know", () => {
    expect(sandboxSuspendKeepsLine("memory")).toBe("keeps memory");
    expect(sandboxSuspendKeepsLine("disk")).toBe(
      "keeps disk only · processes restart on resume",
    );
    expect(sandboxSuspendKeepsLine("none")).toBe("restarts from its image");
    expect(sandboxSuspendKeepsLine("holographic")).toBeNull();
  });
});

describe("sandboxGuestConfigFailure", () => {
  it("is null before any report and when the guest is configured", () => {
    expect(
      sandboxGuestConfigFailure(summaryOf({ guestConfigured: null }), false),
    ).toBeNull();
    expect(
      sandboxGuestConfigFailure(
        summaryOf({
          guestConfigured: true,
          guestConfigFailureReason: "stale reason",
        }),
        false,
      ),
    ).toBeNull();
  });

  it("gives the generic sentence for a failure with a null or blank reason", () => {
    const generic =
      "Settings did not apply. Agents can't start here until they do.";
    expect(
      sandboxGuestConfigFailure(
        summaryOf({ guestConfigured: false, guestConfigFailureReason: null }),
        false,
      ),
    ).toBe(generic);
    expect(
      sandboxGuestConfigFailure(
        summaryOf({ guestConfigured: false, guestConfigFailureReason: "  \n" }),
        false,
      ),
    ).toBe(generic);
  });

  it("uses the generic sentence for an unrecognized guest reason", () => {
    expect(
      sandboxGuestConfigFailure(
        summaryOf({
          guestConfigured: false,
          guestConfigFailureReason: "broker unreachable",
        }),
        false,
      ),
    ).toBe("Settings did not apply. Agents can't start here until they do.");
  });
});

describe("sandboxTileOverlay", () => {
  it("is the frozen overlay for a frozen row, over every state", () => {
    for (const state of HOST_SANDBOX_STATES) {
      expect(sandboxTileOverlay(state, true)).toEqual({ kind: "frozen" });
    }
  });

  it("offers Resume for a suspended or suspending row and Start for a stopped or stopping one", () => {
    for (const state of ["suspending", "suspended"] as const) {
      expect(sandboxTileOverlay(state, false)).toMatchObject({
        kind: "asleep",
        verb: "resume",
        label: "Resume",
        message:
          state === "suspending"
            ? "Suspending, resumes on your next action"
            : "Suspended, resumes on your next action",
      });
    }
    for (const state of ["stopping", "stopped"] as const) {
      expect(sandboxTileOverlay(state, false)).toMatchObject({
        kind: "asleep",
        verb: "start",
        label: "Start",
        message: state === "stopping" ? "Stopping" : "Stopped",
      });
    }
  });

  it("shows a moving overlay while a row resumes or starts", () => {
    expect(sandboxTileOverlay("resuming", false)).toEqual({
      kind: "moving",
      message: "Resuming",
    });
    expect(sandboxTileOverlay("starting", false)).toEqual({
      kind: "moving",
      message: "Starting",
    });
  });

  it("offers a released row a Start overlay", () => {
    expect(sandboxTileOverlay("released", false)).toEqual({
      kind: "asleep",
      message: "Not running",
      verb: "start",
      label: "Start",
    });
  });

  it("shows none for the states the tile already renders itself", () => {
    for (const state of [
      "creating",
      "awake",
      "destroying",
      "destroyed",
      "failed",
    ] as const) {
      expect(sandboxTileOverlay(state, false)).toBeNull();
    }
    expect(sandboxTileOverlay(null, false)).toBeNull();
  });
});

describe("sandboxSecretsReadiness", () => {
  it("is null when the summary reports no phase", () => {
    expect(
      sandboxSecretsReadiness(
        "awake",
        false,
        summaryOf({ phase: null }),
        "online",
      ),
    ).toBeNull();
  });

  it("is null unless the sandbox is awake", () => {
    const summary = summaryOf({ phase: "ready" });
    for (const state of HOST_SANDBOX_STATES) {
      if (state === "awake") continue;
      expect(
        sandboxSecretsReadiness(state, false, summary, "online"),
      ).toBeNull();
    }
    expect(sandboxSecretsReadiness(null, false, summary, "online")).toBeNull();
  });

  it("is null once the host is not reachable, whatever it last reported", () => {
    const summary = summaryOf({ phase: "ready" });
    expect(HOST_HEALTH_STATES).toContain("offline");
    for (const hostState of HOST_HEALTH_STATES) {
      if (hostState === "online" || hostState === "reported-reachable") {
        continue;
      }
      expect(
        sandboxSecretsReadiness("awake", false, summary, hostState),
      ).toBeNull();
    }
  });

  it("keeps the line for a host the account heard from but this window never dialled", () => {
    expect(
      sandboxSecretsReadiness(
        "awake",
        false,
        summaryOf({ phase: "ready" }),
        "reported-reachable",
      )?.tone,
    ).toBe("ready");
  });

  it("is null while the sandbox is frozen", () => {
    expect(
      sandboxSecretsReadiness(
        "awake",
        true,
        summaryOf({ phase: "ready" }),
        "online",
      ),
    ).toBeNull();
  });

  it("is null for a phase this build does not know, never ready", () => {
    expect(
      sandboxSecretsReadiness(
        "awake",
        false,
        summaryOf({ phase: "teleporting" }),
        "online",
      ),
    ).toBeNull();
  });

  it.each(["proxy-reachable", "ready"])("reads %s as ready", (phase) => {
    expect(
      sandboxSecretsReadiness("awake", false, summaryOf({ phase }), "online")
        ?.tone,
    ).toBe("ready");
  });

  it.each(["enrolling", "proving", "attaching"])(
    "reads %s as pending",
    (phase) => {
      expect(
        sandboxSecretsReadiness("awake", false, summaryOf({ phase }), "online")
          ?.tone,
      ).toBe("pending");
    },
  );

  it("reads degraded(hop) as degraded without exposing the hop token", () => {
    const readiness = sandboxSecretsReadiness(
      "awake",
      false,
      summaryOf({ phase: "degraded(gateway)" }),
      "online",
    );
    expect(readiness?.tone).toBe("degraded");
    expect(readiness?.text).toBe(
      "Degraded: requests to granted destinations are refused until it recovers.",
    );
  });

  it("reads degraded() as degraded without an empty hop", () => {
    const readiness = sandboxSecretsReadiness(
      "awake",
      false,
      summaryOf({ phase: "degraded()" }),
      "online",
    );
    expect(readiness?.tone).toBe("degraded");
    expect(readiness?.text).not.toContain("at :");
    expect(readiness?.text).not.toContain("  ");
  });
});

describe("sandboxBilledPriceField", () => {
  const BILLED: Record<HostSandboxState, SandboxPriceField | null> = {
    creating: null,
    awake: "awakeMc",
    suspending: null,
    suspended: "suspendedMc",
    resuming: null,
    stopping: null,
    stopped: "stoppedMc",
    starting: null,
    destroying: null,
    destroyed: null,
    failed: null,
    released: null,
  };

  it.each(HOST_SANDBOX_STATES)("names the price %s accrues", (state) => {
    expect(sandboxBilledPriceField(state)).toBe(BILLED[state]);
  });
});

describe("sandboxCardIdleSettingsOffered", () => {
  it.each(HOST_SANDBOX_STATES)(
    "offers the change only once awake or at rest (%s)",
    (state) => {
      expect(
        sandboxCardIdleSettingsOffered(summaryOf({ state }), state, false),
      ).toBe(["awake", "suspended", "stopped"].includes(state));
    },
  );

  it.each([{ kind: "automation" }, { burst: true, setupBuild: true }] as const)(
    "offers none for %o",
    (overrides) => {
      expect(
        sandboxCardIdleSettingsOffered(summaryOf(overrides), "awake", false),
      ).toBe(false);
    },
  );
});

describe("sandboxCardKeepOffered", () => {
  it.each(HOST_SANDBOX_STATES)(
    "claims an agent's sandbox only while it can still be used (%s)",
    (state) => {
      expect(
        sandboxCardKeepOffered(summaryOf({ burst: true, state }), state, false),
      ).toBe(!["failed", "destroying", "destroyed"].includes(state));
    },
  );

  it("offers no Keep while the state is unknown", () => {
    expect(
      sandboxCardKeepOffered(summaryOf({ burst: true }), null, false),
    ).toBe(false);
  });
});
