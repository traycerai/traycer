import { describe, expect, it } from "vitest";
import {
  SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxRowActions,
  sandboxRowMenu,
  sandboxRowStatus,
  type SandboxPageConfiguration,
  type SandboxRowStatusInput,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  sandboxRowFix,
  sandboxRowNeed,
} from "@/lib/sandboxes/sandbox-row-need";

// Local times, so dates and midnights read the same in any zone.
const LATE_EVENING = new Date(2026, 9, 25, 23, 30).getTime();
const AFTER_MIDNIGHT = new Date(2026, 9, 26, 0, 15).getTime();
const TOMORROW_MORNING = new Date(2026, 9, 26, 9, 49).getTime();
const FROZEN_AT = new Date(2026, 9, 9, 12, 0).getTime();

const PLATFORM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-platform",
  teamName: "Platform",
  environmentId: "env-platform",
};

function inputOf(
  summary: Partial<SandboxSummary>,
  input: Partial<Omit<SandboxRowStatusInput, "summary">>,
): SandboxRowStatusInput {
  return {
    summary: sandboxSummaryFixture(summary),
    outcome: null,
    sessions: { kind: "unknown" },
    unreachable: false,
    resumePending: false,
    setupFailed: null,
    credits: { kind: "personal" },
    viewerUserId: "u-me",
    now: LATE_EVENING,
    ...input,
  };
}

function failed(verb: "suspend" | "destroy"): Partial<SandboxRowStatusInput> {
  return {
    outcome: { kind: "failed", verb, reference: "SBX-0601", reason: null },
  };
}

function waitingIn(state: "resuming" | "starting"): Partial<SandboxSummary> {
  return {
    state,
    wakeOperationId: "operation-1",
    capacityWait: { operationId: "operation-1", since: 1_791_000_020_000 },
  };
}

/** A sandbox kept seven days asleep, removed at `destroyAt`. */
function removedAt(destroyAt: number): Partial<SandboxSummary> {
  return {
    state: "suspended",
    destroyAfterRestingMinutes: 7 * 24 * 60,
    destroyAt,
  };
}

interface NeedCase {
  readonly name: string;
  readonly summary: Partial<SandboxSummary>;
  readonly input: Partial<Omit<SandboxRowStatusInput, "summary">>;
  readonly need: string | null;
}

const NEEDS: readonly NeedCase[] = [
  {
    name: "an action that failed",
    summary: { state: "awake" },
    input: failed("suspend"),
    need: "Suspend did not finish, so this sandbox is still awake.",
  },
  {
    name: "a Destroy that failed",
    summary: { state: "suspended" },
    input: failed("destroy"),
    need: "Destroy did not finish, so this sandbox is still here.",
  },
  {
    name: "an action that failed for a known reason",
    summary: { state: "awake" },
    input: {
      outcome: {
        kind: "failed",
        verb: "suspend",
        reference: "SBX-0601",
        reason: "Couldn't reach Traycer. Try again in a moment.",
      },
    },
    need: "Couldn't reach Traycer. Try again in a moment.",
  },
  {
    name: "a resume waiting for a machine",
    summary: waitingIn("resuming"),
    input: {},
    need: "No machine of this size is free right now. It resumes by itself when one is.",
  },
  {
    name: "a start waiting for a machine",
    summary: waitingIn("starting"),
    input: {},
    need: "No machine of this size is free right now. It starts by itself when one is.",
  },
  {
    name: "the person's own credits spent",
    summary: { state: "suspended", frozen: true },
    input: {},
    need: "Your credits ran out, so this sandbox is suspended.",
  },
  {
    name: "a team's credits spent on a stopped sandbox",
    summary: { state: "stopped", frozen: true },
    input: { credits: PLATFORM },
    need: "Platform's credits ran out, so this sandbox is stopped.",
  },
  {
    name: "credits spent by a payer not yet known",
    summary: { state: "suspended", frozen: true },
    input: { credits: null },
    need: "The credits ran out, so this sandbox is suspended.",
  },
  {
    name: "credits spent, with the day it is removed",
    summary: { state: "suspended", frozen: true, frozenAt: FROZEN_AT },
    input: {},
    need: "Your credits ran out, so this sandbox is suspended. It is removed on Nov 8 if it stays that way.",
  },
  {
    name: "a create that failed for a known reason",
    summary: { state: "failed", failureCode: "boot-timeout" },
    input: {},
    need: "The sandbox took too long to start.",
  },
  {
    name: "a create that failed for no known reason",
    summary: { state: "failed", failureCode: "not-a-known-code" },
    input: {},
    need: "This sandbox did not start.",
  },
  {
    name: "a running sandbox the app can't connect to",
    summary: { state: "awake" },
    input: { unreachable: true },
    need: "This sandbox is running, but Traycer can't connect to it.",
  },
  {
    name: "an Automations sandbox the app can't connect to",
    summary: { state: "awake", kind: "automation" },
    input: { unreachable: true },
    need: null,
  },
  {
    name: "one of the person's settings missing",
    summary: { state: "awake" },
    input: { setupFailed: { applied: 4, total: 5 } },
    need: "One of your settings did not reach this sandbox. It is awake, and work on it may be missing it.",
  },
  {
    name: "several of a team's settings missing",
    summary: { state: "awake" },
    input: { setupFailed: { applied: 2, total: 5 }, credits: PLATFORM },
    need: "Three of the team's settings did not reach this sandbox. It is awake, and work on it may be missing them.",
  },
  {
    name: "settings missing from a host that counts none",
    summary: { state: "awake" },
    input: { setupFailed: { applied: 0, total: 0 } },
    need: "Some of your settings did not reach this sandbox. It is awake, and work on it may be missing them.",
  },
  {
    name: "a resting sandbox removed tomorrow",
    summary: removedAt(TOMORROW_MORNING),
    input: {},
    need: "This sandbox and the files on it are removed tomorrow.",
  },
  {
    name: "a resting sandbox removed on a named day",
    summary: removedAt(TOMORROW_MORNING),
    input: { now: AFTER_MIDNIGHT },
    need: "This sandbox and the files on it are removed on Oct 26.",
  },
  {
    name: "a stopped sandbox whose image failed verification",
    summary: {
      state: "stopped",
      failureCode: SANDBOX_IMAGE_VERIFICATION_FAILURE_CODE,
    },
    input: {},
    need: "The sandbox image failed verification. The sandbox was stopped.",
  },
  {
    name: "a paused session about to be lost",
    summary: {
      state: "suspended",
      suspendedSessionEndsAt: new Date(2026, 9, 28, 12, 0).getTime(),
    },
    input: {},
    need: "Your paused session will be lost on Oct 28, 2026. Resume your sandbox before then to keep it.",
  },
  {
    name: "a healthy awake sandbox",
    summary: { state: "awake" },
    input: {},
    need: null,
  },
  {
    name: "a suspended sandbox with nothing wrong",
    summary: { state: "suspended" },
    input: {},
    need: null,
  },
  {
    name: "a sandbox on its way to another state",
    summary: { state: "suspending" },
    input: {},
    need: null,
  },
];

describe("sandboxRowNeed", () => {
  it.each(NEEDS)("says what is wrong for $name", (row) => {
    expect(sandboxRowNeed(inputOf(row.summary, row.input))).toBe(row.need);
  });

  it.each([
    {
      name: "a failed action over spent credits",
      input: inputOf({ state: "suspended", frozen: true }, failed("destroy")),
      state: "Couldn't destroy",
      need: "Destroy did not finish, so this sandbox is still here.",
    },
    {
      name: "a wait for a machine over spent credits",
      input: inputOf({ ...waitingIn("resuming"), frozen: true }, {}),
      state: "Waiting for a machine",
      need: "No machine of this size is free right now. It resumes by itself when one is.",
    },
    {
      name: "a lost connection over missing settings",
      input: inputOf(
        { state: "awake" },
        { unreachable: true, setupFailed: { applied: 4, total: 5 } },
      ),
      state: "Can't connect",
      need: "This sandbox is running, but Traycer can't connect to it.",
    },
  ])("names the problem the row names: $name", ({ input, state, need }) => {
    expect(sandboxRowStatus(input).state.text).toBe(state);
    expect(sandboxRowNeed(input)).toBe(need);
  });
});

/** The row's "⋯" as it is built, with every item it could run. */
function menuOf(summary: Partial<SandboxSummary>) {
  const run = (): void => undefined;
  return sandboxRowMenu({
    actions: sandboxRowActions({
      summary: sandboxSummaryFixture(summary),
      unreachable: false,
      frozenOffersAddCredits: false,
      settingsFailed: false,
    }),
    failedVerb: null,
    addCredits: false,
    giveAnother: null,
    setupFailed: false,
    runs: {
      suspend: run,
      resume: run,
      destroy: run,
      "open-tab": run,
      details: run,
    },
  });
}

describe("sandboxRowFix", () => {
  it("is the menu's first item where that puts the row right", () => {
    expect(sandboxRowFix(menuOf({ state: "suspended" }))?.label).toBe("Resume");
  });

  it("is nothing where the menu's first item is not a fix", () => {
    expect(sandboxRowFix(menuOf({ state: "awake" }))).toBeNull();
  });
});
