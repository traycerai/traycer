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
import type { ServiceController } from "../../index";

describe("cooperative stops and the run of the unit they end", () => {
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
    /** The `systemctl` verbs that change the unit, in order. */
    const changes: string[] = [];
    const controller = createLinuxController(async (_command, args) => {
      const current =
        cooperativeShutdown.mock.calls.length === 0 ? before : unit.after;
      const verb = args[1] ?? "";
      if (verb !== "show") changes.push(verb);
      let stdout = "";
      if (args.includes("--property=LoadState")) stdout = "loaded";
      if (args.includes("--property=ActiveState,SubState,InvocationID")) {
        stdout = `ActiveState=${current.activeState}\nSubState=${current.subState}\nInvocationID=${current.invocationId}\n`;
      }
      return { stdout, stderr: "", exitCode: 0 };
    });
    return { controller, unit, changes };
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

  const LABEL = serviceLabelFor("dev");
  const STOP_OPTIONS = { stagedUpdate: false, force: false };

  describe.each([
    {
      path: "restart",
      restartUnit: (controller: ServiceController) => controller.restart(LABEL),
    },
    {
      path: "stopForRestart, then relaunchAfterRestart",
      restartUnit: async (controller: ServiceController) => {
        const stopped = await controller.stopForRestart(LABEL, STOP_OPTIONS);
        await controller.relaunchAfterRestart(LABEL, stopped);
      },
    },
  ])("$path", ({ restartUnit }) => {
    it.each([
      { label: "waits to relaunch the same run", after: RELAUNCH_WAITING },
      {
        label: "has that relaunch queued, on newer systemd",
        after: { ...RELAUNCH_WAITING, subState: "auto-restart-queued" },
      },
      { label: "already runs the next one", after: RUNNING_B },
    ])("starts the unit once it $label", async ({ after }) => {
      const { controller, changes } = unitController(RUNNING_A, after);

      const restart = observe(restartUnit(controller));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS);

      expect(restart.outcome).toBe("resolved");
      expect(changes).toEqual(["start"]);
    });

    it("starts the unit at once when it was inactive before the stop, the host having run outside it", async () => {
      const inactive = {
        activeState: "inactive",
        subState: "dead",
        invocationId: "",
      };
      const { controller, changes } = unitController(inactive, inactive);

      const restart = observe(restartUnit(controller));
      await vi.advanceTimersByTimeAsync(0);

      expect(restart.outcome).toBe("resolved");
      expect(changes).toEqual(["start"]);
    });

    it("fails at the deadline while the run it asked to stop keeps running", async () => {
      const { controller, changes } = unitController(RUNNING_A, RUNNING_A);

      const restart = observe(restartUnit(controller));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1_000);
      expect(restart.outcome).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(restart.outcome).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });
      expect(changes).toEqual([]);
    });

    it("compares no run id when none was read before the stop", async () => {
      const { controller, unit, changes } = unitController(
        { ...RUNNING_A, invocationId: "" },
        RUNNING_B,
      );

      const restart = observe(restartUnit(controller));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(restart.outcome).toBeNull();
      expect(changes).toEqual([]);

      unit.after = RELAUNCH_WAITING;
      await vi.advanceTimersByTimeAsync(5_000);

      expect(restart.outcome).toBe("resolved");
      expect(changes).toEqual(["start"]);
    });
  });

  // An update's record refuses the relaunched supervisor, which exits 0.
  it("stopForRestart waits for the unit to go inactive, and owes only a start", async () => {
    const { controller, unit, changes } = unitController(RUNNING_A, RUNNING_A);

    const stopping = controller.stopForRestart(LABEL, STOP_OPTIONS);
    const stop = observe(stopping);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stop.outcome).toBeNull();

    unit.after = { ...RUNNING_A, activeState: "inactive", subState: "dead" };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stop.outcome).toBe("resolved");

    const stopped = await stopping;
    expect(stopped).toEqual({ forcedRecycle: false });
    await controller.relaunchAfterRestart(LABEL, stopped);
    expect(changes).toEqual(["start"]);
  });

  describe("a plain stop", () => {
    const INACTIVE: UnitState = {
      activeState: "inactive",
      subState: "dead",
      invocationId: "",
    };

    it.each([
      { label: "is inactive", after: INACTIVE },
      {
        label: "is deactivating",
        after: {
          ...RUNNING_A,
          activeState: "deactivating",
          subState: "stop-sigterm",
        },
      },
      { label: "waits to relaunch", after: RELAUNCH_WAITING },
      { label: "runs another run", after: RUNNING_B },
    ])("waits until the unit $label", async ({ after }) => {
      const { controller, unit, changes } = unitController(
        RUNNING_A,
        RUNNING_A,
      );

      const stop = observe(controller.stop(LABEL, STOP_OPTIONS));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(stop.outcome).toBeNull();

      unit.after = after;
      await vi.advanceTimersByTimeAsync(1_000);

      expect(stop.outcome).toBe("resolved");
      expect(changes).toEqual([]);
    });

    it("returns at once when the unit is already inactive", async () => {
      const { controller } = unitController(RUNNING_A, INACTIVE);

      const stop = observe(controller.stop(LABEL, STOP_OPTIONS));
      await vi.advanceTimersByTimeAsync(0);

      expect(stop.outcome).toBe("resolved");
    });

    it("fails at the deadline while the unit stays active", async () => {
      const { controller } = unitController(RUNNING_A, RUNNING_A);

      const stop = observe(controller.stop(LABEL, STOP_OPTIONS));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1_000);
      expect(stop.outcome).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(stop.outcome).toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message:
          "The host stopped, but its background service did not finish stopping.",
      });
    });
  });
});
