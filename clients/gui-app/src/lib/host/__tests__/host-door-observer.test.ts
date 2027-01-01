import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  hostTokenSessionKey,
  type HostTokenChange,
} from "@traycer-clients/shared/auth/host-token-store";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import {
  localHostDoorObserver,
  appHostDoorObserver,
  appStreamDoorObserver,
  clearDoorStatesOnNewHostToken,
  noteHostTokenRefusal,
} from "@/lib/host/host-door-observer";
import {
  clearHostDoorState,
  hostDoorStateFor,
} from "@/stores/host/host-door-state-store";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";

const releasedRefusal: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "released-host-token-refusal",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const hostIds = new Set<string>();

function freshHost(name: string): string {
  const hostId = `door-observer-${name}`;
  hostIds.add(hostId);
  clearHostDoorState(hostId);
  return hostId;
}

afterEach(() => {
  for (const hostId of hostIds) clearHostDoorState(hostId);
  hostIds.clear();
});

describe("the app's door while the host has an admitted connection", () => {
  it("reserves the existing sign-in prompt for a local stop on the current process", () => {
    const hostId = freshHost("personal-stop");
    const stopped = () =>
      useHostCredentialStatusStore.getState().stopped ?? null;
    onTestFinished(() =>
      useHostCredentialStatusStore.setState({ stopped: null }),
    );
    const details: FatalErrorDetails = {
      ...releasedRefusal,
      doorReason: "not_admitted",
      recovery: { reason: "registration_superseded" },
    };
    processReleasedHosts.observeInstance(hostId, "first");
    const old = processReleasedHosts.currentInstance(hostId);
    processReleasedHosts.observeInstance(hostId, "second");
    appStreamDoorObserver.refused(details, old);
    appHostDoorObserver(hostId).refused(details);
    expect(stopped()).toBeNull();
    const local = localHostDoorObserver(hostId);
    const current = processReleasedHosts.currentInstance(hostId);
    local.refused(details);
    expect(stopped()).toBe(current);
    appStreamDoorObserver.refused(
      { ...details, recovery: { reason: "personal_recovery_live" } },
      current,
    );
    expect(stopped()).toBeNull();
    appStreamDoorObserver.refused(details, current);
    expect(stopped()).toBe(current);
    const release = local.admitted();
    expect(stopped()).toBeNull();
    release();
  });

  it("raises no mint state while a connection is admitted, and raises it once that connection is released", () => {
    const hostId = freshHost("mint");
    const release = appHostDoorObserver(hostId).admitted();

    noteHostTokenRefusal(hostId, "token-unavailable");
    expect(hostDoorStateFor(hostId)).toBeNull();

    release();
    noteHostTokenRefusal(hostId, "token-unavailable");
    expect(hostDoorStateFor(hostId)?.kind).toBe("token-unavailable");
  });

  it("raises no refusal state while a connection is admitted, and raises it once that connection is released", () => {
    const hostId = freshHost("refusal");
    const door = appHostDoorObserver(hostId);
    const release = door.admitted();

    door.refused(releasedRefusal);
    expect(hostDoorStateFor(hostId)).toBeNull();

    release();
    door.refused(releasedRefusal);
    expect(hostDoorStateFor(hostId)?.kind).toBe("older-host");
  });

  it("counts a stream's admission and a unary call's together, per host", () => {
    const hostId = freshHost("shared-count");
    const other = freshHost("other-host");
    const releaseStream = appStreamDoorObserver.admitted(
      processReleasedHosts.currentInstance(hostId),
    );
    const releaseCall = appHostDoorObserver(hostId).admitted();

    releaseStream();
    noteHostTokenRefusal(hostId, "token-unavailable");
    expect(hostDoorStateFor(hostId)).toBeNull();

    // Another host is not covered by this host's connections.
    noteHostTokenRefusal(other, "token-unavailable");
    expect(hostDoorStateFor(other)?.kind).toBe("token-unavailable");

    releaseCall();
    noteHostTokenRefusal(hostId, "token-unavailable");
    expect(hostDoorStateFor(hostId)?.kind).toBe("token-unavailable");
  });

  it("drops the refusal that ends one of two admitted connections while the other stays admitted, and raises a later one once the other is released", () => {
    const hostId = freshHost("two-connections");
    const door = appHostDoorObserver(hostId);
    const first = door.admitted();
    const second = door.admitted();

    // The ended connection is released before its own refusal is reported.
    second();
    door.refused(releasedRefusal);
    expect(hostDoorStateFor(hostId)).toBeNull();

    first();
    door.refused(releasedRefusal);
    expect(hostDoorStateFor(hostId)?.kind).toBe("older-host");
  });

  it("raises the refusal that ends the only admitted connection, once that connection is released", () => {
    const hostId = freshHost("only-connection");
    const door = appHostDoorObserver(hostId);
    const release = door.admitted();

    release();
    door.refused(releasedRefusal);
    expect(hostDoorStateFor(hostId)?.kind).toBe("older-host");
  });

  it("counts a release once, so a second call of it does not free another connection's admission", () => {
    const hostId = freshHost("release-once");
    const door = appHostDoorObserver(hostId);
    const first = door.admitted();
    door.admitted();

    first();
    first();
    noteHostTokenRefusal(hostId, "token-unavailable");
    expect(hostDoorStateFor(hostId)).toBeNull();
  });
});

describe("the app's door and the computer the app picks", () => {
  it("tells the selection only about a computer nobody is signed in on, and not while a connection to it is admitted", () => {
    const report = vi.spyOn(transportEvidenceRelay, "reportNobodySignedIn");
    onTestFinished(() => report.mockRestore());
    const nobody: FatalErrorDetails = {
      ...releasedRefusal,
      doorReason: "not_provisioned",
      retryable: true,
    };
    const hostId = freshHost("nobody-signed-in");
    const door = appHostDoorObserver(hostId);

    const release = door.admitted();
    door.refused(nobody);
    release();
    appHostDoorObserver(freshHost("older")).refused(releasedRefusal);
    expect(report).not.toHaveBeenCalled();

    door.refused(nobody);
    expect(report.mock.calls).toEqual([[hostId]]);
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
  });
});

describe("clearing the access warning when another process confirms access", () => {
  const userA = "user-a";
  const userB = "user-b";
  const ask = { signal: null, owner: null };
  const active = hostTokenSessionKey(userA, "session-a");

  async function watchAccess() {
    const disk = createMemoryHostTokenPersistence();
    const load = vi.fn(() => disk.load());
    const account = { current: userA };
    const tokens = createHostTokenSource({
      persistence: {
        load,
        update: (change) => disk.update(change),
        writeSession: async (_userId, _familyId, change) => ({
          table: await disk.update(change),
          current: true,
        }),
      },
      mint: () =>
        Promise.resolve({ kind: "unavailable", detail: "service offline" }),
      signIn: (id) =>
        id === account.current
          ? unsignedJwt({ familyId: id === userA ? "session-a" : "session-b" })
          : null,
      now: Date.now,
    });
    await tokens.whenLoaded();
    onTestFinished(clearDoorStatesOnNewHostToken(tokens));
    const announced: HostTokenChange[] = [];
    onTestFinished(
      tokens.subscribe((change) => {
        announced.push(change);
      }),
    );
    return { tokens, disk, load, account, announced };
  }

  it("clears the access warning once for the active session across concurrent reads", async () => {
    const hostId = freshHost("reloaded-usable");
    const other = freshHost("other-session");
    const { tokens, disk, announced } = await watchAccess();
    noteHostTokenRefusal(hostId, "token-unavailable");
    noteHostTokenRefusal(other, "token-unavailable");
    expect(hostDoorStateFor(hostId)?.kind).toBe("token-unavailable");
    const entry = { token: "new", expiresAtMs: Date.now() + 60_000 };
    await disk.update(
      () =>
        new Map([
          [active, new Map([[hostId, entry]])],
          [
            hostTokenSessionKey(userA, "session-other"),
            new Map([[other, entry]]),
          ],
        ]),
    );

    const outcomes = await Promise.all([
      tokens.obtain(userA, hostId, false, ask),
      tokens.obtain(userA, hostId, false, ask),
    ]);
    expect(outcomes.map((result) => result.kind)).toEqual(["ok", "ok"]);
    expect(hostDoorStateFor(hostId)).toBeNull();
    await tokens.obtain(userA, other, false, ask);
    expect(hostDoorStateFor(other)?.kind).toBe("token-unavailable");
    expect(announced).toEqual([{ userId: userA, hostId, replaced: null }]);
  });

  it("keeps the warning when the newly read confirmation has expired", async () => {
    const hostId = freshHost("reloaded-expired");
    const { tokens, disk, announced } = await watchAccess();
    noteHostTokenRefusal(hostId, "token-unavailable");
    const expired = { token: "old", expiresAtMs: Date.now() - 1_000 };
    await disk.update(() => new Map([[active, new Map([[hostId, expired]])]]));

    const result = await tokens.obtain(userA, hostId, false, ask);
    expect(result.kind).toBe("unavailable");
    expect(announced).toEqual([{ userId: userA, hostId, replaced: null }]);
    expect(hostDoorStateFor(hostId)?.kind).toBe("token-unavailable");
  });

  it("keeps the new account's warning when the previous account's read finishes", async () => {
    const hostId = freshHost("reloaded-account-change");
    const { tokens, disk, load, account, announced } = await watchAccess();
    const entry = { token: "first-user", expiresAtMs: Date.now() + 60_000 };
    await disk.update(() => new Map([[active, new Map([[hostId, entry]])]]));
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    load.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return disk.load();
    });
    const pending = tokens.obtain(userA, hostId, false, ask);
    await started.promise;
    account.current = userB;
    noteHostTokenRefusal(hostId, "token-unavailable");
    release.resolve();

    await expect(pending).resolves.toEqual({ kind: "superseded" });
    const result = await tokens.obtain(userB, hostId, false, ask);
    expect(result.kind).toBe("unavailable");
    expect(announced).toEqual([]);
    expect(hostDoorStateFor(hostId)?.kind).toBe("token-unavailable");
  });
});
