import { afterEach, describe, expect, it, vi } from "vitest";
import { serviceLabelFor } from "../../label";
import { runWithLeaseAtServiceSpawnEdge } from "../../spawn-edge";
import { withServiceMutationAuthority } from "../../mutation-authority";
import { createLinuxController } from "../linux";

import * as service from "../../index";
import { createServiceInstallLifecycle } from "../../install-lifecycle";
import { NO_INSTALL_PHASE_HOOKS } from "../../../installer";
import { ProcessTimeoutError } from "../../process-runner";
import { withStopTargetGuard } from "../../stop-target";
import { OS_HOME_PROBE } from "../../home-binding";

const shutdown = vi.hoisted(() => vi.fn());
const log = vi.hoisted(() => vi.fn());
vi.mock("../../../logger", () => ({ createCliLogger: () => ({ info: log }) }));
vi.mock("../desktop-agent-shutdown", () => ({
  requestCooperativeShutdownReporting: async () => shutdown(),
  requestStrictCooperativeShutdown: async (
    _environment: string,
    _intent: string,
    addressed: (() => void) | null,
  ) => {
    addressed?.();
    return shutdown();
  },
}));

const label = serviceLabelFor("dev");
const unit = label.id + ".service";
const id = "a".repeat(32);
const direct = ["--user", "--job-mode=fail", "try-restart", unit];
const join = ["--user", "start", unit];

afterEach(() => {
  vi.restoreAllMocks();
  log.mockClear();
});

function fixture() {
  // Make both uptime thresholds independent of machine uptime and test load.
  const now = 100_000_000;
  vi.spyOn(process.hrtime, "bigint").mockReturnValue(BigInt(now) * 1000n);
  const state = {
    Id: unit,
    ActiveState: "active",
    SubState: "running",
    InvocationID: id,
    ExecMainStartTimestampMonotonic: now - 40_000_000,
    ExecMainExitTimestampMonotonic: 0,
    ExecMainStatus: 0,
    ExecMainCode: 0,
    Job: "",
    RestartUSec: "5s",
    Restart: "on-failure",
  };
  const waiting = {
    ActiveState: "activating",
    SubState: "auto-restart",
    ExecMainExitTimestampMonotonic: now,
    ExecMainCode: 1,
    ExecMainStatus: 77,
  };
  shutdown.mockImplementation(() => {
    Object.assign(state, waiting);
    return { kind: "stopped" };
  });
  const calls: string[][] = [];
  const manager = {
    version: "255 (255.4)",
    cancelled: false,
    timeout: false,
    sampled: false,
  };
  const controller = createLinuxController(async (_, args, options) => {
    let stdout = "";
    if (args.includes("--property=Version")) stdout = manager.version;
    else if (args.includes("--property=LoadState")) stdout = "loaded";
    else if (args.includes("show")) {
      stdout = Object.entries(state)
        .map(([k, v]) => k + "=" + String(v))
        .join("\n");
      if (state.SubState === "auto-restart") manager.sampled = true;
    } else {
      calls.push([...args]);
      if (args.includes("try-restart")) {
        expect(options.timeoutMs).toBe(1000);
        expect(options.killSignal).toBe("SIGKILL");
        if (manager.timeout)
          throw new ProcessTimeoutError(
            "timeout",
            "systemctl",
            args,
            -1,
            "",
            "",
            1000,
          );
        if (manager.cancelled) throw new Error("Job canceled");
      }
    }
    return { stdout, stderr: "", exitCode: 0 };
  });
  const publish = vi.fn(async () => lease);
  const lease = {
    waitForSpawn: vi.fn(async () => 42),
    cancel: vi.fn(async () => {}),
  };
  function stop() {
    return controller.stopForRestart(label, {
      stagedUpdate: false,
      force: false,
      shutdownMode: "require-cooperative",
    });
  }
  async function relaunch(stopped: service.RestartStop) {
    return runWithLeaseAtServiceSpawnEdge(publish, () =>
      controller.relaunchAfterRestart(label, stopped),
    );
  }
  return {
    controller,
    state,
    manager,
    calls,
    stop,
    relaunch,
    publish,
    lease,
    now,
  };
}

describe("Linux caller-driven handoff", () => {
  it.each(["swap", "rollback"])(
    "the update only hastens the timer after %s",
    async (path) => {
      const f = fixture();
      vi.spyOn(f.controller, "status").mockResolvedValue({
        state: "running",
        version: "2.0.0",
        listenUrl: null,
        pid: null,
      });
      vi.spyOn(service, "createServiceController").mockReturnValue(
        f.controller,
      );
      vi.spyOn(OS_HOME_PROBE, "accountHome").mockImplementation(
        OS_HOME_PROBE.processHome,
      );
      const { lifecycle } = createServiceInstallLifecycle({
        stagedUpdate: true,
        command: "host update",
        environment: label.environment,
        bootstrap: null,
        force: false,
        shutdown: { shutdownMode: "require-cooperative" },
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });
      lifecycle.setHostStartAdoptionPublisher?.(f.publish);
      await lifecycle.beforeSwap();
      expect(f.calls).toEqual([]);
      expect(f.publish).not.toHaveBeenCalled();
      if (path === "swap") await lifecycle.afterSwap();
      else await lifecycle.restartAfterAbortedSwap();
      expect(f.calls).toEqual([direct]);
      expect(f.publish).toHaveBeenCalledTimes(1);
      expect(f.lease.waitForSpawn).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain(id);
    },
  );

  it("waits for the caller's relaunch after an ordinary cooperative restart", async () => {
    const f = fixture();
    const stop = await f.controller.stopForRestart(label, {
      force: false,
      stagedUpdate: false,
    });
    expect(f.calls).toEqual([]);
    await f.relaunch(stop);
    expect(f.calls).toEqual([direct]);
    expect(stop.linuxRestart?.noRetry).toBe(true);
  });

  it("keeps the confirmed target bound through the read after publication", async () => {
    const f = fixture();
    const stop = await f.stop();
    const replacement = new Error("target replaced");
    await expect(
      withStopTargetGuard(
        async () => {
          if (f.manager.sampled) throw replacement;
        },
        () => f.relaunch(stop),
      ),
    ).rejects.toBe(replacement);
    expect(f.calls).toEqual([]);
    expect(f.lease.cancel).toHaveBeenCalledOnce();
  });

  it("does not retry a timed-out request", async () => {
    const f = fixture();
    f.manager.timeout = true;
    await expect(f.relaunch(await f.stop())).rejects.toMatchObject({
      details: { timedOut: true, timeoutMs: 1000 },
    });
    expect(f.calls).toEqual([direct]);
  });

  it.each([
    ["crash", { ExecMainStatus: 1 }],
    ["signal", { ExecMainCode: 2 }],
    ["child restart", { ExecMainStatus: 87 }],
    ["queued", { SubState: "auto-restart-queued" }],
    ["other invocation", { InvocationID: "b".repeat(32) }],
    ["unverified unit", { Id: "other.service" }],
    ["shorter timer", { RestartUSec: "1s" }],
  ] as const)("keeps ordinary start for %s", async (_, change) => {
    const f = fixture();
    const stopped = await f.stop();
    Object.assign(f.state, change);
    await f.relaunch(stopped);
    expect(f.calls).toEqual([join]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each(["251", "unknown"])(
    "leaves the existing timer on manager %s",
    async (version) => {
      const f = fixture();
      f.manager.version = version;
      await f.relaunch(await f.stop());
      expect(f.calls).toEqual([join]);
    },
  );

  it("accepts exactly thirty seconds of uptime with three seconds left", async () => {
    const f = fixture();
    f.state.ExecMainStartTimestampMonotonic = f.now - 30_000_000;
    const stopped = await f.stop();
    vi.spyOn(process.hrtime, "bigint").mockReturnValue(
      BigInt(f.now + 2_000_000) * 1000n,
    );
    await f.relaunch(stopped);
    expect(f.calls).toEqual([direct]);
  });

  it("does not replace a queued job that could be a stop", async () => {
    const f = fixture();
    const stopped = await f.stop();
    f.state.Job = "42";
    await expect(f.relaunch(stopped)).rejects.toMatchObject({
      code: "E_SERVICE_CONTROL_FAILED",
    });
    expect(f.calls).toEqual([]);
    expect(f.lease.cancel).toHaveBeenCalledOnce();
  });

  it("never accelerates a short restart loop", async () => {
    const f = fixture();
    f.state.ExecMainStartTimestampMonotonic = f.now - 29_999_999;
    await f.relaunch(await f.stop());
    expect(f.calls).toEqual([join]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("does not infer a run from missing initial identity", async () => {
    const f = fixture();
    f.state.InvocationID = "";
    const stopped = await f.stop();
    f.state.InvocationID = id;
    await f.relaunch(stopped);
    expect(f.calls).toEqual([join]);
  });

  it("does not undo a stop before the job", async () => {
    const f = fixture();
    const stopped = await f.stop();
    Object.assign(f.state, {
      ActiveState: "inactive",
      SubState: "dead",
      InvocationID: "",
    });
    await expect(f.relaunch(stopped)).rejects.toMatchObject({
      code: "E_SERVICE_CONTROL_FAILED",
    });
    expect(f.calls).toEqual([]);
  });

  it("does not start again when a stop cancels the job", async () => {
    const f = fixture();
    f.manager.cancelled = true;
    await expect(f.relaunch(await f.stop())).rejects.toMatchObject({
      code: "E_SERVICE_CONTROL_FAILED",
    });
    expect(f.calls).toEqual([direct]);
    expect(f.lease.cancel).toHaveBeenCalledOnce();
  });

  it("joins the new supervisor if the timer fired while publishing", async () => {
    const f = fixture();
    const stopped = await f.stop();
    f.publish.mockImplementationOnce(async () => {
      Object.assign(f.state, {
        ActiveState: "active",
        SubState: "running",
        InvocationID: "b".repeat(32),
      });
      return f.lease;
    });
    await f.relaunch(stopped);
    expect(f.calls.flat()).not.toContain("try-restart");
    expect(f.lease.waitForSpawn).toHaveBeenCalledOnce();
  });

  it.each([2_000_001, 5_100_000])(
    "checks the three-second margin after authority waits %i microseconds",
    async (delay) => {
      const f = fixture();
      const stopped = await f.stop();
      await withServiceMutationAuthority(
        async () => {
          if (f.manager.sampled)
            vi.spyOn(process.hrtime, "bigint").mockReturnValue(
              BigInt(f.now + delay) * 1000n,
            );
        },
        () => f.relaunch(stopped),
      );
      expect(f.manager.sampled).toBe(true);
      expect(f.calls.flat()).not.toContain("try-restart");
      expect(f.lease.waitForSpawn).toHaveBeenCalledOnce();
    },
  );
});
