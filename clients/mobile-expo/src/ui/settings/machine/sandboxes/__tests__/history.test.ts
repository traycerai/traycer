import { describe, expect, it, vi } from "vitest";
import {
  sandboxCostFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxDetailsEntry } from "@/lib/sandboxes/sandbox-details-provider";
import { HOST_SANDBOX_STATES } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  type SandboxHistoryEntry,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { diagnosticsOf, historyOf, type HistoryInput } from "../history";

// The desktop's own reads, which its wording does not use.
vi.mock("@/hooks/sandboxes/use-sandbox-cost-query", () => ({}));
vi.mock("@/stores/auth/auth-store", () => ({}));

const NOW = 1_791_100_000_000;
const HOUR = 3_600_000;
const me = { userId: "u-me", displayName: "Me" };
const other = { userId: "u-other", displayName: "Sam" };

const input = (
  summary: Partial<SandboxSummary>,
  change: Partial<Omit<HistoryInput, "summary">>,
): HistoryInput => ({
  summary: sandboxSummaryFixture(summary),
  cost: null,
  wakeString: null,
  viewerUserId: me.userId,
  personal: false,
  now: NOW,
  ...change,
});

/** Every pair of states with every outcome, one after the other. */
function everyOperation(): readonly SandboxHistoryEntry[] {
  const pick = <T>(from: readonly T[], at: number) => from[at % from.length]!;
  const entries: SandboxHistoryEntry[] = [];
  for (const fromState of HOST_SANDBOX_STATES)
    for (const state of HOST_SANDBOX_STATES)
      for (const outcomeCause of ["verb", "failure", undefined] as const)
        for (const outcomeDetail of [
          null,
          "busy",
          "move-unarmed:no-room",
          "node-deleted",
          "create:no-capacity",
          SANDBOX_CAPACITY_WAIT_CANCELLED,
        ]) {
          const at = entries.length;
          entries.push({
            ...sandboxOperationFixture({
              at: NOW + at * HOUR,
              fromState,
              state,
              cause: pick(["verb", "idle", "freeze", "burst-idle", "wake"], at),
              outcomeCause,
              outcomeDetail,
              actor: pick([me, null, other], at),
              gesture: pick([null, "open-terminal", "send"], at),
            }),
            untilAt: at % 7 === 0 ? null : NOW + (at + 1) * HOUR,
            millicredits: at * 13,
          });
        }
  return entries;
}

const history = sandboxCostFixture({ history: [...everyOperation()] });
const segments = sandboxCostFixture({
  segments: [
    { state: "awake", fromAt: NOW, toAt: NOW + HOUR, millicredits: 12_000 },
    {
      state: "suspended",
      fromAt: NOW + HOUR,
      toAt: NOW + 2 * HOUR,
      millicredits: 3,
    },
  ],
});

const inputs: Record<string, HistoryInput> = {
  "every operation": input({}, { cost: history }),
  "every operation of an agent's sandbox": input(
    { burst: true, idleMinutes: 5 },
    { cost: history },
  ),
  "every operation of Automations, kept": input(
    { kind: "automation", keptBy: other, keptAt: NOW + 5 * HOUR },
    { cost: history },
  ),
  "charges with no operations": input(
    { createdBy: other, keptBy: me },
    { cost: segments, wakeString: "Memory and disk kept" },
  ),
  "no charges": input({ regionLabel: "US East" }, { personal: true }),
  "a failed create": input(
    {
      state: "failed",
      failureCode: "create:no-capacity",
      operation: sandboxOperationFixture({
        fromState: "creating",
        state: "failed",
        outcomeDetail: "create:no-capacity",
      }),
    },
    {},
  ),
  "a sandbox at rest that is destroyed later": input(
    {
      state: "suspended",
      destroyAt: NOW + 48 * HOUR,
      destroyAfterRestingMinutes: 7 * 24 * 60,
      operation: sandboxOperationFixture({ state: "suspended" }),
    },
    {},
  ),
  "one out of credits": input(
    {
      state: "suspended",
      frozen: true,
      frozenAt: NOW - HOUR,
      destroyAt: NOW + 48 * HOUR,
      withdrawalEndsAt: NOW + 96 * HOUR,
      guestConfigured: false,
    },
    {},
  ),
  "a withdrawn one": input({ withdrawalEndsAt: NOW + 96 * HOUR }, {}),
  "a destroyed one": input({ state: "destroyed", destroyedAt: NOW }, {}),
};

describe("a sandbox's history and diagnostics", () => {
  it.each(Object.keys(inputs))("reads as the desktop app's: %s", (name) => {
    const given = inputs[name]!;
    const reference = sandboxDetailsEntry(given);
    expect(historyOf(given)).toEqual(reference.history);
    expect(diagnosticsOf(given, null)).toEqual(reference.export());
  });

  it("adds the raw code of the last failed operation", () => {
    const { status } = diagnosticsOf(input({}, {}), "provider_failed");
    expect(status["Operation failure code"]).toBe("provider_failed");
  });
});
