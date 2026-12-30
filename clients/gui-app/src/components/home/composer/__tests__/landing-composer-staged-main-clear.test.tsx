import "fake-indexeddb/auto";
import { rm } from "node:fs/promises";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { expect, describe, it, onTestFinished, vi } from "vitest";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  UndeliveredSendsTestMain,
  ManualSendsClock,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import type { HostDirectoryFixture } from "./landing-composer-real-actions-harness-core";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type {
  StagedSandbox,
  StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import type { RealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { LandingSendDeadline } from "@/lib/epics/held-landing-sends";
import type { WritePress } from "@/hooks/use-write-press";
import type { QueuedEpicRequester } from "@/hooks/epic/__tests__/queued-epic-create-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};

type Scenario = "live" | "main-clear";

function epicCreateCount(requester: QueuedEpicRequester): number {
  return requester
    .requestCompletions()
    .filter((request) => request.method === "epic.create").length;
}

/** The epic.create frames any of this requester's sockets put on the wire. */
function sentEpicCreates(requester: QueuedEpicRequester) {
  return requester
    .sockets()
    .flatMap((s) => s.sentFrames)
    .filter(
      (frame) => frame.kind === "request" && frame.method === "epic.create",
    );
}

// The case loads the composer harness's module graph inside itself, after the
// real undelivered-sends bridge is installed; that load alone took 14 s on a
// loaded machine. The budget covers it, not a wait.
vi.setConfig({ testTimeout: 60_000 });

describe("a staged create queued across another window's Clear", () => {
  it("issues the live request and keeps a later main-cleared request off the wire", async ({
    signal,
  }) => {
    const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    const unfinished: Array<Promise<unknown>> = [];
    const stopped = Promise.withResolvers<void>();
    const stoppedNotice = (): void => stopped.resolve();
    signal.addEventListener("abort", stoppedNotice, { once: true });
    if (signal.aborted) stopped.resolve();
    const wait = async <T,>(work: Promise<T>): Promise<T> => {
      unfinished.push(work);
      signal.throwIfAborted();
      const answer = await Promise.race([
        work.then((value) => ({ kind: "value" as const, value })),
        stopped.promise.then(() => ({ kind: "aborted" as const })),
      ]);
      if (answer.kind === "aborted") throw signal.reason;
      signal.throwIfAborted();
      return answer.value;
    };

    let main: DesktopStateTestMain | null = null;
    let ledger: LandingSendsTestMain | null = null;
    let sends: UndeliveredSendsTestMain | null = null;
    let detachProjection = (): void => undefined;
    let cleanupHarness = (): void => undefined;
    const rendererDisposers: Array<() => void> = [];
    const preMainCloseDisposers: Array<() => void> = [];
    let signIn: RealSignInBinding | null = null;
    let view: { unmount(): void } | null = null;
    let stopProjection: (() => void) | null = null;
    let flushProjection: (() => Promise<void>) | null = null;
    let stopDriver: () => void = () => undefined;
    const testSpies: Array<() => void> = [];
    let requestQuery: QueryClient | null = null;
    let queue: QueuedEpicRequester | null = null;
    const requesters: QueuedEpicRequester[] = [];
    const stopObservations: Array<() => void> = [];
    let releaseNotices = (): void => undefined;
    let cleanupError: unknown = null;
    let acquisitionFailed = false;
    let duplicateActivity = false;
    let cleanupPromise: Promise<void> | null = null;
    const acquire = <T,>(
      pending: Promise<T>,
      keep: (value: T) => void,
      late: (value: T) => Promise<void> | void,
    ): Promise<T> => {
      const tracked = pending.then(
        async (value) => {
          if (signal.aborted || cleanupPromise !== null) {
            acquisitionFailed = true;
            await late(value);
            throw new Error(
              "fixture acquisition completed after teardown started",
            );
          }
          keep(value);
          return value;
        },
        (error: unknown) => {
          acquisitionFailed = true;
          throw error;
        },
      );
      return wait(tracked);
    };
    const load = <T,>(pending: Promise<T>): Promise<T> =>
      acquire(
        pending,
        () => undefined,
        () => undefined,
      );
    const disposeSync = (): void => {
      const releaseHeldNotices = releaseNotices;
      releaseNotices = () => undefined;
      // The projection is detached before the held notices are released: the
      // window then hears the Clear, and its removal of the kept draft would
      // go out under the admission the Clear ended, which main refuses. The
      // app moves the projection to the new admission with that snapshot.
      for (const stop of [
        () => view?.unmount(),
        () => stopDriver(),
        () => queue?.requester.dispose(),
        () => detachProjection(),
        () => releaseHeldNotices(),
      ]) {
        try {
          stop();
        } catch (error: unknown) {
          cleanupError ??= error;
        }
      }
      view = null;
      stopDriver = () => undefined;
      queue = null;
    };
    signal.addEventListener("abort", disposeSync, { once: true });
    const tearDown = async (): Promise<void> => {
      disposeSync();
      const errors: unknown[] = [];
      let complete = !signal.aborted && !acquisitionFailed;
      const fail = (error: unknown): void => {
        complete = false;
        errors.push(error);
      };
      const attempt = (operation: () => void): void => {
        try {
          operation();
        } catch (error: unknown) {
          fail(error);
        }
      };
      const drain = async (work: Promise<unknown>): Promise<void> => {
        if (signal.aborted) {
          complete = false;
          return;
        }
        try {
          const done = await Promise.race([
            work.then(() => true),
            stopped.promise.then(() => false),
          ]);
          if (!done) complete = false;
        } catch (error: unknown) {
          fail(error);
        }
      };
      const releaseRenderer = async (): Promise<void> => {
        await drain(Promise.allSettled(unfinished));
        if (!signal.aborted && flushProjection !== null)
          await drain(flushProjection());
        attempt(() => stopProjection?.());
        stopProjection = null;
        flushProjection = null;
        attempt(cleanupHarness);
        cleanupHarness = () => undefined;
        for (const stop of preMainCloseDisposers.splice(0)) attempt(stop);
        for (const requester of requesters)
          attempt(() => requester.releaseIdle());
      };
      const closeMain = async (): Promise<void> => {
        if (!signal.aborted && ledger !== null) await drain(ledger.close());
        const openLedger = ledger;
        if (signal.aborted && openLedger !== null)
          attempt(() => openLedger.stop());
        if (!signal.aborted && sends !== null) await drain(sends.close());
        if (!signal.aborted && main !== null) await drain(main.quit());
      };
      const restoreTestState = (): void => {
        for (const restore of testSpies.splice(0).reverse()) attempt(restore);
        for (const stop of rendererDisposers.splice(0)) attempt(stop);
        attempt(() => {
          if (originalFetch === undefined)
            Reflect.deleteProperty(globalThis, "fetch");
          else Object.defineProperty(globalThis, "fetch", originalFetch);
        });
        if (cleanupError !== null) complete = false;
        if (
          duplicateActivity ||
          requesters.some((requester) => epicCreateCount(requester) > 1)
        )
          fail(new Error("unexpected or late requester activity"));
        for (const stop of stopObservations.splice(0)) attempt(stop);
      };
      // Removal is admitted only after successful independent drains. An
      // already-started remove is still uncertain on timeout.
      const removeMainDirectory = async (): Promise<void> => {
        const requestCountsAtStop = requesters.map(
          (requester) => requester.requestCompletions().length,
        );
        if (complete && !signal.aborted && main !== null)
          await drain(rm(main.directory, { recursive: true, force: true }));
        if (
          duplicateActivity ||
          requesters.some(
            (requester, index) =>
              requester.requestCompletions().length !==
              requestCountsAtStop[index],
          )
        )
          complete = false;
      };
      await releaseRenderer();
      await closeMain();
      restoreTestState();
      await removeMainDirectory();
      if (!complete || signal.aborted || acquisitionFailed)
        errors.push(new Error("staged queue fixture drain incomplete"));
      signal.removeEventListener("abort", disposeSync);
      signal.removeEventListener("abort", stoppedNotice);
      if (cleanupError !== null) errors.push(cleanupError);
      if (errors.length > 0)
        throw new AggregateError(
          errors,
          "staged queue fixture cleanup incomplete",
        );
    };
    const finish = (): Promise<void> => {
      cleanupPromise ??= tearDown();
      return cleanupPromise;
    };
    onTestFinished(finish);
    let bodyFailed = false;
    let bodyError: unknown = null;
    try {
      signal.throwIfAborted();
      const session = new DesktopStateTestAuthSession();
      main = await acquire(
        DesktopStateTestMain.createWithSession(session),
        (value) => {
          main = value;
        },
        (value) => value.quit(),
      );
      main.setSignedIn("user-a", "user-a@example.com");
      const clock = new ManualSendsClock();
      sends = await acquire(
        UndeliveredSendsTestMain.attach({
          service: main.service,
          folder: main.directory,
          clock,
          fs: nodeUndeliveredSendsFs,
        }),
        (value) => {
          sends = value;
        },
        (value) => value.close(),
      );
      const sendsPort = await load(
        import("@/lib/persist/undelivered-sends-port"),
      );
      rendererDisposers.push(() => sendsPort.resetUndeliveredSendsForTests());
      signal.throwIfAborted();
      sendsPort.installDesktopUndeliveredSends(sends.bridgeFor("window-1"));

      // The test alone loads the hook-free harness after the actual bridge.
      // Its mocks register before it imports the real composer and stores.
      const harness = await acquire(
        import("./landing-composer-real-actions-harness-core"),
        () => undefined,
        () => undefined,
      );
      const {
        LANDING_SURFACE: SURFACE,
        HOST_ID,
        EMPTY_TERMINAL,
        TYPED,
        sharedComposerMocks,
        mountComposerWithDraftShell,
        typeComposerContent,
      } = harness;
      const hostMessenger = await load(
        import("@traycer-clients/shared/host-transport/host-messenger"),
      );
      const hostOutcome = await load(import("@/lib/host/host-write-outcome"));
      const hostFixtures = await load(
        import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
      );
      const manifestRegistry = await load(
        import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
      );
      const preferenceModule = await load(
        import("@/lib/persist/preference-storage"),
      );
      const landingPort = await load(
        import("@/lib/persist/landing-sends-port"),
      );
      const projectionModule = await load(
        import("@/lib/windows/per-window-projection-debounce"),
      );
      const landingStore = await load(
        import("@/stores/home/landing-draft-store"),
      );
      const authStore = await load(import("@/stores/auth/auth-store"));
      const runtimeRegistry = await load(
        import("@/stores/home/draft-runtime-registry"),
      );
      const stageStore = await load(
        import("@/stores/composer/staged-sandbox-store"),
      );
      const hostSelection = await load(
        import("@/stores/host/surface-host-selection-store"),
      );
      const signInFixture = await load(
        import("@/hooks/environment/__tests__/real-sign-in-binding"),
      );
      const deadlineModule = await load(
        import("@/lib/epics/held-landing-sends"),
      );
      const writePressModule = await load(import("@/hooks/use-write-press"));
      const epicMutationModule = await load(
        import("@/hooks/epic/use-epic-create-mutation"),
      );
      const modelCatalogModule = await load(
        import("@/hooks/harnesses/use-gui-harness-catalog"),
      );
      const queryModule = await load(import("@/lib/query-client"));
      const queueFixture = await load(
        import("@/hooks/epic/__tests__/queued-epic-create-fixture"),
      );
      const handoffStore = await load(
        import("@/stores/epics/initial-chat-handoff-store"),
      );
      const persist = await load(import("@/lib/persist"));
      const persistKeys = await load(import("@/lib/persist/keys"));
      const { HostRpcError } = hostMessenger;
      const { hostWriteFailureOutcome } = hostOutcome;
      const { mockLocalHostEntry } = hostFixtures;
      const { recordNegotiatedHostManifest } = manifestRegistry;
      const {
        bindAccountPreferences,
        boundAccountPreferences,
        accountWriteLifetimeCurrent,
        installedAccountPreferences,
        openDesktopPreferences,
        subscribeAccountPreferences,
        desktopWriteAdmission,
        captureStagedHandoffLifetime,
        currentDesktopClearRevision,
      } = preferenceModule;
      const { installDesktopLandingSends } = landingPort;
      const { createDesktopPerWindowProjectionBridge } = projectionModule;
      const {
        applyLandingDraftDesktopProjection,
        flushLandingDraftProjection,
        setLandingDraftDesktopProjectionBridge,
        useLandingDraftStore,
      } = landingStore;
      const { useAuthStore } = authStore;
      const { draftRuntimeRegistry } = runtimeRegistry;
      const { readStagedSandbox, useStagedSandboxStore } = stageStore;
      const { resolvedSurfaceHostId, useSurfaceHostSelectionStore } =
        hostSelection;
      const { createRealSignInBinding } = signInFixture;
      const { startHeldLandingSends } = deadlineModule;
      const { queryClient } = queryModule;
      const {
        createQueuedEpicRequesterForIdentity,
        acceptedCreateOpenAck,
        writeOpen,
      } = queueFixture;
      const { initialChatHandoffKey, useInitialChatHandoffStore } =
        handoffStore;
      const { persistKey, STORE_KEYS } = persist;
      const { recordMapStorageKey } = persistKeys;
      const { host } = sharedComposerMocks();
      const previousAuth = useAuthStore.getState();
      const previousPreferenceTarget = boundAccountPreferences();
      const draftById = (id: string) =>
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id);
      detachProjection = () => setLandingDraftDesktopProjectionBridge(null);
      preMainCloseDisposers.push(
        () => bindAccountPreferences(previousPreferenceTarget),
        () => signIn?.dispose(),
        () => useAuthStore.setState(previousAuth, true),
        () => requestQuery?.clear(),
        () => {
          host.binding = null;
          host.placementClient = null;
          host.placementHostId = HOST_ID;
          host.hostlessSource = false;
          host.composerQueryClient = null;
          host.composerHostId = null;
        },
        () => queryClient.clear(),
      );
      cleanupHarness = () => harness.cleanupComposerHarness();
      harness.setupComposerHarness();
      const mainForWindows = main;
      const ledgerStart = LandingSendsTestMain.attachWithDraftAccountAndWindows(
        [main.service, main.directory, clock, session],
        (windows) => windows.followAccounts(mainForWindows.admissions),
      );
      ledger = await acquire(
        ledgerStart,
        (value) => {
          ledger = value;
        },
        (value) => value.stop(),
      );
      main.attachSavedLandingWindows(ledger.windows, ledger.disk);
      const activeLedger = ledger;
      const activeSends = sends;
      const preferenceBridge = main.bridge;
      const sibling = main.openWindow("clear-sibling");
      let parkAdmissions = false;
      const heldAdmissions: Array<() => void> = [];
      const onAdmission = preferenceBridge.onAdmission.bind(preferenceBridge);
      const admissionSpy = vi
        .spyOn(preferenceBridge, "onAdmission")
        .mockImplementation((handler) =>
          onAdmission((admission) => {
            if (parkAdmissions) heldAdmissions.push(() => handler(admission));
            else handler(admission);
          }),
        );
      releaseNotices = () => {
        parkAdmissions = false;
        for (const release of heldAdmissions.splice(0)) release();
        preferenceBridge.releaseCleared();
        activeLedger.deliver("window-1");
        activeSends.deliver("window-1");
        admissionSpy.mockRestore();
      };
      const window = ledger.openWindow("window-1");
      installDesktopLandingSends(window.landingSends);
      await wait(openDesktopPreferences(preferenceBridge));
      const accountInstalled = Promise.withResolvers<void>();
      const unlisten = subscribeAccountPreferences(() => {
        if (installedAccountPreferences() === "user-a")
          accountInstalled.resolve();
      });
      stopObservations.push(unlisten);
      bindAccountPreferences({
        accountId: "user-a",
        legacyEmail: "user-a@example.com",
      });
      if (installedAccountPreferences() === "user-a")
        accountInstalled.resolve();
      await wait(accountInstalled.promise);
      const admission = desktopWriteAdmission();
      if (admission === null || admission.accountId !== "user-a")
        throw new Error("the test window has no A admission");
      expect(
        await wait(
          ledger.windows.bindLandingAccount(
            "window-1",
            "user-a",
            admission.admissionId,
          ),
        ),
      ).toBe(true);
      const projection = createDesktopPerWindowProjectionBridge({
        update: window.updateWindowState,
      });
      stopProjection = () => projection.dispose();
      flushProjection = () => projection.flush();
      projection.setLandingAdmission(null);
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(window.firstSnapshot());
      projection.setLandingAdmission(
        admission.writeAdmissionId ?? admission.admissionId,
      );
      window.onSnapshot(applyLandingDraftDesktopProjection);

      signIn = await acquire(
        createRealSignInBinding(),
        (value) => {
          signIn = value;
        },
        (value) => value.dispose(),
      );
      // The real-auth helper intentionally has no local host. The controlled
      // directory and queued requester use the same synthetic local entry.
      const readDialableLocalEntry = () => {
        const { websocketUrl, version } = mockLocalHostEntry;
        if (
          mockLocalHostEntry.kind !== "local" ||
          mockLocalHostEntry.transportDialability !== "dialable" ||
          websocketUrl === null ||
          version === null
        )
          throw new Error("the synthetic local entry is not dialable");
        return {
          ...mockLocalHostEntry,
          kind: "local" as const,
          websocketUrl,
          version,
          transportDialability: "dialable" as const,
        };
      };
      const localEntry = readDialableLocalEntry();
      const { hostId } = localEntry;
      const directory: HostDirectoryFixture = {
        findById: (candidate) => (candidate === hostId ? localEntry : null),
        refresh: () => Promise.resolve([]),
        refreshAfterJoinedMiss: () => undefined,
        getLocalHostId: () => hostId,
        onChange: () => ({ dispose: () => undefined }),
      };
      host.binding = { auth: signIn.auth, directory };
      let ownerReads = 0;
      const ownerSpy = vi
        .spyOn(signIn.runnerHost, "readHostOwnership")
        .mockImplementation((_bearer, candidate) => {
          if (candidate !== hostId)
            throw new Error("owner read used a different host");
          ownerReads += 1;
          const answer: HostOwnershipResult = {
            kind: "ok",
            host: {
              hostId,
              owner: { kind: "user", id: "user-a" },
              kind: "personal",
              sharingGeneration: null,
              environmentId: null,
            },
          };
          return Promise.resolve(answer);
        });
      stopObservations.push(() => ownerSpy.mockRestore());
      host.placementHostId = hostId;
      host.hostlessSource = true;
      recordNegotiatedHostManifest(hostId, {
        "epic.create": { major: 1, minor: 2 },
      });
      const binding = signIn.binding;
      const mutationLoad = vi.importActual<
        typeof import("@/hooks/epic/use-epic-create-mutation")
      >("@/hooks/epic/use-epic-create-mutation");
      const actualMutation = await load(mutationLoad);
      const mutationSpy = vi
        .spyOn(epicMutationModule, "useEpicCreateForClient")
        .mockImplementation(actualMutation.useEpicCreateForClient);
      testSpies.push(() => mutationSpy.mockRestore());
      const originalModels =
        modelCatalogModule.useGuiHarnessModelsQueryForClient;
      const modelsSpy = vi
        .spyOn(modelCatalogModule, "useGuiHarnessModelsQueryForClient")
        .mockImplementation((client, harnessId, cwd, activity) => ({
          ...originalModels(client, harnessId, cwd, activity),
          entryHash: JSON.stringify([
            client?.getActiveHostId() ?? null,
            harnessId,
            cwd,
            activity.profileId,
          ]),
        }));
      testSpies.push(() => modelsSpy.mockRestore());
      const originalUseWritePress = writePressModule.useWritePress;
      let observePress: ((press: WritePress) => void) | null = null;
      const pressSpy = vi
        .spyOn(writePressModule, "useWritePress")
        .mockImplementation(() => {
          const take = originalUseWritePress();
          return () => {
            const press = take();
            observePress?.(press);
            return press;
          };
        });
      testSpies.push(() => pressSpy.mockRestore());
      const startDeadline = deadlineModule.startLandingSendDeadline;
      let observeDeadline: ((deadline: LandingSendDeadline) => void) | null =
        null;
      const deadlineSpy = vi
        .spyOn(deadlineModule, "startLandingSendDeadline")
        .mockImplementation((startedAt) => {
          const deadline = startDeadline(startedAt);
          observeDeadline?.(deadline);
          return deadline;
        });
      testSpies.push(() => deadlineSpy.mockRestore());
      const readClear = preferenceModule.currentDesktopClearRevision;
      let observeClear: ((revision: number | null) => void) | null = null;
      const clearSpy = vi
        .spyOn(preferenceModule, "currentDesktopClearRevision")
        .mockImplementation(() => {
          const revision = readClear();
          observeClear?.(revision);
          return revision;
        });
      testSpies.push(() => clearSpy.mockRestore());

      const expectUnclaimedStage = (): void => {
        const before = readStagedSandbox(SURFACE);
        if (
          before === null ||
          before.sendTaken ||
          (before.chatLaunch !== undefined && before.chatLaunch !== null)
        )
          throw new Error("stage was not an unclaimed running selection");
      };
      const expectComposerFollowing = (draftId: string): void => {
        expect(host.composerHostId).toBeNull();
        expect(draftById(draftId)?.namedHostId ?? null).toBeNull();
        const initialSelection =
          useSurfaceHostSelectionStore.getState().selections[SURFACE] ?? null;
        const initialAuthority = useSelectionAuthorityStore.getState();
        expect(initialSelection).toBeNull();
        expect(
          resolvedSurfaceHostId(initialSelection, null, {
            authorityAttached: initialAuthority.attached,
            leases: initialAuthority.leases,
          }),
        ).toBeNull();
      };
      const pinComposerToHost = async (): Promise<void> => {
        act(() => {
          host.hostlessSource = false;
          useSurfaceHostSelectionStore.getState().setSelection(SURFACE, hostId);
        });
        const pinned = waitFor(() => expect(host.composerHostId).toBe(hostId));
        await wait(pinned);
        const selection =
          useSurfaceHostSelectionStore.getState().selections[SURFACE] ?? null;
        const liveAuthority = useSelectionAuthorityStore.getState();
        expect(
          resolvedSurfaceHostId(selection, hostId, {
            authorityAttached: liveAuthority.attached,
            leases: liveAuthority.leases,
          }),
        ).toBe(hostId);
      };
      const expectHandoffSaved = (epicId: string): void => {
        const handoffKey = initialChatHandoffKey({
          hostId,
          userId: "user-a",
          epicId,
        });
        const handoffs = useInitialChatHandoffStore.getState().handoffs;
        if (!Object.hasOwn(handoffs, handoffKey))
          throw new Error("the initial handoff is absent from memory");
        const memoryHandoff = handoffs[handoffKey];
        const handoffRaw = activeSends.read(
          recordMapStorageKey(
            persistKey(STORE_KEYS.initialChatHandoff),
            handoffKey,
          ),
        );
        if (handoffRaw === null)
          throw new Error("main did not save the initial handoff");
        const storedHandoff: unknown = JSON.parse(handoffRaw);
        expect(storedHandoff).toMatchObject({
          chatId: memoryHandoff.chatId,
          clientActionId: memoryHandoff.clientActionId,
          content: TYPED,
        });
      };
      /** Clears from the sibling window while this window's notices are held; returns the new revision. */
      const clearFromSibling = async () => {
        const capturedClear = captureStagedHandoffLifetime().clearRevision;
        expect(currentDesktopClearRevision()).toBe(capturedClear);
        preferenceBridge.holdCleared = true;
        parkAdmissions = true;
        activeLedger.hold("window-1");
        activeSends.hold("window-1");
        const cleared = await wait(
          sibling.clear({ requestId: "staged-queued-clear" }),
        );
        expect(cleared.revision).toBeGreaterThan(capturedClear);
        expect(currentDesktopClearRevision()).toBe(cleared.revision);
        expect(preferenceBridge.clearedEventRevision).toBe(cleared.revision);
        expect(heldAdmissions.length).toBeGreaterThan(0);
        expect(captureStagedHandoffLifetime().clearRevision).toBe(
          capturedClear,
        );
        return cleared.revision;
      };

      const runScenario = async (scenario: Scenario): Promise<void> => {
        signal.throwIfAborted();
        const ownerCountBefore = ownerReads;
        queue = createQueuedEpicRequesterForIdentity({
          hostId,
          userId: "user-a",
          retryPolicy: null,
        });
        const requester = queue;
        requesters.push(requester);
        const stopRequests = requester.onRequest((request) => {
          if (cleanupPromise !== null) duplicateActivity = true;
          unfinished.push(
            request.completion.then(
              () => undefined,
              () => undefined,
            ),
          );
        });
        stopObservations.push(stopRequests);
        stopDriver = startHeldLandingSends({
          clientFor: (selectedHostId) =>
            selectedHostId === hostId ? requester.requester : null,
        });
        host.placementClient = requester.requester;
        const transferred = Promise.withResolvers<boolean>();
        const settings = EMPTY_TERMINAL;
        const draftId = useLandingDraftStore.getState().createDraft(settings);
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
        const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
        if (runtime === null) throw new Error("the sending runtime is absent");
        const realMark = runtime.markCreateStarted.bind(runtime);
        const markSpy = vi
          .spyOn(runtime, "markCreateStarted")
          .mockImplementation((attempt) => {
            const started = realMark(attempt);
            transferred.resolve(started);
            return started;
          });
        stopObservations.push(() => markSpy.mockRestore());
        const runtimeIdle = Promise.withResolvers<void>();
        let wasSubmitting = runtime.store.getState().isSubmitting;
        let becameIdle = false;
        const activity = { duplicate: false };
        const stopRuntime = runtime.store.subscribe((state) => {
          if (state.isSubmitting && !wasSubmitting && becameIdle) {
            activity.duplicate = true;
            duplicateActivity = true;
          } else if (!state.isSubmitting && wasSubmitting && !becameIdle) {
            becameIdle = true;
            runtimeIdle.resolve();
          }
          wasSubmitting = state.isSubmitting;
        });
        stopObservations.push(stopRuntime);
        // Main's custody of this send is the initial handoff it saved: the
        // one new handoff of this scenario names the send's task.
        const handoffKeysBefore = new Set(
          Object.keys(useInitialChatHandoffStore.getState().handoffs),
        );
        const sentHandoff = () => {
          const added = Object.values(
            useInitialChatHandoffStore.getState().handoffs,
          ).filter((handoff) => !handoffKeysBefore.has(handoff.key));
          if (added.length !== 1)
            throw new Error(
              `expected one new initial handoff, found ${String(added.length)}`,
            );
          return added[0];
        };
        host.hostlessSource = true;
        useSurfaceHostSelectionStore.getState().setSelection(SURFACE, null);
        await wait(flushLandingDraftProjection());
        expect(activeLedger.draftIds("window-1")).toContain(draftId);
        const projected = activeLedger.windows
          .get("window-1")
          .landingDrafts.find((draft) => draft.id === draftId);
        expect(projected?.content).toEqual(TYPED);
        useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { phase: "creating", sendTaken: false });
        expectUnclaimedStage();
        const originalLifetime = captureStagedHandoffLifetime();
        expect(originalLifetime.accountId).toBe("user-a");
        const capturedPress = Promise.withResolvers<WritePress>();
        const capturedDeadline = Promise.withResolvers<LandingSendDeadline>();
        observePress = capturedPress.resolve;
        observeDeadline = capturedDeadline.resolve;
        const launch =
          Promise.withResolvers<NonNullable<StagedSandbox["chatLaunch"]>>();
        const unsubscribe = useStagedSandboxStore.subscribe((state) => {
          const current = state.bySurface[SURFACE];
          if (
            current?.ownerId === draftId &&
            current.sendTaken &&
            current.chatLaunch !== undefined &&
            current.chatLaunch !== null
          )
            launch.resolve(current.chatLaunch);
        });
        stopObservations.push(unsubscribe);
        // Mounted as the start page mounts a draft: seeded with the draft's
        // own run selection, so the staged launch captures its Claude pick.
        const mountedView = mountComposerWithDraftShell(draftId, null, binding);
        view = mountedView;
        requestQuery = host.composerQueryClient;
        typeComposerContent();
        act(() => draftRuntimeRegistry.flush(draftId));
        await wait(flushLandingDraftProjection());
        expect(
          activeLedger.windows
            .get("window-1")
            .landingDrafts.find((draft) => draft.id === draftId)?.content,
        ).toEqual(TYPED);
        const ready = waitFor(
          () => {
            const candidate = screen.getByRole("button", {
              name: "Submit landing",
            });
            expect(candidate).toBeInstanceOf(HTMLButtonElement);
            if (!(candidate instanceof HTMLButtonElement) || candidate.disabled)
              throw new Error("the real composer was not ready to send");
          },
          { timeout: 15_000 },
        );
        await wait(ready);
        expectComposerFollowing(draftId);
        fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
        const capturedLaunch = await wait(launch.promise);
        const press = await wait(capturedPress.promise);
        expect(press.signIn).not.toBeNull();
        expect(writePressModule.writePressEnded(press)).toBe(false);
        expect(readStagedSandbox(SURFACE)?.chatLaunch).toBe(capturedLaunch);
        await pinComposerToHost();
        act(() =>
          useStagedSandboxStore.getState().report(SURFACE, {
            phase: "handoff",
            createdHostId: hostId,
            createdSandboxId: "sandbox-awake",
            handedOffSandboxId: "sandbox-awake",
          }),
        );
        expect(readStagedSandbox(SURFACE)?.chatLaunch).toBe(capturedLaunch);
        expect(await wait(transferred.promise)).toBe(true);
        // The owning runtime's idle transition must land before teardown.
        unfinished.push(runtimeIdle.promise);
        const deadline = await wait(capturedDeadline.promise);
        const create = await wait(requester.nextRequest("epic.create"));
        const socket = await wait(requester.nextSocket());
        // One shared WsRpcClient and exactly one socket bind this queued request
        // to the OPEN held below, even if placement also issued a read.
        expect(requester.sockets()).toEqual([socket]);
        const completion = create.completion.then(
          (value) => ({ kind: "resolved" as const, value }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
        await wait(writeOpen(socket));
        expect(socket.sentFrames.map((frame) => frame.kind)).toEqual(["open"]);
        const sent = sentHandoff();
        expect(sent).toMatchObject({
          hostId,
          userId: "user-a",
          content: TYPED,
        });
        expectHandoffSaved(sent.epicId);
        expect(ownerReads).toBeGreaterThan(ownerCountBefore);
        const expectedDispatchRevision =
          scenario === "main-clear"
            ? await clearFromSibling()
            : originalLifetime.clearRevision;
        expect(writePressModule.writePressEnded(press)).toBe(false);
        expect(deadline.signal.aborted).toBe(false);
        expect(deadline.pastDeadline()).toBe(false);
        expect(accountWriteLifetimeCurrent(originalLifetime)).toBe(true);
        expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-a");
        expect(draftById(draftId)?.content).toEqual(TYPED);
        const removed = Promise.withResolvers<void>();
        const stopDraft = useLandingDraftStore.subscribe(() => {
          if (draftById(draftId) === undefined) removed.resolve();
        });
        stopObservations.push(stopDraft);
        const dispatchClear = Promise.withResolvers<number | null>();
        observeClear = dispatchClear.resolve;
        const nextFrame = socket
          .nextSend()
          .then((frame) => ({ kind: "frame" as const, frame }));
        const extraSocket = requester
          .nextSocket()
          .then(() => ({ kind: "extra-socket" as const }));
        socket.fireMessage(acceptedCreateOpenAck());
        const clearRead = await wait(
          Promise.race([
            dispatchClear.promise.then((revision) => ({
              kind: "read" as const,
              revision,
            })),
            completion.then((value) => ({ kind: "completed" as const, value })),
          ]),
        );
        observeClear = null;
        if (clearRead.kind !== "read")
          throw new Error(
            "create completed before the dispatch-side Clear read",
          );
        expect(clearRead.revision).toBe(expectedDispatchRevision);
        const expectDispatchOutcome = async (): Promise<void> => {
          const outcome = await wait(
            Promise.race([
              nextFrame,
              extraSocket,
              completion.then((value) => ({
                kind: "completion" as const,
                value,
              })),
            ]),
          );
          if (outcome.kind === "extra-socket")
            throw new Error("another socket broke the held-OPEN witness");
          if (scenario === "main-clear") {
            if (outcome.kind !== "completion")
              throw new Error("cleared create emitted a frame");
            expect(outcome.value.kind).toBe("rejected");
            if (
              outcome.value.kind !== "rejected" ||
              !(outcome.value.error instanceof HostRpcError)
            )
              throw new Error(
                "cleared create did not return a typed transport refusal",
              );
            expect(hostWriteFailureOutcome(outcome.value.error, hostId)).toBe(
              "not-sent",
            );
            expect(sentEpicCreates(requester)).toEqual([]);
          } else {
            if (outcome.kind !== "frame" || outcome.frame.kind !== "request")
              throw new Error("the live create did not reach the host");
            const frame = outcome.frame;
            expect(frame.method).toBe("epic.create");
            expect(frame.params).toMatchObject({
              epic: { id: sent.epicId, initialUserPrompt: "hello" },
            });
            socket.fireMessage({
              kind: "response",
              requestId: frame.requestId,
              method: frame.method,
              schemaVersion: frame.schemaVersion,
              result: { roomInfo: null, task: null, initialTurnStarted: true },
              error: null,
            });
            expect((await wait(completion)).kind).toBe("resolved");
          }
        };
        await expectDispatchOutcome();
        await wait(runtimeIdle.promise);
        if (activity.duplicate || epicCreateCount(requester) !== 1)
          throw new Error("the sending attempt repeated during observation");
        if (scenario === "main-clear") {
          expect(draftById(draftId)?.content).toEqual(TYPED);
          expect(sentEpicCreates(requester)).toEqual([]);
        } else {
          await wait(removed.promise);
          expect(draftById(draftId)).toBeUndefined();
        }
        observePress = null;
        observeDeadline = null;
        mountedView.unmount();
        view = null;
        requestQuery?.clear();
        requestQuery = null;
        stopDriver();
        stopDriver = () => undefined;
        requester.requester.dispose();
        requester.releaseIdle();
        queue = null;
      };

      for (const scenario of ["live", "main-clear"] as const)
        await runScenario(scenario);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    }
    try {
      await finish();
    } catch (error: unknown) {
      if (bodyFailed)
        throw new AggregateError(
          [bodyError, error],
          "staged queue body and cleanup failed",
        );
      throw error;
    }
    if (bodyFailed) throw bodyError;
  });
});
