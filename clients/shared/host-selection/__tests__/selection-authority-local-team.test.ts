import { describe, expect, it } from "vitest";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostFleetEntry,
} from "../selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
} from "./selection-authority-harness";

const REPORTER_ID = "local-team-selection-window";
const LOCAL_HOST_ID = "physical-local-team-host";
const SANDBOX_HOST_ID = "team-sandbox-host";

function attachTeamHost(host: HostFleetEntry, localHostId: string | null) {
  const authority = createTestAuthority({
    initialFleet: { identityGeneration: 0, localHostId, hosts: [host] },
    initialIdentityKey: "local-team-selection-user",
    clock: createFakeAuthorityClock(0),
    poolConfigured: true,
  });
  const { engine } = authority;
  const result = engine.attach(REPORTER_ID, {
    attachSeq: engine.allocateAttachSeq(REPORTER_ID),
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [
      {
        hostId: host.hostId,
        sessionId: "team-session",
        transportKind: host.kind === "local" ? "local-ws" : "remote-relay",
      },
    ],
  });
  if (!result.ok) throw new Error("expected selection reporter to attach");
  expect(result.snapshot.leases).toMatchObject([
    { hostId: host.hostId, status: "ready" },
  ]);
  return authority;
}

describe("SelectionAuthorityEngine local team host selection", () => {
  it("keeps serving from the physical local team host across a fleet refresh", () => {
    const local = { ...fleetHost(LOCAL_HOST_ID, "local"), teamOwned: true };
    const authority = attachTeamHost(local, LOCAL_HOST_ID);
    expect(authority.engine.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: LOCAL_HOST_ID,
    });

    authority.fleet.publish(0, LOCAL_HOST_ID, [
      fleetHost("personal", "remote"),
      local,
    ]);

    expect(authority.engine.snapshot()).toMatchObject({
      targetHostId: LOCAL_HOST_ID,
      effectiveHostId: LOCAL_HOST_ID,
      servingPeer: { kind: "computer", hostId: LOCAL_HOST_ID },
    });
    authority.dispose();
  });

  it("excludes a ready remote team host from app-wide selection", () => {
    const authority = attachTeamHost(
      { ...fleetHost("remote-team-host", "remote"), teamOwned: true },
      null,
    );
    expect(authority.engine.snapshot()).toMatchObject({
      targetHostId: null,
      effectiveHostId: null,
      servingPeer: null,
    });
    authority.dispose();
  });

  it("does not extend the local-host exception to a ready team sandbox", () => {
    const authority = attachTeamHost(
      {
        hostId: SANDBOX_HOST_ID,
        kind: "sandbox",
        teamOwned: true,
        route: "relay",
      },
      SANDBOX_HOST_ID,
    );
    expect(authority.engine.snapshot()).toMatchObject({
      effectiveHostId: null,
      servingPeer: null,
    });
    authority.dispose();
  });
});
