import "fake-indexeddb/auto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { expect, describe, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestAuthSession, DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { UndeliveredSendsTestMain, ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { nodeUndeliveredSendsFs } from "../../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { recordMapStorageKey } from "@/lib/persist/keys";
import type { HostDirectoryFixture } from "./landing-composer-real-actions-harness-core";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import type { RealSignInBinding } from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { QueuedEpicRequester } from "@/hooks/epic/__tests__/queued-epic-create-fixture";

const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: { os: "linux", cpus: 2, memoryMb: 8192, diskMb: null, region: "us-east", idleMinutes: 30, destroyAfterRestingMinutes: null },
  name: "",
  wakeString: null,
};

describe("desktop staged placement", () => {
  it("hands a Start-page Send to a new sandbox to one pending row and one create", async ({ signal }) => {
    const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    const unfinished: Array<Promise<unknown>> = [];
    let lastAwaited = "setup:start";
    let lastCompleted = "setup:none";
    let cleanupPhase = "not-started";
    let firstSkippedCleanup: string | null = null;
    let firstInterruptedCleanup: string | null = null;
    let firstFailedCleanup: string | null = null;
    const mark = (label: string): void => { lastAwaited = label; };
    const stopped = Promise.withResolvers<void>();
    const stoppedNotice = (): void => stopped.resolve();
    signal.addEventListener("abort", stoppedNotice, { once: true });
    if (signal.aborted) stopped.resolve();
    const observe = async <T,>(work: Promise<T>): Promise<T> => {
      const thisWait = lastAwaited;
      void work.catch(() => undefined);
      signal.throwIfAborted();
      const answer = await Promise.race([
        work.then((value) => ({ kind: "value" as const, value })),
        stopped.promise.then(() => ({ kind: "aborted" as const })),
      ]).catch((error: unknown) => {
        throw new Error(`staged queue wait failed: ${thisWait}`, { cause: error });
      });
      if (answer.kind === "aborted") throw signal.reason;
      signal.throwIfAborted();
      lastCompleted = thisWait;
      return answer.value;
    };
    const wait = <T,>(work: Promise<T>): Promise<T> => {
      unfinished.push(work);
      return observe(work);
    };

    let main: DesktopStateTestMain | null = null;
    let ledger: LandingSendsTestMain | null = null;
    let sends: UndeliveredSendsTestMain | null = null;
    let detachProjection = (): void => undefined;
    let cleanupHarness = (): void => undefined;
    const preMainCloseDisposers: Array<() => void> = [];
    let signIn: RealSignInBinding | null = null;
    let view: { unmount(): void } | null = null;
    let stopProjection: (() => void) | null = null;
    let flushProjection: (() => Promise<void>) | null = null;
    const testSpies: Array<() => void> = [];
    let requestQuery: QueryClient | null = null;
    let queue: QueuedEpicRequester | null = null;
    const requesters: QueuedEpicRequester[] = [];
    const stopObservations: Array<() => void> = [];
    let cleanupError: unknown = null;
    let bodyFailed = false;
    let bodyError: unknown = null;
    let disposeImages = (): void => undefined;
    let acquisitionFailed = false;
    let duplicateActivity = false;
    let cleanupStarted = false;
    let syncDisposed = false;
    let cleanupPromise: Promise<void> | null = null;
    const acquire = <T,>(pending: Promise<T>, keep: (value: T) => void, late: (value: T) => Promise<void> | void): Promise<T> => {
      const tracked = pending.then(async (value) => {
        if (signal.aborted || cleanupStarted) {
          acquisitionFailed = true;
          await late(value);
          throw new Error("fixture acquisition completed after teardown started");
        }
        keep(value);
        return value;
      }, (error: unknown) => { acquisitionFailed = true; throw error; });
      return wait(tracked);
    };
    const load = <T,>(pending: Promise<T>): Promise<T> => acquire(pending, () => undefined, () => undefined);
    const disposeSync = (): void => {
      cleanupStarted = true;
      if (syncDisposed) return;
      syncDisposed = true;
      const mounted = view;
      const activeQueue = queue;
      const detach = detachProjection;
      view = null;
      queue = null;
      detachProjection = () => undefined;
      for (const stop of [
        () => mounted?.unmount(),
        () => activeQueue?.requester.dispose(),
        () => detach(),
      ]) {
        try { stop(); } catch (error: unknown) { cleanupError ??= error; }
      }
    };
    signal.addEventListener("abort", disposeSync, { once: true });
    if (signal.aborted) disposeSync();
    const finish = (): Promise<void> => {
      if (cleanupPromise !== null) return cleanupPromise;
      cleanupStarted = true;
      const finished = Promise.withResolvers<void>();
      cleanupPromise = finished.promise;
      void (async () => {
        cleanupPhase = "dispose-sync";
        disposeSync();
        const errors: unknown[] = [];
        let complete = !signal.aborted && !acquisitionFailed;
        const drain = async (work: Promise<unknown>): Promise<void> => {
          if (signal.aborted) { complete = false; firstSkippedCleanup ??= cleanupPhase; return; }
          try {
            const done = await Promise.race([work.then(() => true), stopped.promise.then(() => false)]);
            if (!done) { complete = false; firstInterruptedCleanup ??= cleanupPhase; }
          } catch (error: unknown) { complete = false; firstFailedCleanup ??= cleanupPhase; errors.push(error); }
        };
        cleanupPhase = "owned-operations";
        await drain(Promise.allSettled(unfinished));
        cleanupPhase = "projection-flush";
        if (!signal.aborted && flushProjection !== null) await drain(flushProjection());
        cleanupPhase = "projection-dispose";
        try { stopProjection?.(); } catch (error: unknown) { complete = false; errors.push(error); }
        stopProjection = null;
        flushProjection = null;
        cleanupPhase = "harness-cleanup";
        try { cleanupHarness(); } catch (error: unknown) { complete = false; errors.push(error); }
        cleanupHarness = () => undefined;
        cleanupPhase = "renderer-disposers";
        for (const stop of preMainCloseDisposers.splice(0)) {
          try { stop(); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        cleanupPhase = "release-idle";
        for (const requester of requesters) {
          try { requester.releaseIdle(); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        cleanupPhase = "sends-close";
        if (!signal.aborted && sends !== null) await drain(sends.close());
        if ((signal.aborted || !complete) && sends !== null) {
          try { sends.closeWindow("window-1"); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        try { disposeImages(); } catch (error: unknown) { complete = false; errors.push(error); }
        cleanupPhase = "ledger-close";
        if (!signal.aborted && ledger !== null) await drain(ledger.close());
        if (signal.aborted && ledger !== null) {
          try { ledger.stop(); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        cleanupPhase = "main-quit";
        if (!signal.aborted && main !== null) await drain(main.quit());
        cleanupPhase = "restore-spies";
        for (const restore of testSpies.splice(0).reverse()) {
          try { restore(); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        try {
          if (originalFetch === undefined) Reflect.deleteProperty(globalThis, "fetch");
          else Object.defineProperty(globalThis, "fetch", originalFetch);
        } catch (error: unknown) { complete = false; errors.push(error); }
        if (cleanupError !== null) complete = false;
        if (duplicateActivity || requesters.some((requester) => requester.requestCompletions().filter((request) => request.method === "epic.create").length > 1)) {
          complete = false;
          errors.push(new Error("unexpected or late requester activity"));
        }
        cleanupPhase = "stop-observers";
        for (const stop of stopObservations.splice(0)) {
          try { stop(); } catch (error: unknown) { complete = false; errors.push(error); }
        }
        const requestCountsAtStop = requesters.map((requester) => requester.requestCompletions().length);
        // Recheck the raw request and frame records before permitting deletion.
        cleanupPhase = "final-evidence";
        if (duplicateActivity || requesters.some((requester) =>
          requester.requestCompletions().filter((request) => request.method === "epic.create").length > 1 ||
          requester.sockets().flatMap((socket) => socket.sentFrames).filter((frame) => frame.kind === "request" && frame.method === "epic.create").length > 1))
          complete = false;
        if (main !== null && ledger !== null) {
          try {
            if (!main.service.isDrained() || main.service.unsavedStores().length > 0 || !ledger.disk.isDrained()) {
              complete = false;
              errors.push(new Error("desktop fixture has unfinished or unsaved writes"));
            }
          } catch (error: unknown) { complete = false; errors.push(error); }
        }
        // An already-started remove is still uncertain on timeout.
        cleanupPhase = "remove-directory";
        if (complete && !bodyFailed && !signal.aborted && main !== null)
          await drain(rm(main.directory, { recursive: true, force: true }));
        if (duplicateActivity || requesters.some((requester, index) =>
          requester.requestCompletions().length !== requestCountsAtStop[index]))
          complete = false;
        const summary = `last awaited ${lastAwaited}; last completed ${lastCompleted}; first skipped cleanup ${firstSkippedCleanup ?? "none"}; first interrupted cleanup ${firstInterruptedCleanup ?? "none"}; first failed cleanup ${firstFailedCleanup ?? "none"}; cleanup ${cleanupPhase}`;
        if (!complete || signal.aborted || acquisitionFailed)
          errors.push(new Error(`staged queue fixture drain incomplete; ${summary}`));
        signal.removeEventListener("abort", disposeSync);
        signal.removeEventListener("abort", stoppedNotice);
        if (cleanupError !== null) errors.push(cleanupError);
        if (errors.length > 0)
          throw new AggregateError(errors, `staged queue fixture cleanup incomplete; ${summary}`);
      })().then(finished.resolve, finished.reject);
      return cleanupPromise;
    };
    onTestFinished(finish);
    try {
      signal.throwIfAborted();
      const session = new DesktopStateTestAuthSession();
      mark("acquire-main");
      main = await acquire(DesktopStateTestMain.createWithSession(session),
        (value) => { main = value; }, (value) => value.quit());
      main.setSignedIn("user-a", "user-a@example.com");
      const clock = new ManualSendsClock();
      const mainForWindows = main;
      mark("acquire-ledger");
      ledger = await acquire(LandingSendsTestMain.attachWithDraftAccountAndWindows(
        main.service, main.directory, clock, session,
        (windows) => windows.followAccounts(mainForWindows.admissions),
      ), (value) => { ledger = value; }, (value) => value.stop());
      main.attachSavedLandingWindows(ledger.windows, ledger.disk);
      const window = ledger.openWindow("window-1");
      mark("load-images");
      const imageModule = await load(import("../../../../../../desktop/src/electron-main/draft-images/draft-image-store"));
      const stateModule = await load(import("../../../../../../desktop/src/electron-main/desktop-state/desktop-state-service"));
      const images = new imageModule.DraftImageStore({ directory: join(main.directory, "draft-images"),
        logger: { info: () => undefined, warn: () => undefined }, ledger: main.service, clock: stateModule.systemDesktopStateClock });
      disposeImages = () => images.dispose();
      mark("load-image-store");
      await wait(images.load());
      mark("acquire-sends");
      sends = await acquire(UndeliveredSendsTestMain.attach({
        service: main.service, folder: main.directory, clock, fs: nodeUndeliveredSendsFs,
      }), (value) => { sends = value; }, (value) => value.close());
      sends.attachPendingLandingReturn(main.admissions, ledger.windows, images);
      const pendingBridge = sends.bridgeForDocument("window-1", window.document);
      const finishPendingReturn = pendingBridge.finishLandingReturn;
      if (finishPendingReturn === undefined) throw new Error("missing pending return IPC");
      expect(finishPendingReturn({ kind: "source-removal-capability" })).toBe("source-removal-v1");
      mark("load-sendsPort");
      const sendsPort = await load(import("@/lib/persist/undelivered-sends-port"));
      preMainCloseDisposers.push(() => sendsPort.resetUndeliveredSendsForTests());
      signal.throwIfAborted();
      sendsPort.installDesktopUndeliveredSends(pendingBridge);

      // The test alone loads the hook-free harness after the actual bridge.
      // Its mocks register before it imports the real composer and stores.
      mark("load-harness");
      const harness = await acquire(import("./landing-composer-real-actions-harness-core"),
        () => undefined, () => undefined);
      const { LANDING_SURFACE: SURFACE, HOST_ID, EMPTY_TERMINAL, TYPED, sharedComposerMocks, typeComposerContent, mountComposerWithDraftSurface } = harness;
      mark("load-hostFixtures");
      const hostFixtures = await load(import("@traycer-clients/shared/host-client/mock/mock-host-directory"));
      mark("load-manifestRegistry");
      const manifestRegistry = await load(import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"));
      mark("load-preferenceModule");
      const preferenceModule = await load(import("@/lib/persist/preference-storage"));
      mark("load-landingPort");
      const landingPort = await load(import("@/lib/persist/landing-sends-port"));
      mark("load-projectionModule");
      const projectionModule = await load(import("@/lib/windows/per-window-projection-debounce"));
      mark("load-landingStore");
      const landingStore = await load(import("@/stores/home/landing-draft-store"));
      mark("load-authStore");
      const authStore = await load(import("@/stores/auth/auth-store"));
      mark("load-runtimeRegistry");
      const runtimeRegistry = await load(import("@/stores/home/draft-runtime-registry"));
      mark("load-stageStore");
      const stageStore = await load(import("@/stores/composer/staged-sandbox-store"));
      mark("load-hostSelection");
      const hostSelection = await load(import("@/stores/host/surface-host-selection-store"));
      mark("load-signInFixture");
      const signInFixture = await load(import("@/hooks/environment/__tests__/real-sign-in-binding"));
      mark("load-epicMutationModule");
      const epicMutationModule = await load(import("@/hooks/epic/use-epic-create-mutation"));
      mark("load-modelCatalogModule");
      const modelCatalogModule = await load(import("@/hooks/harnesses/use-gui-harness-catalog"));
      mark("load-queryModule");
      const queryModule = await load(import("@/lib/query-client"));
      mark("load-queueFixture");
      const queueFixture = await load(import("@/hooks/epic/__tests__/queued-epic-create-fixture"));
      mark("load-persist");
      const persist = await load(import("@/lib/persist"));
      const { mockLocalHostEntry } = hostFixtures;
      const { recordNegotiatedHostManifest } = manifestRegistry;
      const { bindAccountPreferences, boundAccountPreferences, installedAccountPreferences, openDesktopPreferences, subscribeAccountPreferences, desktopWriteAdmission } = preferenceModule;
      const { installDesktopLandingSends } = landingPort;
      const { createDesktopPerWindowProjectionBridge } = projectionModule;
      const { applyLandingDraftDesktopProjection, flushLandingDraftProjection, setLandingDraftDesktopProjectionBridge, useLandingDraftStore } = landingStore;
      const { useAuthStore } = authStore;
      const { draftRuntimeRegistry } = runtimeRegistry;
      const { readStagedSandbox, useStagedSandboxStore } = stageStore;
      const { useSurfaceHostSelectionStore } = hostSelection;
      const { createRealSignInBinding } = signInFixture;
      const { queryClient } = queryModule;
      const { createQueuedEpicRequesterForIdentity } = queueFixture;
      const { persistKey, STORE_KEYS } = persist;
      const { host } = sharedComposerMocks();
      const previousAuth = useAuthStore.getState();
      const previousPreferenceTarget = boundAccountPreferences();
      detachProjection = () => setLandingDraftDesktopProjectionBridge(null);
      preMainCloseDisposers.push(
        () => bindAccountPreferences(previousPreferenceTarget),
        () => signIn?.dispose(),
        () => useAuthStore.setState(previousAuth, true),
        () => { requestQuery?.clear(); host.composerQueryClient?.clear(); },
        () => { host.binding = null; host.placementClient = null; host.placementHostId = HOST_ID; host.hostlessSource = false; host.composerQueryClient = null; host.composerHostId = null; },
        () => queryClient.clear(),
      );
      cleanupHarness = () => harness.cleanupComposerHarness();
      harness.setupComposerHarness();
      const activeLedger = ledger;
      const preferenceBridge = main.bridge;
      installDesktopLandingSends(window.landingSends);
      mark("open-preferences");
      await wait(openDesktopPreferences(preferenceBridge));
      const accountInstalled = Promise.withResolvers<void>();
      const unlisten = subscribeAccountPreferences(() => {
        if (installedAccountPreferences() === "user-a") accountInstalled.resolve();
      });
      stopObservations.push(unlisten);
      bindAccountPreferences({ accountId: "user-a", legacyEmail: "user-a@example.com" });
      if (installedAccountPreferences() === "user-a") accountInstalled.resolve();
      mark("account-install");
      await observe(accountInstalled.promise);
      const admission = desktopWriteAdmission();
      if (admission === null || admission.accountId !== "user-a")
        throw new Error("the test window has no A admission");
      mark("bind-landing-account");
      expect(await wait(ledger.windows.bindLandingAccount("window-1", "user-a", admission.admissionId))).toBe(true);
      const projection = createDesktopPerWindowProjectionBridge({ update: window.updateWindowState });
      stopProjection = () => projection.dispose();
      flushProjection = () => projection.flush();
      projection.setLandingAdmission(null);
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(window.firstSnapshot());
      projection.setLandingAdmission(admission.writeAdmissionId ?? admission.admissionId);
      window.onSnapshot(applyLandingDraftDesktopProjection);

      mark("acquire-auth");
      signIn = await acquire(createRealSignInBinding(),
        (value) => { signIn = value; }, (value) => value.dispose());
      // The real-auth helper intentionally has no local host. The controlled
      // directory and queued requester use the same synthetic local entry.
      const { hostId, websocketUrl, version } = mockLocalHostEntry;
      if (mockLocalHostEntry.kind !== "local" || mockLocalHostEntry.transportDialability !== "dialable" || websocketUrl === null || version === null)
        throw new Error("the synthetic local entry is not dialable");
      const localEntry = { ...mockLocalHostEntry, kind: "local" as const, websocketUrl, version, transportDialability: "dialable" as const };
      const directory: HostDirectoryFixture = {
        findById: (candidate) => candidate === hostId ? localEntry : null,
        refresh: () => Promise.resolve([]),
        getLocalHostId: () => hostId,
        onChange: () => ({ dispose: () => undefined }),
      };
      host.binding = { auth: signIn.auth, directory };
      const ownerSpy = vi.spyOn(signIn.runnerHost, "readHostOwnership").mockImplementation((_bearer, candidate) => {
        if (candidate !== hostId) throw new Error("owner read used a different host");
        const answer: HostOwnershipResult = { kind: "ok", host: { hostId, owner: { kind: "user", id: "user-a" }, kind: "personal", sharingGeneration: null, environmentId: null } };
        return Promise.resolve(answer);
      });
      stopObservations.push(() => ownerSpy.mockRestore());
      host.placementHostId = hostId;
      host.hostlessSource = true;
      recordNegotiatedHostManifest(hostId, { "epic.create": { major: 1, minor: 2 } });
      const binding = signIn.binding;
      const mutationLoad = vi.importActual<typeof import("@/hooks/epic/use-epic-create-mutation")>("@/hooks/epic/use-epic-create-mutation");
      mark("load-actualMutation");
      const actualMutation = await load(mutationLoad);
      const mutationSpy = vi.spyOn(epicMutationModule, "useEpicCreateForClient").mockImplementation(actualMutation.useEpicCreateForClient);
      testSpies.push(() => mutationSpy.mockRestore());
      const originalModels = modelCatalogModule.useGuiHarnessModelsQueryForClient;
      const modelsSpy = vi.spyOn(modelCatalogModule, "useGuiHarnessModelsQueryForClient").mockImplementation((client, harnessId, cwd, activity) => ({
        ...originalModels(client, harnessId, cwd, activity),
        entryHash: JSON.stringify([client?.getActiveHostId() ?? null, harnessId, cwd, activity.profileId]),
      }));
      testSpies.push(() => modelsSpy.mockRestore());
      const previousRunnerHost = Object.getOwnPropertyDescriptor(globalThis, "runnerHost");
      if (previousRunnerHost !== undefined) throw new Error("desktop window global already installed");
      Reflect.set(globalThis, "runnerHost", { windows: { windowId: "window-1" } });
      preMainCloseDisposers.push(() => { Reflect.deleteProperty(globalThis, "runnerHost"); });
      // The desktop renderer has Web Locks and jsdom does not. The send's
      // reservation is granted as the API grants it: after the request returns.
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: { request: (_name: string, _options: LockOptions, callback: () => Promise<void>) => Promise.resolve().then(callback) },
      });
      testSpies.push(() => {
        if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
        else Object.defineProperty(navigator, "locks", originalLocks);
      });
      const imagePartition = await load(import("@/lib/composer/landing-image-store"));
      expect(imagePartition.landingImagePartition()).toBe("window-1");
      const tabs = await load(import("@/stores/tabs/store"));
      const coordinator = await load(import("@/stores/tabs/tab-command-coordinator"));
      const pendingStore = await load(import("@/stores/sandboxes/pending-sandbox-send-store"));
      const actionsModule = await load(import("@/components/home/hooks/use-landing-composer-actions"));
      const actualActions = actionsModule.useLandingComposerActions;
      let actionCalls = 0;
      let actionObservation: { desktop: boolean; handCalled: boolean } | null = null;
      let submitCalls = 0;
      let submittedPromise: Promise<unknown> | null = null;
      type SubmitTerminal =
        | { readonly kind: "resolved"; readonly value: unknown }
        | { readonly kind: "rejected"; readonly error: unknown }
        | { readonly kind: "threw"; readonly error: unknown };
      const submitTerminal = Promise.withResolvers<SubmitTerminal>();
      host.observeSubmit = (observation) => {
        submitCalls += 1;
        if (submitCalls > 1 || cleanupStarted) duplicateActivity = true;
        if (observation.kind === "threw") {
          submitTerminal.resolve({ kind: "threw", error: observation.error });
        } else if (observation.value instanceof Promise) {
          submittedPromise = observation.value;
          const settled = observation.value.then(
            (value) => ({ kind: "resolved" as const, value }),
            (error: unknown) => ({ kind: "rejected" as const, error }),
          );
          unfinished.push(settled);
          void settled.then(submitTerminal.resolve);
        } else {
          submitTerminal.resolve({ kind: "resolved", value: observation.value });
        }
      };
      testSpies.push(() => { host.observeSubmit = null; });
      // The staged launch: main removes the source, then the task is created.
      const launch = Promise.withResolvers<void>();
      const actionSpy = vi.spyOn(actionsModule, "useLandingComposerActions").mockImplementation((target) => {
        const actions = actualActions(target);
        return { ...actions, startTaskOnStagedSandbox: (args) => {
          let handCalled = false;
          const result = actions.startTaskOnStagedSandbox({ ...args, hand: (id) => { handCalled = true; return args.hand(id); } });
          actionCalls += 1;
          if (actionCalls > 1 || cleanupStarted) duplicateActivity = true;
          actionObservation = { desktop: args.stagedDesktop === true, handCalled };
          if (result instanceof Promise) {
            unfinished.push(result);
            launch.resolve(result);
          }
          return result;
        } };
      });
      testSpies.push(() => actionSpy.mockRestore());
      queue = createQueuedEpicRequesterForIdentity({ hostId, userId: "user-a", retryPolicy: null });
      const requester = queue;
      requesters.push(requester);
      const stopRequests = requester.onRequest((request) => {
        if (cleanupStarted) duplicateActivity = true;
        unfinished.push(request.completion.then(() => undefined, () => undefined));
      });
      stopObservations.push(stopRequests);
      host.placementClient = requester.requester;
      host.hostlessSource = false;
      const draftId = useLandingDraftStore.getState().createDraft(EMPTY_TERMINAL);
      useLandingDraftStore.getState().setDraftContent(draftId, TYPED, { from: 1, to: 1 });
      coordinator.tabCommandCoordinator.installSourceReconciliation();
      tabs.useTabsStore.getState().setStripOrder([{ kind: "draft", id: draftId }]);
      expect(tabs.useTabsStore.getState().stripOrder).toContainEqual({ kind: "draft", id: draftId });
      useSurfaceHostSelectionStore.getState().setSelection(SURFACE, hostId);
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
      useStagedSandboxStore.getState().report(SURFACE, { phase: "creating", sendTaken: false });
      const pendingName = persistKey(STORE_KEYS.pendingSandboxSend);
      const stageName = persistKey(STORE_KEYS.stagedSandboxSend);
      expect(sendsPort.desktopUndeliveredSends()).toBe(true);
      sendsPort.requireUndeliveredSendsLoaded(pendingName);
      sendsPort.requireUndeliveredSendsLoaded(stageName);
      const pendingBefore = { ...pendingStore.usePendingSandboxSendStore.getState().sends };
      const mainPendingBefore = sendsPort.listUndeliveredSends(pendingName);
      const mainStagesBefore = sendsPort.listUndeliveredSends(stageName);
      view = mountComposerWithDraftSurface(draftId, null, binding);
      requestQuery = host.composerQueryClient;
      typeComposerContent();
      act(() => draftRuntimeRegistry.flush(draftId));
      mark("project-typed-source");
      await wait(flushLandingDraftProjection());
      const saved = activeLedger.windows.get("window-1").landingDrafts.find((draft) => draft.id === draftId);
      expect(saved?.content).toEqual(TYPED);
      const ready = waitFor(() => {
        const button = screen.getByRole("button", { name: "Submit landing" });
        if (!(button instanceof HTMLButtonElement) || button.disabled) throw new Error("composer not ready");
        expect(host.composerHostId).toBe(hostId);
      }, { timeout: 15_000 });
      mark("composer-ready");
      await wait(ready);
      const stage = readStagedSandbox(SURFACE);
      if (stage === null || stage.sendTaken) throw new Error("the source stage is not ready");
      fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
      mark("observe-submit-terminal");
      const terminal = await observe(submitTerminal.promise);
      expect(submitCalls).toBe(1);
      if (terminal.kind !== "resolved")
        throw new Error(`staged gesture ${terminal.kind}`, { cause: terminal.error });
      expect(terminal.value).toBe(true);
      expect(submittedPromise).not.toBeNull();
      expect(actionCalls).toBe(1);
      expect(actionObservation).toEqual({ desktop: true, handCalled: true });

      // One pending row, in memory and in main, holding the staged sandbox.
      const pendingIds = Object.keys(pendingStore.usePendingSandboxSendStore.getState().sends)
        .filter((id) => !Object.hasOwn(pendingBefore, id));
      expect(pendingIds).toHaveLength(1);
      const [pendingId] = pendingIds;
      const pendingKey = recordMapStorageKey(pendingName, pendingId);
      expect(Object.hasOwn(mainPendingBefore.entries, pendingKey)).toBe(false);
      expect(sendsPort.listUndeliveredSends(pendingName).entries[pendingKey]).toBeDefined();
      expect(sendsPort.listUndeliveredSends(stageName)).not.toEqual(mainStagesBefore);
      expect(readStagedSandbox(SURFACE)).toBeNull();

      // Main removes the source, then exactly one create goes to the host.
      mark("observe-create");
      const create = await wait(requester.nextRequest("epic.create"));
      const socket = await wait(requester.nextSocket());
      const completion = create.completion.then(
        (value) => ({ kind: "resolved" as const, value }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      mark("open-create-socket");
      await wait(queueFixture.writeOpen(socket));
      const nextFrame = socket.nextSend();
      socket.fireMessage(queueFixture.acceptedCreateOpenAck());
      mark("observe-create-frame");
      const frame = await wait(nextFrame);
      if (frame.kind !== "request" || frame.method !== "epic.create")
        throw new Error("the staged create did not reach the host");
      socket.fireMessage({ kind: "response", requestId: frame.requestId, method: frame.method, schemaVersion: frame.schemaVersion, result: { roomInfo: null, task: null, initialTurnStarted: true }, error: null });
      mark("observe-create-completion");
      expect((await wait(completion)).kind).toBe("resolved");
      mark("observe-launch");
      await wait(launch.promise);
      expect(activeLedger.windows.get("window-1").landingDrafts.find((draft) => draft.id === draftId)).toBeUndefined();
      expect(sendsPort.listUndeliveredSends(pendingName).entries[pendingKey]).toBeDefined();
      expect(requester.requestCompletions().filter(({ method }) => method === "epic.create")).toHaveLength(1);
      expect(requester.sockets().flatMap(({ sentFrames }) => sentFrames.filter((sent) => sent.kind === "request" && sent.method === "epic.create"))).toHaveLength(1);
    } catch (error: unknown) {
      bodyFailed = true;
      bodyError = error;
    } finally {
      try { await finish(); } catch (error: unknown) {
        if (bodyFailed) throw new AggregateError([bodyError, error], "placement body and cleanup failed");
        throw error;
      }
    }
    if (bodyFailed) throw bodyError;
  });
});
