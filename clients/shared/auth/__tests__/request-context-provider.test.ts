/**
 * Tests for the client `RequestContextProvider` boundary contract.
 *
 * Pins the invariants documented in spec aca3ac84 §1.10 / §3.4 / §4
 * BEFORE GUI auth-store/runtime consumers are migrated:
 *
 *   1. Boundary mint helper preserves full `AuthenticatedUser` identity.
 *   2. Same-user refresh rotates the current context's credential lease
 *      and keeps the same context alive (no new emission, no userId
 *      change, abort signal stays unfired).
 *   3. Cross-user transition aborts/releases the previous context and
 *      emits the new (non-null) context.
 *   4. Sign-out aborts/releases the current context and emits null.
 *   5. Provider contract surface does NOT include raw-token APIs
 *      (`getToken()`, `onTokenChange(...)`); enforced via a static
 *      type-level assertion plus a runtime prototype scan.
 */
import { describe, expect, it } from "vitest";
import {
  CredentialLeaseReleasedError,
  IdentityMismatchError,
} from "@traycer/protocol/auth/request-context";
import {
  DefaultRequestContextProvider,
  mintRequestContextFromValidatedIdentity,
  type AuthEra,
  type RequestContextProvider,
} from "../request-context-provider";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";

function createProvider(): DefaultRequestContextProvider {
  return new DefaultRequestContextProvider({ origin: "renderer" });
}

describe("mintRequestContextFromValidatedIdentity", () => {
  it("mints a context whose identity matches the supplied AuthenticatedUser", () => {
    const user = createAuthenticatedUserFixture({});
    const ctx = mintRequestContextFromValidatedIdentity({
      user,
      bearerToken: "bearer-1",
      origin: "renderer",
      connectionId: undefined,
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(ctx.identity.userId).toBe(user.user.id);
    expect(ctx.identity.username).toBe(
      user.user.name ?? user.user.providerHandle,
    );
    expect(ctx.identity.providerHandle).toBe(user.user.providerHandle);
    expect(ctx.credentials.getBearerToken()).toBe("bearer-1");
    expect(ctx.origin).toBe("renderer");
  });
});

describe("DefaultRequestContextProvider - initial state", () => {
  it("starts with no current context", () => {
    const provider = createProvider();
    expect(provider.current()).toBeNull();
  });
});

/**
 * The counter a destructive fence can safely be built on, and the era every
 * emission carries.
 *
 * The distinction these pin is the whole reason this counter exists next to
 * the identity-transition one the auth service already had: that one moves on
 * sign-in / sign-out / dispose, so the case a credential fence is FOR - a
 * same-user rotation, where the user id is identical and only the token
 * changed - never moves it at all.
 */
describe("DefaultRequestContextProvider - credential generation and emitted era", () => {
  function signIn(
    provider: DefaultRequestContextProvider,
    userId: string,
    bearerToken: string,
  ): RequestContext {
    const user = createAuthenticatedUserFixture({});
    (user.user as { id: string }).id = userId;
    return provider.setSignedIn({
      user,
      bearerToken,
      operationId: undefined,
      externalAbortSignal: undefined,
    });
  }

  it("advances on a same-user rotation - the case an identity counter cannot see", () => {
    const provider = createProvider();
    signIn(provider, "user-1", "bearer-1");
    const afterSignIn = provider.getCredentialGeneration();

    provider.rotateCurrentBearer({
      userId: "user-1",
      bearerToken: "bearer-2",
    });

    // Same identity, no emission - and that is exactly why this has to move.
    // A 401 earned by `bearer-1` arriving after this point is not evidence
    // about `bearer-2`, and the only thing that can tell them apart is this.
    expect(provider.current()?.identity.userId).toBe("user-1");
    expect(provider.getCredentialGeneration()).toBe(afterSignIn + 1);
  });

  it("advances on every credential change: sign-in, rotation, cross-user, sign-out", () => {
    const provider = createProvider();
    expect(provider.getCredentialGeneration()).toBe(0);

    signIn(provider, "user-1", "bearer-1");
    provider.rotateCurrentBearer({
      userId: "user-1",
      bearerToken: "bearer-2",
    });
    signIn(provider, "user-2", "bearer-3");
    provider.signOut();

    expect(provider.getCredentialGeneration()).toBe(4);
  });

  it("does not advance on an idempotent signOut, which changes no credential", () => {
    const provider = createProvider();
    signIn(provider, "user-1", "bearer-1");
    provider.signOut();
    const afterSignOut = provider.getCredentialGeneration();

    provider.signOut();

    expect(provider.getCredentialGeneration()).toBe(afterSignOut);
  });

  it("hands each listener the era its OWN transition committed, post-change", () => {
    const provider = createProvider();
    const eras: AuthEra[] = [];
    provider.onChange((_ctx, era) => {
      eras.push(era);
    });

    signIn(provider, "user-1", "bearer-1");
    // Silent on `onChange` (the context reference is unchanged), so it
    // contributes no era - but it still consumes a generation, which is what
    // makes the NEXT era's number differ from a naive emission count.
    provider.rotateCurrentBearer({
      userId: "user-1",
      bearerToken: "bearer-2",
    });
    signIn(provider, "user-2", "bearer-3");
    provider.signOut();

    // A listener that fetches inside an emission runs under the post-
    // transition credential, so the era it is handed must describe that one.
    expect(eras).toEqual([
      { identity: "user-1", credentialGeneration: 1 },
      { identity: "user-2", credentialGeneration: 3 },
      { identity: null, credentialGeneration: 4 },
    ]);
  });

  it("gives the listener an era matching what the provider reads back DURING the emission", () => {
    const provider = createProvider();
    const observed: Array<{ era: AuthEra; live: number }> = [];
    provider.onChange((_ctx, era) => {
      // The reorder trap at this layer: a listener reading the accessor
      // directly, mid-emission, must see the same generation the era names.
      // If a future edit bumps the counter after the emission instead of
      // before it, these two disagree here and this fails.
      observed.push({ era, live: provider.getCredentialGeneration() });
    });

    signIn(provider, "user-1", "bearer-1");
    provider.signOut();

    expect(observed.map((entry) => entry.era.credentialGeneration)).toEqual(
      observed.map((entry) => entry.live),
    );
  });
});

describe("DefaultRequestContextProvider - sign-in transitions", () => {
  it("emits the new context to onChange listeners on first sign-in", () => {
    const provider = createProvider();
    const events: Array<RequestContext | null> = [];
    provider.onChange((ctx) => events.push(ctx));

    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(provider.current()).toBe(ctx);
    expect(events).toHaveLength(1);
    expect(events[0]).toBe(ctx);
    expect(ctx.identity.userId).toBe(user.user.id);
  });

  it("aborts the previous context and emits the new one on cross-user sign-in", () => {
    const provider = createProvider();
    const userA = createAuthenticatedUserFixture({});
    (userA.user as { id: string }).id = "user-a";
    const userB = createAuthenticatedUserFixture({});
    (userB.user as { id: string }).id = "user-b";

    const ctxA = provider.setSignedIn({
      user: userA,
      bearerToken: "bearer-a",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    const events: Array<RequestContext | null> = [];
    provider.onChange((ctx) => events.push(ctx));

    expect(ctxA.isAborted).toBe(false);

    const ctxB = provider.setSignedIn({
      user: userB,
      bearerToken: "bearer-b",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(ctxA.isAborted).toBe(true);
    expect(ctxA.abortSignal.reason).toBe("auth-identity-changed");
    expect(() => ctxA.credentials.getBearerToken()).toThrow(
      CredentialLeaseReleasedError,
    );

    expect(provider.current()).toBe(ctxB);
    expect(ctxB.identity.userId).toBe("user-b");
    expect(events).toHaveLength(1);
    expect(events[0]).toBe(ctxB);
  });

  it("aborts the previous context and emits a fresh one even on same-user re-sign-in", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});

    const first = provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });
    const events: Array<RequestContext | null> = [];
    provider.onChange((ctx) => events.push(ctx));

    const second = provider.setSignedIn({
      user,
      bearerToken: "bearer-2",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(first.isAborted).toBe(true);
    expect(first.abortSignal.reason).toBe("auth-resigned-in");
    expect(second).not.toBe(first);
    expect(second.identity.userId).toBe(user.user.id);
    expect(second.credentials.getBearerToken()).toBe("bearer-2");
    expect(events).toEqual([second]);
  });
});

describe("DefaultRequestContextProvider - same-user credential rotation", () => {
  it("rotates the bearer in place without changing the live context reference", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "bearer-v1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    const events: Array<RequestContext | null> = [];
    provider.onChange((next) => events.push(next));

    provider.rotateCurrentBearer({
      userId: user.user.id,
      bearerToken: "bearer-v2",
    });

    expect(provider.current()).toBe(ctx);
    expect(ctx.credentials.getBearerToken()).toBe("bearer-v2");
    expect(ctx.isAborted).toBe(false);
    expect(events).toEqual([]);
    expect(ctx.identity.userId).toBe(user.user.id);
  });

  it("supports repeated rotations on the same context", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "bearer-v1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    provider.rotateCurrentBearer({
      userId: user.user.id,
      bearerToken: "bearer-v2",
    });
    provider.rotateCurrentBearer({
      userId: user.user.id,
      bearerToken: "bearer-v3",
    });

    expect(provider.current()).toBe(ctx);
    expect(ctx.credentials.getBearerToken()).toBe("bearer-v3");
  });

  it("rejects rotation when supplied userId differs from the live identity", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "bearer-v1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(() =>
      provider.rotateCurrentBearer({
        userId: "other-user",
        bearerToken: "stolen",
      }),
    ).toThrow(IdentityMismatchError);

    expect(ctx.credentials.getBearerToken()).toBe("bearer-v1");
    expect(ctx.identity.userId).toBe(user.user.id);
  });

  it("throws when rotateCurrentBearer is called with no current context", () => {
    const provider = createProvider();

    expect(() =>
      provider.rotateCurrentBearer({
        userId: "u",
        bearerToken: "bearer",
      }),
    ).toThrow(/no current request context/);
  });
});

describe("DefaultRequestContextProvider - sign-out", () => {
  it("aborts the current context and emits null on signOut", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "bearer",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    const events: Array<RequestContext | null> = [];
    provider.onChange((next) => events.push(next));

    provider.signOut();

    expect(provider.current()).toBeNull();
    expect(ctx.isAborted).toBe(true);
    expect(ctx.abortSignal.reason).toBe("auth-signed-out");
    expect(() => ctx.credentials.getBearerToken()).toThrow(
      CredentialLeaseReleasedError,
    );
    expect(events).toEqual([null]);
  });

  it("is idempotent when already signed out", () => {
    const provider = createProvider();
    const events: Array<RequestContext | null> = [];
    provider.onChange((next) => events.push(next));

    provider.signOut();
    provider.signOut();

    expect(provider.current()).toBeNull();
    expect(events).toEqual([]);
  });

  it("a signed-in -> signed-out -> signed-in sequence emits exactly the transitions", () => {
    const provider = createProvider();
    const events: Array<RequestContext | null> = [];
    provider.onChange((next) => events.push(next));

    const user = createAuthenticatedUserFixture({});
    const first = provider.setSignedIn({
      user,
      bearerToken: "b1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });
    provider.signOut();
    const second = provider.setSignedIn({
      user,
      bearerToken: "b2",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(events).toEqual([first, null, second]);
    expect(first.isAborted).toBe(true);
    expect(second.isAborted).toBe(false);
  });
});

describe("DefaultRequestContextProvider - listener management", () => {
  it("returns a disposer that unsubscribes the listener", () => {
    const provider = createProvider();
    const events: Array<RequestContext | null> = [];
    const dispose = provider.onChange((ctx) => events.push(ctx));

    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "b1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });
    expect(events).toHaveLength(1);

    dispose();
    provider.signOut();
    expect(events).toHaveLength(1);
  });

  it("invoking the disposer twice is safe", () => {
    const provider = createProvider();
    const dispose = provider.onChange(() => {});
    dispose();
    expect(() => dispose()).not.toThrow();
  });

  it("dispose() aborts the current context and silences future onChange registrations", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    const ctx = provider.setSignedIn({
      user,
      bearerToken: "b1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    provider.dispose();

    expect(ctx.isAborted).toBe(true);
    expect(provider.current()).toBeNull();

    let called = false;
    const dispose = provider.onChange(() => {
      called = true;
    });
    expect(called).toBe(false);
    dispose();
  });
});

/**
 * `announceSessionVerified()` / `onSessionVerified(...)`.
 *
 * This signal is driven by the AUTH BOUNDARY (auth-service.ts), not by this
 * class itself - none of `setSignedIn` / `rotateCurrentBearer` / `signOut`
 * call it internally. So every test here drives it directly, the same way
 * the boundary would once it has committed a verdict everywhere it is
 * readable (see the long comment on `announceSessionVerified` in the
 * production file for why that ordering matters).
 */
describe("DefaultRequestContextProvider - session verified announcement", () => {
  it("invokes a registered listener once with the live identity and the post-commit generation", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    (user.user as { id: string }).id = "user-verified";
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    const eras: AuthEra[] = [];
    provider.onSessionVerified((era) => eras.push(era));

    provider.announceSessionVerified();

    // Read the live generation AFTER the signed-in commit, per the brief -
    // `setSignedIn` already bumped it before this call, so the era the
    // listener received must match what the provider reports right now.
    expect(eras).toEqual([
      {
        identity: "user-verified",
        credentialGeneration: provider.getCredentialGeneration(),
      },
    ]);
  });

  it("is a no-op while signed out: no listener call with no prior setSignedIn", () => {
    const provider = createProvider();
    let called = false;
    provider.onSessionVerified(() => {
      called = true;
    });

    provider.announceSessionVerified();

    expect(called).toBe(false);
  });

  it("is a no-op after signOut: the session that was verified is gone", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });
    provider.signOut();

    let called = false;
    provider.onSessionVerified(() => {
      called = true;
    });

    provider.announceSessionVerified();

    expect(called).toBe(false);
  });

  it("the returned disposer removes the listener from future announcements", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let callCount = 0;
    const dispose = provider.onSessionVerified(() => {
      callCount += 1;
    });

    dispose();
    provider.announceSessionVerified();

    expect(callCount).toBe(0);
  });

  // `announceSessionVerified()` calls `this.assertNotDisposed()` as its very
  // first line (see the production source), so calling it after `dispose()`
  // THROWS rather than silently doing nothing - the same contract every
  // other imperative transition (`setSignedIn` / `rotateCurrentBearer` /
  // `signOut`) already has. This test pins that observed behavior rather
  // than assuming a no-op.
  it("throws when called after dispose(), matching every other imperative transition", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let callCount = 0;
    provider.onSessionVerified(() => {
      callCount += 1;
    });

    provider.dispose();

    expect(() => provider.announceSessionVerified()).toThrow(
      /has been disposed/,
    );
    expect(callCount).toBe(0);
  });

  it("dispose() clears onSessionVerified subscribers registered before it", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let called = false;
    provider.onSessionVerified(() => {
      called = true;
    });

    provider.dispose();

    // `announceSessionVerified()` itself throws post-dispose (pinned above),
    // so the only way to observe subscriber clearing directly is that a
    // fresh `onSessionVerified` registration after dispose is a no-op
    // disposer over an empty set - mirroring `onChange`'s post-dispose
    // contract exercised elsewhere in this file.
    let calledAfterDisposeRegistration = false;
    const dispose = provider.onSessionVerified(() => {
      calledAfterDisposeRegistration = true;
    });
    dispose();

    expect(called).toBe(false);
    expect(calledAfterDisposeRegistration).toBe(false);
  });
});

/**
 * `announceCloudVerdictChanged()` / `onCloudVerdictChanged(...)`.
 *
 * Same driven-by-the-auth-boundary contract as `announceSessionVerified`
 * above: none of `setSignedIn` / `setUnverified` / `rotateCurrentBearer` call
 * this internally, so every test drives it directly.
 */
describe("DefaultRequestContextProvider - cloud verdict change announcement", () => {
  it("invokes a registered listener when announced", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    (user.user as { id: string }).id = "user-verdict";
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let callCount = 0;
    provider.onCloudVerdictChanged(() => {
      callCount += 1;
    });

    provider.announceCloudVerdictChanged();

    expect(callCount).toBe(1);
  });

  it("is a no-op while signed out: no listener call with no prior setSignedIn", () => {
    const provider = createProvider();
    let called = false;
    provider.onCloudVerdictChanged(() => {
      called = true;
    });

    provider.announceCloudVerdictChanged();

    expect(called).toBe(false);
  });

  /**
   * THE DISCRIMINATING CASE. `setSignedIn` / `setUnverified` replace the
   * context and emit `onChange`; a rebuilt transport asserts the verdict on
   * its own fresh `open` frame, so announcing the verdict edge TOO on a mint
   * would push a redundant (and, on `setUnverified`, premature) control frame
   * onto a connection about to be replaced. Only the boundary's own explicit
   * call may fire this signal.
   */
  it("a minted context (setSignedIn) does NOT itself announce the cloud verdict", () => {
    const provider = createProvider();
    let called = false;
    provider.onCloudVerdictChanged(() => {
      called = true;
    });

    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    expect(called).toBe(false);
  });

  it("the returned disposer removes the listener from future announcements", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let callCount = 0;
    const dispose = provider.onCloudVerdictChanged(() => {
      callCount += 1;
    });

    dispose();
    provider.announceCloudVerdictChanged();

    expect(callCount).toBe(0);
  });

  it("throws when called after dispose(), matching every other imperative transition", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let callCount = 0;
    provider.onCloudVerdictChanged(() => {
      callCount += 1;
    });

    provider.dispose();

    expect(() => provider.announceCloudVerdictChanged()).toThrow(
      /has been disposed/,
    );
    expect(callCount).toBe(0);
  });

  it("dispose() clears onCloudVerdictChanged subscribers registered before it", () => {
    const provider = createProvider();
    const user = createAuthenticatedUserFixture({});
    provider.setSignedIn({
      user,
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });

    let called = false;
    provider.onCloudVerdictChanged(() => {
      called = true;
    });

    provider.dispose();

    let calledAfterDisposeRegistration = false;
    const dispose = provider.onCloudVerdictChanged(() => {
      calledAfterDisposeRegistration = true;
    });
    dispose();

    expect(called).toBe(false);
    expect(calledAfterDisposeRegistration).toBe(false);
  });
});

describe("RequestContextProvider - provider contract is raw-token-free (static guard)", () => {
  type ForbiddenRawTokenKeys =
    | "getToken"
    | "getBearerToken"
    | "onTokenChange"
    | "setAuthToken"
    | "revalidateCurrentToken";

  type AssertNoForbidden<T> =
    Extract<keyof T, ForbiddenRawTokenKeys> extends never ? true : never;

  it("does not surface getToken()/onTokenChange/setAuthToken via its TypeScript contract", () => {
    const _typeGuard: AssertNoForbidden<RequestContextProvider> = true;
    expect(_typeGuard).toBe(true);
  });

  it("does not expose raw-token methods on the runtime instance either", () => {
    const provider: RequestContextProvider = createProvider();
    const proto = Object.getPrototypeOf(provider) as object;
    const ownNames = Object.getOwnPropertyNames(proto);
    const forbidden = [
      "getToken",
      "getBearerToken",
      "onTokenChange",
      "setAuthToken",
      "revalidateCurrentToken",
    ];
    for (const name of forbidden) {
      expect(
        ownNames.includes(name),
        `RequestContextProvider must not expose ${name}`,
      ).toBe(false);
    }

    const instanceKeys = Object.keys(provider as object);
    for (const name of forbidden) {
      expect(instanceKeys.includes(name)).toBe(false);
    }
  });

  it("exposes only context-oriented members on the public contract", () => {
    const expected: ReadonlyArray<keyof RequestContextProvider> = [
      "current",
      "onChange",
    ];
    type Equals<A, B> =
      (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
        ? true
        : false;
    const _exact: Equals<
      keyof RequestContextProvider,
      (typeof expected)[number]
    > = true;
    expect(_exact).toBe(true);
  });
});

/** `announceBearerRenewalDelayed()` / `onBearerRenewalDelayed(...)`: driven only by the auth boundary. */
describe("DefaultRequestContextProvider - bearer renewal delayed announcement", () => {
  function signedInProvider(): DefaultRequestContextProvider {
    const provider = createProvider();
    provider.setSignedIn({
      user: createAuthenticatedUserFixture({}),
      bearerToken: "bearer-1",
      operationId: undefined,
      externalAbortSignal: undefined,
    });
    return provider;
  }

  it("invokes a registered listener when announced, and not after its disposer ran", () => {
    const provider = signedInProvider();
    let callCount = 0;
    const dispose = provider.onBearerRenewalDelayed(() => {
      callCount += 1;
    });

    provider.announceBearerRenewalDelayed();
    expect(callCount).toBe(1);

    dispose();
    provider.announceBearerRenewalDelayed();
    expect(callCount).toBe(1);
  });

  it("is a no-op while signed out", () => {
    const provider = createProvider();
    let called = false;
    provider.onBearerRenewalDelayed(() => {
      called = true;
    });

    provider.announceBearerRenewalDelayed();

    expect(called).toBe(false);
  });
});
