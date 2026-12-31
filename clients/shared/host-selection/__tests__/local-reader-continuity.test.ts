import { it, expect } from "vitest";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "../selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  findLease,
} from "./selection-authority-harness";
it("a live sign-in dispute vetoes continuity even with a ready sibling", () => {
  const clock = createFakeAuthorityClock(0);
  const hosts = [fleetHost("local", "local")];
  const authority = createTestAuthority({
    initialFleet: { identityGeneration: 0, localHostId: "local", hosts },
    clock,
    initialIdentityKey: "account",
  });
  const { engine, fleet } = authority;
  try {
    fleet.publishRegistry(0, "local", hosts, null);
    const attach = (id: string, signedIn: boolean) => {
      const result = engine.attach(id, {
        attachSeq: engine.allocateAttachSeq(id),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          {
            hostId: "local",
            sessionId: id,
            hostInstanceId: "run",
            transportKind: "local-ws",
            hostSignIn: { userId: "account", signedIn },
          },
        ],
      });
      if (!result.ok) throw new Error("Window refused");
      return result.incarnationId;
    };
    attach("first", true);
    expect(
      engine.snapshot().fleetMembership?.localContinuityBlocked,
    ).toBeUndefined();
    const incarnation = attach("second", false);
    expect(findLease(engine.snapshot().leases, "local")?.status).toBe("ready");
    expect(engine.snapshot().fleetMembership?.localContinuityBlocked).toBe(
      true,
    );
    engine.ingestEvidence("second", incarnation, {
      kind: "host-sign-in",
      hostId: "local",
      sessionId: "second",
      hostSignIn: { userId: "account", signedIn: true },
      at: clock.now(),
    });
    expect(
      engine.snapshot().fleetMembership?.localContinuityBlocked,
    ).toBeUndefined();
  } finally {
    authority.dispose();
  }
});
