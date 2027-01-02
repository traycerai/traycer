import { describe, expect, it } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import {
  hostRunningLine,
  hostRunningState,
  type HostRunningState,
} from "@/components/settings/hosts/tabs/host-running-state";

type Input = Parameters<typeof hostRunningState>[0];

function stateOf(overrides: Partial<Input>): HostRunningState {
  return hostRunningState({
    usable: true,
    connecting: false,
    sandbox: null,
    status: { sessions: { agents: [], terminals: [] } },
    statusFailed: false,
    statusLive: true,
    ...overrides,
  });
}

function sandbox(
  state: HostScopeSandbox["state"],
  frozen: boolean,
): HostScopeSandbox {
  return {
    state,
    registryState: state,
    frozen,
    summary: sandboxSummaryFixture({ state: state ?? "awake", frozen }),
    ownerKind: "user",
    teamOwned: false,
  };
}

describe("what a host's page says is running", () => {
  it("never says None of what it doesn't know", () => {
    const line = (overrides: Partial<Input>): string | null =>
      hostRunningLine(stateOf(overrides));
    expect(line({})).toBe("Nothing right now");
    expect(line({ usable: false })).toBe("Not known while offline");
    expect(line({ statusFailed: true })).toBe("Couldn't be read");
    expect(line({ statusLive: false })).toBe("Couldn't be read");
    expect(line({ status: undefined, statusLive: false })).toBeNull();
    expect(line({ status: { sessions: null } })).toBe("Not reported");
    expect(line({ usable: false, connecting: true })).toBeNull();
    expect(line({ status: undefined })).toBeNull();
  });

  it.each([
    [
      "stopped",
      "Disk kept, processes ended. Start boots it again; shells marked relaunch-on-restart come back.",
    ],
    ["suspended", "Resumes on your next action."],
    ["released", "Files kept. The next shell starts it."],
    ["destroyed", "Its disk is gone."],
  ] as const)(
    "says None of a %s sandbox, and how it comes back",
    (state, line) => {
      const running = stateOf({
        usable: false,
        sandbox: sandbox(state, false),
      });
      expect(running).toMatchObject({ kind: "resting", line });
      expect(hostRunningLine(running)).toBe("None");
    },
  );

  it.each(["macos", "linux", "windows"] as const)(
    "only promises a generic restart on hourly hosts (%s)",
    (os) => {
      const summary = sandboxSummaryFixture({
        os,
        state: "stopped",
        ...(os === "macos"
          ? {
              macCost: {
                state: "kept" as const,
                diskHourlyMc: 16,
                keptUntilMs: Date.UTC(2099, 0, 10),
              },
            }
          : {}),
      });
      const result = stateOf({
        usable: false,
        sandbox: { ...sandbox("stopped", false), summary },
      });
      expect(result).toMatchObject({ kind: "resting" });
      if (result.kind !== "resting") throw new Error("Expected a resting host");
      if (os === "macos") expect(result.line).toBeNull();
      else expect(result.line).toContain("Start boots it again");
    },
  );

  it("does not call a sandbox at rest from a cached list alone", () => {
    expect(
      stateOf({
        usable: false,
        sandbox: { ...sandbox("suspended", false), cachedListOnly: true },
      }).kind,
    ).toBe("offline");
  });

  it("promises no wake to a sandbox out of credits", () => {
    expect(
      stateOf({ usable: false, sandbox: sandbox("suspended", true) }),
    ).toMatchObject({ kind: "resting", line: null });
  });

  it("does not know what an awake sandbox it can't reach has open", () => {
    expect(
      stateOf({ usable: false, sandbox: sandbox("awake", false) }).kind,
    ).toBe("offline");
  });
});
