import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cooperativeShutdown = vi.hoisted(() => vi.fn());
vi.mock("../desktop-agent-shutdown", () => ({
  requestCooperativeShutdownReporting: cooperativeShutdown,
  requestStrictCooperativeShutdown: vi.fn(),
}));
// The unit polls sleep through `node:timers/promises`, which fake timers do
// not reach: this puts the sleep on the faked global timer.
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) =>
    new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, ms);
    }),
}));

import { createLinuxController } from "../linux";
import { serviceLabelFor } from "../../label";
import { SYSTEMD_TIMEOUT_STOP_SECONDS } from "../../spawn-edge-bounds";
import { CLI_ERROR_CODES } from "../../../runner/errors";

describe("cooperative restart and a unit systemd relaunches itself", () => {
  type UnitState = {
    readonly activeState: string;
    readonly subState: string;
    readonly invocationId: string;
  };
  const RUNNING_A: UnitState = {
    activeState: "active",
    subState: "running",
    invocationId: "run-a",
  };
  const RUNNING_B: UnitState = { ...RUNNING_A, invocationId: "run-b" };
  const RELAUNCH_WAITING: UnitState = {
    activeState: "activating",
    subState: "auto-restart",
    invocationId: "run-a",
  };
  // Past `systemctl`'s own job bound, which the wait shares.
  const DEADLINE_MS = SYSTEMD_TIMEOUT_STOP_SECONDS * 1_000 + 15_000;

  beforeEach(() => {
    vi.useFakeTimers();
    cooperativeShutdown.mockReset().mockResolvedValue({ kind: "stopped" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A unit that reads `before` until the cooperative stop is asked, then
   * whatever `unit.after` holds.
   */
  function unitController(before: UnitState, after: UnitState) {
    const unit = { after };
    const verbs: string[] = [];
    const controller = createLinuxController(async (_command, args) => {
      const current =
        cooperativeShutdown.mock.calls.length === 0 ? before : unit.after;
      verbs.push(args[1] ?? "");
      let stdout = "";
      if (args.includes("--property=LoadState")) stdout = "loaded";
      if (args.includes("is-active")) stdout = current.activeState;
      if (args.includes("--property=ActiveState,SubState,InvocationID")) {
        stdout = `ActiveState=${current.activeState}\nSubState=${current.subState}\nInvocationID=${current.invocationId}\n`;
      }
      return { stdout, stderr: "", exitCode: 0 };
    });
    return { controller, unit, verbs };
  }

  /** `null` while pending, then `"resolved"` or what it rejected with. */
  function observe(work: Promise<unknown>): { outcome: unknown } {
    const seen: { outcome: unknown } = { outcome: null };
    void work.then(
      () => {
        seen.outcome = "resolved";
      },
      (error: unknown) => {
        seen.outcome = error;
      },
    );
    return seen;
  }

  it.each([
    { label: "waits to relaunch the same run", after: RELAUNCH_WAITING },
    { label: "already runs the next one", after: RUNNING_B },
  ])("restarts once the unit $label", async ({ after }) => {
    const { controller, verbs } = unitController(RUNNING_A, after);

    const restart = observe(controller.restart(serviceLabelFor("dev")));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);

    expect(restart.outcome).toBe("resolved");
    expect(verbs.at(-1)).toBe("start");
  });

  it("fails at the deadline while the run it asked to stop keeps running", async () => {
    const { controller, verbs } = unitController(RUNNING_A, RUNNING_A);

    const restart = observe(controller.restart(serviceLabelFor("dev")));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1_000);
    expect(restart.outcome).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(restart.outcome).toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });
    expect(verbs).not.toContain("start");
  });

  it("compares no run id when none was read before the stop", async () => {
    const { controller, unit, verbs } = unitController(
      { ...RUNNING_A, invocationId: "" },
      RUNNING_B,
    );

    const restart = observe(controller.restart(serviceLabelFor("dev")));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(restart.outcome).toBeNull();
    expect(verbs).not.toContain("start");

    unit.after = RELAUNCH_WAITING;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(restart.outcome).toBe("resolved");
    expect(verbs.at(-1)).toBe("start");
  });

  it("does not take a waiting relaunch for stopped when stopping for a restart", async () => {
    const { controller } = unitController(RUNNING_A, RELAUNCH_WAITING);

    const stop = observe(
      controller.stopForRestart(serviceLabelFor("dev"), {
        stagedUpdate: false,
        force: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);

    expect(stop.outcome).toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
    });
  });
});
