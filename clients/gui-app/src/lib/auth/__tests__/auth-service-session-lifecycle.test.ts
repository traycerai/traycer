import { appLogger } from "@/lib/logger";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";
import { putConfigurationMcpServer } from "@traycer-clients/shared/environment/configuration-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SignInSaveResult,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
} from "@traycer-clients/shared/platform/runner-host";
import type { EnvironmentConfigurationMcpServerPutRequestV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  DEFAULT_SKEW_ENTER_MS,
  DEFAULT_SKEW_EXIT_MS,
  ServerTimeOffsetTracker,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import { appServerClock } from "@/lib/clock/app-server-clock";
import {
  AuthService,
  type AuthSessionSnapshot,
  AUTH_ERROR_DEVICE_DENIED,
  AUTH_ERROR_DEVICE_EXPIRED,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
  AUTH_ERROR_SIGN_IN_FAILED,
  AUTH_ERROR_STORE_UNAVAILABLE,
} from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

import {
  NEGOTIATED_VALIDATION_URL,
  REFRESH_URL,
  MOCK_DEVICE_USER_CODE,
  makeService,
  installFetch,
  installCacheStorage,
  createDeferredResponse,
  okWithProfile,
  okWithProfileForUser,
  okWithRefreshToken,
  externalSessionForUser,
  status,
  deviceSignIn,
  base64url,
  jwtExpiringInMs,
  DEFAULT_IDENTITY,
  expectedStored,
  setupAuthServiceLifecycleFixture,
} from "./auth-service-lifecycle.fixture";

describe("AuthService", () => {
  const fixture = setupAuthServiceLifecycleFixture();

  describe("device flow (RFC 8628) is the primary interactive login", () => {
    it("signs in when the device poll resolves authorized (converges on the shared tail)", async () => {
      const { service, host } = makeService();
      await service.start();

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(host.deviceFlow.startCalls).toBe(1);
      expect(service.getDeviceProgress()?.userCode).toBe(MOCK_DEVICE_USER_CODE);

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "device-token",
        refreshToken: "device-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("device-token");
      expect(service.getDeviceProgress()).toBeNull();
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("device-token", "device-token-refresh"),
      );
    });

    it("completes sign-in from the poll alone when the browser-return signal never fires", async () => {
      const { service, host } = makeService();
      await service.start();

      // No `emitAuthCallback()` at all - login must still complete poll-only.
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "poll-only-token",
        refreshToken: "poll-only-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("poll-only-token");
    });

    it("the browser-return signal nudges the in-flight poll but never delivers a token", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();
      const session = host.deviceFlow.lastSession;
      expect(session?.pollNowCalls).toBe(0);

      // The shell delivers the payload-free return signal.
      host.emitAuthCallback();

      // It only nudged the poll; no token landed and we are still signing-in.
      expect(session?.pollNowCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // The poll still carries the token to completion.
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "nudged-token",
        refreshToken: "nudged-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("nudged-token");
    });

    it("is a no-op when the browser-return signal arrives with no active attempt", async () => {
      const { service, host } = makeService();
      await service.start();

      host.emitAuthCallback();

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });

    it("surfaces device-denied when the user denies the request", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({ kind: "denied" });

      await vi.waitFor(() => {
        expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);
      });
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getDeviceProgress()).toBeNull();
    });

    it("surfaces device-expired when the controller reports the code expired", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({ kind: "expired" });

      await vi.waitFor(() => {
        expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_EXPIRED);
      });
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("surfaces device-expired and cancels the poll when the attempt times out at the device_code TTL", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();
      await service.signIn();
      const session = host.deviceFlow.lastSession;

      // The mock authorization's `expiresInSeconds` is 600s; the epoch-scoped
      // backstop timer fires at the TTL even if the controller never reports it.
      await vi.advanceTimersByTimeAsync(600_000 + 1);

      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_EXPIRED);
      expect(session?.cancelled).toBe(true);
    });

    it("cancels the expiry backstop on a successful sign-in so no spurious expiry fires", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "good-token",
        refreshToken: "good-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });

      await vi.advanceTimersByTimeAsync(600_000 + 1);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("good-token");
      expect(service.getLastError()).toBeNull();
    });
  });

  describe("credentials file write before signed-in (owner gate)", () => {
    it("writes tokenStore.signIn BEFORE flipping to signed-in on the device happy path", async () => {
      // Device happy-path characterization:
      //   signIn → device poll authorized → applyTokenInternal →
      //   tokenStore.signIn (file write) → applySignedIn.
      // Pins that the credentials file is written while the store is still
      // "signing-in" (BEFORE the signed-in projection enables host RPCs).
      const { service, host } = makeService();
      const statusAtWrite: string[] = [];
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        statusAtWrite.push(useAuthStore.getState().status);
        return originalSignIn(tokens, identity);
      };

      await service.start();
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "happy-token",
        refreshToken: "happy-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("happy-token", "happy-token-refresh"),
      );
      expect(statusAtWrite).toEqual(["signing-in"]);
      expect(service.getCurrentSessionSnapshot().token).toBe("happy-token");
    });
  });

  describe("multi-window session projection on sign-in", () => {
    it("emits a complete signed-in snapshot (token + profile + contextMetadata) for sibling windows", async () => {
      const { service, host } = makeService();
      await service.start();

      const snapshots: AuthSessionSnapshot[] = [];
      service.onSessionSnapshotChange((snapshot) => {
        snapshots.push(snapshot);
      });

      await deviceSignIn(service, host, "win-token");

      const signedIn = snapshots.find((s) => s.status === "signed-in");
      expect(signedIn?.token).toBe("win-token");
      expect(signedIn?.profile?.userId).toBe("user-1");
      expect(signedIn?.contextMetadata?.userId).toBe("user-1");
    });

    it("resumes the same identity in a sibling window via ingestProjectedSessionSnapshot (no device re-run)", async () => {
      const { service: windowA, host: hostA } = makeService();
      await windowA.start();
      await deviceSignIn(windowA, hostA, "shared-token");
      const projected = windowA.getCurrentSessionSnapshot();

      const { service: windowB, host: hostB } = makeService();
      await windowB.ingestProjectedSessionSnapshot(projected);

      // Window B resumes the identity from the projected snapshot alone - it
      // never ran signIn() / beginAuthAttempt nor opened a browser.
      expect(windowB.getCurrentSessionSnapshot().token).toBe("shared-token");
      expect(
        windowB.getRequestContextProvider().current()?.identity.userId,
      ).toBe("user-1");
      expect(hostB.beginAuthAttemptCalls).toBe(0);
      expect(hostB.openedExternalLinks).toHaveLength(0);
      expect(hostB.deviceFlow.startCalls).toBe(0);
    });

    it("persists the rotated pair via tokenStore.rotate on a reactive refresh", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("old-token", "old-token-refresh"),
      );

      // A reactive revalidation 401s on the current bearer, refreshes once, and
      // rotates the live lease in place via the locked rotate op.
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          return okWithRefreshToken("rotated-token");
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer rotated-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();

      expect(outcome?.kind).toBe("valid");
      expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("rotated-token", "rotated-token-refresh"),
      );
    });

    it("persists the rotated pair via tokenStore.rotate on a proactive refresh", async () => {
      const { service, host } = makeService();
      // 5m of life left → inside the proactive lead window, so an OS resume
      // drives an immediate force-refresh against `/api/v3/auth/refresh`.
      const nearExpiry = jwtExpiringInMs(5 * 60_000, undefined);
      await host.tokenStore.signIn(
        { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      const rotated = jwtExpiringInMs(4 * 60 * 60_000, undefined);
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === REFRESH_URL) {
          return okWithRefreshToken(rotated);
        }
        return okWithProfile();
      });

      host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(rotated);
      });
      expect(await host.tokenStore.get()).toEqual(
        expectedStored(rotated, `${rotated}-refresh`),
      );
    });
  });

  describe("identity-transition generation fencing", () => {
    // The attempt epoch is consumed before the finalization's token-save and
    // provisioning awaits, so these races are exactly the window only the
    // identity generation can fence.

    function observeDeviceFinalization(service: AuthService): Promise<void> {
      const finished = Promise.withResolvers<void>();
      const finalize = service["finalizeDeviceResult"].bind(service);
      // The poll callback discards the finalizer's promise.
      service["finalizeDeviceResult"] = (result, epoch) => {
        const completion = finalize(result, epoch);
        finished.resolve(completion);
        return completion;
      };
      return finished.promise;
    }

    it("a sign-out during the token save wins over the in-flight finalization", async () => {
      const { service, host } = makeService();
      await service.start();
      await service.signIn();

      let releaseSave: () => void = () => undefined;
      const savePending = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let signalSaveStarted: () => void = () => undefined;
      const saveStarted = new Promise<void>((resolve) => {
        signalSaveStarted = resolve;
      });
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        signalSaveStarted();
        await savePending;
        return originalSignIn(tokens, identity);
      };

      const finalization = observeDeviceFinalization(service);
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "raced-token",
        refreshToken: "raced-token-refresh",
      });
      // The finalization validated the token and is now awaiting the save.
      await saveStarted;

      // Sign out while the save is in flight. Its generation bump lands
      // synchronously; the storage clear is SERIALIZED behind the hanging
      // save (last-dispatched op owns the final on-disk state), so the
      // sign-out settles only after the save is released.
      const signOutSettled = service.signOut();
      releaseSave();
      await signOutSettled;
      expect(useAuthStore.getState().status).toBe("signed-out");

      await finalization;

      // The stale finalization must not resurrect the signed-in projection.
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("a newer sign-in wins over a finalization awaiting the credentials signIn write", async () => {
      const { service, host } = makeService();
      await service.start();

      let releaseSave: () => void = () => undefined;
      const savePending = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let signalSaveStarted: () => void = () => undefined;
      const saveStarted = new Promise<void>((resolve) => {
        signalSaveStarted = resolve;
      });
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      let hangNext = true;
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        if (hangNext) {
          hangNext = false;
          signalSaveStarted();
          await savePending;
        }
        return originalSignIn(tokens, identity);
      };

      await service.signIn();
      const sessionA = host.deviceFlow.lastSession;
      const finalizationA = observeDeviceFinalization(service);
      sessionA?.emit({
        kind: "authorized",
        token: "token-a",
        refreshToken: "token-a-refresh",
      });
      // Attempt A validated and is now awaiting the credentials write.
      await saveStarted;

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      releaseSave();
      await finalizationA;

      // A's finalization must not project its identity over attempt B.
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // Attempt B still completes normally.
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "token-b",
        refreshToken: "token-b-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("token-b");
      });
      expect(useAuthStore.getState().status).toBe("signed-in");
    });

    it("an overlapping start() sharing the live generation cannot clobber an authorized sign-in", async () => {
      const { service, host } = makeService();
      // A stale, independently-valid stored session: if a straggling start()
      // rehydration is not stopped, it has a real (different) identity to
      // wrongly adopt.
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "stale-user", email: "stale@example.com", name: "Stale User" },
      );

      let releaseStaleValidate: () => void = () => undefined;
      const staleValidatePending = new Promise<void>((resolve) => {
        releaseStaleValidate = resolve;
      });
      let signalStaleValidateStarted: () => void = () => undefined;
      const staleValidateStarted = new Promise<void>((resolve) => {
        signalStaleValidateStarted = resolve;
      });
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(async (_input, init) => {
        if (init?.headers?.Authorization === "Bearer stale-token") {
          signalStaleValidateStarted();
          await staleValidatePending;
          return okWithProfileForUser("stale-user");
        }
        return okWithProfile();
      });

      await service.signIn();

      // start() invoked AFTER signIn() has already bumped identityGeneration,
      // with nothing bumping it again before the race below - it captures the
      // SAME generation the live attempt is using, so only
      // `authResolvedDuringStart` (not the generation fence) can stop it.
      const overlappingStart = service.start();
      await staleValidateStarted;

      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "fresh-token",
        refreshToken: "fresh-token-refresh",
      });
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
      });

      // Let the stale rehydration resolve now that the fresh identity is live.
      releaseStaleValidate();
      await overlappingStart;

      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
      expect(service.getCurrentSessionSnapshot().profile?.email).toBe(
        "test@example.com",
      );
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("fresh-token", "fresh-token-refresh"),
      );
    });

    it("treats a rejected token save as a product sign-in failure and stays retryable", async () => {
      const { service, host } = makeService();
      await service.start();

      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = (): Promise<SignInSaveResult> =>
        Promise.reject(new Error("disk full"));

      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "unsaved-token",
        refreshToken: "unsaved-token-refresh",
      });

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-out");
      });
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
      expect(service.getCurrentSessionSnapshot().token).toBeNull();

      // Terminal failure, not a wedge: a retry with a healthy store succeeds.
      host.tokenStore.signIn = originalSignIn;
      await deviceSignIn(service, host, "retry-after-save-failure");
      expect(useAuthStore.getState().status).toBe("signed-in");
    });

    it("a sign-out during a proactive token refresh is not resurrected by the refresh tail", async () => {
      const { service, host } = makeService();
      // 5m of life left → inside the proactive lead window, so an OS resume
      // drives an immediate force-refresh against `/api/v3/auth/refresh`.
      const nearExpiry = jwtExpiringInMs(5 * 60_000, "refresh-family");
      await host.tokenStore.signIn(
        { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      fixture.restoreFetch();
      const deferredRefresh = createDeferredResponse();
      let signalRefreshStarted: () => void = () => undefined;
      const refreshStarted = new Promise<void>((resolve) => {
        signalRefreshStarted = resolve;
      });
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === REFRESH_URL) {
          signalRefreshStarted();
          return deferredRefresh.promise;
        }
        return okWithProfile();
      });
      await service.start();
      expect(useAuthStore.getState().status).toBe("signed-in");

      // The wake-driven proactive refresh dispatches and hangs on /refresh
      // inside `tokenStore.rotate`. `delete` is serialized behind that rotate
      // (AuthTokenStore op chain), so signOut must be started while the rotate
      // is in flight and the hang must be released before signOut can finish.
      host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });
      await refreshStarted;

      const signOutPromise = service.signOut();

      const rotated = jwtExpiringInMs(4 * 60 * 60_000, "refresh-family");
      deferredRefresh.resolve(
        new Response(
          JSON.stringify({
            token: rotated,
            refreshToken: `${rotated}-refresh`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await signOutPromise;

      // Identity-generation fence: the rotate tail must not re-project signed-in
      // after an explicit sign-out won. The file is gone because delete ran after
      // the in-flight rotate finished (op-chain serialization).
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("start()'s rehydration defers to an interactive sign-in that began mid-validation", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "persisted-token", refreshToken: "persisted-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      fixture.restoreFetch();
      const deferredValidate = createDeferredResponse();
      const validationStarted = Promise.withResolvers<void>();
      fixture.restoreFetch = installFetch((input, init) => {
        if (
          input === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer persisted-token"
        ) {
          validationStarted.resolve();
          return deferredValidate.promise;
        }
        return status(500);
      });

      const startPromise = service.start();
      await validationStarted.promise;

      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      deferredValidate.resolve(await okWithProfile());
      await startPromise;

      // The stored-token rehydration must not project the old identity over
      // the interactive attempt the user just started.
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });
  });

  describe("credentials file authority (tech plan §5)", () => {
    it("device-flow sign-in writes the file BEFORE the signed-in projection", async () => {
      const { service, host } = makeService();
      await service.start();

      const statusAtWrite: string[] = [];
      const originalSignIn = host.tokenStore.signIn.bind(host.tokenStore);
      host.tokenStore.signIn = async (
        tokens: StoredAuthTokens,
        identity: StoredCredentialsIdentity,
      ): Promise<SignInSaveResult> => {
        statusAtWrite.push(useAuthStore.getState().status);
        return originalSignIn(tokens, identity);
      };

      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "gate-token",
        refreshToken: "gate-token-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(statusAtWrite).toEqual(["signing-in"]);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("gate-token", "gate-token-refresh"),
      );
    });

    it("explicit signOut deletes the credentials file", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");
      expect(await host.tokenStore.get()).not.toBeNull();

      const signOutCompleted = await service.signOut();

      expect(signOutCompleted).toBe(true);
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(await host.tokenStore.get()).toBeNull();
    });

    it("explicit signOut drops the cached chat parts", async () => {
      const { service, host } = makeService();
      const deleted = installCacheStorage();
      try {
        await service.start();
        await deviceSignIn(service, host, "live-token");
        // The injected observation point, checked BEFORE the act: nothing has
        // dropped a cache yet, so the assertion after cannot be satisfied by a
        // recorder that was already non-empty.
        expect(deleted.names).toEqual([]);

        await service.signOut();

        // Leaving the account means leaving the content. The part store is
        // shared across every viewer on the installation, which is sound while
        // they are signed in and is not sound as a residue.
        await vi.waitFor(() =>
          expect(deleted.names).toEqual(["traycer-chat-parts-v1"]),
        );
      } finally {
        deleted.restore();
      }
    });

    it("keeps the cached chat parts when signOut's delete fails", async () => {
      const { service, host } = makeService();
      const deleted = installCacheStorage();
      try {
        await service.start();
        await deviceSignIn(service, host, "sticky-token");
        vi.spyOn(host.tokenStore, "deleteIfAccount").mockRejectedValue(
          new Error("EACCES: credentials locked"),
        );

        await service.signOut();

        // Still signed in, so the content is still theirs. The clear rides the
        // path AFTER the delete lands, not the attempt - a failed sign-out that
        // wiped the cache would cost a cold read for a session that never ended.
        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(deleted.names).toEqual([]);
      } finally {
        deleted.restore();
      }
    });

    it("stays signed in when signOut's delete rejects", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "sticky-token");

      vi.spyOn(host.tokenStore, "deleteIfAccount").mockRejectedValue(
        new Error("EACCES: credentials locked"),
      );

      const signOutCompleted = await service.signOut();

      expect(signOutCompleted).toBe(false);
      // Failed sign-out must never claim signed-out without the delete landing.
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
      // The rejecting stub never removed the entry.
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("sticky-token", "sticky-token-refresh"),
      );
    });

    describe("the last call's outcome, under the real service's sign-in", () => {
      function anEndedCall(): void {
        useVoiceSessionStore.setState(
          useVoiceSessionStore.getInitialState(),
          true,
        );
        useVoiceSessionStore
          .getState()
          .sessionConnecting(
            { botId: "bot-1", hostId: "host-1", threadId: null },
            "Tracy",
          );
        useVoiceSessionStore.getState().sessionEnded("connection");
      }

      afterEach(() => {
        useVoiceSessionStore.setState(
          useVoiceSessionStore.getInitialState(),
          true,
        );
      });

      it("keeps the line when sign-out's delete rejects and the person stays signed in", async () => {
        const { service, host } = makeService();
        await service.start();
        await deviceSignIn(service, host, "sticky-token");
        anEndedCall();
        // Sign-out of a known account removes it with the account-scoped delete.
        host.tokenStore.deleteIfAccount = (): Promise<never> =>
          Promise.reject(new Error("EACCES: credentials locked"));

        await expect(service.signOut()).resolves.toBe(false);

        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(useVoiceSessionStore.getState().endReason).toBe("connection");
        expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
      });

      it("forgets the line when sign-out is confirmed", async () => {
        const { service, host } = makeService();
        await service.start();
        await deviceSignIn(service, host, "sticky-token");
        anEndedCall();

        await expect(service.signOut()).resolves.toBe(true);

        expect(useAuthStore.getState().status).toBe("signed-out");
        expect(useVoiceSessionStore.getState().endReason).toBeNull();
        // One listener moves the sign-in once, after the module resets above.
        expect(useVoiceSessionStore.getState().signIn).toBe(1);
      });

      it("keeps the line when the same account's session is replaced, and forgets it for another account's", async () => {
        const { service, host } = makeService();
        await service.start();
        await deviceSignIn(service, host, "sticky-token");
        anEndedCall();

        service.applyExternalSession(
          externalSessionForUser("user-1", "rotated-token"),
        );
        expect(useVoiceSessionStore.getState().endReason).toBe("connection");

        service.applyExternalSession(
          externalSessionForUser("user-2", "account-b-token"),
        );
        expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
        expect(useVoiceSessionStore.getState().endReason).toBeNull();
        expect(useVoiceSessionStore.getState().signIn).toBe(1);
      });
    });

    it("reactive 401 rotates the live session and updates the file", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer live-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer live-token"
        ) {
          return okWithRefreshToken("post-401-token");
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer post-401-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      expect(service.getCurrentSessionSnapshot().token).toBe("post-401-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("post-401-token", "post-401-token-refresh"),
      );
    });

    it("reactive refresh-rejected demotes to unverified (file kept, session-expired)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "dead-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        if (url === REFRESH_URL) {
          return status(401);
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      // Demoted rather than signed out - see the sibling test above.
      // The file was already kept before this change; what is new is that the
      // UI no longer throws the user out of local work while it happens.
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("dead-token", "dead-token-refresh"),
      );
    });

    it("reactive refresh-rejected says signed-out-everywhere, not expired, for the user's own epoch revoke", async () => {
      // The LIVE twin of the stored-session case: a signed-in user whose next
      // refresh lands on their own "sign out everywhere". Same hold as the
      // expiry case above (unverified, file kept); the copy is the difference,
      // and it travels on `rotated.rejection` - the outcome string alone
      // cannot tell the two apart, which is how the live arm used to say
      // "expired" for a revoke the stored arm already named.
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "dead-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) return status(401);
        if (url === REFRESH_URL) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: "needs_reauth",
                revocation_scope: "user_epoch",
              }),
              { status: 401, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return status(500);
      });

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGNED_OUT_EVERYWHERE);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("dead-token", "dead-token-refresh"),
      );
    });

    it("keeps startup alive and bounds credential read warnings until recovery", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      const read = vi
        .spyOn(host.tokenStore, "get")
        .mockRejectedValue(new Error("Runner host fault: Error (EACCES)"));
      const warn = vi
        .spyOn(appLogger, "warn")
        .mockImplementation(() => undefined);
      const info = vi
        .spyOn(appLogger, "info")
        .mockImplementation(() => undefined);
      try {
        await expect(service.start()).resolves.toBeUndefined();
        expect(useAuthStore.getState().status).toBe("signed-out");
        expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
        let delayMs = 1_000;
        for (let retry = 1; retry <= 20; retry += 1) {
          await vi.advanceTimersByTimeAsync(delayMs);
          delayMs = Math.min(delayMs * 2, 30_000);
        }

        const error = { code: "EACCES", name: "Error" };
        expect(warn.mock.calls).toEqual([
          ["[auth] token store unreadable", { context: "start.get", error }],
          [
            "[auth] token store still unreadable",
            { context: "recovery.get", error, retries: 10 },
          ],
          [
            "[auth] token store still unreadable",
            { context: "recovery.get", error, retries: 20 },
          ],
        ]);
        read.mockResolvedValue(null);
        await vi.advanceTimersByTimeAsync(delayMs);
        expect(info).toHaveBeenCalledWith(
          "[auth] token store readable again",
          {},
        );
      } finally {
        read.mockRestore();
        warn.mockRestore();
        info.mockRestore();
      }
    });

    it("start() leaves a newer pending sign-in intact when its held get() faults", async () => {
      const { service, host } = makeService();
      let markReadEntered: () => void = () => undefined;
      const readEntered = new Promise<void>((resolve) => {
        markReadEntered = resolve;
      });
      let rejectRead: (error: Error) => void = () => undefined;
      const pendingRead = new Promise<StoredCredentials | null>(
        (_resolve, reject) => {
          rejectRead = (error) => {
            reject(error);
          };
        },
      );
      host.tokenStore.get = (): Promise<StoredCredentials | null> => {
        markReadEntered();
        return pendingRead;
      };

      const starting = service.start();
      await readEntered;
      await service.signIn();
      expect(useAuthStore.getState().status).toBe("signing-in");

      rejectRead(
        Object.assign(new Error("EACCES: credentials unreadable"), {
          code: "EACCES",
        }),
      );

      await expect(starting).resolves.toBeUndefined();
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(service.getLastError()).toBeNull();
    });

    it("start() maps rotate() faults to store-unavailable UI signed-out", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(() => status(401));
      host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
        Promise.reject(new Error("EIO: credentials store fault"));

      await expect(service.start()).resolves.toBeUndefined();
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
      // File kept — automatic failure never deletes.
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("stale-token", "stale-token-refresh"),
      );
    });

    it("start() keeps the stored session available when rotation reports disk-full", async () => {
      const { service, host } = makeService();
      const events: { publish: ((low: boolean) => void) | null } = {
        publish: null,
      };
      const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
        host.tokenStore,
      );
      host.tokenStore.subscribeSignInStorageLow = (listener) => {
        events.publish = listener;
        return subscribe(listener);
      };
      await host.tokenStore.signIn(
        { token: "stale-token", refreshToken: "stale-token-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(() => status(401));
      host.tokenStore.rotate = (): Promise<TokenRotateResult> => {
        events.publish?.(true);
        return Promise.resolve({
          outcome: "disk-full",
          pair: null,
          rejection: null,
          diskPressure: null,
        });
      };

      await expect(service.start()).resolves.toBeUndefined();

      expect(useAuthStore.getState().status).toBe("unverified");
      expect(service.getCurrentSessionSnapshot().token).toBe("stale-token");
      expect(service.getLastError()).toBeNull();
      expect(useAuthStore.getState().signInStorageLow).toBe(true);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("stale-token", "stale-token-refresh"),
      );
    });

    it("reactive rotate() faults map to store-unavailable (file kept)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        return status(500);
      });
      host.tokenStore.rotate = (): Promise<TokenRotateResult> =>
        Promise.reject(new Error("EACCES: rotate blocked"));

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("rejected");
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("live-token", "live-token-refresh"),
      );
    });

    it("reactive disk-full keeps the live session", async () => {
      const { service, host } = makeService();
      const events: { publish: ((low: boolean) => void) | null } = {
        publish: null,
      };
      const subscribe = host.tokenStore.subscribeSignInStorageLow.bind(
        host.tokenStore,
      );
      host.tokenStore.subscribeSignInStorageLow = (listener) => {
        events.publish = listener;
        return subscribe(listener);
      };
      await service.start();
      await deviceSignIn(service, host, "live-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        return url === NEGOTIATED_VALIDATION_URL ? status(401) : status(500);
      });
      host.tokenStore.rotate = (): Promise<TokenRotateResult> => {
        events.publish?.(true);
        return Promise.resolve({
          outcome: "disk-full",
          pair: null,
          rejection: null,
          diskPressure: null,
        });
      };

      const outcome = await service.revalidateCurrentContext();

      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(useAuthStore.getState().signInStorageLow).toBe(true);
      expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
      expect(service.getLastError()).toBeNull();
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("live-token", "live-token-refresh"),
      );
    });

    it("commit-failed with a foreign pair does not bind the foreign bearer", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          return status(401);
        }
        return status(500);
      });
      host.tokenStore.rotate = () =>
        Promise.resolve({
          outcome: "commit-failed" as const,
          diskPressure: null,
          rejection: null,
          pair: {
            token: "foreign-token",
            refreshToken: "foreign-refresh",
            savedAt: new Date().toISOString(),
            user: {
              id: "other-user",
              email: "other@example.com",
              name: "Other User",
            },
          },
        });

      const outcome = await service.revalidateCurrentContext();
      // Foreign commit-failed is treated as transient (network-error to the
      // reactive path): session stays signed in on the original bearer.
      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
      expect(service.getLastError()).toBeNull();
    });
  });

  describe("credentials-file reconcile worker (tech plan §4)", () => {
    it("signed-in + external delete → UI signed-out (no file write)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");
      expect(useAuthStore.getState().status).toBe("signed-in");

      const fetchSpy = vi.spyOn(globalThis, "fetch");
      // External delete: mutate the map and fire the watcher event without
      // going through AuthService.signOut (which would also clear the UI).
      host.tokenStoreEntries.clear();
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-out");
      });
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
      // Reconcile never writes — file stays absent.
      expect(await host.tokenStore.get()).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("signed-in + external same-user rotation → adopts the new bearer (no write)", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // External rotation: put a new valid token for the same user and notify.
      host.tokenStoreEntries.set("traycer.token", {
        token: "external-rotated",
        refreshToken: "external-rotated-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer external-rotated"
        ) {
          return okWithProfile();
        }
        return status(500);
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(
          "external-rotated",
        );
      });
      expect(useAuthStore.getState().status).toBe("signed-in");
      // Still the external write — reconcile did not re-signIn.
      expect(await host.tokenStore.get()).toEqual(
        expect.objectContaining({ token: "external-rotated" }),
      );
    });

    it("stale reconcile does not clobber a concurrent signIn", async () => {
      vi.useFakeTimers();
      const { service, host } = makeService();
      await service.start();

      // Hang the first validate so a reconcile from a pre-signIn notify stays
      // mid-flight while the interactive sign-in completes.
      fixture.restoreFetch();
      const deferredValidate = createDeferredResponse();
      let validateCalls = 0;
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          validateCalls += 1;
          if (validateCalls === 1) {
            return deferredValidate.promise;
          }
          return okWithProfile();
        }
        return status(500);
      });

      // Pre-seed a foreign/stale file and fire reconcile (validate hangs).
      host.tokenStoreEntries.set("traycer.token", {
        token: "stale-external",
        refreshToken: "stale-external-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      host.notifyTokenStoreChanged();
      // Let the reconcile start its validate await.
      await vi.advanceTimersByTimeAsync(0);

      // Interactive sign-in wins (bumps identityGeneration).
      await service.signIn();
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "fresh-sign-in",
        refreshToken: "fresh-sign-in-refresh",
      });
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
      });
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-sign-in");

      // Release the stale reconcile's validation — it must drop on generation.
      deferredValidate.resolve(await okWithProfile());
      await vi.advanceTimersByTimeAsync(20);

      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-sign-in");
    });

    it("ingestProjectedSessionSnapshot drops a projection when generation moved", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");
      vi.useFakeTimers();

      fixture.restoreFetch();
      const deferredValidate = createDeferredResponse();
      fixture.restoreFetch = installFetch(() => deferredValidate.promise);

      const generationBefore = service.getIdentityGeneration();
      const ingestPromise = service.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: "projected-token",
        profile: {
          userId: "user-1",
          userName: "Test User",
          email: "test@example.com",
          avatarUrl: null,
        },
        contextMetadata: null,
        signedOutCause: null,
      });

      // Supersede the projection: local sign-out bumps identityGeneration.
      const signOut = service.signOut();
      await vi.advanceTimersByTimeAsync(1_500);
      await signOut;
      expect(service.getIdentityGeneration()).toBeGreaterThan(generationBefore);
      expect(useAuthStore.getState().status).toBe("signed-out");

      deferredValidate.resolve(await okWithProfile());
      await ingestPromise;

      // Stale projection must not resurrect signed-in.
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(service.getCurrentSessionSnapshot().token).toBeNull();
    });

    it("ingestProjectedSessionSnapshot defers to a reconcile that adopts a newer bearer mid-validate", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // Hang only the projection's validate; the reconcile's validate of the
      // newer file token must still resolve so adopt can land mid-flight.
      fixture.restoreFetch();
      const deferredProjectionValidate = createDeferredResponse();
      const validationStarted = Promise.withResolvers<void>();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          const auth = init?.headers?.Authorization ?? "";
          if (auth === "Bearer projected-token") {
            validationStarted.resolve();
            return deferredProjectionValidate.promise;
          }
          if (auth === "Bearer file-newer-token") {
            return okWithProfile();
          }
        }
        return status(500);
      });

      const ingestPromise = service.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: "projected-token",
        profile: {
          userId: "user-1",
          userName: "Test User",
          email: "test@example.com",
          avatarUrl: null,
        },
        contextMetadata: null,
        signedOutCause: null,
      });
      await validationStarted.promise;

      // Concurrent file-watcher reconcile adopts a different valid token.
      // This changes currentBearer without bumping identityGeneration.
      host.tokenStoreEntries.set("traycer.token", {
        token: "file-newer-token",
        refreshToken: "file-newer-token-refresh",
        savedAt: new Date().toISOString(),
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(
          "file-newer-token",
        );
      });

      deferredProjectionValidate.resolve(await okWithProfile());
      await ingestPromise;

      // Projection must not clobber the file-authoritative newer bearer.
      expect(service.getCurrentSessionSnapshot().token).toBe(
        "file-newer-token",
      );
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
  });

  describe("legacy credentials migration (tech plan §6 start pre-step)", () => {
    const LEGACY_ACCESS_KEY = "traycer.token";
    const LEGACY_REFRESH_KEY = "traycer.refresh-token";

    function seedLegacy(host: MockRunnerHost): void {
      host.secureStorageEntries.set(LEGACY_ACCESS_KEY, "legacy-access");
      host.secureStorageEntries.set(LEGACY_REFRESH_KEY, "legacy-refresh");
    }

    // `/api/v3/user` answers the identity probe + startup validate; the refresh
    // endpoint mints the migrated pair (or rejects with a transport failure).
    function installUserAndRefresh(refresh: "ok" | "network"): () => void {
      return installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.endsWith("/api/v3/auth/refresh")) {
          return refresh === "network"
            ? Promise.reject(new Error("refresh network"))
            : Promise.resolve(
                new Response(
                  JSON.stringify({
                    token: "migrated-token",
                    refreshToken: "migrated-refresh",
                  }),
                  {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                  },
                ),
              );
        }
        return okWithProfile();
      });
    }

    it("F absent + legacy present → migrates, wipes the legacy slots, and signs in", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      fixture.restoreFetch = installUserAndRefresh("ok");

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(
        service.getRequestContextProvider().current()?.identity.userId,
      ).toBe("user-1");
      // The file now holds the pair rotated from the legacy refresh token.
      expect((await host.tokenStore.get())?.token).toBe("migrated-token");
    });

    it("F present + legacy present → file-wins, legacy wiped, existing session kept", async () => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "file-token", refreshToken: "file-refresh" },
        { id: "user-1", email: "test@example.com", name: "Test User" },
      );
      seedLegacy(host);
      fixture.restoreFetch = installUserAndRefresh("ok");

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-in");
      // The pre-existing file session is not overwritten by the legacy remnant.
      expect((await host.tokenStore.get())?.token).toBe("file-token");
    });

    it("probe network error → retryable, keeps the legacy slots for a later launch", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        // The identity probe itself fails: nothing is spent, migration defers.
        return url.endsWith("/api/v3/user")
          ? Promise.reject(new Error("user probe network"))
          : Promise.reject(new Error("unexpected call"));
      });

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(true);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(true);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("terminal-dead (legacy refresh rejected, F absent) → wipes the legacy slots and lands signed out", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        // Identity probe valid, but the legacy refresh is explicitly rejected.
        return url.endsWith("/api/v3/auth/refresh")
          ? status(400)
          : okWithProfile();
      });

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(host.secureStorageEntries.has(LEGACY_REFRESH_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("identity-unknown (legacy access expired, F absent) → wipes the legacy slots and lands signed out", async () => {
      const { service, host } = makeService();
      seedLegacy(host);
      fixture.restoreFetch = installFetch(() => status(401)); // /user rejects → unknowable

      await service.start();

      expect(host.secureStorageEntries.has(LEGACY_ACCESS_KEY)).toBe(false);
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("no legacy slots → migration is a no-op and wipes nothing", async () => {
      const { service, host } = makeService();
      host.secureStorageEntries.set("unrelated.key", "keep-me");
      fixture.restoreFetch = installFetch(() => okWithProfile());

      await service.start();

      expect(host.secureStorageEntries.get("unrelated.key")).toBe("keep-me");
      expect(useAuthStore.getState().status).toBe("signed-out");
    });
  });

  /**
   * Which bearers may be read as a SERVER-TIME sample (clock-skew tracker,
   * `iat` input).
   *
   * An `iat` is a reading of authn's clock only while the token's age is
   * bounded by the round trip that just minted it. For anything else it is the
   * token's AGE, and feeding that to the tracker reports a skew that does not
   * exist - an app-wide false banner, plus every transport made eligible to
   * park on the next unrelated auth failure.
   */
  describe("server-time sampling from adopted bearers", () => {
    /** A JWT issued `agoMs` in the past and still valid for an hour. */
    function jwtIssuedAgo(agoMs: number): string {
      const nowSeconds = Math.trunc(Date.now() / 1000);
      const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
      const payload = base64url(
        JSON.stringify({
          id: "user-1",
          iat: nowSeconds - Math.trunc(agoMs / 1000),
          exp: nowSeconds + 3_600,
        }),
      );
      return `${header}.${payload}.signature`;
    }

    /** Parks the app-wide tracker on a known-good verdict. */
    function resetAppClockToOk(): void {
      const now = Date.now();
      appServerClock.recordServerTimeMs(now, now);
      expect(appServerClock.currentState().verdict).toBe("ok");
    }

    it("does NOT sample a stale-but-valid bearer adopted from the credentials file", async () => {
      // The scenario, and it is an ordinary one on a CORRECT clock: window B
      // mints a token; window A sits backgrounded past the 5-minute threshold,
      // reconciles, and adopts it. The adopted token's `iat` is legitimately
      // that old.
      resetAppClockToOk();
      const staleButValid = jwtIssuedAgo(30 * 60_000);

      // POSITIVE CONTROL, on a throwaway tracker so the singleton stays clean:
      // this token IS old enough to move a verdict if anything samples it, so
      // the assertion below cannot pass merely because the fixture was too
      // fresh to matter.
      const control = new ServerTimeOffsetTracker({
        nowMs: () => Date.now(),
        monotonicNowMs: () => performance.now(),
        enterSkewMs: DEFAULT_SKEW_ENTER_MS,
        exitSkewMs: DEFAULT_SKEW_EXIT_MS,
      });
      control.recordFreshlyIssuedToken(staleButValid);
      expect(control.currentState().verdict).toBe("skewed");

      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "live-token");

      // External same-user rotation: a sibling window's committed pair, which
      // reconcile adopts through `rotateLiveBearer`.
      host.tokenStoreEntries.set("traycer.token", {
        token: staleButValid,
        refreshToken: "external-rotated-refresh",
        savedAt: new Date().toISOString(),
        user: DEFAULT_IDENTITY,
      });
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === `Bearer ${staleButValid}`
        ) {
          return okWithProfile();
        }
        return status(500);
      });
      host.notifyTokenStoreChanged();

      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(staleButValid);
      });
      // The adoption happened; the verdict did not move.
      expect(appServerClock.currentState().verdict).toBe("ok");

      resetAppClockToOk();
    });
  });

  describe("environment calls stop at the sign-in an operation began on", () => {
    const ITEMS_URL =
      "http://localhost:5005/api/v3/environments/env-1/items?kind=mcp_server";
    const SERVER_URL =
      "http://localhost:5005/api/v3/environments/env-1/mcp-servers/srv-1";

    const SAVE: EnvironmentConfigurationMcpServerPutRequestV11 = {
      environmentId: "env-1",
      serverId: "srv-1",
      name: "github",
      transport: "http",
      url: "https://mcp.example.com",
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      offFor: [],
      credential: { kind: "unchanged" },
    };

    interface Sent {
      readonly url: string;
      readonly method: string;
      readonly authorization: string;
    }

    function installEnvironmentFetch(
      beforeAnswer: () => Promise<void>,
    ): Sent[] {
      const sent: Sent[] = [];
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(async (input, init) => {
        const url = String(input);
        if (!url.includes("/api/v3/environments/")) {
          return init?.headers?.Authorization === "Bearer account-b-token"
            ? okWithProfileForUser("user-2")
            : okWithProfile();
        }
        sent.push({
          url,
          method: init?.method ?? "GET",
          authorization: init?.headers?.Authorization ?? "",
        });
        if (url !== ITEMS_URL) {
          return Response.json({ code: "item_refused" }, { status: 400 });
        }
        await beforeAnswer();
        return Response.json({
          items: [
            {
              kind: "mcp_server",
              key: "github",
              os: null,
              value: { mcpServerId: "srv-1", toolToggles: {} },
              revision: 3,
              updatedAt: 1,
              writtenBy: { source: "dashboard", hostId: null, hostName: null },
            },
          ],
        });
      });
      return sent;
    }

    async function signedIn(): Promise<{
      service: AuthService;
      host: MockRunnerHost;
    }> {
      const made = makeService();
      await made.service.start();
      await deviceSignIn(made.service, made.host, "account-a-token");
      return made;
    }

    it("sends both of a save's requests while its sign-in holds", async () => {
      const { service } = await signedIn();
      const sent = installEnvironmentFetch(() => Promise.resolve());

      await expect(
        putConfigurationMcpServer(service.environmentCloud(), SAVE, 3),
      ).resolves.toEqual({
        outcome: "refused",
        reason: "item_refused",
        serverId: null,
      });

      expect(sent).toEqual([
        {
          url: ITEMS_URL,
          method: "GET",
          authorization: "Bearer account-a-token",
        },
        {
          url: SERVER_URL,
          method: "PATCH",
          authorization: "Bearer account-a-token",
        },
      ]);
    });

    it("never sends a save's write once another person's session replaces it", async () => {
      const { service } = await signedIn();
      const cloud = service.environmentCloud();
      const sent = installEnvironmentFetch(() => {
        service.applyExternalSession(
          externalSessionForUser("user-2", "account-b-token"),
        );
        return Promise.resolve();
      });

      await expect(putConfigurationMcpServer(cloud, SAVE, 3)).rejects.toThrow(
        "Connect to manage settings.",
      );

      expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
      expect(sent.map((request) => request.url)).toEqual([ITEMS_URL]);
    });

    it("never sends a save's write once the same person signs in again", async () => {
      const { service, host } = await signedIn();
      const cloud = service.environmentCloud();
      const sent = installEnvironmentFetch(() =>
        deviceSignIn(service, host, "account-a-token-2"),
      );

      await expect(putConfigurationMcpServer(cloud, SAVE, 3)).rejects.toThrow(
        "Connect to manage settings.",
      );

      expect(sent.map((request) => request.url)).toEqual([ITEMS_URL]);
    });
  });
});
