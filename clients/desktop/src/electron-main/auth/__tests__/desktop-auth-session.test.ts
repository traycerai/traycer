import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DesktopAuthSession,
  normalizeDesktopAuthSession,
} from "../desktop-auth-session";
import { parseDesktopAuthSession } from "../../ipc/ipc-parsers";
import { registerAuthSessionIpc } from "../../ipc/auth-session-ipc";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "./jws-fixture";

/**
 * A bearer-SHAPED token: three base64url segments with a numeric `exp`. Not
 * signed - nothing here verifies - but a revocation is retained for the
 * bearer's lifetime, and a string that does not decode as a bearer is not
 * retained at all, so the fixtures have to look like the real thing.
 */
function bearer(name: string, expiresAtMs: number): string {
  const segment = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${segment({ alg: "ML-DSA-65", kid: "k" })}.${segment({
    id: name,
    exp: Math.floor(expiresAtMs / 1_000),
  })}.sig`;
}

const ONE_HOUR_MS = 60 * 60_000;
const BEARER_1 = bearer("one", Date.now() + ONE_HOUR_MS);
const BEARER_2 = bearer("two", Date.now() + ONE_HOUR_MS);
const BEARER_3 = bearer("three", Date.now() + ONE_HOUR_MS);
const BEARER_4 = bearer("four", Date.now() + ONE_HOUR_MS);

const SIGNED_IN = {
  status: "signed-in" as const,
  token: BEARER_1,
  profile: { userId: "u1", userName: "Ada", email: "ada@example.com" },
  credentialVersion: 1,
};

describe("DesktopAuthSession.revokeVerification", () => {
  it("drops only the verification, keeps the session, and announces the change once", () => {
    const session = new DesktopAuthSession();
    session.setVerified(SIGNED_IN, session.beginSet());
    expect(session.get().verified).toBe(true);
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });

    session.revokeVerification(SIGNED_IN.token);

    // Same session, same status: nothing a renderer applies as a transition.
    expect(session.get()).toEqual({ ...SIGNED_IN, verified: false });
    expect(changes).toBe(1);
    // Idempotent: nothing left to withdraw, so nothing to announce.
    session.revokeVerification(SIGNED_IN.token);
    expect(changes).toBe(1);
  });

  it("drops a revoke naming a bearer the session no longer holds", () => {
    // Window A's terminal demotion of `bearer-1` reaches main AFTER window B
    // signed in and main verified `bearer-2`: IPC across renderers is
    // unordered. The stale revoke must not strip the new session.
    const session = new DesktopAuthSession();
    session.setVerified(SIGNED_IN, session.beginSet());
    session.setVerified({ ...SIGNED_IN, token: BEARER_2 }, session.beginSet());
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });

    session.revokeVerification(SIGNED_IN.token);

    expect(session.get()).toEqual({
      ...SIGNED_IN,
      token: BEARER_2,
      verified: true,
    });
    expect(changes).toBe(0);
  });

  it("retains a revoke for a bearer whose verification is still in flight, so its set lands unverified", () => {
    // `authSessionSet` awaits JWKS before storing. The renderer publishes
    // `bearer-2`, then receives the terminal verdict for it while main is
    // still verifying: the revoke arrives FIRST, naming a bearer main does not
    // hold yet. Dropping it as stale let the pending set complete as
    // `verified` and re-enable the jar plane on a rejected credential.
    const session = new DesktopAuthSession();
    session.setVerified(SIGNED_IN, session.beginSet());
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });

    session.revokeVerification(BEARER_2);
    // The held session is untouched by a revoke it does not name.
    expect(session.get()).toEqual({ ...SIGNED_IN, verified: true });
    expect(changes).toBe(0);

    session.setVerified({ ...SIGNED_IN, token: BEARER_2 }, session.beginSet());

    expect(session.get()).toEqual({
      ...SIGNED_IN,
      token: BEARER_2,
      verified: false,
    });
    expect(changes).toBe(1);
    // Non-vacuity: a bearer nobody revoked still verifies.
    session.setVerified({ ...SIGNED_IN, token: BEARER_3 }, session.beginSet());
    expect(session.get().verified).toBe(true);
  });

  it("keeps a revoked bearer unverified when a set for that same bearer lands afterwards", () => {
    // Main holds and has verified `bearer-1`; a second window's set for the
    // same bearer is still awaiting JWKS when the terminal verdict arrives.
    // The revoke strips the held verification - and must ALSO outlast the
    // pending set, or that set restores `verified: true`.
    const session = new DesktopAuthSession();
    session.setVerified(SIGNED_IN, session.beginSet());
    session.revokeVerification(SIGNED_IN.token);
    expect(session.get().verified).toBe(false);

    session.setVerified(SIGNED_IN, session.beginSet());

    expect(session.get()).toEqual({ ...SIGNED_IN, verified: false });
  });

  it("drops a verified set that a newer set overtook while it awaited JWKS, revoked or not", () => {
    // Window A's set for `bearer-1` is awaiting JWKS when window B signs in
    // and main verifies `bearer-2`. A's terminal revoke for `bearer-1` then
    // lands (retained; main does not hold it). When A's verification finally
    // completes, storing it - even unverified - would replace B's verified
    // session with A's stale snapshot, fan a sign-in for the wrong account
    // out to every window, and move the jar plane's principal off the
    // account the cloud still vouches for. The set is dropped whole.
    const session = new DesktopAuthSession();
    const generationA = session.beginSet();
    session.setVerified({ ...SIGNED_IN, token: BEARER_2 }, session.beginSet());
    session.revokeVerification(SIGNED_IN.token);
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });

    session.setVerified(SIGNED_IN, generationA);

    expect(session.get()).toEqual({
      ...SIGNED_IN,
      token: BEARER_2,
      verified: true,
    });
    expect(changes).toBe(0);

    // The same fence without any revoke: the ordering alone decides. A's
    // never-revoked bearer would otherwise have replaced B's session as
    // VERIFIED, which is the same wrong account with a better badge.
    const generationC = session.beginSet();
    session.setVerified({ ...SIGNED_IN, token: BEARER_4 }, session.beginSet());
    session.setVerified({ ...SIGNED_IN, token: BEARER_3 }, generationC);
    expect(session.get().token).toBe(BEARER_4);
  });

  it("drops a verified set that a retirement overtook while it awaited JWKS", () => {
    // A's first verified set is held at JWKS while main holds no account.
    // Retiring that pending credential must stop the set committing, and
    // must not do it by advancing the fence a pending B is waiting on.
    const session = new DesktopAuthSession();
    const generationA = session.beginCredentialSet(SIGNED_IN);
    const generationB = session.beginCredentialSet({
      ...SIGNED_IN,
      token: BEARER_2,
      profile: { userId: "u2", userName: "Bea", email: "bea@example.com" },
    });
    session.fenceRemovedToken(SIGNED_IN.token);

    expect(session.setVerified(SIGNED_IN, generationA)).toBe(false);
    expect(
      session.setVerified(
        {
          ...SIGNED_IN,
          token: BEARER_2,
          profile: { userId: "u2", userName: "Bea", email: "bea@example.com" },
        },
        generationB,
      ),
    ).toBe(true);
    expect(session.get().profile?.userId).toBe("u2");
  });

  it("lets an older valid set commit when the newer set never committed (refused, or still verifying)", () => {
    // Two windows publish at once. A's set begins, then B's begins and is
    // REFUSED by verification (or is simply still awaiting JWKS). Fencing on
    // "a newer set began" dropped A as stale while telling A's sender it was
    // accepted - main stayed on the previous or empty session and nobody
    // retried. Only a set that COMMITTED supersedes.
    const session = new DesktopAuthSession();
    const generationA = session.beginSet();
    session.beginSet(); // B: refused by authn, never reaches setVerified.

    expect(session.setVerified(SIGNED_IN, generationA)).toBe(true);
    expect(session.get()).toEqual({ ...SIGNED_IN, verified: true });

    // And the report is truthful in the other direction: a set a newer
    // COMMIT overtook says so, rather than "accepted".
    const generationC = session.beginSet();
    session.setVerified({ ...SIGNED_IN, token: BEARER_2 }, session.beginSet());
    expect(
      session.setVerified({ ...SIGNED_IN, token: BEARER_3 }, generationC),
    ).toBe(false);
    expect(session.get().token).toBe(BEARER_2);
  });

  it("keeps a revocation for the bearer's lifetime, however many other revocations arrive", () => {
    // The revoke IPC takes any string from any renderer. The eight-entry ring
    // this replaces evicted the oldest revocation on the ninth revoke, so a
    // compromised renderer could push a real bearer's revocation out and let
    // a pending set for that still-unexpired bearer verify clean again.
    const session = new DesktopAuthSession();
    session.revokeVerification(BEARER_2);
    for (let i = 0; i < 64; i += 1) {
      session.revokeVerification(
        bearer(`bogus-${i}`, Date.now() + ONE_HOUR_MS),
      );
    }

    session.setVerified({ ...SIGNED_IN, token: BEARER_2 }, session.beginSet());

    expect(session.get().verified).toBe(false);
  });

  it("forgets a revocation once its bearer has expired, and never retains one for a non-bearer", () => {
    // Past `exp` (plus the verifier's tolerance) no set for the bearer can
    // verify, so the memory protects nothing; and a string that is not a
    // bearer could never have verified, so it is not the growth a hostile
    // renderer gets to cause.
    const session = new DesktopAuthSession();
    const expired = bearer("expired", Date.now() - 10 * 60_000);
    session.revokeVerification(expired);
    session.revokeVerification("not-a-bearer");
    // Both would still be "revoked" under a plain string set; neither is
    // retained here, so the same tokens verify as any unrevoked one would.
    session.setVerified({ ...SIGNED_IN, token: expired }, session.beginSet());
    expect(session.get().verified).toBe(true);
    session.setVerified(
      { ...SIGNED_IN, token: "not-a-bearer" },
      session.beginSet(),
    );
    expect(session.get().verified).toBe(true);
  });

  it("is a no-op on a session main never verified", () => {
    const session = new DesktopAuthSession();
    session.set(SIGNED_IN);
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });

    session.revokeVerification(SIGNED_IN.token);

    expect(session.get().verified).toBe(false);
    expect(changes).toBe(0);
  });

  it("adopts a matching local session as unverified", () => {
    const session = new DesktopAuthSession();
    const localSnapshot = {
      status: "unverified" as const,
      token: BEARER_2,
      profile: SIGNED_IN.profile,
      credentialVersion: 1,
    };

    expect(session.setLocal(localSnapshot, session.beginSet())).toBe(true);
    expect(session.get()).toEqual({ ...localSnapshot, verified: false });
  });

  it("does not replace a same-user verified session with a local snapshot", () => {
    const session = new DesktopAuthSession();
    session.setVerified(SIGNED_IN, session.beginSet());
    const localSnapshot = {
      status: "unverified" as const,
      token: BEARER_2,
      profile: SIGNED_IN.profile,
      credentialVersion: 0,
    };

    expect(session.setLocal(localSnapshot, session.beginSet())).toBe(false);
    expect(session.get()).toEqual({ ...SIGNED_IN, verified: true });
  });

  it("drops a local restore overtaken by a retirement", () => {
    const session = new DesktopAuthSession();
    const restoreGeneration = session.beginSet();
    session.fenceRemovedToken(BEARER_2);

    expect(
      session.setLocal(
        {
          status: "unverified",
          token: BEARER_2,
          profile: SIGNED_IN.profile,
          credentialVersion: 1,
        },
        restoreGeneration,
      ),
    ).toBe(false);
    expect(session.get()).toEqual({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
      verified: false,
    });
  });

  it("allows an in-flight verification of the same pair to promote a local restore", () => {
    const session = new DesktopAuthSession();
    const verificationGeneration = session.beginSet();
    const localSnapshot = {
      status: "unverified" as const,
      token: BEARER_2,
      profile: SIGNED_IN.profile,
      credentialVersion: 1,
    };

    expect(session.setLocal(localSnapshot, session.beginSet())).toBe(true);
    expect(
      session.setVerified(
        { ...SIGNED_IN, token: BEARER_2 },
        verificationGeneration,
      ),
    ).toBe(true);
    expect(session.get()).toEqual({
      ...SIGNED_IN,
      token: BEARER_2,
      verified: true,
    });
  });

  it("does not promote verification for a different pair than the local restore", () => {
    const session = new DesktopAuthSession();
    const verificationGeneration = session.beginSet();
    const localSnapshot = {
      status: "unverified" as const,
      token: BEARER_2,
      profile: SIGNED_IN.profile,
      credentialVersion: 1,
    };
    expect(session.setLocal(localSnapshot, session.beginSet())).toBe(true);

    expect(session.setVerified(SIGNED_IN, verificationGeneration)).toBe(false);
    expect(session.get()).toEqual({ ...localSnapshot, verified: false });
  });
});

describe("DesktopAuthSession retirement", () => {
  it("drops a set of the removed bearer and keeps a pending other account", () => {
    const session = new DesktopAuthSession();
    session.set(SIGNED_IN);
    const generationA = session.beginCredentialSet(SIGNED_IN);
    const generationB = session.beginCredentialSet({
      ...SIGNED_IN,
      token: BEARER_3,
      profile: { userId: "u2", userName: "Bea", email: "bea@example.com" },
    });

    expect(
      session.endRemovedToken(SIGNED_IN.profile.userId, SIGNED_IN.token),
    ).toBe(true);
    expect(session.setVerified(SIGNED_IN, generationA)).toBe(false);
    expect(
      session.setVerified(
        {
          ...SIGNED_IN,
          token: BEARER_3,
          profile: { userId: "u2", userName: "Bea", email: "bea@example.com" },
        },
        generationB,
      ),
    ).toBe(true);
    expect(session.get().profile?.userId).toBe("u2");
  });

  it("ignores a tokenless set and ends only the removed bearer", () => {
    const session = new DesktopAuthSession();
    let changes = 0;
    session.on("change", () => {
      changes += 1;
    });
    session.set({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
    session.set({
      status: "signing-in",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
    expect(changes).toBe(0);
    expect(session.get().status).toBe("signed-out");

    session.set(SIGNED_IN);
    const firstVersion = session.get().credentialVersion;
    session.set({ ...SIGNED_IN, token: BEARER_2 });
    const freshVersion = session.get().credentialVersion;
    expect(freshVersion).toBeGreaterThan(firstVersion);

    expect(
      session.endRemovedToken(SIGNED_IN.profile.userId, SIGNED_IN.token),
    ).toBe(false);
    expect(session.get().token).toBe(BEARER_2);
    expect(session.endRemovedToken(SIGNED_IN.profile.userId, BEARER_2)).toBe(
      true,
    );
    expect(session.get()).toEqual({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
      verified: false,
    });

    expect(
      parseDesktopAuthSession({
        status: "signed-out",
        token: null,
        profile: null,
        signedOutCause: "retired",
      }),
    ).toEqual({
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
    expect(
      normalizeDesktopAuthSession({
        status: "signing-in",
        token: BEARER_1,
        profile: SIGNED_IN.profile,
        credentialVersion: 4,
      }),
    ).toEqual({
      status: "signing-in",
      token: null,
      profile: null,
      credentialVersion: 0,
    });
  });
});

/** How many removed bearers the session still keeps a guard for. */
function removedBearerCount(session: DesktopAuthSession): number {
  const removed: unknown = Reflect.get(session, "removedBearers");
  if (removed instanceof Map || removed instanceof Set) return removed.size;
  throw new Error("session keeps no removed bearers");
}

describe("DesktopAuthSession removed bearers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a bounded guard and no removed bearer across repeated sign-in and sign-out", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = new DesktopAuthSession();
    const removed: string[] = [];
    for (let cycle = 0; cycle < 12; cycle += 1) {
      const token = bearer(`cycle-${cycle}`, Date.now() + ONE_HOUR_MS);
      const signedIn = { ...SIGNED_IN, token };
      expect(
        session.setVerified(signedIn, session.beginCredentialSet(signedIn)),
      ).toBe(true);
      expect(
        session.recordCredentialEnd({
          accountId: SIGNED_IN.profile.userId,
          token,
          committedToken: token,
          retired: true,
        }),
      ).toBe(true);
      removed.push(token);
      // The bearer outlives its own expiry before the next sign-in.
      vi.setSystemTime(Date.now() + 2 * ONE_HOUR_MS);
    }
    const current = {
      ...SIGNED_IN,
      token: bearer("current", Date.now() + ONE_HOUR_MS),
    };
    expect(
      session.setVerified(current, session.beginCredentialSet(current)),
    ).toBe(true);

    expect(removedBearerCount(session)).toBe(0);
    const held = inspect(session, { depth: 10 });
    for (const token of removed) expect(held).not.toContain(token);
  });

  it("releases expired removals while a set carrying another bearer stays open", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = new DesktopAuthSession();
    // Another account's verification is held at JWKS throughout.
    const held = session.beginCredentialSet({ ...SIGNED_IN, token: BEARER_2 });
    for (let cycle = 0; cycle < 12; cycle += 1) {
      const token = bearer(`held-${cycle}`, Date.now() + ONE_HOUR_MS);
      const signedIn = { ...SIGNED_IN, token };
      expect(
        session.setVerified(signedIn, session.beginCredentialSet(signedIn)),
      ).toBe(true);
      expect(session.endRemovedToken(SIGNED_IN.profile.userId, token)).toBe(
        true,
      );
      vi.setSystemTime(Date.now() + 2 * ONE_HOUR_MS);
    }
    session.discardCredentialSet(
      session.beginCredentialSet({ ...SIGNED_IN, token: BEARER_3 }),
    );

    expect(removedBearerCount(session)).toBe(0);
    session.discardCredentialSet(held);
  });

  it("settles a verified set whose follow-up throws, so its removed bearer is released", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const key = createSigningKey("settle-on-throw", "bearer");
    const token = key.sign(userBearerClaims("u1", Date.now() + 60_000));
    vi.stubGlobal("fetch", () =>
      Promise.resolve(jwksResponse([key.publicJwk])),
    );
    const session = new DesktopAuthSession();
    const handlers = new Map<
      string,
      (event: unknown, ...args: unknown[]) => unknown
    >();
    registerAuthSessionIpc(
      {
        authTokenStore: {
          reconcileAccountRetirements: () =>
            Promise.reject(new Error("credentials WAL could not be read")),
        },
        options: { authnBaseUrl: "http://authn.settle.test" },
        authSession: session,
        disposeFns: [],
        handleInvoke: (channel, handler) => handlers.set(channel, handler),
        fanOut: () => undefined,
      },
      () => undefined,
    );
    const set = handlers.get(RunnerHostInvoke.authSessionSet);
    if (set === undefined) throw new Error("no auth session set handler");
    try {
      await expect(
        Promise.resolve(
          set(null, { ...SIGNED_IN, token, credentialVersion: 0 }),
        ),
      ).rejects.toThrow("credentials WAL could not be read");
      session.fenceRemovedToken(token);
      vi.setSystemTime(Date.now() + ONE_HOUR_MS);
      session.settleSet(session.beginLocalSet(BEARER_4));

      expect(removedBearerCount(session)).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses a removed bearer's set begun before its removal, after it, or before it expired", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = new DesktopAuthSession();
    const token = bearer("late", Date.now() + ONE_HOUR_MS);
    const late = { ...SIGNED_IN, token };
    const beganBefore = session.beginCredentialSet(late);
    session.fenceRemovedToken(token);
    const beganAfter = session.beginCredentialSet(late);
    expect(session.setVerified(late, beganAfter)).toBe(false);

    // Past the bearer's expiry, a set that began while it could still verify
    // is outstanding, so the guard stays.
    vi.setSystemTime(Date.now() + 2 * ONE_HOUR_MS);
    expect(session.setVerified(late, beganBefore)).toBe(false);
    expect(session.get().token).toBeNull();
    expect(removedBearerCount(session)).toBe(0);
  });
});
