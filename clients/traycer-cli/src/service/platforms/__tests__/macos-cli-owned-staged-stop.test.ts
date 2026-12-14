import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import { serviceLabelFor, smAppServiceAgentLabelId } from "../../label";
import { createMacosController, type ProcessRunner } from "../macos";

// A staged update's stop on a CLI-owned Mac, through the real controller,
// the real cooperative stop, and the real claim. launchctl is the only
// process seam: a non-zero print of the Desktop agent label is "not loaded",
// so the ownership probe returns null and stop stays on the CLI-owned branch.
// The published child is a real process. It stays alive through an
// update-unverified refusal, and it exits only when a granted claim is
// committed, which is when the host itself would exit.

const label = serviceLabelFor("production");

const published = vi.hoisted(() => ({
  pid: null as number | null,
  grant: false,
  rpcs: [] as { method: string; params: Record<string, unknown> }[],
  finishGrant: null as null | (() => Promise<void>),
}));

vi.mock("../../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    published.rpcs.push({ method, params });
    if (method === "lifecycle.claimShutdown") {
      return published.grant
        ? { granted: { token: "grant-1" } }
        : { denied: "update-unverified" };
    }
    if (method === "lifecycle.commitShutdown") {
      const finish = published.finishGrant;
      if (finish === null) {
        throw new Error("the granted commit had no host exit");
      }
      await finish();
      return { committed: true };
    }
    return { released: true };
  },
}));

vi.mock("../../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../host/pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: async () =>
      published.pid === null
        ? null
        : {
            pid: published.pid,
            hostId: "host-test",
            websocketUrl: "ws://127.0.0.1:53123/rpc",
            version: "2.0.0",
            startedAt: "2026-01-01T00:00:00.000Z",
            processStartIdentity: null,
            processStartIdentityRead: "absent" as const,
            layer0: null,
            layer0Slot: null,
          },
  };
});

vi.mock("../../../logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../logger")>()),
  createCliLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

interface Recorded {
  readonly command: string;
  readonly args: readonly string[];
}

let child: ChildProcess | null = null;

function agentPrintTarget(): string {
  // Same domain `guiDomain` uses when no maintenance uid is bound.
  const uid = process.getuid?.() ?? 0;
  return `gui/${uid}/${smAppServiceAgentLabelId(label)}`;
}

function endChild(current: ChildProcess): Promise<void> {
  if (current.exitCode !== null || current.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    current.once("exit", () => resolve());
    current.kill("SIGKILL");
  });
}

function childIsAlive(current: ChildProcess): boolean {
  return current.exitCode === null && current.signalCode === null;
}

function launchctlNotLoaded(calls: Recorded[]): ProcessRunner {
  return async (command, args) => {
    calls.push({ command, args });
    return { stdout: "", stderr: "", exitCode: 1 };
  };
}

beforeEach(async () => {
  published.pid = null;
  published.grant = false;
  published.rpcs = [];
  published.finishGrant = null;
  const spawned = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { stdio: "ignore" },
  );
  child = spawned;
  await new Promise<void>((resolve, reject) => {
    spawned.once("spawn", () => resolve());
    spawned.once("error", reject);
  });
  if (spawned.pid === undefined) {
    throw new Error("the host fixture has no pid");
  }
  published.pid = spawned.pid;
});

afterEach(async () => {
  const current = child;
  child = null;
  if (current !== null) await endChild(current);
});

describe("a CLI-owned macOS stop of a staged update", () => {
  it("throws when the host answers update-unverified and runs no bootout, kill, or signal", async () => {
    const calls: Recorded[] = [];
    const runner = launchctlNotLoaded(calls);
    const current = child;
    if (current === null) throw new Error("the host fixture was not started");

    const refusal = await createMacosController(runner)
      .stop(label, { stagedUpdate: true, force: false })
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(refusal).toMatchObject({
      code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
    });
    expect(published.rpcs).toHaveLength(1);
    const claim = published.rpcs[0];
    if (claim === undefined) {
      throw new Error("the update-cause claim was not sent");
    }
    expect(claim.method).toBe("lifecycle.claimShutdown");
    expect(claim.params).toMatchObject({
      intent: "restart",
      restartCause: "update",
    });
    expect(calls).toEqual([
      { command: "launchctl", args: ["print", agentPrintTarget()] },
    ]);
    expect(childIsAlive(current)).toBe(true);
  });

  it("completes when the host grants the claim", async () => {
    const calls: Recorded[] = [];
    const runner = launchctlNotLoaded(calls);
    const current = child;
    if (current === null) throw new Error("the host fixture was not started");
    published.grant = true;
    published.finishGrant = () => endChild(current);

    await createMacosController(runner).stop(label, {
      stagedUpdate: true,
      force: false,
    });

    expect(published.rpcs.map((rpc) => rpc.method)).toEqual([
      "lifecycle.claimShutdown",
      "lifecycle.commitShutdown",
    ]);
    const claim = published.rpcs[0];
    if (claim === undefined) {
      throw new Error("the update-cause claim was not sent");
    }
    expect(claim.params).toMatchObject({
      intent: "restart",
      restartCause: "update",
    });
    expect(calls).toEqual([
      { command: "launchctl", args: ["print", agentPrintTarget()] },
    ]);
    expect(childIsAlive(current)).toBe(false);
  });
});
