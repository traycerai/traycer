import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  managedCommandCreateUpgradeV10ToV11,
  managedCommandReadBackV10,
  managedCommandRestartUpgradeV10ToV11,
  managedCommandStopForAgentV10,
  managedCommandStopRemoteV10,
} from "@traycer/protocol/host/managed-command/contracts";

const AGENT_VIEW = {
  id: "cmd-1",
  monitor: false,
  description: "dev server",
  command: "bun run dev",
  cwd: "/repo",
  relaunchOnHostRestart: false,
  status: { state: "running" as const, pid: 4410, startedAtMs: 10 },
  logDirectory: "/logs/cmd-1",
  createdByAgentId: "chat-a",
  createdAtMs: 5,
  updatedAtMs: 10,
};

describe("managedCommand create and restart at 1.1", () => {
  it("upgrades a 1.0 create to no start key, no lifecycle reader and no stop fence", () => {
    const upgraded = managedCommandCreateUpgradeV10ToV11.upgradeRequest({
      epicId: "epic-1",
      createdByAgentId: "chat-a",
      command: "bun run dev",
      description: "dev server",
      cwd: null,
      monitor: false,
      debounceMs: null,
      maxWaitMs: null,
      throttleMs: null,
      relaunchOnHostRestart: null,
    });
    expect(upgraded).toMatchObject({
      startKey: null,
      lifecycleSupported: false,
      stopGeneration: null,
    });
  });

  it("upgrades a 1.0 host's create and restart replies to an unknown host and ordering", () => {
    const unknown = { hostId: null, runNumber: null, revision: null };
    expect(
      managedCommandCreateUpgradeV10ToV11.upgradeResponse({
        command: AGENT_VIEW,
      }),
    ).toMatchObject(unknown);
    expect(
      managedCommandRestartUpgradeV10ToV11.upgradeResponse({
        command: AGENT_VIEW,
      }),
    ).toMatchObject(unknown);
  });

  it("upgrades a 1.0 restart to no stop fence", () => {
    expect(
      managedCommandRestartUpgradeV10ToV11.upgradeRequest({
        epicId: "epic-1",
        commandId: "cmd-1",
        command: null,
        cwd: null,
      }).stopGeneration,
    ).toBeNull();
  });
});

describe("remote-shell methods between hosts", () => {
  it.each([
    managedCommandStopForAgentV10.method,
    managedCommandReadBackV10.method,
    managedCommandStopRemoteV10.method,
  ])(
    "registers %s off the released floor, unsupported on a host without it",
    (method) => {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
    },
  );

  it("readBack refuses an empty batch and one over 500 shells", () => {
    const item = { epicId: "epic-1", commandId: "cmd-1" };
    const schema = managedCommandReadBackV10.requestSchema;
    expect(schema.safeParse({ items: [] }).success).toBe(false);
    expect(
      schema.safeParse({ items: Array.from({ length: 500 }, () => item) })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ items: Array.from({ length: 501 }, () => item) })
        .success,
    ).toBe(false);
  });

  it("stopRemote answers stopped, pending or not-found and nothing else", () => {
    const schema = managedCommandStopRemoteV10.responseSchema;
    for (const status of ["stopped", "pending", "not-found"]) {
      expect(schema.parse({ status })).toEqual({ status });
    }
    expect(schema.safeParse({ status: "failed" }).success).toBe(false);
  });
});
