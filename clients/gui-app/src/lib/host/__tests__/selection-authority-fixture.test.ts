import { expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

it("returns a departed computer", () => {
  const hostId = "computer-a";
  const authority = mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
    readyComputers: [hostId],
  });
  expect(authority.snapshot().servingPeer).toEqual({
    kind: "computer",
    hostId,
  });
  authority.goCold(hostId);
  expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
  authority.connectComputer(hostId);
  authority.advance(5_000);
  expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
  authority.advance(15_000);
  expect(authority.snapshot().servingPeer).toEqual({
    kind: "computer",
    hostId,
  });
});

it.each(["local", "remote"] as const)(
  "ends a %s computer at once when it stops",
  (kind) => {
    const hostId = "computer-a";
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId,
          kind,
          teamOwned: false,
          route: kind === "local" ? "direct" : "relay",
        },
      ],
      localHostId: kind === "local" ? hostId : null,
      readyComputers: [hostId],
    });

    const { leases } = authority.stopComputer(hostId, "snapshot");

    expect(leases.find((lease) => lease.hostId === hostId)?.status).toBe(
      "dead",
    );
  },
);

it("waits for an explicit discovery answer before serving an empty fleet from the pool", () => {
  const authority = mountTestSelectionAuthority({
    hosts: [],
    discovery: "pending",
  });
  expect(useSelectionAuthorityStore.getState().servingPeer).toBeNull();
  authority.publishFleet([], null);
  expect(useSelectionAuthorityStore.getState()).toMatchObject({
    targetHostId: null,
    effectiveHostId: null,
    servingPeer: { kind: "pool" },
    leases: [],
  });
});

it("rejects a seed fleet before discovery has answered", () => {
  expect(() =>
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "computer-a",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      discovery: "pending",
    }),
  ).toThrow("Pending discovery requires an empty fleet and no local host");
});

it("keeps the reserved pool outside computer inputs and requires a pool address", () => {
  const reservedRow = {
    hostId: POOL_HOST_ID,
    kind: "remote",
    teamOwned: false,
    route: "relay" as const,
  } as const;
  const reservedIdMessage =
    "The reserved pool id is a serving peer, never a computer";
  expect(() => mountTestSelectionAuthority({ hosts: [reservedRow] })).toThrow(
    reservedIdMessage,
  );
  expect(() =>
    mountTestSelectionAuthority({ hosts: [], localHostId: POOL_HOST_ID }),
  ).toThrow(reservedIdMessage);
  const authority = mountTestSelectionAuthority({
    hosts: [],
    pool: "disabled",
  });
  expect(() => authority.publishFleet([reservedRow], null)).toThrow(
    reservedIdMessage,
  );
  expect(() => authority.connectComputer(POOL_HOST_ID)).toThrow(
    reservedIdMessage,
  );
  expect(() => authority.openPool()).toThrow("The pool is not configured");
  expect(useSelectionAuthorityStore.getState().servingPeer).toBeNull();
});
