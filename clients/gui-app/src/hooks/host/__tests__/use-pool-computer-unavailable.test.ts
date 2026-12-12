import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { renderHook } from "@testing-library/react";
import { useHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
import {
  poolComputerUnavailable,
  readPoolComputerUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const local = vi.hoisted(() => ({ hostId: null as string | null }));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => local.hostId,
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => local.hostId,
}));

beforeEach(() => {
  local.hostId = null;
});

function mountCloud(): void {
  mountWriteGateFleet({
    servedBy: "cloud",
    computers: { personalOff: "offline", personalDown: "connecting" },
    teamComputers: { teamUp: "connecting", teamDead: "offline" },
    sandboxes: { sandboxUp: "connecting", sandboxDead: "offline" },
  });
}

function mountComputer(): void {
  mountWriteGateFleet({
    servedBy: { computer: "serving" },
    computers: { serving: "ready", personalOff: "offline" },
    teamComputers: { teamUp: "connecting", teamDead: "offline" },
    sandboxes: { sandboxUp: "connecting" },
  });
}

describe("poolComputerUnavailable through the real authority", () => {
  it("publishes only the computers the engine watches", () => {
    mountCloud();
    const watched = useSelectionAuthorityStore.getState().returnWatchHostIds;
    expect(watched).toContain("personalOff");
    expect(watched).not.toContain("teamUp");
    expect(watched).not.toContain("sandboxUp");
  });

  it.each([
    ["the pool", POOL_HOST_ID, true],
    ["no host", null, true],
    ["a host with no lease", "stranger", true],
    ["a watched personal computer that is off", "personalOff", true],
    ["a team computer that is up but not dialed", "teamUp", false],
    ["a sandbox that is up but not dialed", "sandboxUp", false],
    ["a team computer whose lease is dead", "teamDead", true],
    ["a sandbox whose lease is dead", "sandboxDead", true],
  ] as const)("while the cloud serves, %s", (_name, hostId, expected) => {
    mountCloud();
    expect(readPoolComputerUnavailable(hostId)).toBe(expected);
    expect(
      renderHook(() => usePoolComputerUnavailable(hostId)).result.current,
    ).toBe(expected);
    expect(
      renderHook(() => useHostCannotTakeWrite(hostId)).result.current,
    ).toBe(expected);
  });

  it("while the cloud serves, a ready computer is available", () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { returned: "ready" },
    });
    expect(readPoolComputerUnavailable("returned")).toBe(false);
    expect(
      renderHook(() => useHostCannotTakeWrite("returned")).result.current,
    ).toBe(false);
  });

  it.each([
    ["the pool", POOL_HOST_ID],
    ["no host", null],
    ["a host with no lease", "stranger"],
    ["a computer that is off", "personalOff"],
    ["a team computer that is up", "teamUp"],
    ["a sandbox that is up", "sandboxUp"],
  ] as const)(
    "served by a computer, %s is not unavailable",
    (_name, hostId) => {
      mountComputer();
      expect(readPoolComputerUnavailable(hostId)).toBe(false);
    },
  );

  it.each([
    ["a computer that is off", "personalOff", true],
    ["a team computer whose lease is dead", "teamDead", true],
    ["a team computer that is up", "teamUp", false],
    ["a sandbox that is up", "sandboxUp", false],
    ["the pool", POOL_HOST_ID, false],
    ["no host", null, false],
    ["a host with no lease", "stranger", false],
  ] as const)(
    "served by a computer, a write to %s is refused only when its lease is dead",
    (_name, hostId, expected) => {
      mountComputer();
      expect(
        renderHook(() => useHostCannotTakeWrite(hostId)).result.current,
      ).toBe(expected);
    },
  );

  it.each([
    ["a team computer", { teamOwned: true, kind: "remote" }],
    ["a sandbox", { teamOwned: false, kind: "sandbox" }],
  ] as const)(
    "while the cloud serves, %s whose restart is expected is available",
    (_name, shape) => {
      const authority = mountTestSelectionAuthority({
        hosts: [{ hostId: "restarting", route: "relay", ...shape }],
      });
      authority.expectRestart("restarting");

      expect(
        useSelectionAuthorityStore
          .getState()
          .leases.find((lease) => lease.hostId === "restarting")?.status,
      ).toBe("restarting-expected");
      expect(readPoolComputerUnavailable("restarting")).toBe(false);
    },
  );

  describe("this machine's own host while the cloud serves", () => {
    function mountLocal(): SelectionAuthorityFixture {
      local.hostId = "this-machine";
      return mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "this-machine",
            kind: "local",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        localHostId: "this-machine",
      });
    }

    function readAll(): boolean[] {
      return [
        readPoolComputerUnavailable("this-machine"),
        renderHook(() => usePoolComputerUnavailable("this-machine")).result
          .current,
        renderHook(() => useHostCannotTakeWrite("this-machine")).result.current,
      ];
    }

    it("is refused while its lease is short of ready", () => {
      mountLocal();
      const lease = useSelectionAuthorityStore
        .getState()
        .leases.find((candidate) => candidate.hostId === "this-machine");
      expect(lease?.status).not.toBe("ready");
      expect(lease?.status).not.toBe("dead");
      expect(readAll()).toEqual([true, true, true]);
    });

    it("is allowed once its lease is ready", () => {
      const authority = mountLocal();
      authority.connectComputer("this-machine");
      expect(
        useSelectionAuthorityStore
          .getState()
          .leases.find((candidate) => candidate.hostId === "this-machine")
          ?.status,
      ).toBe("ready");
      expect(readAll()).toEqual([false, false, false]);
    });
  });

  // The engine has no producer for `degraded` yet, so the rule is read on a
  // state naming that lease directly.
  it("while the cloud serves, an unwatched host whose lease is degraded is available", () => {
    mountCloud();
    const state = useSelectionAuthorityStore.getState();
    const degraded = {
      ...state,
      leases: state.leases.map((lease): HostLeaseSnapshot =>
        lease.hostId === "teamUp"
          ? { hostId: lease.hostId, status: "degraded", dead: null }
          : lease,
      ),
    };

    expect(
      degraded.leases.find((lease) => lease.hostId === "teamUp")?.status,
    ).toBe("degraded");
    expect(poolComputerUnavailable(degraded, "teamUp", () => null)).toBe(false);
  });
});
