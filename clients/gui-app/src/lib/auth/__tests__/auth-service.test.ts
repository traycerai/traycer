import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SandboxCancelWakeFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import {
  AUTH_FETCH_MAX_ATTEMPTS,
  authRetryDelayMs,
} from "@traycer-clients/shared/auth/auth-validation";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  AuthService,
  type AuthSessionSnapshot,
  AUTH_ERROR_DEVICE_DENIED,
  AUTH_ERROR_LAUNCH_FAILED,
  AUTH_ERROR_ACCOUNT_UNAVAILABLE,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
  AUTH_ERROR_SIGN_IN_FAILED,
  AUTH_ERROR_STORE_UNAVAILABLE,
} from "@/lib/auth/auth-service";
import { AuthTokenStore } from "@/lib/auth/auth-token-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  DesktopStateTestMain,
  freshAccountRecords,
  seedAllAccountRoutes,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  created,
  listOf,
  row,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";

import {
  NEGOTIATED_VALIDATION_URL,
  FROZEN_VALIDATION_URL,
  REFRESH_URL,
  SESSIONS_URL,
  MOCK_DEVICE_USER_CODE,
  MOCK_DEVICE_VERIFICATION_URI_COMPLETE,
  collapseConsecutiveCalls,
  trackedDesktopMains,
  trackedProjectionDisposers,
  makeService,
  type ProjectedTestWindow,
  createProjectedTestWindow,
  projectedSignedIn,
  desktopSnapshot,
  createAccountAWindowFixture,
  startKnownSandboxCreate,
  waitForReleaseStopSettled,
  trackService,
  installFetch,
  createDeferredResponse,
  liveQuerySignal,
  ok,
  okWithProfile,
  okWithProfileForUser,
  okWithRefreshToken,
  okWithSessions,
  externalSessionForUser,
  status,
  repairedRaceFetch,
  deviceSignIn,
  jwtExpiringInMs,
  DEFAULT_IDENTITY,
  expectedStored,
  startWithRetriesElapsed,
  setupAuthServiceLifecycleFixture,
} from "./auth-service-lifecycle.fixture";

describe("AuthService", () => {
  const fixture = setupAuthServiceLifecycleFixture();

  it("rehydrates a persisted token after AuthnV3 validation succeeds", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const seenAuthHeaders: string[] = [];
    fixture.restoreFetch = installFetch((_input, init) => {
      const headers = init === undefined ? undefined : init.headers;
      if (headers !== undefined && typeof headers.Authorization === "string") {
        seenAuthHeaders.push(headers.Authorization);
      }
      return okWithProfile();
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("persisted-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
    expect(seenAuthHeaders).toContain("Bearer persisted-token");
  });

  it("loads the initial sign-in storage flag and does not overwrite a newer event", async () => {
    const { service, host } = makeService();
    const initialRead = Promise.withResolvers<boolean>();
    host.tokenStore.getSignInStorageLow = () => initialRead.promise;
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

    const starting = service.start();
    expect(events.publish).not.toBeNull();
    events.publish?.(true);
    expect(useAuthStore.getState().signInStorageLow).toBe(true);
    initialRead.resolve(false);
    await starting;

    expect(useAuthStore.getState().signInStorageLow).toBe(true);
  });

  it("loads a pre-existing low-storage flag during service startup", async () => {
    const { service, host } = makeService();
    host.tokenStore.getSignInStorageLow = () => Promise.resolve(true);

    await service.start();

    expect(useAuthStore.getState().signInStorageLow).toBe(true);
  });

  it("fans a fake main-process pressure event to independent renderer stores", async () => {
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const listeners: Array<(low: boolean) => void> = [];
    host.tokenStore.getSignInStorageLow = () => Promise.resolve(false);
    host.tokenStore.subscribeSignInStorageLow = (listener) => {
      listeners.push(listener);
      return {
        dispose: () => listeners.splice(listeners.indexOf(listener), 1),
      };
    };

    vi.resetModules();
    const { AuthService: FirstAuthService } =
      await import("@/lib/auth/auth-service");
    const { useAuthStore: firstStore } =
      await import("@/stores/auth/auth-store");
    const first = new FirstAuthService({ runnerHost: host });
    await first.start();

    vi.resetModules();
    const { AuthService: SecondAuthService } =
      await import("@/lib/auth/auth-service");
    const { useAuthStore: secondStore } =
      await import("@/stores/auth/auth-store");
    const second = new SecondAuthService({ runnerHost: host });
    await second.start();

    expect(firstStore).not.toBe(secondStore);
    expect(listeners).toHaveLength(2);
    for (const listener of listeners) listener(true);

    expect(firstStore.getState().signInStorageLow).toBe(true);
    expect(secondStore.getState().signInStorageLow).toBe(true);
    first.dispose();
    second.dispose();
  });

  it("drops an older held account projection after a sibling switches to B", async () => {
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const mainSession = new DesktopAuthSession();
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");

    const first = await createProjectedTestWindow(host, main.bridge);
    const second = await createProjectedTestWindow(
      host,
      main.openWindow("window-2"),
    );
    await first.service.ingestProjectedSessionSnapshot(
      projectedSignedIn("user-1", "account-a-token"),
    );
    await vi.waitFor(() => {
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-1");
    });

    const holdA = Promise.withResolvers<Response>();
    const holdB = Promise.withResolvers<Response>();
    const aStarted = Promise.withResolvers<void>();
    const bStarted = Promise.withResolvers<void>();
    let bValidationCalls = 0;
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url !== NEGOTIATED_VALIDATION_URL)
        return Promise.resolve(status(500));
      const bearer = init?.headers?.Authorization;
      if (bearer === "Bearer account-a-token") {
        aStarted.resolve();
        return holdA.promise;
      }
      if (bearer === "Bearer account-b-token") {
        bValidationCalls += 1;
        if (bValidationCalls === 1) return okWithProfileForUser("user-2");
        bStarted.resolve();
        return holdB.promise;
      }
      return okWithProfile();
    });

    const inbound: Array<Promise<void>> = [];
    const onMainChange = (snapshot: DesktopAuthSessionSnapshot): void => {
      inbound.push(
        second.service.ingestProjectedSessionSnapshot({
          status: snapshot.status,
          token: snapshot.token,
          profile:
            snapshot.profile === null
              ? null
              : {
                  userId: snapshot.profile.userId,
                  userName: snapshot.profile.userName,
                  email: snapshot.profile.email,
                },
          contextMetadata: null,
          signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
        }),
      );
    };
    mainSession.on("change", onMainChange);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", onMainChange),
    );
    const stopFirstProjection = first.service.onSessionSnapshotChange(
      (snapshot) => {
        mainSession.set(desktopSnapshot(snapshot));
      },
    );
    trackedProjectionDisposers.push(() => stopFirstProjection.dispose());
    await aStarted.promise;

    await first.service.ingestProjectedSessionSnapshot(
      projectedSignedIn("user-2", "account-b-token"),
    );
    await bStarted.promise;
    const secondUsers: Array<string | null> = [];
    const stopSecondUsers = second.auth.useAuthStore.subscribe((state) => {
      secondUsers.push(state.profile?.userId ?? null);
    });
    holdA.resolve(await okWithProfileForUser("user-1"));
    await inbound[0];
    holdB.resolve(await okWithProfileForUser("user-2"));
    await inbound[1];
    stopSecondUsers();
    // The sibling's held A validation answers after B reached it: A must never
    // be projected into that window.
    expect(secondUsers).not.toContain("user-1");

    await vi.waitFor(() => {
      expect(first.auth.useAuthStore.getState().profile?.userId).toBe("user-2");
      expect(second.auth.useAuthStore.getState().profile?.userId).toBe(
        "user-2",
      );
      expect(first.storage.boundAccountPreferences()?.accountId).toBe("user-2");
      expect(second.storage.boundAccountPreferences()?.accountId).toBe(
        "user-2",
      );
      expect(
        first.surface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-b" });
      expect(
        second.surface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-b" });
    });
    await main.flush();
    const reopenedA = await freshAccountRecords(main, "user-1");
    const reopenedB = await freshAccountRecords(main, "user-2");
    expect(
      reopenedA?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-a" } } });
    expect(
      reopenedB?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-b" } } });
  });

  it("does not sign out an unverified sibling for a failed-attempt snapshot, and does not retire A", async () => {
    vi.useFakeTimers();
    const { host } = makeService();
    const { main, window } = await createAccountAWindowFixture(host);
    const current = window.auth.useAuthStore.getState();
    if (current.profile === null || current.contextMetadata === null) {
      throw new Error("the restored A session has no local identity");
    }
    current.setUnverifiedSession(current.profile, current.contextMetadata);

    await window.service.ingestProjectedSessionSnapshot({
      status: "signed-out",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: null,
    });
    expect(window.auth.useAuthStore.getState().status).toBe("unverified");
    expect(
      window.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });

    // The unverified session is a live context. A failed attempt elsewhere
    // does not sign it out, and it does not retire the account.
    await window.service.ingestProjectedSessionSnapshot({
      status: "signed-out",
      token: null,
      profile: null,
      contextMetadata: null,
      signedOutCause: "attempt-failed",
    });
    expect(window.auth.useAuthStore.getState().status).toBe("unverified");
    expect(window.auth.useAuthStore.getState().signedOutCause).toBeNull();
    expect(window.storage.boundAccountPreferences()?.accountId).toBe("user-1");
    expect(
      window.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });

    await main.flush();
    const reopened = await freshAccountRecords(main, "user-1");
    expect(
      reopened?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({ version: 1, state: { selections: { surface: "saved-a" } } });
  });

  it("retires the restored account when a sibling raises the named retirement", async () => {
    vi.useFakeTimers();
    const { host } = makeService();
    const { main, mainSession, window } =
      await createAccountAWindowFixture(host);
    // This window's own failure restores the account before the sibling retires it.
    await window.service.signIn();
    host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(window.auth.useAuthStore.getState().status).toBe("signed-in");
      expect(window.service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    });
    expect(window.storage.boundAccountPreferences()?.accountId).toBe("user-1");

    // A sibling's signed-out snapshot is display and deletes nothing. The
    // named command is what retires the held account.
    const removedToken = mainSession.get().token;
    if (removedToken === null) throw new Error("missing committed bearer");
    await main.service.retireAccount({
      requestId: "sibling-named-retirement",
      accountId: "user-1",
      accepted: () => {
        mainSession.recordCredentialEnd({
          accountId: "user-1",
          token: removedToken,
          committedToken: removedToken,
          retired: true,
        });
      },
    });
    window.service.ingestAccountRetired({
      accountId: "user-1",
      legacyEmail: null,
    });
    await window.service.ingestProjectedSessionSnapshot({
      ...mainSession.getProjection(),
      contextMetadata: null,
      signedOutCause: "retired",
    });
    expect(window.auth.useAuthStore.getState().signedOutCause).toBe("retired");
    expect(window.storage.boundAccountPreferences()).toBeNull();
    await main.flush();
    const reopened = await freshAccountRecords(main, "user-1");
    expect(reopened).not.toBeNull();
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopened?.records[key]?.value ?? null).toBeNull();
    }
  });

  it("keeps two windows aligned through a failed attempt and account switch", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    const mainSession = new DesktopAuthSession();
    mainSession.set({
      status: "signed-in",
      token: "account-a-token",
      profile: {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
      },
      credentialVersion: 0,
    });
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    await seedAllAccountRoutes(main, "user-2", "saved-b");

    vi.resetModules();
    const firstAuth = await import("@/lib/auth/auth-service");
    const firstStore = await import("@/stores/auth/auth-store");
    const firstSurface =
      await import("@/stores/host/surface-host-selection-store");
    const firstStorage = await import("@/lib/persist/preference-storage");
    const firstEdge = await import("@/providers/account-preference-edge");
    const firstStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const first = trackService(new firstAuth.AuthService({ runnerHost: host }));
    await first.start();
    await firstStorage.openDesktopPreferences(main.bridge);
    trackedProjectionDisposers.push(
      firstEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondSurface =
      await import("@/stores/host/surface-host-selection-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const secondStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await second.start();
    await secondStorage.openDesktopPreferences(main.openWindow("window-2"));
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    mainSession.on("change", (snapshot) => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : {
                ...snapshot.profile,
                avatarUrl: null,
              },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void second.ingestProjectedSessionSnapshot(projected);
    });
    trackedProjectionDisposers.push(
      main.onAccountRetired((accountId) => {
        second.ingestAccountRetired({ accountId, legacyEmail: null });
      }),
    );
    first.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "signing-in") {
        void second.ingestProjectedSessionSnapshot(snapshot);
        return;
      }
      if (
        snapshot.status === "signed-out" &&
        snapshot.signedOutCause === "attempt-failed"
      ) {
        void second.ingestProjectedSessionSnapshot(snapshot);
        return;
      }
      // Signed-out is not a credential write. The named retirement ends main.
      if (snapshot.status !== "signed-in") return;
      if (snapshot.token === null || snapshot.profile === null) return;
      mainSession.set({
        status: "signed-in",
        token: snapshot.token,
        profile: {
          userId: snapshot.profile.userId,
          userName: snapshot.profile.userName,
          email: snapshot.profile.email,
        },
        credentialVersion: 0,
      });
      first.acknowledgeDesktopCredential(snapshot.token);
    });

    const assertWindowsMatch = (expected: {
      readonly status: string;
      readonly signedOutCause: string | null;
      readonly userId: string | null;
      readonly boundAccount: string | null;
    }): void => {
      const firstSnapshot = first.getCurrentSessionSnapshot();
      const secondSnapshot = second.getCurrentSessionSnapshot();
      const firstState = {
        status: firstStore.useAuthStore.getState().status,
        signedOutCause: firstStore.useAuthStore.getState().signedOutCause,
        userId: firstStore.useAuthStore.getState().profile?.userId ?? null,
        boundAccount: firstStorage.boundAccountPreferences()?.accountId ?? null,
      };
      const secondState = {
        status: secondStore.useAuthStore.getState().status,
        signedOutCause: secondStore.useAuthStore.getState().signedOutCause,
        userId: secondStore.useAuthStore.getState().profile?.userId ?? null,
        boundAccount:
          secondStorage.boundAccountPreferences()?.accountId ?? null,
      };
      expect(firstSnapshot.status).toBe(expected.status);
      expect(secondSnapshot.status).toBe(expected.status);
      expect(firstState).toEqual(expected);
      expect(secondState).toEqual(expected);
    };

    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().status).toBe("signed-in");
      expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
      expect(firstStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(
        firstSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
      expect(
        secondSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
    });

    const stagingKey: WorktreeStagingKey = {
      surface: "landing",
      hostId: null,
      draftId: "auth-window-signout",
    };
    const stagingIntent: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo-auth-window-signout",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    act(() =>
      firstStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    act(() =>
      secondStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    await vi.waitFor(async () => {
      await main.flush();
      expect(
        JSON.stringify(
          (await freshAccountRecords(main, "user-1"))?.records[
            "traycer-gui-app:worktree-intent-staging"
          ]?.value,
        ),
      ).toContain("/repo-auth-window-signout");
    });
    expect(firstStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    const admissionA = main.admissions.current();
    expect(admissionA.accountId).toBe("user-1");

    await first.signIn();
    expect(main.admissions.current()).toEqual(admissionA);
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    host.deviceFlow.emitResult({ kind: "error" });
    await vi.waitFor(() => {
      expect(first.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
      assertWindowsMatch({
        status: "signed-in",
        signedOutCause: null,
        userId: "user-1",
        boundAccount: "user-1",
      });
    });
    expect(main.admissions.current()).toEqual(admissionA);
    const preservedA = await freshAccountRecords(main, "user-1");
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(
      preservedA?.records["traycer-gui-app:surface-host-selection"]?.value,
    ).toEqual({
      version: 1,
      state: { selections: { surface: "saved-a" } },
    });

    expect(firstStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );

    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer account-b-token"
      ) {
        return okWithProfileForUser("user-2");
      }
      return okWithProfile();
    });
    await first.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "account-b-token",
      refreshToken: "account-b-refresh",
    });
    await vi.waitFor(() => {
      expect(firstStore.useAuthStore.getState().profile?.userId).toBe("user-2");
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-2",
      );
      expect(firstStorage.boundAccountPreferences()?.accountId).toBe("user-2");
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-2");
    });
    assertWindowsMatch({
      status: "signed-in",
      signedOutCause: null,
      userId: "user-2",
      boundAccount: "user-2",
    });
    expect(
      firstSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-b" });
    expect(
      secondSurface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-b" });
  });

  it("keeps A admitted when W2 cannot read the shared credentials file at startup", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    fixture.restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn is unavailable")),
    );

    const mainSession = new DesktopAuthSession();
    mainSession.set({
      status: "signed-in",
      token: "account-a-token",
      profile: {
        userId: "user-1",
        userName: DEFAULT_IDENTITY.name,
        email: DEFAULT_IDENTITY.email,
      },
      credentialVersion: 0,
    });
    const main = await DesktopStateTestMain.createWithSession(mainSession);
    trackedDesktopMains.push(main);
    await seedAllAccountRoutes(main, "user-1", "saved-a");
    vi.resetModules();
    const firstAuth = await import("@/lib/auth/auth-service");
    const firstStore = await import("@/stores/auth/auth-store");
    const firstSurface =
      await import("@/stores/host/surface-host-selection-store");
    const firstStorage = await import("@/lib/persist/preference-storage");
    const firstEdge = await import("@/providers/account-preference-edge");
    const first = trackService(new firstAuth.AuthService({ runnerHost: host }));
    const firstStarting = first.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await firstStarting;
    await firstStorage.openDesktopPreferences(main.bridge);
    trackedProjectionDisposers.push(
      firstEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );
    const firstWindow: ProjectedTestWindow = {
      service: first,
      auth: firstStore,
      surface: firstSurface,
      storage: firstStorage,
    };
    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");

    const firstToMain = first.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => firstToMain.dispose());

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondSurface =
      await import("@/stores/host/surface-host-selection-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await secondStorage.openDesktopPreferences(main.openWindow("window-2-eio"));
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );

    const mainToWindows = (snapshot: DesktopAuthSessionSnapshot): void => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : { ...snapshot.profile, avatarUrl: null },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void first.ingestProjectedSessionSnapshot(projected);
      void second.ingestProjectedSessionSnapshot(projected);
    };
    mainSession.on("change", mainToWindows);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", mainToWindows),
    );
    const secondToMain = second.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => secondToMain.dispose());

    const get = host.tokenStore.get.bind(host.tokenStore);
    let failFirstRead = true;
    vi.spyOn(host.tokenStore, "get").mockImplementation(async () => {
      if (failFirstRead) {
        failFirstRead = false;
        throw Object.assign(new Error("credentials read failed"), {
          code: "EIO",
        });
      }
      return get();
    });
    const admissionA = main.admissions.current();
    await second.start();

    expect(secondStore.useAuthStore.getState().status).toBe("signed-out");
    expect(secondStore.useAuthStore.getState().signedOutCause).toBe(
      "unclassified",
    );
    expect(second.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");
    expect(firstWindow.auth.useAuthStore.getState().profile?.userId).toBe(
      "user-1",
    );
    expect(firstWindow.storage.boundAccountPreferences()?.accountId).toBe(
      "user-1",
    );
    expect(
      firstWindow.surface.useSurfaceHostSelectionStore.getState().selections,
    ).toEqual({ surface: "saved-a" });
    expect(main.admissions.current()).toEqual(admissionA);

    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await vi.waitFor(() => {
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
      expect(
        secondSurface.useSurfaceHostSelectionStore.getState().selections,
      ).toEqual({ surface: "saved-a" });
      expect(
        secondStore.useAuthStore.getState().status === "unverified" ||
          secondStore.useAuthStore.getState().status === "signed-in",
      ).toBe(true);
    });
    expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
    const reopened = await freshAccountRecords(main, "user-1");
    expect(reopened).not.toBeNull();
    for (const key of ACCOUNT_PREFERENCE_KEYS) {
      expect(reopened?.records[key]?.value ?? null).not.toBeNull();
    }
    expect(main.admissions.current()).toEqual(admissionA);

    expect(firstWindow.auth.useAuthStore.getState().status).toBe("unverified");
  });

  it("distinguishes the launch default from a successful empty credentials read", async () => {
    vi.resetModules();
    const authModule = await import("@/lib/auth/auth-service");
    const authStore = await import("@/stores/auth/auth-store");
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const service = new authModule.AuthService({ runnerHost: host });
    const snapshots: Array<AuthSessionSnapshot> = [];
    const subscription = service.onSessionSnapshotChange((snapshot) =>
      snapshots.push(snapshot),
    );

    expect(authStore.useAuthStore.getState().signedOutCause).toBe(
      "unclassified",
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.signedOutCause).toBe("unclassified");

    await service.start();
    expect(authStore.useAuthStore.getState().signedOutCause).toBe(
      "no-credentials",
    );
    expect(
      authStore.useAuthStore.getState().namedRetirementAccountId,
    ).toBeNull();

    subscription.dispose();
    service.dispose();
  });

  it.each([
    { where: "outside the website", web: false, cause: "unclassified" },
    { where: "on the website", web: true, cause: "no-credentials" },
  ])(
    "reads a store found empty by a later reconcile as $cause $where",
    async ({ web, cause }) => {
      vi.resetModules();
      const mobileApp = await import("@/lib/mobile-app");
      mobileApp.setWebApp(web);
      onTestFinished(() => mobileApp.setWebApp(false));
      const authModule = await import("@/lib/auth/auth-service");
      const authStore = await import("@/stores/auth/auth-store");
      const host = new MockRunnerHost({
        signInUrl:
          "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      // The first read fails, so start() settles without knowing the answer.
      const get = vi
        .spyOn(host.tokenStore, "get")
        .mockRejectedValueOnce(new Error("credentials read failed"));
      const service = new authModule.AuthService({ runnerHost: host });
      onTestFinished(() => service.dispose());
      await service.start();
      expect(authStore.useAuthStore.getState().signedOutCause).toBe(
        "unclassified",
      );

      get.mockResolvedValueOnce(null);
      host.notifyTokenStoreChanged();
      // The watcher starts the reconcile before it returns.
      const reconcile = service["currentReconcile"];
      expect(reconcile).not.toBeNull();
      await reconcile;

      expect(authStore.useAuthStore.getState().signedOutCause).toBe(cause);
    },
  );

  it("keeps a mounted sibling's staging bucket through a batched failed-attempt projection", async () => {
    vi.useFakeTimers();
    const host = new MockRunnerHost({
      signInUrl:
        "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const {
      main,
      mainSession,
      window: first,
    } = await createAccountAWindowFixture(host);

    const firstToMain = first.service.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => firstToMain.dispose());

    vi.resetModules();
    const secondAuth = await import("@/lib/auth/auth-service");
    const secondStore = await import("@/stores/auth/auth-store");
    const secondStorage = await import("@/lib/persist/preference-storage");
    const secondEdge = await import("@/providers/account-preference-edge");
    const secondStaging =
      await import("@/stores/worktree/worktree-intent-staging-store");
    const second = trackService(
      new secondAuth.AuthService({ runnerHost: host }),
    );
    await secondStorage.openDesktopPreferences(
      main.openWindow("window-2-staging"),
    );
    trackedProjectionDisposers.push(
      secondEdge.startAccountPreferenceEdge({ onLaterEdge: () => undefined }),
    );
    const mainToWindows = (snapshot: DesktopAuthSessionSnapshot): void => {
      const projected: AuthSessionSnapshot = {
        status: snapshot.status,
        token: snapshot.token,
        profile:
          snapshot.profile === null
            ? null
            : { ...snapshot.profile, avatarUrl: null },
        contextMetadata: null,
        signedOutCause: snapshot.status === "signed-out" ? "retired" : null,
      };
      void first.service.ingestProjectedSessionSnapshot(projected);
      void second.ingestProjectedSessionSnapshot(projected);
    };
    mainSession.on("change", mainToWindows);
    trackedProjectionDisposers.push(() =>
      mainSession.off("change", mainToWindows),
    );
    const secondToMain = second.onSessionSnapshotChange((snapshot) => {
      if (snapshot.status === "unverified") return;
      mainSession.set(desktopSnapshot(snapshot));
    });
    trackedProjectionDisposers.push(() => secondToMain.dispose());
    await second.start();

    const renderedStatuses: string[] = [];
    function StatusProbe(): null {
      renderedStatuses.push(secondStore.useAuthStore((state) => state.status));
      return null;
    }
    render(createElement(StatusProbe));
    const stagingKey: WorktreeStagingKey = {
      surface: "landing",
      hostId: null,
      draftId: "failed-attempt-projection",
    };
    const stagingIntent: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo-failed-attempt-projection",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    act(() =>
      secondStaging.useWorktreeIntentStagingStore
        .getState()
        .setIntent(stagingKey, stagingIntent),
    );
    const stagingRecord = async (): Promise<unknown> => {
      await main.flush();
      return (await freshAccountRecords(main, "user-1"))?.records[
        "traycer-gui-app:worktree-intent-staging"
      ]?.value;
    };

    await act(async () => {
      await first.service.signIn();
      host.deviceFlow.emitResult({ kind: "error" });
    });

    // The sibling never rendered the attempt, so a failed attempt must not
    // sign it out or touch the staging bucket it is showing.
    expect(first.service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    expect(first.auth.useAuthStore.getState().status).toBe("signed-in");
    expect(renderedStatuses).not.toContain("signing-in");
    expect(renderedStatuses).not.toContain("signed-out");
    expect(secondStore.useAuthStore.getState().status).toBe("signed-in");
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );

    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await vi.waitFor(() => {
      expect(secondStore.useAuthStore.getState().profile?.userId).toBe(
        "user-1",
      );
      expect(secondStorage.boundAccountPreferences()?.accountId).toBe("user-1");
    });
    expect(secondStaging.readStagedWorktreeIntent(stagingKey)).toEqual(
      stagingIntent,
    );
    // The pick made before this window installed A lands in A's record.
    await vi.waitFor(async () => {
      expect(JSON.stringify(await stagingRecord())).toContain(
        "/repo-failed-attempt-projection",
      );
    });
  });

  it("applies and clears a reserve-pressure event while keeping the live session", async () => {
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
    await deviceSignIn(service, host, "storage-flag-token");

    events.publish?.(true);
    expect(useAuthStore.getState().signInStorageLow).toBe(true);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "storage-flag-token",
    );

    events.publish?.(false);
    expect(useAuthStore.getState().signInStorageLow).toBe(false);
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("refreshes and refetches when a running desktop session predates tracking", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    fixture.restoreFetch();
    const seenSessionBearers: string[] = [];
    const seenRefreshBodies: unknown[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        const bearer = init?.headers?.Authorization ?? "";
        seenSessionBearers.push(bearer);
        if (bearer === "Bearer legacy-token") {
          return okWithSessions([]);
        }
        return okWithSessions([
          {
            familyId: "family-desktop",
            clientKind: "desktop",
            displayLabel: "Desktop app",
            platform: "macOS",
            appVersion: null,
            location: null,
            createdAt: "2026-07-30T10:00:00.000Z",
            lastSeenAt: "2026-07-30T10:00:00.000Z",
            revoked: false,
            revokedAt: null,
            revokedBy: null,
            current: true,
          },
        ]);
      }
      if (url === REFRESH_URL) {
        const body: unknown =
          typeof init?.body === "string" ? JSON.parse(init.body) : null;
        seenRefreshBodies.push(body);
        return okWithRefreshToken("tracked-token");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const response = await service.fetchUserSessions(liveQuerySignal());

    expect(response?.sessions).toEqual([
      expect.objectContaining({
        familyId: "family-desktop",
        clientKind: "desktop",
        current: true,
      }),
    ]);
    expect(seenSessionBearers).toEqual([
      "Bearer legacy-token",
      "Bearer tracked-token",
    ]);
    expect(seenRefreshBodies).toEqual([
      { refreshToken: "legacy-refresh", clientKind: "desktop" },
    ]);
  });

  it("does not repeat the repair refresh on a later poll when the session still cannot be identified", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    fixture.restoreFetch();
    const seenSessionBearers: string[] = [];
    const refreshCalls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        seenSessionBearers.push(init?.headers?.Authorization ?? "");
        // Simulates a session that never becomes identifiable: every list,
        // including one right after a repair refresh, comes back empty.
        return okWithSessions([]);
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken(`repaired-${refreshCalls.length}`);
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    // First poll: repair is attempted once, then the unrepaired listing
    // still surfaces the error so the caller/UI can report the problem.
    await expect(service.fetchUserSessions(liveQuerySignal())).rejects.toThrow(
      "Couldn't register this signed-in session yet.",
    );
    expect(refreshCalls).toHaveLength(1);

    // A later poll (every 30s, or on window focus) with the SAME
    // now-current bearer must not re-spend another refresh rotation or
    // throw indefinitely; it returns the unidentified listing instead.
    await expect(service.fetchUserSessions(liveQuerySignal())).resolves.toEqual(
      {
        sessions: [],
      },
    );
    expect(refreshCalls).toHaveLength(1);
    expect(seenSessionBearers).toEqual([
      "Bearer legacy-token",
      "Bearer repaired-1",
      "Bearer repaired-1",
    ]);
  });

  it("does not spend the repair refresh rotation for a read cancelled while the list is in flight", async () => {
    // Identity fencing cannot cover this on its own: a revoke invalidating the
    // panel query, an unmount, or a focus refetch superseding the 30s poll all
    // leave the SAME account signed in, so every authority check still passes.
    // Only the query's signal says nobody is waiting - and the repair below
    // spends a single-use, cross-process refresh rotation.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "legacy-token", refreshToken: "legacy-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    fixture.restoreFetch();
    const listRequest = createDeferredResponse();
    const refreshCalls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        return listRequest.promise;
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken("repaired-1");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const controller = new AbortController();
    const pending = service.fetchUserSessions(controller.signal);
    controller.abort();

    // The listing lands needing repair - an empty list for a pre-tracking
    // credential is exactly the shape that would otherwise rotate.
    listRequest.resolve(await okWithSessions([]));

    await expect(pending).rejects.toThrow();
    expect(refreshCalls).toEqual([]);
  });

  it("refuses all three link-login calls from an unverified session WITHOUT reaching the runner host", async () => {
    vi.useFakeTimers();
    // These three arrived with OSS `main`, where `this.currentBearer !== null`
    // WAS a correct verdict check: on main a present bearer is a confirmed one,
    // because no state existed in which a bearer is present and unconfirmed.
    // `unverified` is precisely that state, so this branch's own change
    // falsified main's gate rather than main failing to meet a new policy.
    //
    // Two of the three are the APPROVAL side of linking another device to the
    // account. An unconfirmed bearer here does not leak a read - it admits a
    // new device. A token revoked an hour ago satisfies a non-null check.
    //
    // Asserted on the MECHANISM: the runner-host method must never be called.
    // Asserting only the returned `kind` would still pass if a future refactor
    // called the host and discarded its answer, which is the egress this exists
    // to prevent.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stored-token", refreshToken: "stored-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn unreachable")),
    );

    await startWithRetriesElapsed(service);
    expect(useAuthStore.getState().status).toBe("unverified");
    // Non-vacuity: the session really does hold a bearer, so a non-null check
    // would have passed and these refusals are not "there was nothing to send".
    expect(service.getCurrentSessionSnapshot().token).toBe("stored-token");

    const mintSpy = vi.spyOn(host, "mintLinkLoginCode");
    const statusSpy = vi.spyOn(host, "linkLoginStatus");
    const respondSpy = vi.spyOn(host, "respondLinkLogin");

    const mint = await service.mintLinkLoginCode(liveQuerySignal());
    const linkStatus = await service.fetchLinkLoginStatus(
      "code-1",
      liveQuerySignal(),
    );
    const respond = await service.respondLinkLogin("code-1", true);

    // THE MECHANISM FIRST, so a red names it. Ablating the gate makes these
    // calls reach the host, and the returned kind changes too - if the kind
    // assertions came first the red would say "network-error, expected
    // unauthorized", which is a true statement about a downstream effect and
    // not the sentence this test is named after.
    expect(mintSpy).not.toHaveBeenCalled();
    expect(statusSpy).not.toHaveBeenCalled();
    expect(respondSpy).not.toHaveBeenCalled();
    // ...and the refusal is the documented one, so a future refactor that
    // reaches the host and discards its answer fails on the spies above rather
    // than passing on these.
    expect(mint).toEqual({ kind: "unauthorized" });
    expect(linkStatus).toEqual({ kind: "unauthorized" });
    expect(respond).toEqual({ kind: "unauthorized" });
    // Reading from an unverified session must not itself change it.
    expect(useAuthStore.getState().status).toBe("unverified");
  });

  it("does not spend the repair refresh rotation when fetchUserSessions is read from an unverified (no-verdict) session", async () => {
    vi.useFakeTimers();
    // `unverified` holds a REAL bearer read off disk - the whole point of
    // the local-admission ticket - so `captureLiveSessionAuthority()` (and
    // `isLiveSessionAuthority`) return non-null/true here exactly as they do
    // once signed in: nothing downstream of `cloudBearer()`'s gate can tell
    // the difference on its own. `fetchUserSessions` begins with
    // `this.cloudBearer() === null` for exactly this reason - without it, a
    // Devices & Sessions panel poll (every 30s) reached while `unverified`
    // would fall through to the SAME repair path a signed-in reader hits
    // (see "refreshes and refetches when a running desktop session predates
    // tracking" above), spending a single-use `/api/v3/auth/refresh`
    // rotation that belongs to the recovery loop's own backoff.
    //
    // Asserted on the SPEND itself (a spy on the mock's own `rotate`, the
    // exact seam `AuthTokenStore.rotate` / `forceRefreshExpectedSession`
    // call through) rather than on an absence of some downstream effect -
    // a fetch count can read zero for an unrelated reason, but this spy
    // is wired to the one function a locked rotate can possibly reach.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stored-token", refreshToken: "stored-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() =>
      Promise.reject(new Error("authn unreachable")),
    );

    await startWithRetriesElapsed(service);
    expect(useAuthStore.getState().status).toBe("unverified");

    fixture.restoreFetch();
    const rotateSpy = vi.spyOn(host.tokenStore, "rotate");
    const sessionsRequests: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        sessionsRequests.push(String(init?.headers?.Authorization));
        // The exact response shape that - from a SIGNED-IN reader - drives
        // the repair path straight into a rotate (see the sibling tests
        // above): no identified current session in the list.
        return okWithSessions([]);
      }
      if (url === REFRESH_URL) {
        // Reachable ONLY through a spent rotation. Answering it at all
        // would let a broken gate pass by accident (a bearer-less caller
        // could never reach this URL either way) - the `rotateSpy`
        // assertion below is what actually pins the gate.
        return okWithRefreshToken("must-not-be-minted");
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    // Settle the promise WITHOUT asserting on how it settled, so the spy
    // assertion below is the first thing that can fail. Ablate the gate and
    // production reaches the repair path, spends the rotate, and then throws
    // ("Couldn't register this signed-in session yet.") - so an
    // `await expect(...).rejects` here would report the THROW as the red, one
    // step downstream of the sentence this test is named after. Worse, it
    // would be a false red on correct code: the green path never reaches that
    // throw, so asserting a rejection would fail on a tree with no defect.
    let threw = false;
    const result = await service
      .fetchUserSessions(liveQuerySignal())
      .catch(() => {
        threw = true;
        return null;
      });

    // THE MECHANISM: the single-use refresh rotation was never spent. First,
    // so the ablation's red names this and not the throw behind it.
    expect(rotateSpy).not.toHaveBeenCalled();
    // ...and the green path really does return rather than throwing, so the
    // `catch` above can never hide a regression into that repair path.
    expect(threw).toBe(false);
    expect(result).toBeNull();
    // The list read itself never went out either - `unverified` holds no
    // verdict to read a session list FOR.
    expect(sessionsRequests).toEqual([]);
    // Reading from an unverified session must not itself change it.
    expect(useAuthStore.getState().status).toBe("unverified");
  });

  it("rotates the live lease in place when a snapshot re-signs-in the SAME user", async () => {
    // "Same user => same context object" is load-bearing beyond this file:
    // the remote-session cache keys its auth epoch on the lease SOURCE, and
    // stream owners do not rebuild transports on a same-user event. Minting a
    // fresh context here would retire the epoch under every live remote
    // session while its holders keep using it, then duplicate the physical
    // connection on the next acquire. The cross-window snapshot projection is
    // one of the two paths that used to sidestep the same-user rotate.
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "user-1-token");

    const provider = service.getRequestContextProvider();
    const contextBefore = provider.current();
    expect(contextBefore).not.toBeNull();

    // The desktop windows-bridge projection: a sibling window signed in and
    // pushed its persisted snapshot. Same user, newer token.
    await service.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: "user-1-newer-token",
      profile: {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      contextMetadata: null,
      signedOutCause: null,
    });
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "user-1-newer-token",
    );

    // The SAME context object carries on with the rotated bearer - not an
    // aborted predecessor plus a freshly-minted successor.
    expect(provider.current()).toBe(contextBefore);
  });

  it("drops an account A session-list response that resolves after account B replaces it", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "account-a-token");

    const initialList = createDeferredResponse();
    let initialListCalls = 0;
    const seenSessionBearers: string[] = [];
    const refreshCalls: string[] = [];
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === SESSIONS_URL) {
        initialListCalls += 1;
        seenSessionBearers.push(init?.headers?.Authorization ?? "");
        return initialList.promise;
      }
      if (url === REFRESH_URL) {
        refreshCalls.push(String(init?.headers?.Authorization));
        return okWithRefreshToken("unexpected-account-a-rotation");
      }
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer account-b-token"
      ) {
        return okWithProfileForUser("user-2");
      }
      return status(500);
    });

    const staleList = service.fetchUserSessions(liveQuerySignal());
    await vi.waitFor(() => {
      expect(initialListCalls).toBe(1);
    });

    const generationBeforeProjection = service.getIdentityGeneration();
    service.applyExternalSession(
      externalSessionForUser("user-2", "account-b-token"),
    );
    expect(service.getIdentityGeneration()).toBe(generationBeforeProjection);
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");

    initialList.resolve(await okWithSessions([]));

    await expect(staleList).resolves.toBeNull();
    expect(seenSessionBearers).toEqual(["Bearer account-a-token"]);
    expect(refreshCalls).toEqual([]);
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    const stored = await host.tokenStore.get();
    expect(stored?.token).toBe("account-a-token");
    expect(stored?.user.id).toBe("user-1");
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("drops a repaired account A session-list response after account B replaces it", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const repairedList = createDeferredResponse();
    const refreshResponse = createDeferredResponse();
    const seenSessionBearers: string[] = [];
    const seenRefreshTokens: string[] = [];
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(
      repairedRaceFetch(
        repairedList,
        refreshResponse,
        seenSessionBearers,
        seenRefreshTokens,
      ),
    );

    const staleList = service.fetchUserSessions(liveQuerySignal());
    await vi.waitFor(() => {
      expect(seenRefreshTokens).toEqual(["account-a-refresh"]);
    });

    refreshResponse.resolve(
      await okWithRefreshToken("account-a-rotated-token"),
    );
    await vi.waitFor(() => {
      expect(seenSessionBearers).toEqual([
        "Bearer account-a-token",
        "Bearer account-a-rotated-token",
      ]);
    });

    await service.signOut();
    await deviceSignIn(service, host, "account-b-token");
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");

    repairedList.resolve(
      await okWithSessions([
        {
          familyId: "account-a-family",
          clientKind: "desktop",
          displayLabel: "Account A desktop",
          platform: "macOS",
          appVersion: null,
          location: null,
          createdAt: "2026-07-30T10:00:00.000Z",
          lastSeenAt: "2026-07-30T10:00:00.000Z",
          revoked: false,
          revokedAt: null,
          revokedBy: null,
          current: true,
        },
      ]),
    );

    await expect(staleList).resolves.toBeNull();
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    const stored = await host.tokenStore.get();
    expect(stored?.token).toBe("account-b-token");
    expect(stored?.user.id).toBe("user-2");
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it("does not drive auth transitions when disposed during startup validation", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const deferred = createDeferredResponse();
    fixture.restoreFetch = installFetch(() => deferred.promise);

    const startPromise = service.start();
    service.dispose();
    deferred.resolve(new Response(null, { status: 401 }));

    await expect(startPromise).resolves.toBeUndefined();
    expect(useAuthStore.getState().status).toBe("signed-out");
  });

  it("publishes a live RequestContext through getRequestContextProvider() after sign-in", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const provider = service.getRequestContextProvider();
    const ctx = provider.current();
    expect(ctx).not.toBeNull();
    expect(ctx?.identity.userId).toBe("user-1");
    expect(ctx?.credentials.getBearerToken()).toBe("persisted-token");
    expect(ctx?.origin).toBe("renderer");
  });

  it("emits null on the provider when the user signs out", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const events: Array<string | null> = [];
    service
      .getRequestContextProvider()
      .onChange((ctx) => events.push(ctx?.identity.userId ?? null));

    await service.signOut();

    expect(service.getRequestContextProvider().current()).toBeNull();
    expect(events).toContain(null);
  });

  it("rotates the active context's credential lease in place on same-user refresh (no provider re-emit)", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "old-token");

    const provider = service.getRequestContextProvider();
    const ctxBefore = provider.current();
    expect(ctxBefore).not.toBeNull();

    const reemits: Array<string | null> = [];
    provider.onChange((ctx) => reemits.push(ctx?.identity.userId ?? null));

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

    const ctxAfter = provider.current();
    expect(ctxAfter).toBe(ctxBefore);
    expect(ctxAfter?.credentials.getBearerToken()).toBe("rotated-token");
    expect(reemits).toEqual([]);
    expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
  });

  it("proactively refreshes the bearer on OS resume when the token is inside the lead window", async () => {
    const { service, host } = makeService();
    // 5m of life left → inside the ~10m proactive lead window. During a sleep
    // the scheduler's monotonic timer is frozen, so without a wake hook this
    // bearer would rot; the OS resume signal must drive an immediate refresh.
    const nearExpiry = jwtExpiringInMs(5 * 60_000, undefined);
    await host.tokenStore.signIn(
      { token: nearExpiry, refreshToken: `${nearExpiry}-refresh` },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(nearExpiry);

    const provider = service.getRequestContextProvider();
    const ctxBefore = provider.current();
    const rotated = jwtExpiringInMs(4 * 60 * 60_000, undefined);
    const refreshAuth: string[] = [];
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshAuth.push(String(init?.headers?.Authorization));
        return okWithRefreshToken(rotated);
      }
      return okWithProfile();
    });

    // Electron powerMonitor resume bridged through the runner host.
    host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });

    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe(rotated);
    });
    expect(refreshAuth).toEqual([`Bearer ${nearExpiry}`]);
    // Same-user rotation mutates the existing context's lease in place.
    expect(provider.current()).toBe(ctxBefore);
    expect(provider.current()?.credentials.getBearerToken()).toBe(rotated);
  });

  it("does not refresh on OS resume when the bearer is still well within its TTL", async () => {
    const { service, host } = makeService();
    const farExpiry = jwtExpiringInMs(4 * 60 * 60_000, undefined);
    await host.tokenStore.signIn(
      { token: farExpiry, refreshToken: `${farExpiry}-refresh` },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    expect(service.getCurrentSessionSnapshot().token).toBe(farExpiry);

    let refreshed = false;
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshed = true;
        return okWithRefreshToken(jwtExpiringInMs(4 * 60 * 60_000, undefined));
      }
      return okWithProfile();
    });

    host.emitSystemResumed({ backgroundedForMs: null, screenLocked: false });
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
    expect(refreshed).toBe(false);
    expect(service.getCurrentSessionSnapshot().token).toBe(farExpiry);
  });

  it("aborts the current context and emits null on cross-user revalidation", async () => {
    const { service, host } = makeService();
    await service.start();
    await deviceSignIn(service, host, "user-1-token");

    const provider = service.getRequestContextProvider();
    const ctxA = provider.current();
    expect(ctxA?.identity.userId).toBe("user-1");

    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => okWithProfileForUser("user-2"));

    await service.revalidateCurrentContext();

    expect(ctxA?.isAborted).toBe(true);
    expect(provider.current()?.identity.userId).toBe("user-2");
  });

  it("refreshes a persisted token when startup validation rejects before signing out", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "expired-token", refreshToken: "expired-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const calls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer expired-token"
      ) {
        return status(401);
      }
      if (
        url === REFRESH_URL &&
        init?.headers?.Authorization === "Bearer expired-token"
      ) {
        return okWithRefreshToken("refreshed-token");
      }
      if (
        url === NEGOTIATED_VALIDATION_URL &&
        init?.headers?.Authorization === "Bearer refreshed-token"
      ) {
        return okWithProfile();
      }
      return status(500);
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("refreshed-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("refreshed-token", "refreshed-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    // collapseConsecutiveCalls: rotate's self-write may schedule a reconcile
    // validate (same URL as the post-rotate revalidate) that is a no-op adopt.
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);
  });

  it("surfaces session-expired on refresh-rejected but keeps the credentials file", async () => {
    // Startup validation gets a transient 5xx: NO verdict, so nothing is
    // spent and no terminal error is claimed - the recovery loop waits for a
    // real answer. Once validation actually REJECTS, the tick runs the locked
    // rotate; its refresh 401 is the genuine session-expired.
    // Virtualize so the auth-boundary retry budget is not real wall-clock.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale-token", refreshToken: "stale-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const calls: string[] = [];
    let validationAnswers = false;
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return validationAnswers ? status(401) : status(500);
      }
      if (url === REFRESH_URL) {
        return status(401);
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;

    // No verdict yet: the local plane is admitted but NOT expired, and zero
    // refresh spends.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getLastError()).toBeNull();
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);
    expect(
      calls.filter((call) => call === `GET ${NEGOTIATED_VALIDATION_URL}`),
    ).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);

    // Validation comes back with a definitive 401: the recovery tick rotates,
    // the refresh is rejected outright, and THAT is session-expired.
    validationAnswers = true;
    await vi.advanceTimersByTimeAsync(1_000);

    // The CLOUD session is over - hence the session-expired copy - but the
    // credentials file is kept, so the identity that names this machine's
    // local epics survives and the local plane is held rather than torn down.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("stale-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    // Automatic failures never destroy the shared file.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale-token", "stale-token-refresh"),
    );
    expect(calls.filter((call) => call === `POST ${REFRESH_URL}`)).toHaveLength(
      1,
    );
  });

  it("says signed-out-everywhere, not expired, when the refresh reject is the user's own epoch revoke", async () => {
    // Same hold, same recovery, same kept file as the expiry case above: a
    // "sign out everywhere" is a verdict about tokens. What differs is the
    // copy, and the copy needs the `revocation_scope` authn stamps on that
    // 401 to travel from the refresh spend, through the mutation and rotate
    // results, to here - where it used to be collapsed into the outcome
    // string and lost.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale-token", refreshToken: "stale-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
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

    await service.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getLastError()).toBe(AUTH_ERROR_SIGNED_OUT_EVERYWHERE);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale-token", "stale-token-refresh"),
    );
  });

  it("holds the local plane with session-expired when validation rejects with 401 on start()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "revoked-token", refreshToken: "revoked-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => status(401));

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("revoked-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("revoked-token", "revoked-token-refresh"),
    );
    // E10: authn REJECTED this credential (a token rejection, not silence),
    // so the share-refusal toast must say "sign in again" rather than "check
    // your connection".
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");
  });

  it("HOLDS the local plane when validation rejects with 404 on start() - the account is gone, the epics on this disk are not", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      {
        token: "missing-user-token",
        refreshToken: "missing-user-token-refresh",
      },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    // authn's own answer for a missing user row: `UserNotFoundError` through
    // its error handler, `{ statusCode, error }` on the body. The refresh's
    // account verdict requires that envelope; a bare 404 is what anything
    // other than authn answers on the URL and classifies as an outage.
    fixture.restoreFetch = installFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ statusCode: 404, error: "User not found" }),
          { status: 404, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    await service.start();

    // authn answers 404 when `getUser()` throws `UserNotFoundError` - the
    // account row is gone - so this is a verdict about the ACCOUNT, and it is
    // classified `refresh-rejected-account` rather than collapsed in with the
    // token rejections. What that classification DOES is a product ruling, and
    // the ruling is to hold: gating the renderer here is unenforceable, because
    // the host serves local-homed epics with zero `/api/v3/user` calls and the
    // CLI reads the same files, so refusing to render them deletes nothing and
    // inconveniences only the legitimate owner.
    expect(useAuthStore.getState().status).toBe("unverified");
    // TERMINAL, not an expiry - re-authenticating as the same account cannot
    // succeed, so the copy must not say "sign in again". This error is what
    // `SignInErrorMessage` and the toast bridge render under `unverified`; both
    // were keyed on `signed-out` until this arm started holding.
    expect(service.getLastError()).toBe(AUTH_ERROR_ACCOUNT_UNAVAILABLE);
    // The FILE survives regardless: only an explicit user sign-out destroys
    // credentials, and a status code is not corroboration enough
    // to delete machine-shared state on the server's behalf.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("missing-user-token", "missing-user-token-refresh"),
    );
    // E10: this is the ACCOUNT rejection, not a token rejection - the
    // share-refusal toast reads `lastError` (via this latch) to say "this
    // account is no longer available" rather than "sign in again", which
    // would invite a retry that cannot ever succeed.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe(
      "account-unavailable",
    );
  });

  it("holds the local plane when a 200 response has no usable profile on start()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "profileless-token", refreshToken: "profileless-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    // Access validate rejects (unparseable profile); rotate's refresh also
    // gets `{}` → rejected → refresh-rejected → session-expired, file kept.
    fixture.restoreFetch = installFetch(() => ok());

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("profileless-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("profileless-token", "profileless-token-refresh"),
    );
  });

  it("treats a 200 response with no usable profile as sign-in-failed on the device-poll path", async () => {
    const { service, host } = makeService();
    await service.start();
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => ok());

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "callback-token",
      refreshToken: "callback-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    });
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("admits the local plane (file kept, no session-expired) when startup stays offline", async () => {
    // Transient refresh-network does not destroy the file and does not claim
    // a dead credential (H1).
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "offline-token", refreshToken: "offline-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const calls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      calls.push(
        `${init?.method ?? "GET"} ${typeof input === "string" ? input : String(input)}`,
      );
      return Promise.reject(new Error("offline"));
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("offline-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("offline-token", "offline-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    // E10: authn was never REACHED (as opposed to the 401/404 rejections
    // above), so the share-refusal toast keeps the "check your connection"
    // advice.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
    // Offline startup never reaches the refresh: a validation with NO verdict
    // does not authorize a spend (only a REJECTED one does), so the whole
    // offline window costs zero refresh generations.
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
    ]);

    // The anti-latch: a transient startup failure arms the recovery loop
    // rather than parking signed-out until an app restart. The next tick
    // re-runs the validate cycle.
    const callsBefore = calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    expect(calls.length).toBeGreaterThan(callsBefore);
  });

  it("reconcile hands an expired-but-present file to the recovery loop, which rotates it in", async () => {
    // A sibling wrote (or left) a file whose access token has expired past its
    // 4h TTL while its 30d refresh token is perfectly good. The watcher-driven
    // reconcile must not latch signed-out over it: it hands off to the
    // recovery loop, whose locked rotate mints a fresh pair and signs in.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-out");

    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const bearer = init?.headers?.Authorization ?? "";
      if (url === NEGOTIATED_VALIDATION_URL) {
        return bearer === "Bearer rotated-fresh-token"
          ? okWithProfile()
          : status(401);
      }
      if (url === REFRESH_URL) {
        return okWithRefreshToken("rotated-fresh-token");
      }
      return status(500);
    });

    // The sibling's write lands: file present, access token expired.
    await host.tokenStore.signIn(
      { token: "expired-file-token", refreshToken: "good-refresh-token" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    // Let the reconcile settle: validate 401 -> recovery scheduled.
    await vi.advanceTimersByTimeAsync(0);
    // HOLDS rather than clearing. The rejection is a verdict about the FILE's
    // token; the identity it names is still on disk, so the plane is held while
    // the recovery loop owns the rotate. Clearing here used to sign out a window
    // that was working offline on a different bearer entirely.
    expect(useAuthStore.getState().status).toBe("unverified");

    // First recovery tick: validate 401 -> locked rotate -> fresh pair -> in.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe(
      "rotated-fresh-token",
    );
    expect((await host.tokenStore.get())?.token).toBe("rotated-fresh-token");
  });

  it("recovers the stored session once authn becomes reachable again", async () => {
    // The RCA headline case: the app boots while its authn is still coming up
    // (or a sibling dev slot owns the file and this slot's backend lags). The
    // transient failure must not latch - when authn answers, the recovery
    // loop re-validates and signs back in with no user action.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "late-authn-token", refreshToken: "late-authn-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    let reachable = false;
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (!reachable) {
        return Promise.reject(new Error("connection refused"));
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return okWithProfile();
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    // First recovery tick fires after the initial 1s backoff.
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("late-authn-token");
    expect(service.getLastError()).toBeNull();
    // E10: `applySignedIn` clears the latch through the same setter that
    // mirrors it into the store, and the setter's "not rejected" branch
    // always writes `unreachable` - not because authn was necessarily
    // unreachable a moment ago, but because a live verdict retires whatever
    // caused the LAST loss, and `unreachable` is what the mirror falls back
    // to once the latch is open. Its value stops mattering the moment the
    // status leaves `unverified`; it is asserted here for exactly that
    // reason - a future regression could leave a stale `session-rejected`
    // sitting under a `signed-in` status with nothing else to catch it.
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
  });

  it("E10: a credential rejection's cloudVerdictLoss survives clearLastError and clears only on a later sign-in", async () => {
    // The toast bridge clears the transient `lastError` right after showing
    // it (`auth-session-expired-toast-bridge.tsx`) - if `cloudVerdictLoss`
    // rode along with that clear, a share attempt minutes later would have
    // lost the one fact the unverified-share toast needs.
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "revoked-token", refreshToken: "revoked-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => status(401));

    await service.start();
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");

    service.clearLastError();
    expect(service.getLastError()).toBeNull();
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("session-rejected");

    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => okWithProfile());
    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "fresh-token",
      refreshToken: "fresh-token-refresh",
    });
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("fresh-token");
    });

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(useAuthStore.getState().cloudVerdictLoss).toBe("unreachable");
  });

  it("never resurrects a session deleted while the recovery tick's identity probe was in flight", async () => {
    // Another dev slot signs out. That deletes the SHARED file for the whole
    // machine (by design), and it reaches this process through the watcher -
    // which deliberately does not touch `identityGeneration`, and installs no
    // bearer. So every fence a recovery tick holds is still "current" when its
    // `/user` call returns valid (the token stays valid server-side for hours
    // after the local file is gone). Without a file re-check the tick would
    // sign the UI back in with no later event to correct it.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "doomed-token", refreshToken: "doomed-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    fixture.restoreFetch();
    let reachable = false;
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (!reachable) {
        return Promise.reject(new Error("connection refused"));
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        // The delete lands while this very probe is in flight.
        void host.tokenStore.delete(undefined);
        return okWithProfile();
      }
      return status(500);
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    // Authn was unreachable, so the local plane is admitted against the
    // identity still on disk at this point.
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    await vi.advanceTimersByTimeAsync(1_000);
    // The probe came back VALID, but the file was deleted while it was in
    // flight, so the tick must not promote this to a real session. It is
    // `signed-out` rather than still-`unverified` because the delete also
    // reached the watcher, and a reconcile that reads an absent file RETIRES
    // the local plane: that plane is held on behalf of an identity ON DISK,
    // and there is no longer one.
    expect(useAuthStore.getState().status).toBe("signed-out");

    // And it settles instead of spinning: the next tick reads an absent file.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useAuthStore.getState().status).toBe("signed-out");
  });

  it("does not burn refresh generations while identity validation is unreachable but refresh works", async () => {
    // A half-reachable authn: /user unreachable, /auth/refresh alive. A
    // validation with no verdict must NEVER authorize a spend - otherwise
    // every recovery tick would rotate a fresh pair it can never validate,
    // burning one refresh generation per backoff step.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "half-reach-token", refreshToken: "half-reach-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    fixture.restoreFetch();
    let refreshCalls = 0;
    let userReachable = false;
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okWithRefreshToken(`minted-${refreshCalls}`);
      }
      if (url === NEGOTIATED_VALIDATION_URL && userReachable) {
        return okWithProfile();
      }
      return Promise.reject(new Error("user probe down"));
    });

    const start = service.start();
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    await start;
    expect(useAuthStore.getState().status).toBe("unverified");

    // Several recovery ticks with /user still down: zero refresh spends.
    for (let tick = 0; tick < 4; tick += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
    }
    expect(refreshCalls).toBe(0);
    expect(useAuthStore.getState().status).toBe("unverified");

    // The probe recovers: the next tick adopts the stored pair AS-IS.
    userReachable = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("half-reach-token");
    expect(refreshCalls).toBe(0);
  });

  it("an in-flight recovery rotate stands down when the watcher adopts a newer session", async () => {
    // While a recovery tick's locked rotate is in flight, another slot can
    // sign a DIFFERENT user in; the watcher adopts that session without
    // bumping the identity generation. The stale tick must stand down for the
    // live bearer - never project its own outcome (here: session-expired)
    // over user B's freshly-adopted session.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();

    fixture.restoreFetch();
    const deferredRefresh = createDeferredResponse();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const bearer = init?.headers?.Authorization ?? "";
      if (url === REFRESH_URL) {
        return deferredRefresh.promise;
      }
      if (url === NEGOTIATED_VALIDATION_URL) {
        return bearer === "Bearer user-b-token"
          ? okWithProfileForUser("user-b")
          : status(401);
      }
      return status(500);
    });

    // A sibling leaves an expired user-a file; reconcile hands it to recovery.
    await host.tokenStore.signIn(
      { token: "expired-a-token", refreshToken: "user-a-refresh" },
      { id: "user-a", email: "a@example.com", name: "A" },
    );
    await vi.advanceTimersByTimeAsync(0);
    // Held, not cleared - same reason as the sibling reconcile test above.
    expect(useAuthStore.getState().status).toBe("unverified");

    // Recovery tick: validate 401 -> locked rotate -> refresh HANGS in flight.
    await vi.advanceTimersByTimeAsync(1_000);

    // While it hangs, another slot signs user B in; the watcher adopts it.
    await host.tokenStore.signIn(
      { token: "user-b-token", refreshToken: "user-b-refresh" },
      { id: "user-b", email: "b@example.com", name: "B" },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");

    // The stale tick's refresh finally answers - REJECTED. It must stand
    // down for the live session, not surface session-expired over it.
    deferredRefresh.resolve(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("user-b-token");
    expect(service.getLastError()).toBeNull();
  });

  it("a store fault during a live rotate arms recovery and a later tick restores the session", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "live-token", refreshToken: "live-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-in");

    // Virtualize after the signed-in subject exists (deviceless here, but the
    // suite convention keeps real-timer setup out of fake time).
    vi.useFakeTimers();
    fixture.restoreFetch();
    let healthy = false;
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === NEGOTIATED_VALIDATION_URL && healthy) {
        return okWithProfile();
      }
      return status(401);
    });
    const rotateSpy = vi
      .spyOn(host.tokenStore, "rotate")
      .mockRejectedValue(new Error("EIO: credentials store unreadable"));

    // Reactive revalidation: 401 -> locked rotate -> the STORE faults.
    const outcome = await service.revalidateCurrentContext();
    expect(outcome?.kind).toBe("rejected");
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);

    // The fault heals; the armed recovery tick re-reads the intact file and
    // restores the session - clearing the stale store-unavailable error.
    rotateSpy.mockRestore();
    healthy = true;
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("live-token");
    expect(service.getLastError()).toBeNull();
  });

  it("a failed interactive attempt hands back to recovery when the committed session is unverified", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "recover-me-token", refreshToken: "recover-me-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    vi.spyOn(host, "validateAuthTokenIdentity").mockResolvedValueOnce({
      kind: "network-error",
    });
    vi.useFakeTimers();
    await service.start();
    expect(useAuthStore.getState().status).toBe("unverified");
    const startSpy = vi
      .spyOn(host.deviceFlow, "start")
      .mockRejectedValue(new Error("device backend gone"));

    await service.signIn();
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("recover-me-token");
    expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);

    // The re-armed recovery loop verifies the retained session.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("recover-me-token");
    expect(service.getLastError()).toBeNull();
    startSpy.mockRestore();
  });

  it("a file event that cannot be validated while signed out still arms recovery", async () => {
    // The watcher fires for an externally-written session exactly while authn
    // is briefly unreachable. Authn recovering writes no new file event, so
    // dropping this one would leave the app signed out forever - reconcile
    // must hand the adoption to the recovery loop instead.
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    expect(useAuthStore.getState().status).toBe("signed-out");

    fixture.restoreFetch();
    let reachable = false;
    fixture.restoreFetch = installFetch(() =>
      reachable ? okWithProfile() : Promise.reject(new Error("authn down")),
    );

    await host.tokenStore.signIn(
      { token: "appearing-token", refreshToken: "appearing-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }
    expect(useAuthStore.getState().status).toBe("unverified");

    reachable = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getCurrentSessionSnapshot().token).toBe("appearing-token");
  });

  it("keeps stored credentials when startup user lookup fails closed and refresh is transient", async () => {
    vi.useFakeTimers();
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      {
        token: "fail-closed-token",
        refreshToken: "fail-closed-token-refresh",
      },
      { ...DEFAULT_IDENTITY },
    );
    fixture.restoreFetch();
    const calls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return status(401);
      }
      if (url === REFRESH_URL) {
        return status(503);
      }
      return status(500);
    });

    const start = service.start();
    await start;

    // The refresh was TRANSIENT (503), so no verdict is held and no dead
    // credential is claimed - the local plane is admitted meanwhile.
    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("fail-closed-token");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("fail-closed-token", "fail-closed-token-refresh"),
    );
    expect(service.getLastError()).toBeNull();
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
    ]);

    // Transient refresh (503) arms the recovery loop - the next tick retries
    // the validate+rotate cycle instead of latching signed-out.
    const callsBefore = calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.length).toBeGreaterThan(callsBefore);
  });

  it("surfaces session-expired (file kept) when startup user lookup and refresh are genuinely rejected", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "rejected-token", refreshToken: "rejected-token-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    fixture.restoreFetch();
    const calls: string[] = [];
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === NEGOTIATED_VALIDATION_URL) {
        return status(401);
      }
      if (url === REFRESH_URL) {
        return status(401);
      }
      return status(500);
    });

    await service.start();

    expect(useAuthStore.getState().status).toBe("unverified");
    expect(service.getCurrentSessionSnapshot().token).toBe("rejected-token");
    // `refresh-rejected` is terminal for the CLOUD session (session-expired
    // copy), but only an explicit sign-out destroys the credentials file - so
    // the pair survives for a later re-auth (H1), and with it the
    // identity the local plane is held against.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("rejected-token", "rejected-token-refresh"),
    );
    expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(collapseConsecutiveCalls(calls)).toEqual([
      `GET ${NEGOTIATED_VALIDATION_URL}`,
      `POST ${REFRESH_URL}`,
    ]);
  });

  it("opens the device verification page and flips to signing-in on signIn()", async () => {
    const { service, host } = makeService();
    await service.start();

    await service.signIn();

    // signIn() now runs the device flow directly: it starts the main-process
    // authorize+poll and opens the pre-filled verification page (not a redirect
    // sign-in URL).
    expect(host.deviceFlow.startCalls).toBe(1);
    expect(host.openedExternalLinks).toEqual([
      MOCK_DEVICE_VERIFICATION_URI_COMPLETE,
    ]);
    expect(useAuthStore.getState().status).toBe("signing-in");
    // Progress is surfaced (no silent spinner).
    expect(service.getDeviceProgress()?.userCode).toBe(MOCK_DEVICE_USER_CODE);
  });

  it("calls runnerHost.beginAuthAttempt() exactly once before openExternalLink(...) on signIn()", async () => {
    const { service, host } = makeService();
    await service.start();

    const calls: Array<"begin" | "open"> = [];
    const originalBegin = host.beginAuthAttempt.bind(host);
    host.beginAuthAttempt = (): void => {
      calls.push("begin");
      originalBegin();
    };
    const originalOpen = host.openExternalLink.bind(host);
    host.openExternalLink = async (url: string): Promise<void> => {
      calls.push("open");
      await originalOpen(url);
    };

    await service.signIn();

    expect(host.beginAuthAttemptCalls).toBe(1);
    expect(calls).toEqual(["begin", "open"]);
  });

  it("flips device progress to finalizing the moment the poll authorizes", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    expect(service.getDeviceProgress()?.phase).toBe("waiting-approval");

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "new-token",
      refreshToken: "new-token-refresh",
    });

    // Synchronously after the authorized result - before validation/persist
    // settle - the surface must stop claiming the approval hasn't arrived.
    expect(service.getDeviceProgress()?.phase).toBe("finalizing");

    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
    expect(service.getDeviceProgress()).toBeNull();
  });

  it("hits /api/v3/user/negotiated (NOT the legacy /api/user, and not the frozen /api/v3/user) when validating a token", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "persisted-token", refreshToken: "persisted-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    fixture.restoreFetch();
    const seenUrls: string[] = [];
    fixture.restoreFetch = installFetch((input) => {
      seenUrls.push(typeof input === "string" ? input : String(input));
      return okWithProfile();
    });

    await service.start();

    expect(seenUrls).toContain(NEGOTIATED_VALIDATION_URL);
    expect(seenUrls).not.toContain("http://localhost:5005/api/user");
    // A 200 with a usable version header off the negotiated route settles the
    // validation in one hop - the frozen recovery is never reached.
    expect(seenUrls).not.toContain(FROZEN_VALIDATION_URL);
  });

  it("validates and persists a token delivered by the device poll", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    fixture.restoreFetch();
    const validationCalls: string[] = [];
    fixture.restoreFetch = installFetch((input) => {
      validationCalls.push(typeof input === "string" ? input : String(input));
      return okWithProfile();
    });

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "new-token",
      refreshToken: "new-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("new-token");
    });
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("new-token", "new-token-refresh"),
    );
    expect(validationCalls).toContain(NEGOTIATED_VALIDATION_URL);
  });

  it("surfaces sign-in-failed (NOT session-expired) when a device-poll token is rejected by AuthnV3", async () => {
    const { service, host } = makeService();
    await service.start();
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch(() => status(401));

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "rejected-token",
      refreshToken: "rejected-token-refresh",
    });

    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    });
    expect(service.getLastError()).not.toBe(AUTH_ERROR_SESSION_EXPIRED);
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("surfaces sign-in-failed when a device-poll token validation hits a network error", async () => {
    // Auth-boundary validation retries transient failures on a bounded
    // exponential backoff. Drive those
    // windows with fake timers so the suite does not sleep real wall-clock.
    // Install before constructing the subject so any timer the service arms
    // is already virtualized (suite afterEach restores real timers).
    vi.useFakeTimers();
    const { service, host } = makeService();
    await service.start();
    fixture.restoreFetch();
    const validationCalls: string[] = [];
    fixture.restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === NEGOTIATED_VALIDATION_URL) {
        validationCalls.push(url);
      }
      return Promise.reject(new Error("offline"));
    });

    await service.signIn();
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "net-fail-token",
      refreshToken: "net-fail-token-refresh",
    });

    // Advance only the retry delays — not the device_code TTL (~600s) that
    // signIn arms as a backstop (runAllTimersAsync would fire that too).
    for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
      await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
    }

    expect(service.getLastError()).toBe(AUTH_ERROR_SIGN_IN_FAILED);
    // Exhausted the auth-boundary retry budget before the terminal failure.
    expect(validationCalls).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);
    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("clears tokenStore and resets state on signOut()", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "token", refreshToken: "token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();

    const requestStarted = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      requestStarted.resolve();
      return response.promise;
    });
    const signOut = service.signOut();
    await requestStarted.promise;
    expect(await host.tokenStore.get()).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:5005/api/v3/auth/sign-out",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: "token-refresh" }),
        redirect: "manual",
      }),
    );
    response.resolve(new Response(null, { status: 204 }));
    await signOut;
    fetchSpy.mockRestore();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(await host.tokenStore.get()).toBeNull();
  });

  it("keeps a later sign-in when server sign-out is still pending", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "old-token", refreshToken: "old-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    const requestStarted = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input) => {
      if (String(input).endsWith("/auth/sign-out")) {
        requestStarted.resolve();
        return response.promise;
      }
      return okWithProfile();
    });
    const signOut = service.signOut();
    await requestStarted.promise;
    await service.signIn();
    const saveSpy = vi.spyOn(AuthTokenStore.prototype, "signIn");
    onTestFinished(() => saveSpy.mockRestore());
    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "new-token",
      refreshToken: "new-refresh",
    });
    await vi.waitFor(() => expect(saveSpy).toHaveBeenCalled());
    response.resolve(new Response(null, { status: 204 }));
    await signOut;
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("new-token");
    });
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("new-token", "new-refresh"),
    );
  });

  it("ends only the removed session when another writer signs the account in during sign-out", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "old-token", refreshToken: "old-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    const requestStarted = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const revoked: string[] = [];
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      if (String(input).endsWith("/auth/sign-out")) {
        if (typeof init?.body === "string") revoked.push(init.body);
        requestStarted.resolve();
        return response.promise;
      }
      return okWithProfile();
    });
    const signOut = service.signOut();
    await requestStarted.promise;
    await host.tokenStore.signIn(
      { token: "cli-token", refreshToken: "cli-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    response.resolve(new Response(null, { status: 204 }));
    await signOut;

    expect(revoked).toEqual([JSON.stringify({ refreshToken: "old-refresh" })]);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("cli-token", "cli-refresh"),
    );
  });

  it("never revokes a replacement still unseen by the signing-out renderer", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "displayed-token", refreshToken: "displayed-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    const subscription = vi
      .spyOn(host.tokenStore, "subscribe")
      .mockReturnValue({ dispose: () => undefined });
    onTestFinished(() => subscription.mockRestore());
    await service.start();
    await host.tokenStore.signIn(
      { token: "replacement-token", refreshToken: "replacement-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("displayed-token");
    const requests = vi.spyOn(globalThis, "fetch");
    onTestFinished(() => requests.mockRestore());

    await expect(service.signOut()).resolves.toBe(true);

    expect(requests).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/v3/auth/sign-out"),
      expect.anything(),
    );
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("replacement-token", "replacement-refresh"),
    );
    await vi.waitFor(() =>
      expect(service.getCurrentSessionSnapshot().token).toBe(
        "replacement-token",
      ),
    );
  });

  it("keeps a backing-store replacement when sign-out finishes after revocation", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "captured-token", refreshToken: "captured-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();

    const revocationStarted = Promise.withResolvers<string>();
    const revocationResponse = Promise.withResolvers<Response>();
    fixture.restoreFetch();
    fixture.restoreFetch = installFetch((input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/v3/auth/sign-out")) {
        revocationStarted.resolve(
          typeof init?.body === "string" ? init.body : "",
        );
        return revocationResponse.promise;
      }
      return okWithProfile();
    });

    const signOut = service.signOut();
    try {
      expect(
        await Promise.race([
          revocationStarted.promise,
          signOut.then(() => null),
        ]),
      ).toBe(JSON.stringify({ refreshToken: "captured-refresh" }));
      await host.tokenStore.signIn(
        { token: "replacement-token", refreshToken: "replacement-refresh" },
        { ...DEFAULT_IDENTITY },
      );
      await vi.waitFor(() => {
        expect(service.getCurrentSessionSnapshot().token).toBe(
          "replacement-token",
        );
      });
    } finally {
      revocationResponse.resolve(new Response(null, { status: 204 }));
    }
    await expect(signOut).resolves.toBe(true);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("replacement-token", "replacement-refresh"),
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("replacement-token");
    expect(useAuthStore.getState().status).toBe("signed-in");
  });

  it.each(["network", "404", "429", "timeout", "revoked"])(
    "finishes local sign-out when the server is %s",
    async (outcome) => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "token", refreshToken: "token-refresh" },
        { ...DEFAULT_IDENTITY },
      );
      await service.start();
      vi.useFakeTimers();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        if (outcome === "network") return Promise.reject(new Error("offline"));
        if (outcome === "timeout")
          return new Promise<Response>(() => undefined);
        return Promise.resolve(new Response(null, { status: Number(outcome) }));
      });
      const completion =
        outcome === "revoked"
          ? service.prepareSessionRevocation(null).finishSignOut()
          : service.signOut();
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(completion).resolves.toBe(true);
      expect(await host.tokenStore.get()).toBeNull();
      expect(useAuthStore.getState().status).toBe("signed-out");
      if (outcome === "revoked") expect(fetchSpy).not.toHaveBeenCalled();
      else expect(fetchSpy).toHaveBeenCalledTimes(1);
      fetchSpy.mockRestore();
    },
  );

  it("does not Stop a create whose id arrives after signOut completes", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    const createAnswer = Promise.withResolvers<typeof created>();
    const createDispatched = Promise.withResolvers<void>();
    const create = vi.spyOn(host, "createSandbox").mockImplementation(() => {
      createDispatched.resolve();
      return createAnswer.promise;
    });
    const stop = vi.spyOn(host, "runSandboxVerb");
    const surfaceKey = composerSurfaceKey("auth-sign-out-late-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, undefined);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
    });
    await createDispatched.promise;

    expect(
      useStagedSandboxStore.getState().bySurface[surfaceKey]?.createdSandboxId,
    ).toBeNull();
    await expect(service.signOut()).resolves.toBe(true);
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(stop).not.toHaveBeenCalled();

    createAnswer.resolve(created);
    useStagedSandboxStore.getState().clear(surfaceKey);
    run.release();
    await run.running;

    expect(create).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  it("forwards the opt-in only for a runner that can wait for capacity", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "wake-token", refreshToken: "wake-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    const run = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      state: "starting",
      settled: false,
    });
    const args = ["sbx_1", "start", "send", 5_000] as const;
    vi.spyOn(host, "supportsCapacityWait").mockReturnValueOnce(false);
    await service.runSandboxVerb(
      "sbx_1",
      "start",
      { gesture: "send", waitForCapacity: true },
      5_000,
    );
    await service.runSandboxVerb(
      "sbx_1",
      "start",
      { gesture: "send", waitForCapacity: true },
      5_000,
    );
    expect(run.mock.calls).toEqual([
      ["wake-token", ...args],
      ["wake-token", ...args, true],
    ]);
  });

  it.each(["suspend", "stop"] as const)(
    "forwards a forced %s with answerOnceRecorded to the runner host",
    async (verb) => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "wake-token", refreshToken: "wake-refresh" },
        { ...DEFAULT_IDENTITY },
      );
      await service.start();
      const run = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
        kind: "ok",
        state: verb === "stop" ? "stopped" : "suspended",
        settled: true,
      });

      await service.runSandboxVerb(
        "sbx_1",
        verb,
        { gesture: null, answerOnceRecorded: true, force: true },
        5_000,
      );

      expect(run.mock.calls).toEqual([
        ["wake-token", "sbx_1", verb, null, 5_000, false, true, true],
      ]);
    },
  );

  it("never forwards force on a resume", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "wake-token", refreshToken: "wake-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    const run = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      state: "suspended",
      settled: true,
    });

    await service.runSandboxVerb(
      "sbx_1",
      "resume",
      { gesture: null, answerOnceRecorded: true, force: true },
      5_000,
    );

    expect(run.mock.calls).toEqual([
      ["wake-token", "sbx_1", "resume", null, 5_000, false, true],
    ]);
  });

  it("returns unauthorized when the person signs out during wake cancellation", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { ...DEFAULT_IDENTITY },
    );
    await service.start();
    const result = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const cancel = vi
      .spyOn(host, "cancelSandboxWake")
      .mockReturnValue(result.promise);

    const cancellation = service.cancelSandboxWake(
      "sbx_1",
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(cancel).toHaveBeenCalledWith(
      "outgoing-token",
      "sbx_1",
      "550e8400-e29b-41d4-a716-446655440000",
    );
    await expect(service.signOut()).resolves.toBe(true);
    result.resolve({ kind: "ok" });

    await expect(cancellation).resolves.toEqual({ kind: "unauthorized" });
  });

  it("signOut sends one Stop for a known awake create on the outgoing bearer", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      DEFAULT_IDENTITY,
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-sign-out-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await run.waiting;

    expect(
      useStagedSandboxStore.getState().bySurface[surfaceKey]?.createdSandboxId,
    ).toBe(created.accepted.sandboxId);
    expect(useStagedSandboxStore.getState().bySurface[surfaceKey]?.phase).toBe(
      "creating",
    );
    await expect(service.signOut()).resolves.toBe(true);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    useStagedSandboxStore.getState().clear(surfaceKey);
    settingsAnswer.resolve("unsupported");
    run.release();
    await run.running;

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "outgoing-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
  });

  it("signOut sends one Stop for a known awake create whose guest has never reported", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      DEFAULT_IDENTITY,
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-sign-out-unreported-guest");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => settingsAnswer.promise,
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    // The run has read its create's row awake, and the guest has never reported.
    await vi.waitFor(() => {
      expect(
        run.queryClient.getQueryData(
          sandboxListQueryOptions(service, DEFAULT_IDENTITY.id, true).queryKey,
        )?.sandboxes,
      ).toMatchObject([{ state: "awake", guestConfigured: null }]);
    });
    expect(useStagedSandboxStore.getState().bySurface[surfaceKey]?.phase).toBe(
      "creating",
    );

    await expect(service.signOut()).resolves.toBe(true);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "outgoing-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
  });

  it("still sends the sign-out Stop after another account's list read overtook this account's", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      DEFAULT_IDENTITY,
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-sign-out-overtaken-read");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => settingsAnswer.promise,
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    const own = sandboxListQueryOptions(service, DEFAULT_IDENTITY.id, true);
    await vi.waitFor(() => {
      expect(
        run.queryClient.getQueryData(own.queryKey)?.sandboxes,
      ).toMatchObject([{ state: "awake" }]);
    });
    // This account's read is still out when another account's read starts and answers.
    const held = Promise.withResolvers<SandboxListFetchResult>();
    vi.spyOn(host, "listSandboxes").mockImplementationOnce(() => held.promise);
    const read = run.queryClient.fetchQuery({ ...own, staleTime: 0 });
    await run.queryClient.fetchQuery(
      sandboxListQueryOptions(service, "user-2", true),
    );
    held.resolve(listOf(row({ state: "awake" })));
    await read;

    await expect(service.signOut()).resolves.toBe(true);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "outgoing-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
  });

  it.each(["user-1", "user-2"])(
    "keeps an unpicked create through a read fault and limits sign-out cleanup after recovery as %s",
    async (accountId) => {
      const { service, host } = makeService();
      await host.tokenStore.signIn(
        { token: "initial-token", refreshToken: "initial-refresh" },
        DEFAULT_IDENTITY,
      );
      await service.start();
      vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
        kind: "ok",
        catalogue: { providers: [] },
      });
      vi.spyOn(host, "createSandbox").mockResolvedValue(created);
      const settingsRequested = Promise.withResolvers<void>();
      const settingsAnswer = Promise.withResolvers<"unsupported">();
      const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
        kind: "ok",
        settled: false,
        state: "stopped",
      });
      const surfaceKey = composerSurfaceKey("auth-reconcile-fault-unpicked");
      const run = startKnownSandboxCreate(service, host, surfaceKey, {
        listState: "awake",
        readSettings: () => {
          settingsRequested.resolve();
          return settingsAnswer.promise;
        },
      });
      onTestFinished(() => {
        useStagedSandboxStore.getState().clear(surfaceKey);
        run.release();
        settingsAnswer.resolve("unsupported");
      });
      await run.waiting;
      const oldPress = service.captureLocalCredentialRemoval();
      if (oldPress === null) throw new Error("expected the original sign-in");
      expect(service.localCredentialIssueCurrent(oldPress)).toBe(true);
      const generation = service.getAccountGeneration();
      vi.useFakeTimers();
      vi.spyOn(host.tokenStore, "get").mockRejectedValueOnce(
        new Error("credentials temporarily unavailable"),
      );

      host.notifyTokenStoreChanged();
      await vi.waitFor(() => {
        expect(service.getLastError()).toBe(AUTH_ERROR_STORE_UNAVAILABLE);
        expect(useAuthStore.getState().signedOutCause).toBe("unclassified");
      });
      expect(stop).not.toHaveBeenCalled();
      expect(
        useStagedSandboxStore.getState().bySurface[surfaceKey]
          ?.createdSandboxId,
      ).toBe(created.accepted.sandboxId);

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(() =>
        okWithProfileForUser(accountId),
      );
      await host.tokenStore.signIn(
        { token: "recovered-token", refreshToken: "recovered-refresh" },
        { ...DEFAULT_IDENTITY, id: accountId },
      );
      await vi.waitFor(() => {
        expect(useAuthStore.getState().status).toBe("signed-in");
        expect(useAuthStore.getState().profile?.userId).toBe(accountId);
      });
      expect(service.getAccountGeneration()).not.toBe(generation);
      expect(service.localCredentialIssueCurrent(oldPress)).toBe(false);
      expect(stop).not.toHaveBeenCalled();

      await expect(service.signOut()).resolves.toBe(true);
      if (accountId === DEFAULT_IDENTITY.id) {
        await waitForReleaseStopSettled(
          run.queryClient,
          created.accepted.sandboxId,
        );
        expect(stop).toHaveBeenCalledExactlyOnceWith(
          "recovered-token",
          created.accepted.sandboxId,
          "stop",
          null,
          expect.any(Number),
        );
      } else {
        expect(stop).not.toHaveBeenCalled();
      }

      useStagedSandboxStore.getState().clear(surfaceKey);
      settingsAnswer.resolve("unsupported");
      run.release();
      await run.running;
    },
  );

  it("ends same-account Retry evidence on an exact-bearer sibling user-epoch revoke", async () => {
    const { service, host } = makeService();
    await service.start();
    const heldBearer = jwtExpiringInMs(4 * 60 * 60_000, "sibling-family");
    await deviceSignIn(service, host, heldBearer);
    const oldPress = service.captureLocalCredentialRemoval();
    if (oldPress === null) throw new Error("expected the original sign-in");

    service.ingestCloudAuthorizationRevoked("different-bearer", "user-epoch");
    expect(oldPress.outcome).toBe("none");
    expect(service.localCredentialIssueCurrent(oldPress)).toBe(true);

    service.ingestCloudAuthorizationRevoked(heldBearer, "user-epoch");
    expect(oldPress.outcome).toBe("revoked");
    expect(service.localCredentialIssueCurrent(oldPress)).toBe(false);

    await deviceSignIn(service, host, jwtExpiringInMs(4 * 60 * 60_000, "next"));
    const freshPress = service.beginLocalCredentialRemovalInterval("user-1");
    if (freshPress === null) throw new Error("expected a fresh sign-in");
    expect(service.localCredentialEvidenceContinues(oldPress, freshPress)).toBe(
      false,
    );
    expect(service.localCredentialIssueCurrent(freshPress)).toBe(true);
  });

  it.each([false, true])(
    "keeps a familyless revocation terminal across fresh sign-in (confirmed deletion %s)",
    async (finishSignOut) => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "familyless-legacy-bearer");
      const oldPress = service.captureLocalCredentialRemoval();
      if (oldPress === null) throw new Error("expected the original sign-in");
      expect(service.localCredentialIssueCurrent(oldPress)).toBe(true);
      const revocation = service.prepareSessionRevocation(null);
      revocation.confirmRevoked();
      expect(oldPress.outcome).toBe("revoked");
      if (finishSignOut) {
        await expect(revocation.finishSignOut()).resolves.toBe(true);
        expect(await host.tokenStore.get()).toBeNull();
        expect(oldPress.outcome).toBe("removed");
      }

      const freshBearer = jwtExpiringInMs(4 * 60 * 60_000, "fresh-family");
      await deviceSignIn(service, host, freshBearer);
      const freshPress = service.beginLocalCredentialRemovalInterval("user-1");
      if (freshPress === null) throw new Error("expected a fresh sign-in");
      expect(oldPress.outcome).toBe(finishSignOut ? "removed" : "revoked");
      expect(
        service.localCredentialEvidenceContinues(oldPress, freshPress),
      ).toBe(false);
      expect(service.localCredentialIssueCurrent(oldPress)).toBe(false);
      expect(freshPress.outcome).toBe("none");
      expect(service.localCredentialIssueCurrent(freshPress)).toBe(true);
    },
  );

  it("does not Stop a known booting create during signOut", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "outgoing-token", refreshToken: "outgoing-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const stop = vi.spyOn(host, "runSandboxVerb");
    const surfaceKey = composerSurfaceKey("auth-sign-out-booting-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, undefined);
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
    });
    await run.waiting;

    await expect(service.signOut()).resolves.toBe(true);
    expect(stop).not.toHaveBeenCalled();
    useStagedSandboxStore.getState().clear(surfaceKey);
    run.release();
    await run.running;
  });

  it("keeps a failed signOut create available for a later picker Stop", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "sticky-token", refreshToken: "sticky-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    vi.spyOn(host.tokenStore, "deleteIfAccount").mockRejectedValue(
      new Error("EACCES: credentials locked"),
    );
    const surfaceKey = composerSurfaceKey("auth-sign-out-failed-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await run.waiting;

    await expect(service.signOut()).resolves.toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(await host.tokenStore.get()).toMatchObject({
      token: "sticky-token",
    });

    const replacement: StagedSandboxTarget = {
      kind: "existing",
      hostId: "host-picker",
      sandboxId: "sbx_picker",
      name: "picker-box",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    await useStagedSandboxStore
      .getState()
      .pick(surfaceKey, replacement, replacement.hostId);
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("sticky-token");
    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "sticky-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );

    settingsAnswer.resolve("unsupported");
    run.release();
    await run.running;
  });

  it("stops a known create on the old bearer before an external account switch", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    await service.start();
    vi.spyOn(host, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: { providers: [] },
    });
    vi.spyOn(host, "createSandbox").mockResolvedValue(created);
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(host, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const surfaceKey = composerSurfaceKey("auth-switch-known-create");
    const run = startKnownSandboxCreate(service, host, surfaceKey, {
      listState: "awake",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    });
    onTestFinished(() => {
      useStagedSandboxStore.getState().clear(surfaceKey);
      run.release();
      settingsAnswer.resolve("unsupported");
    });
    await run.waiting;

    service.applyExternalSession(
      externalSessionForUser("user-2", "account-b-token"),
    );
    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledOnce();
    });
    await waitForReleaseStopSettled(
      run.queryClient,
      created.accepted.sandboxId,
    );
    useStagedSandboxStore.getState().clear(surfaceKey);
    settingsAnswer.resolve("unsupported");
    run.release();
    await run.running;

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "account-a-token",
      created.accepted.sandboxId,
      "stop",
      null,
      expect.any(Number),
    );
    expect(service.getCurrentSessionSnapshot().token).toBe("account-b-token");
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
  });

  it("notifies status listeners on sign-in, sign-out, and token application", async () => {
    const { service, host } = makeService();
    const events: string[] = [];
    service.onChange((status) => {
      events.push(status);
    });

    await service.start();
    await deviceSignIn(service, host, "tok");
    await service.signOut();

    expect(events).toEqual(["signing-in", "signed-in", "signed-out"]);
  });

  it("publishes session snapshots through onSessionSnapshotChange (persistence-boundary surface)", async () => {
    const { service, host } = makeService();
    const tokens: Array<string | null> = [];
    service.onSessionSnapshotChange((snapshot) => {
      tokens.push(snapshot.token);
    });

    await service.start();
    await deviceSignIn(service, host, "tok-a");

    await service.signOut();
    expect(tokens[tokens.length - 1]).toBeNull();
  });

  it("installs the onAuthCallback subscription before awaiting tokenStore.load()", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.ai/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    let authSubscribed = false;
    let resolveLoad: (value: StoredCredentials | null) => void = () =>
      undefined;
    const pendingLoad = new Promise<StoredCredentials | null>((resolve) => {
      resolveLoad = resolve;
    });

    const originalOnAuthCallback = host.onAuthCallback.bind(host);
    host.onAuthCallback = (handler) => {
      authSubscribed = true;
      return originalOnAuthCallback(handler);
    };
    host.tokenStore.get = (): Promise<StoredCredentials | null> => pendingLoad;

    const service = trackService(new AuthService({ runnerHost: host }));
    const startPromise = service.start();

    await Promise.resolve();

    expect(authSubscribed).toBe(true);

    resolveLoad(null);
    await startPromise;
  });

  it("allows a successful retry after a failed sign-in attempt", async () => {
    const { service, host } = makeService();
    await service.start();

    await service.signIn();
    host.deviceFlow.emitResult({ kind: "denied" });
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-out");
    });
    expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);

    await service.signIn();
    expect(service.getLastError()).toBeNull();
    expect(useAuthStore.getState().status).toBe("signing-in");

    host.deviceFlow.emitResult({
      kind: "authorized",
      token: "retry-token",
      refreshToken: "retry-token-refresh",
    });
    await vi.waitFor(() => {
      expect(service.getCurrentSessionSnapshot().token).toBe("retry-token");
    });
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(service.getLastError()).toBeNull();
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("retry-token", "retry-token-refresh"),
    );
  });

  it("fails like a launch failure without destroying a pre-existing credentials file", async () => {
    const { service, host } = makeService();
    await host.tokenStore.signIn(
      { token: "stale", refreshToken: "stale-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );
    // A null authorization models a network/5xx authorize failure.
    host.deviceFlow.nextAuthorization = null;

    await service.signIn();

    expect(useAuthStore.getState().status).toBe("signed-out");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
    expect(service.getLastError()).toBe(AUTH_ERROR_LAUNCH_FAILED);
    // Only explicit sign-out deletes the file.
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("stale", "stale-refresh"),
    );
  });

  it("drops a device result whose epoch a newer signIn() superseded", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn(); // epoch 1, session A
    const sessionA = host.deviceFlow.lastSession;

    await service.signIn(); // epoch 2 supersedes; session A is cancelled
    expect(sessionA?.cancelled).toBe(true);

    // A late authorized result for the superseded session A is dropped by epoch.
    sessionA?.emit({
      kind: "authorized",
      token: "superseded-token",
      refreshToken: "superseded-token-refresh",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(useAuthStore.getState().status).toBe("signing-in");
    expect(service.getCurrentSessionSnapshot().token).toBeNull();
  });

  it("ignores a replayed device result after the attempt has already signed in", async () => {
    const { service, host } = makeService();
    await service.start();
    await service.signIn();
    const session = host.deviceFlow.lastSession;

    session?.emit({
      kind: "authorized",
      token: "device-token-1",
      refreshToken: "device-token-1-refresh",
    });
    await vi.waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-in");
    });
    expect(service.getCurrentSessionSnapshot().token).toBe("device-token-1");

    // A replayed terminal for the now-consumed attempt must not re-apply.
    session?.emit({
      kind: "authorized",
      token: "device-token-2",
      refreshToken: "device-token-2-refresh",
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(service.getCurrentSessionSnapshot().token).toBe("device-token-1");
  });

  it("emits onErrorChange when lastError transitions null → non-null and back", async () => {
    const { service, host } = makeService();
    const errors: Array<string | null> = [];
    service.onErrorChange((error) => {
      errors.push(error);
    });

    await service.start();
    await service.signIn();
    host.deviceFlow.emitResult({ kind: "denied" });
    await vi.waitFor(() => {
      expect(service.getLastError()).toBe(AUTH_ERROR_DEVICE_DENIED);
    });
    expect(errors).toContain(AUTH_ERROR_DEVICE_DENIED);

    await service.signIn();
    expect(errors[errors.length - 1]).toBeNull();
  });

  describe("revalidateCurrentContext", () => {
    it("returns null and does nothing when no context is live", async () => {
      const { service } = makeService();
      const outcome = await service.revalidateCurrentContext();
      expect(outcome).toBeNull();
      expect(useAuthStore.getState().status).toBe("signed-out");
    });

    it("leaves the user signed-in when AuthnV3 still accepts the token", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "good-token");

      const outcome = await service.revalidateCurrentContext();
      expect(outcome?.kind).toBe("valid");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("good-token");
      expect(service.getLastError()).toBeNull();
    });

    it("HOLDS the local plane and surfaces SESSION_EXPIRED on rejected", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "to-be-revoked");

      fixture.restoreFetch();
      fixture.restoreFetch = installFetch(() => status(401));

      const outcome = await service.revalidateCurrentContext();
      // The REQUEST is still rejected - a dead credential cannot authorize it.
      expect(outcome?.kind).toBe("rejected");
      // ...but the SESSION is demoted, not cleared. A mid-
      // session expiry is a verdict about the token; the person is still at the
      // keyboard and their epics are still on this disk.
      expect(useAuthStore.getState().status).toBe("unverified");
      // The bearer is RETAINED, deliberately: its access token keeps its own
      // TTL (the refresh token is what died) and it is the credential the host
      // serves the local plane on.
      expect(service.getCurrentSessionSnapshot().token).toBe("to-be-revoked");
      expect(service.getLastError()).toBe(AUTH_ERROR_SESSION_EXPIRED);
    });

    it("preserves signed-in state on transient network-error", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "still-valid");

      // Revalidation's access-only `/user` lookup retries transient 5xx on the
      // same bounded schedule as sign-in validation. Virtualize
      // after the signed-in subject exists so deviceSignIn's real-timer
      // waitFor is unaffected; suite afterEach restores real timers.
      vi.useFakeTimers();
      fixture.restoreFetch();
      const validationCalls: string[] = [];
      fixture.restoreFetch = installFetch((input) => {
        const url = typeof input === "string" ? input : String(input);
        if (url === NEGOTIATED_VALIDATION_URL) {
          validationCalls.push(url);
        }
        return status(503);
      });

      const pending = service.revalidateCurrentContext();
      for (let retry = 1; retry < AUTH_FETCH_MAX_ATTEMPTS; retry += 1) {
        await vi.advanceTimersByTimeAsync(authRetryDelayMs(retry));
      }
      const outcome = await pending;

      expect(outcome?.kind).toBe("network-error");
      expect(validationCalls).toHaveLength(AUTH_FETCH_MAX_ATTEMPTS);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("still-valid");
    });

    it("preserves signed-in state when user lookup fails closed and refresh is transient", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "fail-closed-token");

      vi.useFakeTimers();
      fixture.restoreFetch();
      const calls: string[] = [];
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer fail-closed-token"
        ) {
          return status(401);
        }
        if (
          url === REFRESH_URL &&
          init?.headers?.Authorization === "Bearer fail-closed-token"
        ) {
          return status(503);
        }
        return status(500);
      });

      const pending = service.revalidateCurrentContext();
      await vi.runAllTimersAsync();
      const outcome = await pending;

      expect(outcome?.kind).toBe("network-error");
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe(
        "fail-closed-token",
      );
      expect(service.getLastError()).toBeNull();
      expect(collapseConsecutiveCalls(calls)).toEqual([
        `GET ${NEGOTIATED_VALIDATION_URL}`,
        `POST ${REFRESH_URL}`,
      ]);
    });

    it("coalesces concurrent refresh revalidations so a spent sibling refresh token does not sign out", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");

      const refreshResponse = createDeferredResponse();
      let refreshCalls = 0;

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
          refreshCalls += 1;
          if (refreshCalls === 1) {
            return refreshResponse.promise;
          }
          return status(401);
        }
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer rotated-token"
        ) {
          return okWithProfile();
        }
        return status(500);
      });

      const first = service.revalidateCurrentContext();
      const second = service.revalidateCurrentContext();

      await vi.waitFor(() => {
        expect(refreshCalls).toBeGreaterThan(0);
      });
      refreshResponse.resolve(
        new Response(
          JSON.stringify({
            token: "rotated-token",
            refreshToken: "rotated-token-refresh",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );

      const outcomes = await Promise.all([first, second]);

      expect(outcomes.map((outcome) => outcome?.kind)).toEqual([
        "valid",
        "valid",
      ]);
      expect(refreshCalls).toBe(1);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(service.getCurrentSessionSnapshot().token).toBe("rotated-token");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("rotated-token", "rotated-token-refresh"),
      );
      expect(service.getLastError()).toBeNull();
    });

    it("returns superseded when the expected lease is replaced during validation", async () => {
      const { service, host } = makeService();
      await service.start();
      await deviceSignIn(service, host, "old-token");

      const provider = service.getRequestContextProvider();
      const oldContext = provider.current();
      if (oldContext === null) {
        throw new Error("expected the old session to be signed in");
      }

      const oldValidation = createDeferredResponse();
      let oldValidationStarted = false;
      fixture.restoreFetch();
      fixture.restoreFetch = installFetch((input, init) => {
        const url = typeof input === "string" ? input : String(input);
        if (
          url === NEGOTIATED_VALIDATION_URL &&
          init?.headers?.Authorization === "Bearer old-token"
        ) {
          oldValidationStarted = true;
          return oldValidation.promise;
        }
        return okWithProfile();
      });

      const pending = service.revalidateExpectedBearer(oldContext.credentials);
      await vi.waitFor(() => {
        expect(oldValidationStarted).toBe(true);
      });

      let tokenStoreDeletes = 0;
      const originalDelete = host.tokenStore.deleteIfAccount.bind(
        host.tokenStore,
      );
      host.tokenStore.deleteIfAccount = (accountId, expectedToken) => {
        tokenStoreDeletes += 1;
        return originalDelete(accountId, expectedToken);
      };

      // Replace the whole context/lease while the old AuthnV3 validation is
      // still pending. The stale validation must not clear or mutate this new
      // session when it eventually resolves.
      await service.signOut();
      await deviceSignIn(service, host, "replacement-token");

      const replacementContext = provider.current();
      if (replacementContext === null) {
        throw new Error("expected the replacement session to be signed in");
      }
      const replacementBearer = replacementContext.credentials.getBearerToken();
      const replacementSnapshot = service.getCurrentSessionSnapshot();
      const deletesAfterReplacement = tokenStoreDeletes;

      oldValidation.resolve(await okWithProfile());

      await expect(pending).resolves.toBe("superseded");
      expect(tokenStoreDeletes).toBe(deletesAfterReplacement);
      expect(provider.current()).toBe(replacementContext);
      expect(replacementContext.isAborted).toBe(false);
      expect(replacementContext.credentials.getBearerToken()).toBe(
        replacementBearer,
      );
      expect(service.getCurrentSessionSnapshot()).toEqual(replacementSnapshot);
      expect(useAuthStore.getState().status).toBe("signed-in");
      expect(await host.tokenStore.get()).toEqual(
        expectedStored("replacement-token", "replacement-token-refresh"),
      );
    });
  });
});
