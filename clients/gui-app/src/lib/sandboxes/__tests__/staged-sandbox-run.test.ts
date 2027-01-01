import {
  harness,
  RESTING,
  stagedSandboxRuns,
} from "./staged-sandbox-run-test-support";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { createElement, type ReactElement } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { HostRuntimeProvider, hostRpcRegistry } from "@/lib/host";
import { createAppQueryClient } from "@/lib/query-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  createPendingStageStorage,
  readTerminalRequest,
  swapTerminalRequest,
} from "@/lib/sandboxes/pending-stage-storage";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { useStagedSandboxSend } from "@/components/composer/use-staged-sandbox-send";
import {
  useLandingReturnedSandbox,
  useTaskTerminalRequest,
} from "@/hooks/sandboxes/use-returned-sandbox-stage";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { PENDING_BOOKING } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import {
  createSandboxViaHttp,
  type SandboxCatalogueFetchResult,
  type SandboxListFetchResult,
  type SandboxCreateFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_RATE_LIMIT_FIXTURE } from "@traycer/protocol/host/__tests__/sandbox-rate-limit-fixture";
import {
  createFailure,
  runStagedSandbox,
  settleVerdict,
  STAGED_CREATE_BUDGET_MS,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  installSetupOriginDraft,
  SETUP_ORIGIN,
} from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { resetTabsStoreForTest } from "@/stores/tabs/test-support/tabs-store-fixtures";
import { withoutTabRecovery } from "@/lib/tab-recovery/history";

import {
  handoffOwnerLive,
  holdHandoffOwner,
  ownerGoneOnUnmount,
  handOverStagedSandbox,
  readStagedSandbox,
  retireStagedCreatesBeforeSignOut,
  useStagedSandboxStore,
  stagedCreateNeedsFreshKey,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  sandboxHostEntryFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { openLandingStagedTerminal } from "@/components/composer/use-staged-sandbox-send";
import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import * as pendingStageAuthority from "@/lib/sandboxes/pending-stage-authority";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { markSentToSandbox } from "@/stores/host/in-use-sandboxes";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  created,
  DIALABLE,
  harness as baseHarness,
  LEGACY_READY_SETTINGS,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  type RunHarness,
  SANDBOX_ID,
  SHAPE,
  WINDOW_SURFACE_KEY,
} from "./staged-sandbox-run-harness";
import * as setupEvidence from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "./sandbox-host-directory-fixture";

let surfaceCount = 0;
let surfaceKey = "";
beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = composerSurfaceKey(`test-${surfaceCount}`);
});
const { run, runWithRequest, stageOf } = stagedSandboxRuns(() => surfaceKey);

const TEAM_NEW: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
  shape: SHAPE,
  name: "review-box",
  wakeString: null,
};

function resumeRetained(deps: StagedSandboxRunDeps): Promise<void> {
  return runWithRequest(false, true, deps);
}

async function handStage() {
  const { epicId, request, content, text, settings } = pendingSend({});
  const id = handPendingSandboxSend({
    fromSurfaceKey: surfaceKey,
    expectedStage: stageOf(),
    epicId,
    request,
    content,
    text,
    settings,
    epicConfirmed: true,
    now: 1_000,
  });
  if (!id) throw new Error("Send did not take the staged draft");
  const key = pendingSendSurfaceKey(id);
  const ownership = holdPendingSandboxSendOwnership(id);
  onTestFinished(() => {
    ownership.release();
    usePendingSandboxSendStore.setState({ sends: {} });
  });
  await ownership.ready;
  return { key, epicId };
}

function retainStartedAttempt(budgetMs: number): string {
  const store = useStagedSandboxStore.getState();
  store.stage(surfaceKey, PERSONAL_NEW);
  store.begin(surfaceKey, false, 900_000, false);
  store.report(surfaceKey, {
    createdSandboxId: SANDBOX_ID,
    createdHostId: NEW_HOST_ID,
    step: "booting",
    sendTaken: true,
    createAttempt: { budgetMs, startedAt: 1_000_000 },
  });
  const clientRequestId = readStagedSandbox(surfaceKey)?.clientRequestId;
  if (clientRequestId === null || clientRequestId === undefined)
    throw new Error("retained attempt has no key");
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  return clientRequestId;
}

describe("replacing a composer sandbox choice", () => {
  it("does not stop a create whose reply arrives after a different pick", async () => {
    const store = useStagedSandboxStore.getState();
    const dispatched = Promise.withResolvers<void>();
    const discarded = Promise.withResolvers<void>();
    const response = Promise.withResolvers<SandboxCreateFetchResult>();
    onTestFinished(() => response.resolve(created));
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          discarded.resolve(store.pick(surfaceKey, RESTING, RESTING.hostId));
          dispatched.resolve();
          return response.promise;
        },
      },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, deps);
    await dispatched.promise;

    response.resolve(created);
    await Promise.all([running, discarded.promise]);

    expect(stop).not.toHaveBeenCalled();
    expect(stageOf().target).toEqual(RESTING);
  });

  it("drops a key that never sent a create when a computer is picked", async () => {
    const preflight = Promise.withResolvers<void>();
    const { auth, deps } = harness({}, true);
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
    vi.spyOn(auth, "getSandboxCatalogue").mockImplementation(() => {
      preflight.resolve();
      return catalogue.promise;
    });
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, deps);
    await preflight.promise;
    expect(stageOf().clientRequestId).not.toBeNull();

    await store.pick(surfaceKey, null, "computer");
    catalogue.resolve({ kind: "ok", catalogue: { providers: [] } });
    await running;

    expect(auth.requests).toEqual([]);
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps the listed sandbox when its wake is replaced", async () => {
    const waking = Promise.withResolvers<void>();
    const awake = Promise.withResolvers<boolean>();
    const { auth, deps, wake } = harness({}, true);
    wake.mockImplementation(() => {
      waking.resolve();
      return awake.promise;
    });
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, RESTING);
    const running = run(false, deps);
    await waking.promise;

    const discarded = store.pick(surfaceKey, PERSONAL_NEW, null);
    awake.resolve(true);
    await Promise.all([running, discarded]);

    expect(stop).not.toHaveBeenCalled();
    expect(stageOf().target).toEqual(PERSONAL_NEW);
  });

  it("keeps an in-flight create once a pending Send adopts it", async ({
    signal,
  }) => {
    const dispatched = Promise.withResolvers<void>();
    const response = Promise.withResolvers<SandboxCreateFetchResult>();
    const interrupted = Promise.withResolvers<void>();
    const release = (): void => {
      response.resolve(created);
      interrupted.resolve();
    };
    signal.addEventListener("abort", release, { once: true });
    if (signal.aborted) release();
    const { auth, deps, directory } = baseHarness(
      {
        createSandbox: () => {
          dispatched.resolve();
          return response.promise;
        },
      },
      true,
      1_000_000,
    );
    let running: Promise<void> | null = null;
    let picking: Promise<unknown> | null = null;
    onTestFinished(async () => {
      response.resolve(created);
      const drained = Promise.allSettled(
        [running, picking].filter(
          (work): work is Promise<unknown> => work !== null,
        ),
      ).then(() => {
        directory.dispose();
        signal.removeEventListener("abort", release);
      });
      if (signal.aborted) {
        void drained.catch(() => undefined);
        throw new Error("adopted-stage cleanup interrupted");
      }
      await Promise.race([
        drained,
        interrupted.promise.then(() => {
          throw new Error("adopted-stage cleanup interrupted");
        }),
      ]);
    });
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    running = run(false, deps);
    const key = pendingSendSurfaceKey("adopted");
    try {
      await Promise.race([
        dispatched.promise,
        running.then(() => {
          throw new Error("Sandbox run ended before dispatch");
        }),
        interrupted.promise.then(() => {
          throw new Error("adopted-stage test interrupted");
        }),
      ]);
      signal.throwIfAborted();

      const source = stageOf();
      const handoff = handOverStagedSandbox({
        fromSurfaceKey: surfaceKey,
        toSurfaceKey: key,
        userId: null,
        stage: source,
        current: () => readStagedSandbox(surfaceKey) === source,
        patch: {
          clientRequestId: source.clientRequestId,
          ownerId: null,
          sendTaken: true,
          openTerminal: false,
        },
        restoreCurrent: null,
      });
      expect(handoff?.uncertain).toBe(false);
      picking = store.pick(surfaceKey, RESTING, RESTING.hostId);
      await Promise.race([
        picking,
        interrupted.promise.then(() => {
          throw new Error("adopted-stage test interrupted");
        }),
      ]);
    } finally {
      response.resolve(created);
    }
    await Promise.race([
      running,
      interrupted.promise.then(() => {
        throw new Error("adopted-stage test interrupted");
      }),
    ]);
    signal.throwIfAborted();

    expect(stop).not.toHaveBeenCalled();
    expect(readStagedSandbox(key)?.clientRequestId).toBe(
      auth.requests[0]?.clientRequestId,
    );
  });

  it("stops the identified row when a failed create is replaced", async () => {
    const { auth, deps } = harness(
      {
        lists: [
          listOf(
            row({
              id: "sbx_failed-create",
              hostId: "host-failed-create",
              state: "awake",
            }),
          ),
        ],
        createSandbox: () => ({
          ...refusal(502, "provider_failed"),
          createdSandbox: {
            sandboxId: "sbx_failed-create",
            hostId: "host-failed-create",
          },
        }),
      },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    await run(false, deps);
    expect(stageOf().failure).toMatchObject({ kind: "refused" });
    await useStagedSandboxStore.getState().pick(surfaceKey, RESTING, null);

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      "sbx_failed-create",
      "stop",
      null,
      expect.any(Number),
    );
    expect(stageOf().target).toEqual(RESTING);
  });

  it("stops the known sandbox while a same-key replay is in flight", async () => {
    const replayDispatched = Promise.withResolvers<void>();
    const replayAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const conflict: SandboxCreateFetchResult = {
      ...refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
      createdSandbox: { sandboxId: SANDBOX_ID, hostId: NEW_HOST_ID },
    };
    const { auth, deps } = harness({ createSandbox: () => conflict }, true);
    const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    await run(false, deps);
    const requestId = stageOf().clientRequestId;
    expect(stageOf().failure).toMatchObject({ freshCreateKey: false });
    store.cancel(surfaceKey);
    vi.spyOn(auth, "createSandbox").mockImplementationOnce(() => {
      replayDispatched.resolve();
      return replayAnswer.promise;
    });
    onTestFinished(() => replayAnswer.resolve(conflict));
    const running = run(false, deps);
    await replayDispatched.promise;
    expect(stageOf().clientRequestId).toBe(requestId);

    await store.pick(surfaceKey, RESTING, RESTING.hostId);
    expect(stop).toHaveBeenCalledExactlyOnceWith(
      SANDBOX_ID,
      "stop",
      null,
      expect.any(Number),
    );
    replayAnswer.resolve({ kind: "network-error", detail: "offline" });
    await running;
  });

  it("does not stop the previous sandbox when a fresh create is replaced during preflight", async () => {
    const { auth, deps } = harness(
      { lists: [{ kind: "ok", response: { sandboxes: [] } }] },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, TEAM_NEW);
    await run(false, deps);
    const previousRequestId = stageOf().clientRequestId;
    expect(stageOf()).toMatchObject({
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "failed", code: "gone" },
    });

    const preflight = Promise.withResolvers<void>();
    const environment = Promise.withResolvers<TeamEnvironmentFetchResult>();
    const environmentAnswer = {
      kind: "ok" as const,
      environmentId: "env-acme",
    };
    onTestFinished(() => environment.resolve(environmentAnswer));
    vi.spyOn(auth, "getTeamEnvironment").mockImplementationOnce(() => {
      preflight.resolve();
      return environment.promise;
    });
    const running = run(true, deps);
    await preflight.promise;
    expect(stageOf().clientRequestId).not.toBe(previousRequestId);

    const discarded = store.pick(surfaceKey, RESTING, RESTING.hostId);
    environment.resolve(environmentAnswer);
    await Promise.all([discarded, running]);

    expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
      previousRequestId,
    ]);
    expect(stop).not.toHaveBeenCalled();
  });

  it("stops a known create after Cancel alone and then a different pick", async () => {
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    onTestFinished(() => settingsAnswer.resolve("unsupported"));
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    };
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, waitingDeps);
    await settingsRequested.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);

    store.cancel(surfaceKey);
    const discarded = store.pick(surfaceKey, RESTING, null);
    settingsAnswer.resolve("unsupported");
    await Promise.all([running, discarded]);

    expect(stop).toHaveBeenCalledExactlyOnceWith(
      SANDBOX_ID,
      "stop",
      null,
      expect.any(Number),
    );
    expect(stageOf().target).toEqual(RESTING);
  });

  it("retires a late create id only if it was known when sign-out began", async () => {
    const dispatched = Promise.withResolvers<void>();
    const response = Promise.withResolvers<SandboxCreateFetchResult>();
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          dispatched.resolve();
          return response.promise;
        },
      },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, deps);
    await dispatched.promise;

    retireStagedCreatesBeforeSignOut();
    response.resolve(created);
    await running;

    expect(stop).not.toHaveBeenCalled();
  });

  it("closing a landing draft stops a known create and returns its shape with a fresh key", async () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    onTestFinished(() => useLandingDraftStore.getState().deleteDraft(draftId));
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "keep me" }],
          },
        ],
      },
      null,
    );
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    onTestFinished(() => settingsAnswer.resolve("unsupported"));
    const stopped = Promise.withResolvers<void>();
    const settingsRequested = Promise.withResolvers<void>();
    const { auth, deps } = harness(
      {
        lists: [listOf(row({ state: "awake", guestConfigured: true }))],
        createSandbox: () => created,
      },
      true,
    );
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    };
    const firstStop = vi
      .spyOn(auth, "runSandboxVerb")
      .mockImplementation(() => {
        stopped.resolve();
        return Promise.resolve({
          kind: "ok",
          settled: false,
          state: "stopped",
        });
      });
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { ownerId: draftId });
    const running = run(false, waitingDeps);
    await settingsRequested.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);
    const firstRequestId = stageOf().clientRequestId;
    const retainedTarget = stageOf().target;

    useLandingDraftStore.getState().closeDraft(draftId);
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    const retained = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId)?.returnedSandbox;
    expect(retained).toMatchObject({
      target: retainedTarget,
      clientRequestId: null,
    });

    await stopped.promise;
    await vi.waitFor(() => {
      const mutation = deps.queryClient
        .getMutationCache()
        .find({ mutationKey: sandboxMutationKeys.releaseStop(SANDBOX_ID) });
      expect(mutation?.state.status).toBe("success");
    });
    settingsAnswer.resolve("unsupported");
    await running;
    expect(firstStop).toHaveBeenCalledExactlyOnceWith(
      SANDBOX_ID,
      "stop",
      null,
      expect.any(Number),
    );

    useLandingDraftStore.getState().openDraft(draftId);
    if (retained === null || retained === undefined)
      throw new Error("expected the draft to retain its sandbox shape");
    useStagedSandboxStore.getState().stage(surfaceKey, retained.target);
    useStagedSandboxStore.getState().report(surfaceKey, { ownerId: draftId });
    await run(false, deps);

    expect(auth.requests).toHaveLength(2);
    expect(auth.requests[1]?.clientRequestId).not.toBe(firstRequestId);
  });

  it("does not Stop a replaced create after the signed-in account changes", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-before",
        userName: "Before",
        email: "before@example.com",
      },
      { userId: "user-before", username: "Before" },
      [],
    );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    const waiting = Promise.withResolvers<void>();
    const releaseWait = Promise.withResolvers<void>();
    onTestFinished(() => releaseWait.resolve());
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      sleep: () => {
        waiting.resolve();
        return releaseWait.promise;
      },
    };
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, waitingDeps);
    await waiting.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);

    useAuthStore.getState().setSignedIn(
      {
        userId: "user-after",
        userName: "After",
        email: "after@example.com",
      },
      { userId: "user-after", username: "After" },
      [],
    );
    const discarded = store.pick(surfaceKey, RESTING, null);
    releaseWait.resolve();
    await Promise.all([running, discarded]);

    expect(stop).not.toHaveBeenCalled();
    expect(stageOf().target).toEqual(RESTING);
  });

  it("sends one Stop for a known awake sandbox and does no follow-up after its 409", async () => {
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    onTestFinished(() => settingsAnswer.resolve("unsupported"));
    const { auth, deps, clock } = harness(
      {
        lists: [listOf(row({ state: "awake", guestConfigured: true }))],
        verbs: [refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)],
      },
      true,
    );
    const sleep = vi.fn(deps.sleep);
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      sleep,
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    };
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, waitingDeps);
    await settingsRequested.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);

    const listReadsAtRelease = auth.listReads;
    const sleepsAtRelease = sleep.mock.calls.length;
    const clockSleepsAtRelease = clock.sleeps;
    const timeAtRelease = clock.now;
    await store.pick(surfaceKey, RESTING, null);
    await vi.waitFor(() => {
      const mutation = deps.queryClient
        .getMutationCache()
        .find({ mutationKey: sandboxMutationKeys.releaseStop(SANDBOX_ID) });
      expect(mutation?.state.status).toBe("success");
    });

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(auth.listReads).toBe(listReadsAtRelease);
    expect(sleep).toHaveBeenCalledTimes(sleepsAtRelease);
    expect(clock.sleeps).toBe(clockSleepsAtRelease);
    expect(clock.now).toBe(timeAtRelease);
    settingsAnswer.resolve("unsupported");
    await running;

    expect(auth.requests).toHaveLength(1);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(auth.listReads).toBe(listReadsAtRelease);
    expect(sleep).toHaveBeenCalledTimes(sleepsAtRelease);
    expect(clock.sleeps).toBe(clockSleepsAtRelease);
  });

  it("does not retire a stage tagged with a kept request key when replaced", async () => {
    const waiting = Promise.withResolvers<void>();
    const releaseWait = Promise.withResolvers<void>();
    onTestFinished(() => releaseWait.resolve());
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.report(surfaceKey, {
      clientRequestId: "returned-create-key",
      keptCreateRequestId: "returned-create-key",
    });
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      sleep: () => {
        waiting.resolve();
        return releaseWait.promise;
      },
    };
    const running = run(false, waitingDeps);
    await waiting.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);

    const discarded = store.pick(surfaceKey, RESTING, null);
    releaseWait.resolve();
    await Promise.all([running, discarded]);

    expect(auth.requests[0]?.clientRequestId).toBe("returned-create-key");
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps a replaced create when the new choice is its listed host", async () => {
    const sameHost: StagedSandboxTarget = {
      ...RESTING,
      hostId: NEW_HOST_ID,
    };
    const waiting = Promise.withResolvers<void>();
    const releaseWait = Promise.withResolvers<void>();
    onTestFinished(() => releaseWait.resolve());
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const stop = vi.spyOn(auth, "runSandboxVerb");
    const waitingDeps: StagedSandboxRunDeps = {
      ...deps,
      sleep: () => {
        waiting.resolve();
        return releaseWait.promise;
      },
    };
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const running = run(false, waitingDeps);
    await waiting.promise;
    expect(stageOf().createdSandboxId).toBe(SANDBOX_ID);

    const discarded = store.pick(surfaceKey, sameHost, NEW_HOST_ID);
    releaseWait.resolve();
    await Promise.all([running, discarded]);

    expect(stop).not.toHaveBeenCalled();
    expect(stageOf().target).toEqual(sameHost);
  });

  it("does not Stop a create after its stage reaches handoff", async () => {
    const { auth, deps } = harness({}, true);
    const stop = vi.spyOn(auth, "runSandboxVerb");
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    await run(false, deps);
    expect(stageOf().phase).toBe("handoff");
    await useStagedSandboxStore.getState().pick(surfaceKey, RESTING, null);

    expect(stop).not.toHaveBeenCalled();
    expect(stageOf().target).toEqual(RESTING);
  });
});

describe("runStagedSandbox creating", () => {
  it("sends the create with the stage's idempotency key, no task, not burst, and the resting window", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.requests).toHaveLength(1);
    const [request] = auth.requests;
    expect(request).toMatchObject({
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      region: "us-east",
      idleMinutes: 30,
      burst: false,
      createdByTaskId: null,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: 4_320,
      displayName: stageOf().target.name,
    });
    expect(request.clientRequestId).not.toBeNull();
    expect(request.clientRequestId).toBe(stageOf().clientRequestId);
    expect(auth.environmentReads).toEqual([]);
  });

  it("sends a resting period the sheet cleared as 0, never as the configuration default", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: { ...SHAPE, destroyAfterRestingMinutes: null },
      name: "",
      wakeString: null,
    });
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.requests[0].destroyAfterRestingMinutes).toBe(0);
  });

  it("names the surface's task on a create made inside one", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: "epic-1", resume: false },
      deps,
    );

    expect(auth.requests[0].createdByTaskId).toBe("epic-1");
  });

  it("creates a team sandbox in the team's environment under the name the sheet set", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, TEAM_NEW);
    const { auth, deps } = harness({}, true);

    await run(false, deps);

    expect(auth.requests[0]).not.toHaveProperty("accountContext");
    expect(auth.environmentReads).toEqual(["team-acme"]);
    expect(auth.requests[0]).toMatchObject({
      environmentId: "env-acme",
      displayName: "review-box",
    });
  });

  it("says unavailable and creates nothing when the team's environment cannot be read", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, TEAM_NEW);
    const { auth, deps } = harness(
      { teamEnvironment: { kind: "not-a-member" } },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(stageOf().failure).toEqual({
      kind: "unavailable",
      freshCreateKey: false,
    });
  });

  it.each([
    ["signed-in", { type: "PERSONAL" }],
    ["unverified", ACME_ACCOUNT],
  ] as const)(
    "creates with a missing team choice while %s",
    async (status, expected) => {
      chooseAcme();
      useAuthStore.setState({ status, shareableTeams: [] });
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps } = harness({}, true);
      await run(false, deps);
      expect(auth.requests[0].accountContext).toEqual(expected);
    },
  );

  it.each([
    ["the current default", PERSONAL_NEW, { type: "PERSONAL" }],
    [
      "the sandbox's own choice",
      { ...PERSONAL_NEW, account: ACME_ACCOUNT },
      ACME_ACCOUNT,
    ],
  ] as const)(
    "retries payer_not_available with a fresh key and %s",
    async (_label, target, next) => {
      chooseAcme();
      useStagedSandboxStore.getState().stage(surfaceKey, target);
      const { auth, deps } = harness(
        {
          createSandbox: () => ({
            ...refusal(400, "payer_not_available"),
            message: "Acme cannot pay for this sandbox.",
          }),
        },
        true,
      );
      await run(false, deps);
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
      await run(stagedCreateNeedsFreshKey(stageOf()), deps);
      expect(auth.requests.map((request) => request.accountContext)).toEqual([
        ACME_ACCOUNT,
        next,
      ]);
      expect(auth.requests[1].clientRequestId).not.toBe(
        auth.requests[0].clientRequestId,
      );
    },
  );

  it("reuses the key and payer after a lost reply and takes the current choice for a fresh create", async () => {
    chooseAcme();
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => ({
          kind: "network-error",
          detail: "the request never completed",
        }),
      },
      true,
    );

    await run(false, deps);
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    await run(false, deps);
    await run(true, deps);
    expect(auth.requests.map((request) => request.accountContext)).toEqual([
      ACME_ACCOUNT,
      ACME_ACCOUNT,
      { type: "PERSONAL" },
    ]);

    const [first, second, third] = auth.requests.map(
      (request) => request.clientRequestId,
    );
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("reports the create's own queued rateLimit onto the stage while still waiting, and a fresh poll with none clears it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        createSandbox: () => ({
          kind: "ok",
          accepted: {
            sandboxId: SANDBOX_ID,
            hostId: NEW_HOST_ID,
            sandbox: row({ state: "creating", ...SANDBOX_RATE_LIMIT_FIXTURE }),
          },
        }),
        lists: [
          listOf(row({ state: "creating", ...SANDBOX_RATE_LIMIT_FIXTURE })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    const sleep = deps.sleep;
    const seenAtEachPoll: Array<SandboxSummary["rateLimit"] | null> = [];
    const observing: StagedSandboxRunDeps = {
      ...deps,
      sleep: (ms) => {
        seenAtEachPoll.push(stageOf().rateLimit ?? null);
        return sleep(ms);
      },
    };

    await run(false, observing);

    // Still waiting, under the vendor's quota: the queued state is on the
    // stage for the setup line to read.
    expect(seenAtEachPoll).toEqual([SANDBOX_RATE_LIMIT_FIXTURE.rateLimit]);
    // The quota lifted: the next real poll clears the stale queue, not
    // leaving the last-known wait stuck on the stage.
    expect(stageOf().rateLimit).toBeNull();
    expect(stageOf().phase).toBe("handoff");
  });
});

describe("runStagedSandbox through the query cache", () => {
  it("leaves the row it waited on in the list every surface reads", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness({}, true);

    await run(false, deps);

    // The key holds the live AuthService, whose hash moves with the scripted
    // auth's counters, so the list is found by its prefix.
    expect(
      deps.queryClient
        .getQueriesData({ queryKey: ["auth", "registered-hosts", "sandboxes"] })
        .map(([, data]) => data),
    ).toEqual([
      { sandboxes: [row({ state: "awake", guestConfigured: true })] },
    ]);
  });

  it("does not let a first list read still in flight, begun before a wake, read its old row as a rest", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness(
      { entries: [{ ...DIALABLE, hostId: "host-resting" }] },
      true,
    );
    const rowOf = (state: SandboxSummary["state"]) =>
      sandboxSummaryFixture({
        id: "sbx_resting",
        hostId: "host-resting",
        state,
        guestConfigured: true,
        phase: "ready",
      });
    // The first-ever read is held open; every later one answers awake. The
    // key hashes the auth's own state, which drifts as the fake runner host
    // reports events, so pin it to one value for the run's reads to join.
    Object.defineProperty(auth, "toJSON", { value: () => "scripted-auth" });
    let release: (result: SandboxListFetchResult) => void = () => undefined;
    let reads = 0;
    auth.listSandboxes = () => {
      reads += 1;
      if (reads > 1) return Promise.resolve(listOf(rowOf("awake")));
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    void deps.queryClient.prefetchQuery(
      sandboxListQueryOptions(auth, deps.userId, true),
    );
    expect(reads).toBe(1);

    // The read begun before the wake answers with its old row at the moment
    // the wait asks for a fresh one: joined, it would read as a rest.
    const { queryClient } = deps;
    const original = queryClient.fetchQuery.bind(queryClient);
    vi.spyOn(queryClient, "fetchQuery").mockImplementation((options) => {
      const pending = original(options);
      release(listOf(rowOf("suspended")));
      return pending;
    });

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(stageOf().failure).toBeNull();
    expect(stageOf().phase).toBe("handoff");
  });

  it("refreshes the directory and the lists when the create is refused", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps } = harness(
      { createSandbox: () => refusal(502, "provider_failed") },
      true,
    );
    const invalidate = vi.spyOn(deps.queryClient, "invalidateQueries");

    await run(false, deps);

    expect(directory.refreshes).toBe(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: authQueryKeys.registeredHostsAll(),
    });
  });
});

function appQueryDeps(deps: StagedSandboxRunDeps): StagedSandboxRunDeps {
  const queryClient = createAppQueryClient();
  onTestFinished(() => queryClient.clear());
  return { ...deps, queryClient };
}

describe("runStagedSandbox on a created sandbox the list has not shown yet", () => {
  const awake = listOf(row({ state: "awake", guestConfigured: true }));
  const missing = (): SandboxListFetchResult => ({
    kind: "ok",
    response: { sandboxes: [] },
  });

  function watchListFetches(
    deps: StagedSandboxRunDeps,
    auth: RunHarness["auth"],
    count: number,
  ) {
    const listKeyHash = hashAppQueryKey(
      sandboxListQueryOptions(auth, deps.userId, true).queryKey,
    );
    const reads = Array.from({ length: count }, () =>
      Promise.withResolvers<void>(),
    );
    const originalFetch = deps.queryClient.fetchQuery.bind(deps.queryClient);
    let readCount = 0;
    vi.spyOn(deps.queryClient, "fetchQuery").mockImplementation((options) => {
      if (hashAppQueryKey(options.queryKey) === listKeyHash) {
        reads[readCount]?.resolve();
        readCount += 1;
      }
      return originalFetch(options);
    });
    return reads;
  }

  it("ignores a pre-create omission until the next ordinary poll", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    onTestFinished(() => clock.mockRestore());
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    const oldListAnswer = Promise.withResolvers<SandboxListFetchResult>();
    const oldListRequested = Promise.withResolvers<void>();
    const createAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const createDispatched = Promise.withResolvers<void>();
    const nextPollRequested = Promise.withResolvers<void>();
    const {
      auth,
      deps: initialDeps,
      clock: runClock,
    } = harness(
      {
        createSandbox: () => {
          createDispatched.resolve();
          return createAnswer.promise;
        },
      },
      true,
    );
    const deps = appQueryDeps(initialDeps);
    let listCalls = 0;
    let sleepsAtNextPoll: number | undefined;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        oldListRequested.resolve();
        return oldListAnswer.promise;
      }
      if (listCalls === 2) {
        sleepsAtNextPoll = runClock.sleeps;
        nextPollRequested.resolve();
        return Promise.resolve(listOf(row({ state: "creating" })));
      }
      return Promise.resolve(awake);
    });

    const running = run(false, deps);
    await createDispatched.promise;
    const oldList = deps.queryClient.prefetchQuery(
      sandboxListQueryOptions(auth, deps.userId, true),
    );
    await oldListRequested.promise;
    const setupReads = watchListFetches(deps, auth, 1);

    createAnswer.resolve(created);
    await setupReads[0]?.promise;
    expect(listCalls).toBe(1);

    oldListAnswer.resolve(missing());
    const nextPoll = await Promise.race([
      nextPollRequested.promise.then(() => "next-poll" as const),
      running.then(() => "runner-finished" as const),
    ]);
    expect(nextPoll).toBe("next-poll");
    expect(sleepsAtNextPoll).toBe(1);
    expect(stageOf().failure).toBeNull();
    await running;
    await oldList;
    expect(listCalls).toBe(3);
    expect(stageOf().phase).toBe("handoff");
  });

  it("accepts an omitted active-list refetch from create invalidation as gone", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    onTestFinished(() => clock.mockRestore());
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    const createAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
    const createDispatched = Promise.withResolvers<void>();
    const initialListRequested = Promise.withResolvers<void>();
    const initialListSettled = Promise.withResolvers<void>();
    const postCreateListRequested = Promise.withResolvers<void>();
    const postCreateListAnswer =
      Promise.withResolvers<SandboxListFetchResult>();
    const { auth, deps: initialDeps } = harness(
      {
        createSandbox: () => {
          createDispatched.resolve();
          return createAnswer.promise;
        },
      },
      true,
    );
    const deps = appQueryDeps(initialDeps);
    let listCalls = 0;
    let postCreateListCalls = 0;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        initialListRequested.resolve();
        return Promise.resolve(missing());
      }
      if (listCalls === 2) {
        postCreateListCalls += 1;
        postCreateListRequested.resolve();
        return postCreateListAnswer.promise;
      }
      return Promise.resolve(missing());
    });
    const listObserver = new QueryObserver(
      deps.queryClient,
      sandboxListQueryOptions(auth, deps.userId, true),
    );
    const unsubscribe = listObserver.subscribe((result) => {
      if (result.status === "success") initialListSettled.resolve();
    });
    onTestFinished(unsubscribe);
    await initialListRequested.promise;
    await initialListSettled.promise;
    const setupReads = watchListFetches(deps, auth, 1);

    const running = run(false, deps);
    await createDispatched.promise;
    createAnswer.resolve(created);
    const runnerPollRequested = setupReads[0].promise;
    const postCreateReadSource = await Promise.race([
      postCreateListRequested.promise.then(
        () => "create-invalidation" as const,
      ),
      runnerPollRequested.then(() => "runner-poll" as const),
    ]);
    expect(postCreateReadSource).toBe("create-invalidation");
    await runnerPollRequested;
    expect(listCalls).toBe(2);
    expect(postCreateListCalls).toBe(1);
    expect(stageOf().failure).toBeNull();

    postCreateListAnswer.resolve(missing());
    await running;

    expect(listCalls).toBe(2);
    expect(postCreateListCalls).toBe(1);
    expect(stageOf()).toMatchObject({
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "gone", gone: true },
    });
  });

  it("resumes a retained attempt and checks its old omission on the next ordinary poll", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    onTestFinished(() => clock.mockRestore());
    const clientRequestId = retainStartedAttempt(480_000);

    const oldResponse = { sandboxes: [] };
    const oldListAnswer = Promise.withResolvers<SandboxListFetchResult>();
    const oldListRequested = Promise.withResolvers<void>();
    const nextPollListAnswer = Promise.withResolvers<SandboxListFetchResult>();
    const nextPollListRequested = Promise.withResolvers<void>();
    const { auth, deps: initialDeps, clock: runClock } = harness({}, true);
    const deps = appQueryDeps(initialDeps);
    let listCalls = 0;
    let sleepsAtNextPoll: number | undefined;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      listCalls += 1;
      if (listCalls === 1) {
        oldListRequested.resolve();
        return oldListAnswer.promise;
      }
      sleepsAtNextPoll = runClock.sleeps;
      nextPollListRequested.resolve();
      return nextPollListAnswer.promise;
    });
    const oldList = deps.queryClient.prefetchQuery(
      sandboxListQueryOptions(auth, deps.userId, true),
    );
    await oldListRequested.promise;
    const setupReads = watchListFetches(deps, auth, 1);

    const running = resumeRetained(deps);
    await setupReads[0]?.promise;
    expect(listCalls).toBe(1);
    oldListAnswer.resolve({ kind: "ok", response: oldResponse });
    const nextPoll = await Promise.race([
      nextPollListRequested.promise.then(() => "next-poll" as const),
      running.then(() => "runner-finished" as const),
    ]);
    expect(nextPoll).toBe("next-poll");
    expect(sleepsAtNextPoll).toBe(1);
    expect(listCalls).toBe(2);
    expect(stageOf().failure).toBeNull();
    expect(stageOf().clientRequestId).toBe(clientRequestId);
    expect(stageOf().step).toBe("booting");
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_000_000,
    });

    nextPollListAnswer.resolve(missing());
    await running;
    await oldList;

    expect(listCalls).toBe(2);
    expect(auth.requests).toEqual([]);
    expect(stageOf().failure).toMatchObject({
      kind: "failed",
      code: "gone",
      gone: true,
    });
    expect(stageOf().clientRequestId).toBe(clientRequestId);
    expect(stageOf().step).toBe("booting");
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_000_000,
    });
  });
});

describe("runStagedSandbox refusals", () => {
  it("takes a pending booking for an unconfirmed create, with no handoff or second send", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(PENDING_BOOKING), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        createSandbox: (request) =>
          createSandboxViaHttp(
            "https://server.example.test",
            "user-jwt",
            null,
            request,
          ),
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "unverified",
      freshCreateKey: false,
    });
    expect(stageOf().phase).toBe("creating");
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops on a create that threw instead of waiting forever", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    vi.spyOn(auth, "createSandbox").mockRejectedValueOnce(
      new Error("createSandbox.request.destroyAfterRestingMinutes"),
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "unverified",
      freshCreateKey: false,
    });
  });

  it("keeps the server's reason for a create refused over team membership", async () => {
    chooseAcme();
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const message = "Your seat no longer covers sandboxes.";
    const { deps } = harness(
      {
        createSandbox: () => ({
          ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
          message,
        }),
      },
      true,
    );
    await run(false, deps);
    expect(stageOf().failure).toMatchObject({ kind: "refused", message });
  });

  it("maps insufficient_credit to the credits failure with the shortfall", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        createSandbox: () => ({
          ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
          shortfallMc: 1_200_000,
          creditSource: "personal",
        }),
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "credits",
      shortfallMc: 1_200_000,
      creditSource: "personal",
      freshCreateKey: true,
    });
    expect(stageOf().phase).toBe("creating");
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });

  it.each([
    [
      "an unverifiable balance",
      {
        ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
        reason: "unverified",
      },
      { kind: "unverified", freshCreateKey: true },
    ],
    [
      "a shape the region does not offer",
      refusal(400, SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED),
      { kind: "shape", freshCreateKey: true },
    ],
    [
      "an unavailable provider",
      refusal(503, SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE),
      { kind: "unavailable", freshCreateKey: true },
    ],
    [
      "a request that never completed",
      { kind: "network-error" as const, detail: "offline" },
      { kind: "unverified", freshCreateKey: false },
    ],
  ] as const)("maps %s", (_name, failure, expected) => {
    expect(createFailure(failure, null)).toEqual(expected);
  });

  it("carries any other refusal as its own sentence", () => {
    const failure = createFailure(refusal(409, "sandbox_busy"), "Acme");
    expect(failure.kind).toBe("refused");
  });
});

describe("runStagedSandbox on a resting sandbox", () => {
  it("wakes the staged host and creates nothing, then hands off on its row", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "awake",
              guestConfigured: true,
              phase: "ready",
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("host-resting", "send");
    expect(auth.requests).toEqual([]);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: "sbx_resting",
      createdHostId: "host-resting",
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "host-resting",
    );
  });

  it("reports an unchecked balance on a staged wake without claiming a shortage", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { deps } = harness({}, false);
    await run(false, {
      ...deps,
      wake: () =>
        Promise.resolve({
          kind: "credit-gate",
          shortfallMc: null,
          creditSource: null,
          burnMcPerHour: null,
          unverified: true,
        }),
    });
    expect(stageOf().failure).toMatchObject({ kind: "unverified" });
  });

  it("shows a staged wake refusal in the server's own words", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { deps } = harness({}, false);
    const message = "Your team seat is awaiting payment.";
    await run(false, {
      ...deps,
      wake: () =>
        Promise.resolve({
          kind: "credit-gate",
          shortfallMc: null,
          creditSource: "team-allowance",
          burnMcPerHour: null,
          message,
        }),
    });
    expect(stageOf().failure).toMatchObject({ kind: "refused", message });
  });

  it("keeps the pot a refused wake was checked against, so the line can name it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      ...RESTING,
      configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
    });
    const { deps } = harness({}, false);

    await run(false, {
      ...deps,
      wake: () =>
        Promise.resolve({
          kind: "credit-gate",
          shortfallMc: 120,
          creditSource: "team-allowance",
          burnMcPerHour: null,
        }),
    });

    expect(stageOf().failure).toEqual({
      kind: "credits",
      shortfallMc: 120,
      creditSource: "team-allowance",
    });
  });

  it("wakes a New sandbox that was already created after a failed wake instead of creating it again", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const { auth, wake, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
  });

  it("keeps the accepted New sandbox and request key when its wake fails again", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const requestId = stageOf().clientRequestId;
    const { auth, wake, deps } = harness({}, false);

    await run(true, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "creating",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
  });

  it("wakes the same created sandbox after Cancel retains it while it is resting", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    const requestId = stageOf().clientRequestId;
    store.cancel(surfaceKey);
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(row({ state: "suspended" })),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(NEW_HOST_ID, "send");
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
  });

  describe("a run resumed after a reload", () => {
    const WAIT_OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";
    const REPLACEMENT_OPERATION_ID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
    const RESTING_ROW = (state: SandboxSummary["state"]) =>
      row({
        id: "sbx_resting",
        hostId: "host-resting",
        state,
        guestConfigured: true,
      });

    function stageWoken(step: "applying" | "booting"): void {
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, RESTING);
      store.begin(surfaceKey, false, 1_000_000, false);
      store.report(surfaceKey, {
        createdSandboxId: "sbx_resting",
        createdHostId: "host-resting",
        step,
        failure: null,
      });
      store.report(surfaceKey, { sendTaken: true });
      onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    }

    function runWith(resume: boolean, deps: StagedSandboxRunDeps) {
      return runStagedSandbox(
        surfaceKey,
        false,
        { taskId: "task-1", resume },
        deps,
      );
    }

    const resumable = (state: "suspended" | "awake") =>
      harness(
        {
          lists: [listOf(RESTING_ROW(state))],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );

    it("makes no wake call for an existing sandbox it had already woken and finds suspended", async () => {
      stageWoken("applying");
      const { wake, deps } = resumable("suspended");

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({ phase: "creating", step: "applying" });
    });

    it("wakes the same sandbox when the person's Keep waiting restarts the wait", async () => {
      stageWoken("applying");
      const { wake, deps } = resumable("awake");

      await runWith(false, deps);

      expect(wake).toHaveBeenCalledTimes(1);
      expect(wake).toHaveBeenCalledWith("host-resting", "send");
    });

    it("makes no wake call at the booting step either, and records the rest on the stage", async () => {
      stageWoken("booting");
      const { wake, deps } = resumable("suspended");

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "rested" },
      });
    });

    it.each([true, false])(
      "renews a rehydrated queue beyond the budget only with support (%s)",
      async (supported) => {
        stageWoken("booting");
        const waitingRow = {
          ...RESTING_ROW("resuming"),
          capacityWait: {
            operationId: WAIT_OPERATION_ID,
            since: 1_000_000,
          },
          wakeOperationId: WAIT_OPERATION_ID,
          capacityWaitSupported: true as const,
        } satisfies SandboxSummary;
        const { wake, deps, auth } = harness(
          {
            lists: [
              listOf(waitingRow),
              listOf(waitingRow),
              listOf(RESTING_ROW("awake")),
            ],
            entries: [{ ...DIALABLE, hostId: "host-resting" }],
          },
          true,
        );

        vi.spyOn(auth, "supportsCapacityWait").mockReturnValue(supported);
        await runWith(true, {
          ...deps,
          sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS / 2 + 1),
        });

        expect(wake).not.toHaveBeenCalled();
        if (supported) expect(stageOf().phase).toBe("handoff");
        else expect(stageOf().failure).toMatchObject({ kind: "timed-out" });
      },
    );

    it("does not hand off after a queued wake is replaced, even if the row then reads awake", async () => {
      stageWoken("booting");
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: WAIT_OPERATION_ID,
      });
      const replacedWait = {
        ...RESTING_ROW("resuming"),
        capacityWait: {
          operationId: REPLACEMENT_OPERATION_ID,
          since: 1_000_000,
        },
        wakeOperationId: REPLACEMENT_OPERATION_ID,
        capacityWaitSupported: true as const,
      } satisfies SandboxSummary;
      const { wake, deps } = harness(
        {
          lists: [listOf(replacedWait), listOf(RESTING_ROW("awake"))],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "failed", code: "wake" },
      });
    });

    it.each([
      { name: "without operation enrichment", operation: null },
      {
        name: "with operation enrichment",
        operation: sandboxOperationFixture({
          fromState: "resuming",
          state: "stopped",
          outcomeCause: "failure",
          outcomeDetail: "capacity-wait-cancelled",
        }),
      },
    ])(
      "treats a rehydrated capacity-wait cancellation as a rest $name",
      async ({ operation }) => {
        stageWoken("booting");
        const { wake, deps } = harness(
          {
            lists: [
              listOf({
                ...RESTING_ROW("stopped"),
                failureCode: "capacity-wait-cancelled",
                operation,
              }),
            ],
            entries: [{ ...DIALABLE, hostId: "host-resting" }],
          },
          true,
        );

        await runWith(true, deps);

        expect(wake).not.toHaveBeenCalled();
        expect(stageOf()).toMatchObject({
          phase: "creating",
          failure: { kind: "rested" },
        });
      },
    );

    it("carries on to the handoff, waking nothing, when a wake that landed before the reload reads resuming and then awake", async () => {
      stageWoken("booting");
      const { wake, deps } = harness(
        {
          lists: [
            listOf(RESTING_ROW("resuming")),
            listOf(RESTING_ROW("awake")),
          ],
          entries: [{ ...DIALABLE, hostId: "host-resting" }],
        },
        true,
      );

      await runWith(true, deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf().phase).toBe("handoff");
    });
  });

  it("wakes once for a live Send, and a Suspend made while it waits ends the wait instead of undoing it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "suspended",
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("host-resting", "send");
    expect(stageOf()).toMatchObject({
      phase: "creating",
      failure: { kind: "rested" },
    });
  });

  it("does not wake a sandbox that rested on its own after its settings step began", async () => {
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    store.begin(surfaceKey, false, 1_000_000, false);
    store.report(surfaceKey, {
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    const requestId = stageOf().clientRequestId;
    // The first read finds it awake, but its host is not dialable yet, so the
    // run waits at the settings step; the next read finds it suspended.
    const { auth, wake, deps } = harness(
      {
        lists: [
          listOf(row({ state: "awake", guestConfigured: true })),
          listOf(row({ state: "suspended" })),
        ],
        entries: [null],
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(stageOf()).toMatchObject({
      phase: "creating",
      step: "applying",
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
    });
  });

  it("fails on the wake step when the wake did not bring it up", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, deps } = harness({}, false);

    await run(false, deps);

    expect(auth.requests).toEqual([]);
    expect(stageOf().failure).toEqual({
      kind: "failed",
      code: "wake",
      step: "booting",
    });
  });
});

describe("runStagedSandbox guards", () => {
  it("does nothing when nothing is staged, or the stage is already handing off", async () => {
    const { auth, deps } = harness({}, true);
    await run(false, deps);
    expect(auth.requests).toEqual([]);

    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { phase: "handoff" });
    await run(false, deps);
    expect(auth.requests).toEqual([]);
  });

  it("runs one create at a time per surface: a second click while the first waits joins it", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);

    await Promise.all([run(false, deps), run(false, deps)]);

    expect(auth.requests).toHaveLength(1);
  });

  it("takes up a cancelled send's create still in flight on the next send, instead of racing it with a second run", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness({}, true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(auth, "createSandbox").mockImplementationOnce(async (request) => {
      auth.requests.push(request);
      await held;
      return created;
    });
    const listReads = vi.spyOn(auth, "listSandboxes");

    const cancelledSend = run(false, deps);
    await vi.waitFor(() => {
      expect(auth.requests).toHaveLength(1);
    });
    const { startedAt, step, stepAt } = stageOf();
    useStagedSandboxStore.getState().cancel(surfaceKey);
    clock.now += 30_000;
    // The send's key rule: the create may have been accepted.
    await run(false, deps);
    // The line goes on from where the run is, not from a new start.
    expect(stageOf()).toMatchObject({
      phase: "creating",
      clientRequestId: auth.requests[0].clientRequestId,
      startedAt,
      step,
      stepAt,
    });

    release();
    await cancelledSend;
    expect(auth.requests).toHaveLength(1);
    expect(listReads).toHaveBeenCalledTimes(1);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: auth.requests[0].clientRequestId,
    });
  });

  it("starts a fresh create while a cancelled send's create is still in flight, when the stage asks for a new key", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(auth, "createSandbox").mockImplementationOnce(async (request) => {
      auth.requests.push(request);
      await held;
      return created;
    });

    const cancelledSend = run(false, deps);
    await vi.waitFor(() => {
      expect(auth.requests).toHaveLength(1);
    });
    useStagedSandboxStore.getState().cancel(surfaceKey);
    await run(true, deps);

    expect(auth.requests).toHaveLength(2);
    expect(auth.requests[1].clientRequestId).not.toBe(
      auth.requests[0].clientRequestId,
    );
    expect(stageOf().phase).toBe("handoff");
    release();
    await cancelledSend;
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      clientRequestId: auth.requests[1].clientRequestId,
    });
  });
});

describe("terminal create keys across a restart", () => {
  function installActiveTerminalDraft(id: string): void {
    const previousDrafts = useLandingDraftStore.getState();
    previousDrafts.createDraftWithId(id, null);
    onTestFinished(() => {
      useLandingDraftStore.setState({
        drafts: previousDrafts.drafts,
        activeDraftId: previousDrafts.activeDraftId,
      });
    });
  }

  function installLocks(): FakeWebLocks {
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      locks.releaseAll();
      locks.restore();
    });
    return locks;
  }

  function restoreTaskTerminal(key: string): void {
    const restored = renderHook(() => useTaskTerminalRequest(key));
    onTestFinished(() => restored.unmount());
  }

  it("reuses the active landing draft's saved key on the next explicit terminal open", async () => {
    const draftId = "draft-terminal-retry";
    const target = { ...PERSONAL_NEW, name: "terminal-retry" };
    signInTerminalFixture();
    installLocks();
    installActiveTerminalDraft(draftId);
    let savedAtCreate = false;
    let keptOffTheDraft = false;
    const { auth, deps } = harness(
      {
        createSandbox: (request) => {
          savedAtCreate =
            request.clientRequestId !== null &&
            readTerminalRequest("user-a", draftId)?.clientRequestId ===
              request.clientRequestId;
          keptOffTheDraft =
            useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === draftId)?.returnedSandbox ===
              null &&
            !(
              localStorage
                .getItem(persistKey(STORE_KEYS.landingDraft))
                ?.includes(request.clientRequestId ?? "") ?? false
            );
          return { kind: "network-error", detail: "reply lost" };
        },
      },
      true,
    );
    const signedInDeps = { ...deps, userId: "user-a" };
    useStagedSandboxStore.getState().stage(surfaceKey, target);
    useStagedSandboxStore.getState().report(surfaceKey, {
      openTerminal: true,
      ownerId: draftId,
    });

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      signedInDeps,
    );

    const firstKey = auth.requests[0]?.clientRequestId;
    if (!firstKey) throw new Error("expected a terminal create key");
    expect(savedAtCreate).toBe(true);
    expect(keptOffTheDraft).toBe(true);
    expect(readTerminalRequest("user-a", draftId)).toMatchObject({
      target,
      clientRequestId: firstKey,
      userId: "user-a",
    });

    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    await useLandingDraftStore.persist.rehydrate();
    const composer = renderHook(() =>
      useLandingReturnedSandbox(surfaceKey, draftId, true),
    );
    onTestFinished(() => composer.unmount());
    const retry = harness({}, true);

    await act(async () => {
      useStagedSandboxStore.getState().report(surfaceKey, {
        openTerminal: true,
        ownerId: draftId,
      });
      await runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        { ...retry.deps, userId: "user-a" },
      );
    });

    expect(retry.auth.requests).toHaveLength(1);
    expect(retry.auth.requests[0]?.clientRequestId).toBe(firstKey);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.returnedSandbox,
    ).toBeNull();
    expect(readTerminalRequest("user-a", draftId)).toBeNull();
  });

  it("restores a task terminal's persisted create stage inert under its tab key", async () => {
    const taskId = "task-terminal-retry";
    const target = { ...PERSONAL_NEW, name: "terminal-retry" };
    const terminalKey = tabSurfaceKey("new-terminal", "tab-terminal-retry");
    signInTerminalFixture();
    const locks = installLocks();
    const first = harness(
      {
        createSandbox: () => ({ kind: "network-error", detail: "reply lost" }),
      },
      true,
    );
    useStagedSandboxStore.getState().stage(terminalKey, target);
    useStagedSandboxStore.getState().report(terminalKey, { sendTaken: true });

    await runStagedSandbox(
      terminalKey,
      false,
      { taskId, resume: false },
      { ...first.deps, userId: "user-a" },
    );

    const firstKey = first.auth.requests[0]?.clientRequestId;
    if (!firstKey) throw new Error("expected a terminal create key");
    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    restoreTaskTerminal(terminalKey);

    expect(readStagedSandbox(terminalKey)).toMatchObject({
      phase: "staged",
      target,
      clientRequestId: firstKey,
      sendTaken: false,
      startedAt: null,
    });
    expect(first.auth.requests).toHaveLength(1);

    const replay = harness(
      {
        createSandbox: () => ({ kind: "network-error", detail: "reply lost" }),
      },
      true,
    );
    useStagedSandboxStore.getState().report(terminalKey, { sendTaken: true });
    await runStagedSandbox(
      terminalKey,
      false,
      { taskId, resume: false },
      { ...replay.deps, userId: "user-a" },
    );
    expect(replay.auth.requests[0]?.clientRequestId).toBe(firstKey);

    // As the app does on an account switch: every stage goes, and each
    // account's picker restores its own saved request.
    const switchTo = (userId: string): void => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      useStagedSandboxStore.getState().clearAll();
      restoreTaskTerminal(terminalKey);
    };
    switchTo("user-b");
    expect(readStagedSandbox(terminalKey)).toBeNull();
    switchTo("user-a");
    expect(readStagedSandbox(terminalKey)?.clientRequestId).toBe(firstKey);

    useStagedSandboxStore.getState().cancel(terminalKey);
    // Cancel keeps a key the run inherited: the saved request outlives it.
    await vi.waitFor(() => expect(locks.heldNames()).toEqual([]));
    expect(readTerminalRequest("user-a", terminalKey)?.clientRequestId).toBe(
      firstKey,
    );
    useStagedSandboxStore.getState().clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    restoreTaskTerminal(terminalKey);
    expect(readStagedSandbox(terminalKey)?.clientRequestId).toBe(firstKey);
    const replacement = { ...target, name: "terminal-replacement" };
    await useStagedSandboxStore.getState().pick(terminalKey, replacement, null);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", terminalKey)).toBeNull(),
    );
    useStagedSandboxStore.getState().report(terminalKey, { sendTaken: true });
    const next = harness(
      { createSandbox: () => refusal(502, "provider_failed") },
      true,
    );
    await runStagedSandbox(
      terminalKey,
      false,
      { taskId, resume: false },
      { ...next.deps, userId: "user-a" },
    );
    expect(next.auth.requests).toHaveLength(1);
    expect(next.auth.requests[0]?.clientRequestId).not.toBe(firstKey);
    expect(readStagedSandbox(terminalKey)?.failure).toMatchObject({
      kind: "refused",
    });
  });

  function openTerminal(deps: StagedSandboxRunDeps): Promise<void> {
    let run = Promise.resolve();
    const ask = openLandingStagedTerminal(
      surfaceKey,
      WINDOW_SURFACE_KEY,
      (key, fresh, request) => {
        run = runStagedSandbox(key, fresh, request, deps);
      },
    );
    expect(ask.kind).toBe("taken");
    return run;
  }

  it.each([
    ["draft", "in flight"],
    ["task", "in flight"],
    ["draft", "accepted"],
    ["task", "accepted"],
  ] as const)(
    "saves the same key when a %s terminal resumes a create after Cancel (%s)",
    async (kind, state) => {
      signInTerminalFixture();
      installLocks();
      const draftId = `terminal-rejoin-${state}`;
      const task = kind === "task";
      const key = task
        ? tabSurfaceKey("new-terminal", `tab-terminal-cancel-${state}`)
        : surfaceKey;
      if (!task) installActiveTerminalDraft(draftId);
      const response = Promise.withResolvers<SandboxCreateFetchResult>();
      onTestFinished(() =>
        response.resolve({ kind: "network-error", detail: "reply lost" }),
      );
      const { auth, deps } = harness(
        { createSandbox: () => response.promise },
        true,
      );
      const store = useStagedSandboxStore.getState();
      store.stage(key, PERSONAL_NEW);
      const press = (): Promise<void> => {
        if (!task) return openTerminal(deps);
        store.report(key, { sendTaken: true });
        return runStagedSandbox(
          key,
          false,
          { taskId: "task-terminal-cancel", resume: false },
          deps,
        );
      };
      const first = press();
      await vi.waitFor(() => expect(auth.requests).toHaveLength(1));
      const requestId = auth.requests[0].clientRequestId;
      const anchor = task ? key : draftId;
      store.cancel(key);
      // Cancel retires the request this press saved; the next press saves it again.
      await vi.waitFor(() =>
        expect(readTerminalRequest("user-a", anchor)).toBeNull(),
      );
      if (state === "accepted") {
        response.resolve(created);
        await first;
        expect(readStagedSandbox(key)?.createdSandboxId).toBe(SANDBOX_ID);
        const held = Promise.withResolvers<SandboxListFetchResult>();
        const list = vi
          .spyOn(auth, "listSandboxes")
          .mockImplementationOnce(() => held.promise);
        const second = press();
        try {
          await vi.waitFor(() => expect(list).toHaveBeenCalled());
          store.clearAll();
        } finally {
          held.resolve(listOf(row({ state: "awake" })));
          await second;
        }
      } else {
        await press();
        response.resolve({ kind: "network-error", detail: "reply lost" });
        await first;
        store.clearAll();
      }
      expect(auth.requests).toHaveLength(1);
      await useStagedSandboxStore.persist.rehydrate();
      await useLandingDraftStore.persist.rehydrate();
      if (task) {
        restoreTaskTerminal(key);
        expect(readStagedSandbox(key)).toMatchObject({
          clientRequestId: requestId,
          phase: "staged",
        });
      } else {
        expect(readTerminalRequest("user-a", draftId)?.clientRequestId).toBe(
          requestId,
        );
      }
    },
  );

  it("ends task terminal recovery at handoff even when the tab stays open", async () => {
    signInTerminalFixture();
    installLocks();
    const key = tabSurfaceKey("new-terminal", "tab-terminal-handoff");
    const taskId = "task-terminal-handoff";
    const lost = harness(
      {
        createSandbox: () => ({ kind: "network-error", detail: "reply lost" }),
      },
      true,
    );
    const store = useStagedSandboxStore.getState();
    store.stage(key, PERSONAL_NEW);
    store.report(key, { sendTaken: true });
    await runStagedSandbox(key, false, { taskId, resume: false }, lost.deps);
    const lostKey = lost.auth.requests[0]?.clientRequestId;
    store.clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    const open = renderHook(() => useTaskTerminalRequest(key));
    onTestFinished(() => open.unmount());
    expect(readStagedSandbox(key)?.phase).toBe("staged");

    const handoff = harness({}, true);
    store.report(key, { sendTaken: true });
    await runStagedSandbox(
      key,
      false,
      { taskId, resume: false },
      { ...handoff.deps, userId: "user-a" },
    );
    expect(handoff.auth.requests).toHaveLength(1);
    expect(handoff.auth.requests[0]?.clientRequestId).toBe(lostKey);
    await vi.waitFor(() =>
      expect(readTerminalRequest("user-a", key)).toBeNull(),
    );

    store.clearAll();
    await useStagedSandboxStore.persist.rehydrate();
    open.unmount();
    restoreTaskTerminal(key);
    expect(readStagedSandbox(key)).toBeNull();
  });

  it.each(["inherited", "new"] as const)(
    "keeps only an inherited key on terminal Cancel, then Send uses the right key (%s)",
    async (kind) => {
      const draftId = "terminal-cancel-then-send";
      const target = { ...PERSONAL_NEW, name: "cancel-then-send" };
      signInTerminalFixture();
      installLocks();
      installActiveTerminalDraft(draftId);
      if (kind === "inherited")
        useLandingDraftStore.getState().setDraftReturnedSandbox(draftId, {
          target,
          clientRequestId: "returned-key",
        });
      else useStagedSandboxStore.getState().stage(surfaceKey, target);
      const composer = renderHook(() =>
        useLandingReturnedSandbox(surfaceKey, draftId, true),
      );
      onTestFinished(() => composer.unmount());
      const { auth, deps } = harness(
        {
          createSandbox: () => ({
            kind: "network-error",
            detail: "reply lost",
          }),
        },
        true,
      );
      const observed: string[] = [];
      const writeLocal = localStorage.setItem.bind(localStorage);
      const writeSession = sessionStorage.setItem.bind(sessionStorage);
      const savedKey = recordMapStorageKey(
        persistKey(STORE_KEYS.stagedSandboxSend),
        `terminal-request:user-a:${draftId}`,
      );
      // Cancel the moment the saved request is written, before the create.
      const cancel = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (
          this: Storage,
          key: string,
          value: string,
        ) {
          if (this !== localStorage) {
            writeSession(key, value);
            return;
          }
          writeLocal(key, value);
          if (key === savedKey && observed.length === 0) {
            const requestId = readTerminalRequest(
              "user-a",
              draftId,
            )?.clientRequestId;
            if (requestId) {
              observed.push(requestId);
              useStagedSandboxStore.getState().cancel(surfaceKey);
            }
          }
        });
      try {
        await act(async () => {
          await openTerminal(deps);
        });
      } finally {
        cancel.mockRestore();
      }
      expect(observed).toHaveLength(1);
      expect(auth.requests).toHaveLength(0);
      // The stage keeps its key through Cancel; the draft keeps only a key it
      // was given.
      expect(stageOf().clientRequestId).toBe(observed[0]);
      expect(
        useLandingDraftStore.getState().drafts.find((row) => row.id === draftId)
          ?.returnedSandbox?.clientRequestId ?? null,
      ).toBe(kind === "inherited" ? "returned-key" : null);
      // A key this press made leaves the saved request with Cancel.
      if (kind === "new")
        await vi.waitFor(() =>
          expect(readTerminalRequest("user-a", draftId)).toBeNull(),
        );

      const { key, epicId } = await handStage();
      await runStagedSandbox(
        key,
        false,
        { taskId: epicId, resume: false },
        deps,
      );
      expect(auth.requests).toHaveLength(1);
      const sent = auth.requests[0].clientRequestId;
      expect(sent).toBeTruthy();
      expect(sent).toBe(observed[0]);
    },
  );

  it("does not create until the draft's generated key is saved as a terminal request", async () => {
    const draftId = "draft-terminal-save-refused";
    const target = { ...PERSONAL_NEW, name: "terminal-save-refused" };
    signInTerminalFixture();
    installLocks();
    installActiveTerminalDraft(draftId);
    const storageKey = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      `terminal-request:user-a:${draftId}`,
    );
    const originalSetItem = localStorage.setItem.bind(localStorage);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ): void {
        if (key === storageKey) throw new Error("storage refused");
        originalSetItem.call(this, key, value);
      });
    onTestFinished(() => {
      write.mockRestore();
    });
    const { auth, deps } = harness({}, true);
    useStagedSandboxStore.getState().stage(surfaceKey, target);
    useStagedSandboxStore.getState().report(surfaceKey, {
      openTerminal: true,
      ownerId: draftId,
    });

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      { ...deps, userId: "user-a" },
    );
    write.mockRestore();

    expect(auth.requests).toEqual([]);
  });
  describe("with another request saved for the same tab", () => {
    const taskId = "task-saved-elsewhere";
    const saved = {
      target: { ...PERSONAL_NEW, name: "saved-elsewhere" },
      clientRequestId: "key-saved-elsewhere",
      userId: "user-a",
    };

    async function tabWithSavedRequest(name: string) {
      signInTerminalFixture();
      installLocks();
      const key = tabSurfaceKey("new-terminal", name);
      expect(await swapTerminalRequest("user-a", key, null, saved)).toBe(true);
      const { auth, deps } = harness({}, true);
      const press = (): Promise<void> => {
        useStagedSandboxStore.getState().report(key, { sendTaken: true });
        return runStagedSandbox(
          key,
          false,
          { taskId, resume: false },
          { ...deps, userId: "user-a" },
        );
      };
      return { key, auth, press };
    }

    it("adopts the saved key for a keyless pick of exactly the same target", async () => {
      const { key, auth, press } = await tabWithSavedRequest("tab-adopted");
      useStagedSandboxStore.getState().stage(key, saved.target);

      await press();

      expect(auth.requests.map((request) => request.clientRequestId)).toEqual([
        saved.clientRequestId,
      ]);
    });
  });
});

function signInTerminalFixture(): void {
  const previous = useAuthStore.getState();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "A" },
  });
  onTestFinished(() =>
    useAuthStore.setState({
      status: previous.status,
      profile: previous.profile,
      contextMetadata: previous.contextMetadata,
    }),
  );
}

describe("runStagedSandbox for a pending send that holds a durable Stop", () => {
  let SEND = "";
  let sendCount = 0;

  /** A pending send of the signed-in owner, this window holding its ownership. */
  async function pendingOwnerWith(stopRequested: boolean): Promise<void> {
    sendCount += 1;
    SEND = `send-stop-run-${sendCount}`;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    surfaceKey = pendingSendSurfaceKey(SEND);
    usePendingSandboxSendStore
      .getState()
      .add(pendingSend({ id: SEND, stopRequested }));
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
    });
    const ownership = holdPendingSandboxSendOwnership(SEND);
    onTestFinished(ownership.release);
    await ownership.ready;
  }

  it.each(["another account", "a new session of the same account"])(
    "does not dispatch a pending create prepared before %s signed in",
    async (change) => {
      await pendingOwnerWith(false);
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, TEAM_NEW);
      const preflight = Promise.withResolvers<void>();
      const environment = Promise.withResolvers<TeamEnvironmentFetchResult>();
      const environmentAnswer = {
        kind: "ok" as const,
        environmentId: "env-acme",
      };
      onTestFinished(() => environment.resolve(environmentAnswer));
      const { auth, deps } = harness({}, true);
      const generation = vi
        .spyOn(auth, "getAccountGeneration")
        .mockReturnValue(1);
      vi.spyOn(auth, "getTeamEnvironment").mockImplementationOnce(() => {
        preflight.resolve();
        return environment.promise;
      });
      const running = run(false, { ...deps, userId: "user-1" });
      await preflight.promise;
      const requestId = stageOf().clientRequestId;
      expect(requestId).not.toBeNull();

      if (change === "another account") {
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-2", userName: "V", email: "v@example.com" },
            { userId: "user-2", username: "V" },
            [],
          );
      } else {
        generation.mockReturnValue(2);
      }
      store.clearAll();
      environment.resolve(environmentAnswer);
      await running;

      expect(stageOf().clientRequestId).toBe(requestId);
      expect(auth.requests).toEqual([]);
    },
  );

  it("records the accepted create on the pending send before any read, waits through two fresh misses, then marks its row seen on the read that lists it", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const miss = (): SandboxListFetchResult => ({
      kind: "ok",
      response: { sandboxes: [] },
    });
    const { auth, deps } = harness(
      {
        lists: [
          miss(),
          miss(),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );
    const request = usePendingSandboxSendStore.getState().sends[SEND];
    const boundary = Math.max(
      request.createdAt,
      request.observationRequestedAt ?? 0,
    );
    // Every clock sample from here on is later than the last: each read's
    // send time is after the request boundary by construction.
    let clock = boundary + 1_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 1));
    onTestFinished(() => now.mockRestore());
    const recordAtRead: Array<unknown> = [];
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      recordAtRead.push(
        usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
      );
      return read();
    });

    await run(false, { ...deps, userId: "user-1" });

    expect(auth.listReads).toBeGreaterThanOrEqual(3);
    // The accepted create is on the record before the first read, and the
    // two misses leave it unseen rather than calling the sandbox gone.
    expect(recordAtRead.slice(0, 3)).toEqual([
      { sandboxId: SANDBOX_ID, rowSeen: false },
      { sandboxId: SANDBOX_ID, rowSeen: false },
      { sandboxId: SANDBOX_ID, rowSeen: false },
    ]);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
    expect(stageOf()).toMatchObject({ phase: "handoff" });
    expect(stageOf().failure).toBeNull();
  });

  it("calls the sandbox gone when a fresh read misses a row an earlier read had seen, with rowSeen kept true", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(row({ state: "creating" })),
          { kind: "ok", response: { sandboxes: [] } },
        ],
      },
      true,
    );

    // Each read is sent strictly after the one before and the request boundary.
    const request = usePendingSandboxSendStore.getState().sends[SEND];
    let clock = Math.max(
      request.createdAt,
      request.observationRequestedAt ?? 0,
    );
    const now = vi
      .spyOn(Date, "now")
      .mockImplementation(() => (clock += 1_000));
    onTestFinished(() => now.mockRestore());

    await run(false, deps);

    expect(stageOf().failure).toMatchObject({
      kind: "failed",
      code: "gone",
      gone: true,
    });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
  });

  it("does not hand off while the seen marker cannot be stored, and does once storage takes it", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      { lists: [listOf(row({ state: "awake", guestConfigured: true }))] },
      true,
    );
    const originalSetItem = localStorage.setItem.bind(localStorage);
    // Quota: the record takes the unseen marker, then refuses the seen one.
    const failedWrite = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key.includes(SEND) && value.includes('"rowSeen":true'))
          throw new Error("quota exceeded");
        originalSetItem.call(this, key, value);
      });
    onTestFinished(() => failedWrite.mockRestore());
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      // The third read finds storage working again.
      if (auth.listReads === 2) failedWrite.mockRestore();
      return read();
    });

    await run(false, { ...deps, userId: "user-1" });

    // Handing off on the first read would leave a claim that can never use absence.
    expect(auth.listReads).toBeGreaterThanOrEqual(3);
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: true });
    expect(stageOf()).toMatchObject({ phase: "handoff" });
  });

  it("times out a never-seen create after its budget ends, rather than calling it gone", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps } = harness(
      { lists: [{ kind: "ok", response: { sandboxes: [] } }] },
      true,
    );

    await run(false, deps);

    expect(auth.listReads).toBeGreaterThan(1);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.createdSandbox,
    ).toEqual({ sandboxId: SANDBOX_ID, rowSeen: false });
  });

  it("runs a stage for a pending send that holds no Stop, which is what makes the Stop cases below a real difference", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { wake, deps } = harness(
      {
        lists: [
          listOf(
            sandboxSummaryFixture({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "awake",
              guestConfigured: true,
              phase: "ready",
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, { ...deps, userId: "user-1" });

    expect(wake).toHaveBeenCalledTimes(1);
    expect(stageOf().phase).toBe("handoff");
  });

  it("does not start a run, wake or create for a stage whose pending send holds a Stop", async () => {
    await pendingOwnerWith(true);
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const { auth, wake, deps } = harness({}, true);

    await run(false, deps);

    expect(wake).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
    expect(stageOf().phase).not.toBe("handoff");
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
  });

  it("stops a run whose Stop lands as its create is accepted: no handoff, no host pin, no wake", async () => {
    await pendingOwnerWith(false);
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, wake, deps } = harness(
      {
        createSandbox: () => {
          usePendingSandboxSendStore.setState((state) => ({
            sends: {
              ...state.sends,
              [SEND]: { ...state.sends[SEND], stopRequested: true },
            },
          }));
          return created;
        },
      },
      true,
    );

    await run(false, deps);

    expect(auth.requests).toHaveLength(1);
    expect(stageOf().phase).not.toBe("handoff");
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
    expect(wake).not.toHaveBeenCalled();
    expect(
      usePendingSandboxSendStore.getState().sends[SEND]?.stopRequested,
    ).toBe(true);
  });
});

describe("settleVerdict", () => {
  it("fails a row the list no longer holds as gone", () => {
    expect(settleVerdict(null)).toEqual({
      kind: "failure",
      failure: { kind: "failed", code: "gone", step: "booting", gone: true },
    });
  });

  it.each([
    ["failed", false],
    ["destroying", false],
    ["destroyed", true],
  ] as const)(
    "fails a %s row with its failure code, or its state when it has none, gone: %s",
    (state, gone) => {
      expect(
        settleVerdict(row({ state, failureCode: "PROVIDER_CREATE_FAILED" })),
      ).toEqual({
        kind: "failure",
        failure: {
          kind: "failed",
          code: "PROVIDER_CREATE_FAILED",
          step: "booting",
          gone,
        },
      });
      expect(settleVerdict(row({ state, failureCode: null }))).toEqual({
        kind: "failure",
        failure: { kind: "failed", code: state, step: "booting", gone },
      });
    },
  );

  it("fails an awake row that is frozen as credits", () => {
    expect(settleVerdict(row({ state: "awake", frozen: true }))).toEqual({
      kind: "failure",
      failure: { kind: "credits", shortfallMc: null },
    });
  });

  it("fails an awake row whose settings did not apply, and names the code or settings", () => {
    expect(
      settleVerdict(
        row({ state: "awake", guestConfigured: false, failureCode: "X" }),
      ),
    ).toEqual({
      kind: "failure",
      failure: {
        kind: "settings",
        code: "X",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      },
    });
    expect(
      settleVerdict(
        row({ state: "awake", guestConfigured: false, failureCode: null }),
      ),
    ).toEqual({
      kind: "failure",
      failure: {
        kind: "settings",
        code: "settings",
        steps: { applied: [], notApplied: ["Sandbox setup"] },
      },
    });
  });

  it.each([true, null])(
    "calls an awake row with guestConfigured %s ready",
    (guestConfigured) => {
      expect(settleVerdict(row({ state: "awake", guestConfigured }))).toEqual({
        kind: "awake",
      });
    },
  );

  it.each(["creating", "suspended", "stopped"] as const)(
    "keeps waiting on a %s row",
    (state) => {
      expect(settleVerdict(row({ state }))).toBeNull();
    },
  );
});

describe("retained create attempt", () => {
  /** Puts the case on a pending send of the signed-in owner, held by this window. */
  async function holdPendingSendSurface(sendId: string): Promise<void> {
    surfaceKey = pendingSendSurfaceKey(sendId);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    usePendingSandboxSendStore.getState().add(pendingSend({ id: sendId }));
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
    });
    const ownership = holdPendingSandboxSendOwnership(sendId);
    onTestFinished(ownership.release);
    await ownership.ready;
  }

  it("waits for a known created row through catalogue outage under the retained bound", async () => {
    retainStartedAttempt(480_000);
    useStagedSandboxStore.getState().setTarget(surfaceKey, TEAM_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    const environment = vi
      .spyOn(auth, "getTeamEnvironment")
      .mockRejectedValue(new Error("offline"));
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: true },
      deps,
    );
    expect(preflight).not.toHaveBeenCalled();
    expect(environment).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
    expect(clock.now).toBe(1_480_000);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
  });

  it("an idempotent resend without a known row retains its bound without rereading inventory", async () => {
    retainStartedAttempt(480_000);
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { createdSandboxId: null, createdHostId: null });
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    await run(false, deps);
    expect(auth.requests).toHaveLength(1);
    expect(preflight).not.toHaveBeenCalled();
    expect(clock.now).toBe(1_480_000);
  });

  it("keeps the chat payer on Retry after handoff and a lost create reply", async () => {
    signInTerminalFixture();
    chooseAcme();
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    const store = useStagedSandboxStore.getState();
    const original = surfaceKey;
    store.setChatAccount(original, ACME_ACCOUNT);
    store.stage(original, PERSONAL_NEW);
    const { key, epicId } = await handStage();
    store.setChatAccount(original, null);
    const { auth, deps } = harness(
      { createSandbox: () => ({ kind: "network-error", detail: "offline" }) },
      true,
    );
    await runStagedSandbox(key, false, { taskId: epicId, resume: false }, deps);
    await useStagedSandboxStore.persist.rehydrate();
    await runStagedSandbox(key, false, { taskId: epicId, resume: false }, deps);
    expect(auth.requests.map((request) => request.accountContext)).toEqual([
      ACME_ACCOUNT,
      ACME_ACCOUNT,
    ]);
    expect(auth.requests[1].clientRequestId).toBe(
      auth.requests[0].clientRequestId,
    );
  });

  it("parks an unreadable stored chat payer just like a broken sheet choice", async () => {
    await holdPendingSendSurface("bad-chat-payer");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const saved = stageOf();
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      surfaceKey,
    );
    const broken = { type: "TEAM" };
    for (const stage of [
      { ...saved, target: { ...saved.target, account: broken } },
      { ...saved, chatAccount: broken },
    ]) {
      localStorage.setItem(key, JSON.stringify(stage));
      await useStagedSandboxStore.persist.rehydrate();
      expect(stageOf().failure).toMatchObject({
        kind: "failed",
        code: "payer_unreadable",
        freshCreateKey: true,
      });
      expect(stageOf()).not.toHaveProperty("chatAccount");
      expect(stageOf().target).not.toHaveProperty("account");
    }
  });

  it("resumes a stored pending create with the payer it was stored with", async () => {
    await holdPendingSendSurface("pending-payer");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, PERSONAL_NEW);
    const clientRequestId = store.begin(surfaceKey, false, 1_000_000, false);
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      surfaceKey,
    );
    localStorage.setItem(
      key,
      JSON.stringify({ ...stageOf(), createAccount: ACME_ACCOUNT }),
    );
    await useStagedSandboxStore.persist.rehydrate();
    const { auth, deps } = harness({}, true);
    await resumeRetained({ ...deps, userId: "user-1" });
    expect(
      auth.requests.map((request) => [
        request.clientRequestId,
        request.accountContext,
      ]),
    ).toEqual([[clientRequestId, ACME_ACCOUNT]]);
  });

  it("persists the post-preflight origin through the pending-stage serialized reload path", async () => {
    await holdPendingSendSurface("attempt-origin");
    retainStartedAttempt(480_000);
    const storage = createPendingStageStorage();
    const name = persistKey(STORE_KEYS.stagedSandboxSend);
    const serialized = storage.getItem(name);
    if (typeof serialized !== "string")
      throw new Error("expected persisted stage");
    useStagedSandboxStore.setState({
      bySurface: { [surfaceKey]: { ...stageOf(), createAttempt: null } },
    });
    createPendingStageStorage().setItem(name, serialized);
    await useStagedSandboxStore.persist.rehydrate();
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    clock.now = 1_200_000;
    vi.spyOn(auth, "getSandboxCatalogue").mockRejectedValue(
      new Error("offline"),
    );
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: true },
      deps,
    );
    expect(clock.now).toBe(1_480_000);
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_000_000,
    });
  });

  it.each([
    ["before the catalogue answered", 50_000, STAGED_CREATE_BUDGET_MS],
    ["after the catalogue raised it", 200_000, 480_000],
  ])(
    "a reload %s waits out the stored bound without asking again",
    async (_name, reloadsAfterMs, storedMs) => {
      const sendId = `attempt-reload-${storedMs}`;
      await holdPendingSendSurface(sendId);
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
      const answer = {
        kind: "ok" as const,
        catalogue: budgetCatalogue(480_000),
      };
      onTestFinished(() => catalogue.resolve(answer));
      const { auth, deps, clock } = harness(
        { lists: [listOf(row({ state: "creating" }))] },
        true,
      );
      const read = vi
        .spyOn(auth, "getSandboxCatalogue")
        .mockReturnValue(catalogue.promise);
      const storage = createPendingStageStorage();
      const name = persistKey(STORE_KEYS.stagedSandboxSend);
      const atReload: string[] = [];
      const { sleep } = deps;
      await run(false, {
        ...deps,
        userId: "user-1",
        sleep: async (ms) => {
          await sleep(ms);
          if (clock.now === 1_000_000 + 100_000) catalogue.resolve(answer);
          if (clock.now !== 1_000_000 + reloadsAfterMs) return;
          const stored = storage.getItem(name);
          if (typeof stored === "string") atReload.push(stored);
        },
      });
      expect(atReload).toHaveLength(1);

      useStagedSandboxStore.setState({
        bySurface: { [surfaceKey]: { ...stageOf(), createAttempt: null } },
      });
      createPendingStageStorage().setItem(name, atReload[0]);
      await useStagedSandboxStore.persist.rehydrate();
      const attempt = { budgetMs: storedMs, startedAt: 1_000_000 };
      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: null,
        createAttempt: attempt,
      });
      clock.now = 1_000_000 + reloadsAfterMs;
      await resumeRetained({ ...deps, userId: "user-1" });

      expect(clock.now - 1_000_000).toBe(storedMs);
      expect(stageOf().createAttempt).toEqual(attempt);
      expect(read).toHaveBeenCalledTimes(1);
      expect(auth.requests).toHaveLength(1);
    },
  );

  it("Keep waiting resets only the driver origin while retaining the original create bound", async () => {
    retainStartedAttempt(480_000);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    clock.now = 1_200_000;
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockRejectedValue(new Error("offline"));
    await run(false, deps);
    expect(clock.now).toBe(1_680_000);
    expect(preflight).not.toHaveBeenCalled();
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 480_000,
      startedAt: 1_200_000,
    });
  });

  it("a fresh retry discards the old attempt and reads the new bound", async () => {
    retainStartedAttempt(480_000);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const preflight = vi
      .spyOn(auth, "getSandboxCatalogue")
      .mockResolvedValue({ kind: "ok", catalogue: budgetCatalogue(600_000) });
    await run(true, deps);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(clock.now).toBe(1_600_000);
    expect(stageOf().createAttempt).toEqual({
      budgetMs: 600_000,
      startedAt: 1_000_000,
    });
  });

  describe("a retained New sandbox whose capacity wait is observed after the reload", () => {
    const WAIT_OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";
    const queued = row({
      state: "starting",
      capacityWait: { operationId: WAIT_OPERATION_ID, since: 1_000_000 },
      wakeOperationId: WAIT_OPERATION_ID,
      capacityWaitSupported: true,
    });

    it("records a rest, and wakes, creates and hands off nothing, when the queue it saw is cancelled", async () => {
      retainStartedAttempt(STAGED_CREATE_BUDGET_MS);
      useStagedSandboxStore.getState().report(surfaceKey, { step: "creating" });
      const { wake, auth, deps } = harness(
        {
          lists: [
            listOf(queued),
            listOf(
              row({
                state: "stopped",
                failureCode: "capacity-wait-cancelled",
                wakeOperationId: WAIT_OPERATION_ID,
                capacityWaitSupported: true,
              }),
            ),
          ],
        },
        true,
      );
      vi.spyOn(auth, "supportsCapacityWait").mockReturnValue(true);

      await resumeRetained(deps);

      expect(wake).not.toHaveBeenCalled();
      expect(auth.requests).toEqual([]);
      expect(auth.verbs).toEqual([]);
      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "rested" },
      });
    });

    it.each([true, false])(
      "keeps an active queue past the budget only with support (%s), then hands off once awake",
      async (supported) => {
        retainStartedAttempt(STAGED_CREATE_BUDGET_MS);
        useStagedSandboxStore.getState().report(surfaceKey, {
          wakeOperationId: WAIT_OPERATION_ID,
        });
        const { wake, auth, deps } = harness(
          {
            lists: [
              listOf(queued),
              listOf(queued),
              listOf(row({ state: "awake", guestConfigured: true })),
            ],
          },
          true,
        );
        vi.spyOn(auth, "supportsCapacityWait").mockReturnValue(supported);

        await resumeRetained({
          ...deps,
          sleep: () => deps.sleep(STAGED_CREATE_BUDGET_MS / 2 + 1),
        });

        expect(wake).not.toHaveBeenCalled();
        expect(auth.requests).toEqual([]);
        if (supported) expect(stageOf().phase).toBe("handoff");
        else expect(stageOf().failure).toMatchObject({ kind: "timed-out" });
      },
    );
  });
});

describe("a setup draft's own stage once its draft is gone", () => {
  const DRAFT_ID = "draft-orphan";
  const OWN_KEY = landingDraftOwnSurfaceKey(DRAFT_ID);
  const SETTINGS_FAILED = listOf(
    row({ state: "awake", guestConfigured: false }),
  );
  // Every sandbox's release stop: the key without its sandbox id.
  const RELEASE_STOP_KEY_PREFIX = sandboxMutationKeys
    .releaseStop("")
    .slice(0, -1);

  beforeEach(() => {
    resetTabsStoreForTest();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  afterEach(() => {
    resetTabsStoreForTest();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  /**
   * The offer's Set up as the person sees it: the draft's tab open, its
   * composer mounted and holding the send its own stage took. Returns the
   * composer's unmount.
   */
  function openSetupDraft(target: StagedSandboxTarget): () => void {
    installSetupOriginDraft(DRAFT_ID, SETUP_ORIGIN);
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: DRAFT_ID,
      settings: null,
      create: false,
    });
    useStagedSandboxStore.getState().stage(OWN_KEY, target);
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { sendTaken: true, ownerId: DRAFT_ID });
    const release = holdHandoffOwner(
      OWN_KEY,
      DRAFT_ID,
      watchLandingDraftOpen(DRAFT_ID),
    );
    let mounted = true;
    const unmount = (): void => {
      if (!mounted) return;
      mounted = false;
      release();
    };
    // A test that fails before its close must not leave the hold to the next.
    onTestFinished(unmount);
    return unmount;
  }

  function stageRemoved(): Promise<void> {
    return new Promise((resolve) => {
      const unsubscribe = useStagedSandboxStore.subscribe((state) => {
        if (state.bySurface[OWN_KEY] !== undefined) return;
        unsubscribe();
        resolve();
      });
      onTestFinished(unsubscribe);
    });
  }

  /**
   * Resolves once every stop the release sent has settled: answered, and its
   * refresh run. At once when it sent none.
   */
  function releaseStopsSettled(deps: StagedSandboxRunDeps): Promise<void> {
    const cache = deps.queryClient.getMutationCache();
    const unsettled = (): boolean =>
      cache
        .findAll({ mutationKey: RELEASE_STOP_KEY_PREFIX })
        .some(
          (mutation) =>
            mutation.state.status === "idle" ||
            mutation.state.status === "pending",
        );
    return new Promise((resolve) => {
      if (!unsettled()) {
        resolve();
        return;
      }
      const unsubscribe = cache.subscribe(() => {
        if (unsettled()) return;
        unsubscribe();
        resolve();
      });
      onTestFinished(unsubscribe);
    });
  }

  /** Each failure the stage records, and whether its draft was live then. */
  function failuresSeen(): Array<{
    readonly kind: string;
    readonly ownerLive: boolean;
  }> {
    const seen: Array<{ readonly kind: string; readonly ownerLive: boolean }> =
      [];
    let last: unknown = null;
    const unsubscribe = useStagedSandboxStore.subscribe((state) => {
      const failure = state.bySurface[OWN_KEY]?.failure ?? null;
      if (failure === last) return;
      last = failure;
      if (failure === null) return;
      seen.push({
        kind: failure.kind,
        ownerLive: handoffOwnerLive(OWN_KEY, DRAFT_ID),
      });
    });
    onTestFinished(unsubscribe);
    return seen;
  }

  function closeDraftTab(unmount: () => void): void {
    unmount();
    tabCommandCoordinator.closeRefAfterConfirmed({
      kind: "draft",
      id: DRAFT_ID,
    });
  }

  /** A bulk reopen: the draft's tab comes back open but is not activated, so no composer mounts. */
  function reopenDraftTabUnmounted(): void {
    withoutTabRecovery(() =>
      tabCommandCoordinator.restoreClosedHeaderTabs(
        [{ kind: "draft", draftId: DRAFT_ID, hostId: null, index: 0 }],
        null,
      ),
    );
  }

  function ownStage(): StagedSandbox {
    const stage = readStagedSandbox(OWN_KEY);
    if (stage === null) throw new Error("the draft's own stage is gone");
    return stage;
  }

  function runOwnStage(deps: StagedSandboxRunDeps): Promise<void> {
    return runStagedSandbox(
      OWN_KEY,
      false,
      { taskId: null, resume: false },
      deps,
    );
  }

  it.each([false, true])(
    "releases a replaced setup draft sandbox unless it is the current pick (same sandbox: %s)",
    async (sameSandbox) => {
      openSetupDraft(PERSONAL_NEW);
      const { auth, deps } = harness({ lists: [SETTINGS_FAILED] }, true);
      const stop = vi.spyOn(auth, "runSandboxVerb").mockResolvedValue({
        kind: "ok",
        settled: false,
        state: "stopped",
      });
      await runOwnStage(deps);
      expect(ownStage()).toMatchObject({
        createdSandboxId: SANDBOX_ID,
        failure: { kind: "settings" },
      });

      const target: StagedSandboxTarget = sameSandbox
        ? { ...RESTING, hostId: NEW_HOST_ID, sandboxId: SANDBOX_ID }
        : { ...PERSONAL_NEW, name: "replacement" };
      await useStagedSandboxStore
        .getState()
        .pick(OWN_KEY, target, sameSandbox ? NEW_HOST_ID : null);

      expect(landingDraftOpen(DRAFT_ID)).toBe(true);
      expect(ownStage().target).toEqual(target);
      if (sameSandbox) expect(stop).not.toHaveBeenCalled();
      else {
        expect(stop).toHaveBeenCalledExactlyOnceWith(
          SANDBOX_ID,
          "stop",
          null,
          expect.any(Number),
        );
      }
    },
  );

  it("stops the sandbox and removes the stage when the draft's tab closes during the create and the run then stops short on an awake sandbox", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
        lists: [SETTINGS_FAILED],
      },
      true,
    );
    const failures = failuresSeen();
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;
    await releaseStopsSettled(deps);

    expect(failures).toEqual([{ kind: "settings", ownerLive: false }]);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it.each([
    [
      "a bot another composer sent to it",
      (): void => {
        markSentToSandbox(NEW_HOST_ID);
      },
    ],
    [
      "a draft of a task held on it",
      (): void => {
        const drafts = useNewConversationModalStore.getState();
        drafts.setContent("task-in-use", {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hi" }] },
          ],
        });
        drafts.setPlacedHost("task-in-use", {
          hostId: NEW_HOST_ID,
          chosenBy: "hold",
        });
      },
    ],
  ])(
    "keeps the sandbox a create made when %s while it was being made, though the draft's tab closed",
    async (_label, putInUse) => {
      onTestFinished(() => {
        resetHostConnectionRegistryForTest();
        useNewConversationModalStore.getState().resetForTests();
      });
      installHostConnectionRegistrySource({
        directory: {
          findById: (hostId) =>
            hostId === NEW_HOST_ID
              ? sandboxHostEntryFixture(NEW_HOST_ID, "awake", false)
              : null,
          onDirectoryChanged: () => ({ dispose: () => undefined }),
        },
        leases: null,
      });
      const unmount = openSetupDraft(PERSONAL_NEW);
      const { auth, deps } = harness(
        {
          createSandbox: () => {
            closeDraftTab(unmount);
            putInUse();
            return created;
          },
          lists: [SETTINGS_FAILED],
        },
        true,
      );
      const removed = stageRemoved();

      await runOwnStage(deps);
      await removed;
      await releaseStopsSettled(deps);

      expect(auth.verbs).toEqual([]);
    },
  );

  it("stops the sandbox, removes the stage and refreshes what the line's Stop refreshes when the run stopped short while the draft was open and its tab closes after", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, directory, refreshFleet, deps } = harness(
      { lists: [SETTINGS_FAILED] },
      true,
    );
    const failures = failuresSeen();

    await runOwnStage(deps);

    expect(failures).toEqual([{ kind: "settings", ownerLive: true }]);
    expect(readStagedSandbox(OWN_KEY)?.failure).toMatchObject({
      kind: "settings",
    });
    expect(auth.verbs).toEqual([]);
    const refreshesBefore = directory.refreshes;
    const invalidated = vi.spyOn(deps.queryClient, "invalidateQueries");

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(directory.refreshes).toBe(refreshesBefore + 1);
    expect(refreshFleet).toHaveBeenCalledTimes(1);
    expect(
      invalidated.mock.calls.map(([filters]) => filters?.queryKey),
    ).toEqual([
      authQueryKeys.registeredHostsAll(),
      sandboxQueryKeys.costsAll(),
    ]);
  });

  it("never stops a sandbox the stage handed off: when the draft's resubmit is refused and its tab closes, the stage is removed with no stop and the window stays pinned to it", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    await runOwnStage(deps);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
    });
    // The composer's resubmit on the new host is refused (no agent it can run).
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { failure: { kind: "no-provider" } });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([]);
    expect(
      useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
    ).toBe(NEW_HOST_ID);
  });

  /** Runs the own stage to its handoff, then its resubmit is refused. */
  async function handedOffThenRefused(): Promise<{
    readonly unmount: () => void;
    readonly harnessed: RunHarness;
  }> {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const harnessed = harness({}, true);
    await runOwnStage(harnessed.deps);
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { failure: { kind: "no-provider" } });
    return { unmount, harnessed };
  }

  it("never stops a sandbox the stage handed off after Cancel the message turned the stage back to staged", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([]);
  });

  it("never stops a sandbox the stage handed off once the window's pin moved to another computer after a Cancel", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(WINDOW_SURFACE_KEY, "host-other");

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([]);
  });

  it("never stops a sandbox the stage handed off when the Send after Cancel the message runs on it again and its settings fail", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    vi.spyOn(auth, "listSandboxes").mockResolvedValue(SETTINGS_FAILED);

    await runOwnStage(deps);
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "creating",
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "settings" },
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([]);
  });

  it("stops the sandbox a Retry creation made after the handed-off one was gone, once the send was cancelled mid-create and the draft's tab closes", async () => {
    const {
      unmount,
      harnessed: { auth, deps },
    } = await handedOffThenRefused();
    useStagedSandboxStore.getState().cancel(OWN_KEY);
    const listed = vi
      .spyOn(auth, "listSandboxes")
      .mockResolvedValue({ kind: "ok", response: { sandboxes: [] } });

    await runOwnStage(deps);
    expect(ownStage()).toMatchObject({
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "failed", code: "gone" },
    });

    const RETRIED_ID = "sbx_retried";
    const retried = row({
      id: RETRIED_ID,
      hostId: "host-retried",
      state: "creating",
    });
    vi.spyOn(auth, "createSandbox").mockResolvedValue({
      kind: "ok",
      accepted: {
        sandboxId: RETRIED_ID,
        hostId: "host-retried",
        sandbox: retried,
      },
    });
    listed.mockImplementation(() => {
      useStagedSandboxStore.getState().cancel(OWN_KEY);
      return Promise.resolve(listOf(retried));
    });
    // Retry creation on the line.
    await runStagedSandbox(
      OWN_KEY,
      true,
      { taskId: null, resume: false },
      deps,
    );
    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: RETRIED_ID,
    });

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([{ sandboxId: RETRIED_ID, verb: "stop" }]);
  });

  it("takes no hold on a draft still open with no composer when its run ends with no stage left", async () => {
    installSetupOriginDraft(DRAFT_ID, SETUP_ORIGIN);
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: DRAFT_ID,
      settings: null,
      create: false,
    });
    useStagedSandboxStore.getState().stage(OWN_KEY, PERSONAL_NEW);
    // Only a terminal ask started it, so the handoff clears the stage.
    useStagedSandboxStore
      .getState()
      .report(OWN_KEY, { sendTaken: false, ownerId: DRAFT_ID });
    const { deps } = harness({}, true);

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(handoffOwnerLive(OWN_KEY, DRAFT_ID)).toBe(false);
  });

  it("sends one stop to a sandbox still starting when the run timed out after its draft moved out of the window, removes the stage before the stop answers, and sends no other after its refusal", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, refreshFleet, deps, clock } = harness(
      {
        createSandbox: () => {
          unmount();
          // The move closes the draft here the way a close does, without
          // recording it for reopening.
          withoutTabRecovery(() =>
            tabCommandCoordinator.closeRefAfterConfirmed({
              kind: "draft",
              id: DRAFT_ID,
            }),
          );
          return created;
        },
        verbs: [refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)],
      },
      true,
    );
    const comesUpAt = clock.now + STAGED_CREATE_BUDGET_MS + 30_000;
    const listed = vi
      .spyOn(auth, "listSandboxes")
      .mockImplementation(() =>
        Promise.resolve(
          listOf(
            row(
              clock.now < comesUpAt
                ? { state: "creating" }
                : { state: "awake", guestConfigured: true },
            ),
          ),
        ),
      );
    const failures = failuresSeen();
    // Taken as the release clears the stage, which it does before it starts
    // the stop, so a read, wait or stop the release makes is counted after.
    let atRelease: { reads: number; sleeps: number; stops: number } | null =
      null;
    const unsubscribe = useStagedSandboxStore.subscribe((state) => {
      if (atRelease !== null || state.bySurface[OWN_KEY] !== undefined) return;
      atRelease = {
        reads: listed.mock.calls.length,
        sleeps: clock.sleeps,
        stops: auth.verbs.length,
      };
    });
    onTestFinished(unsubscribe);

    await runOwnStage(deps);
    await releaseStopsSettled(deps);

    expect(failures).toEqual([{ kind: "timed-out", ownerLive: false }]);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    // The stage was gone before the stop was sent, and the release read no
    // list and waited no interval, so nothing of it is left to send another.
    expect(atRelease).toEqual({
      reads: listed.mock.calls.length,
      sleeps: clock.sleeps,
      stops: 0,
    });
    // A refused stop still refreshes the lists.
    expect(refreshFleet).toHaveBeenCalledTimes(1);
    // Not under `verb`, which the pending-send line counts as its own Stop in
    // flight.
    const mutations = deps.queryClient.getMutationCache();
    expect(
      mutations
        .findAll({ mutationKey: sandboxMutationKeys.releaseStop(SANDBOX_ID) })
        .map((mutation) => mutation.state.data),
    ).toEqual([refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)]);
    expect(
      mutations.findAll({ mutationKey: sandboxMutationKeys.verb(SANDBOX_ID) }),
    ).toEqual([]);
  });

  it("reopens a draft with no sandbox line after the stop of its still-starting sandbox is refused", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-reopen",
        userName: "Reopen",
        email: "reopen@example.com",
      },
      { userId: "user-reopen", username: "Reopen" },
      [],
    );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    useTabRecoveryHistory.setState({ entries: [], ready: true });
    onTestFinished(() => {
      useTabRecoveryHistory.setState({ entries: [], ready: false });
    });
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
        verbs: [refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)],
      },
      true,
    );
    vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
      Promise.resolve(listOf(row({ state: "creating" }))),
    );
    const removed = stageRemoved();
    await runOwnStage(deps);
    await removed;
    await releaseStopsSettled(deps);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    const releaseStopMutations = deps.queryClient
      .getMutationCache()
      .findAll({ mutationKey: sandboxMutationKeys.releaseStop(SANDBOX_ID) });
    expect(releaseStopMutations.map((mutation) => mutation.state.data)).toEqual(
      [refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)],
    );
    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(landingDraftOpen(DRAFT_ID)).toBe(false);

    const router: KeybindingRouter = {
      getPathname: () => "/",
      navigateHome: () => undefined,
      navigateSettings: () => undefined,
      navigateToEpic: () => undefined,
      navigateToEpicTab: () => undefined,
      navigateToEpicList: () => undefined,
      navigateSettingsSection: () => undefined,
      navigateToTabIntent: () => undefined,
      goBack: () => undefined,
      goForward: () => undefined,
      isHistoryNavAvailable: () => false,
      canGoBack: () => false,
      canGoForward: () => false,
    };
    await reopenClosedTab(router);
    expect(landingDraftOpen(DRAFT_ID)).toBe(true);
    function ReopenedLine(): ReactElement {
      useLandingReturnedSandbox(OWN_KEY, DRAFT_ID, true);
      const send = useStagedSandboxSend({
        surfaceKey: OWN_KEY,
        terminal: null,
        taskId: null,
        ownerId: DRAFT_ID,
        claimsSend: true,
        chooseAnotherHostLabel: "Use This computer",
        onChooseModel: undefined,
      });
      return createElement(
        "div",
        { "data-testid": "reopened-draft-composer" },
        send.line,
      );
    }
    render(
      createElement(
        QueryClientProvider,
        { client: deps.queryClient },
        createElement(RunnerHostProvider, {
          runnerHost: createFakeRunnerHost({}),
          children: createElement(HostRuntimeProvider, {
            registry: hostRpcRegistry,
            messengerFactory: null,
            invalidator: null,
            requestId: null,
            remoteFetcher: null,
            fallback: createElement("span", {
              "data-testid": "reopened-draft-starting",
            }),
            children: createElement(ReopenedLine),
          }),
        }),
      ),
    );
    await screen.findByTestId(
      "reopened-draft-composer",
      {},
      { timeout: 5_000 },
    );
    // The reopened draft's restore effect has run.
    await act(async () => {});
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === DRAFT_ID)?.returnedSandbox ?? null,
    ).toBeNull();
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    // A fresh New sandbox pick has no line until its run begins.
    act(() => {
      useStagedSandboxStore.getState().stage(OWN_KEY, PERSONAL_NEW);
    });
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    act(() => {
      useStagedSandboxStore.getState().begin(OWN_KEY, true, 1, false);
    });
    expect(await screen.findByTestId("sandbox-setup-line")).toBeTruthy();
    useStagedSandboxStore.getState().clear(OWN_KEY);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
    expect(releaseStopMutations.map((mutation) => mutation.state.data)).toEqual(
      [refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT)],
    );
    cleanup();
  });

  it("never stops an existing sandbox the stage only woke: when the run stops short after the draft's tab closed, the stage is removed and no stop is sent", async () => {
    const unmount = openSetupDraft(RESTING);
    const { auth, wake, deps } = harness(
      {
        entries: [{ ...DIALABLE, hostId: RESTING.hostId }],
        lists: [
          listOf(
            row({
              id: RESTING.sandboxId,
              hostId: RESTING.hostId,
              state: "awake",
              guestConfigured: false,
            }),
          ),
        ],
      },
      true,
    );
    wake.mockImplementation(() => {
      closeDraftTab(unmount);
      return Promise.resolve(true);
    });
    const failures = failuresSeen();
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;
    await releaseStopsSettled(deps);

    expect(failures).toEqual([{ kind: "settings", ownerLive: false }]);
    expect(auth.verbs).toEqual([]);
  });

  it("stops a sandbox the stage created, and removes the stage, when the send was cancelled while the run waited for it and the draft's tab closes after", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness({}, true);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      useStagedSandboxStore.getState().cancel(OWN_KEY);
      return Promise.resolve(listOf(row({ state: "creating" })));
    });

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
      failure: null,
    });
    expect(auth.verbs).toEqual([]);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("stands down while the draft's tab is back open with no composer mounted, and releases the stage when that tab closes again", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
      },
      true,
    );
    let reads = 0;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      reads += 1;
      if (reads === 1) reopenDraftTabUnmounted();
      return Promise.resolve(listOf(row({ state: "creating" })));
    });
    const removed = stageRemoved();

    await runOwnStage(deps);
    await releaseStopsSettled(deps);

    expect(landingDraftOpen(DRAFT_ID)).toBe(true);
    expect(readStagedSandbox(OWN_KEY)?.failure).toMatchObject({
      kind: "timed-out",
    });
    expect(auth.verbs).toEqual([]);

    tabCommandCoordinator.closeRefAfterConfirmed({
      kind: "draft",
      id: DRAFT_ID,
    });
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("keeps the sandbox a create accepted after Cancel was pressed during its request, and stops it when the draft's tab closes", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          return created;
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toMatchObject({
      phase: "staged",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
    });
    expect(auth.verbs).toEqual([]);

    const removed = stageRemoved();
    closeDraftTab(unmount);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("keeps the sandbox a create accepted after Cancel and the draft's tab close both came during its request, and stops it when the run ends", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          closeDraftTab(unmount);
          return created;
        },
      },
      true,
    );
    const removed = stageRemoved();

    await runOwnStage(deps);
    await removed;
    await releaseStopsSettled(deps);

    expect(auth.listReads).toBe(0);
    expect(auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
  });

  it("removes the stage with nothing stopped when Cancel and the draft's tab close came during a create that then answered with no sandbox", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          useStagedSandboxStore.getState().cancel(OWN_KEY);
          closeDraftTab(unmount);
          return { kind: "network-error", detail: "offline" };
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(auth.listReads).toBe(0);
    expect(auth.verbs).toEqual([]);
  });

  it("leaves a healthy run whose draft closed mid-create to hand off as any send's does: the window pinned to the new host, the stage cleared, nothing stopped", async () => {
    const unmount = openSetupDraft(PERSONAL_NEW);
    const { auth, deps } = harness(
      {
        createSandbox: () => {
          closeDraftTab(unmount);
          return created;
        },
      },
      true,
    );

    await runOwnStage(deps);

    expect(readStagedSandbox(OWN_KEY)).toBeNull();
    expect(
      useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
    ).toBe(NEW_HOST_ID);
    expect(auth.verbs).toEqual([]);
  });
});

describe("waking an existing sandbox for a pending send", () => {
  /** The signed-in owner's pending send, staged on an existing resting sandbox. */
  function pendingOnRestingSandbox(id: string): Promise<boolean> {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    surfaceKey = pendingSendSurfaceKey(id);
    usePendingSandboxSendStore.getState().add(pendingSend({ id }));
    onTestFinished(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
    });
    useStagedSandboxStore.getState().stage(surfaceKey, RESTING);
    const ownership = holdPendingSandboxSendOwnership(id);
    onTestFinished(ownership.release);
    return ownership.ready;
  }

  function restingHarness() {
    return harness(
      {
        lists: [
          listOf(
            row({
              id: "sbx_resting",
              hostId: "host-resting",
              state: "awake",
              guestConfigured: true,
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );
  }

  it("makes no wake call and records no created sandbox on a first held observation, then wakes once when a resumed run is ready", async () => {
    expect(await pendingOnRestingSandbox("send-held-wake")).toBe(true);
    const hold = vi
      .spyOn(pendingStageAuthority, "holdPendingSandboxStageObservation")
      .mockReturnValueOnce(null);
    onTestFinished(() => hold.mockRestore());
    const { wake, deps } = restingHarness();

    await run(false, deps);

    expect(hold).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledWith(surfaceKey);
    expect(wake).not.toHaveBeenCalled();
    expect(stageOf()).toMatchObject({
      phase: "creating",
      createdSandboxId: null,
      createdHostId: null,
    });

    await resumeRetained(deps);

    expect(hold).toHaveBeenCalledTimes(2);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith("host-resting", "send");
  });

  it("makes no wake call when the stage is cancelled as the existing sandbox reports booting", async () => {
    expect(await pendingOnRestingSandbox("send-cancel-at-boot")).toBe(true);
    const { wake, deps } = restingHarness();
    let cancellations = 0;
    const unsubscribe = useStagedSandboxStore.subscribe((state) => {
      const stage = state.bySurface[surfaceKey];
      if (stage?.phase !== "creating" || stage.step !== "booting") return;
      unsubscribe();
      cancellations += 1;
      useStagedSandboxStore.getState().cancel(surfaceKey);
    });
    onTestFinished(unsubscribe);

    await run(false, deps);

    expect(cancellations).toBe(1);
    expect(wake).not.toHaveBeenCalled();
    expect(stageOf().phase).toBe("staged");
  });

  it("records a capacity-wait cancellation as a failed wake carrying its code, without consuming the pending message", async () => {
    const id = "send-capacity-wait-cancelled";
    expect(await pendingOnRestingSandbox(id)).toBe(true);
    const { auth, deps: baseDeps } = restingHarness();
    const wake = vi.fn<StagedSandboxRunDeps["wake"]>().mockResolvedValue({
      kind: "stopped",
      detail: "capacity-wait-cancelled",
    });

    await run(false, { ...baseDeps, wake });

    expect(wake).toHaveBeenCalledTimes(1);
    expect(auth.requests).toEqual([]);
    expect(stageOf()).toMatchObject({
      phase: "creating",
      target: RESTING,
      failure: {
        kind: "failed",
        code: "wake",
        failureCode: "capacity-wait-cancelled",
      },
    });
    expect(stageOf().failure).not.toMatchObject({ kind: "rested" });
    expect(usePendingSandboxSendStore.getState().sends[id]?.text).toBe(
      "fix the login bug",
    );
    expect(
      usePendingSandboxSendStore.getState().sends[id]?.delivery,
    ).toBeNull();
  });
});

describe("runStagedSandbox just after a wake", () => {
  const offline = offlineSandboxHost(NEW_HOST_ID);
  const unreported = () => listOf(row({ state: "awake" }));
  const ready = () =>
    listOf(row({ state: "awake", guestConfigured: true, phase: "ready" }));

  interface Pause {
    readonly ms: number;
    /** How long `applying` had run when the pause began. */
    readonly applyingFor: number | null;
  }

  /** A run to its end, with every pause it took; `stop` cancels the stage. */
  async function pausesOfRun(
    built: RunHarness,
    deps: StagedSandboxRunDeps,
    stop: (pauses: readonly Pause[]) => boolean,
  ): Promise<Pause[]> {
    const pauses: Pause[] = [];
    await run(false, {
      ...deps,
      sleep: (ms) => {
        const { step, stepAt } = stageOf();
        pauses.push({
          ms,
          applyingFor:
            step === "applying" && stepAt !== null
              ? built.clock.now - stepAt
              : null,
        });
        if (stop(pauses)) useStagedSandboxStore.getState().cancel(surfaceKey);
        return deps.sleep(ms);
      },
    });
    return pauses;
  }

  /** A sleep the test ends by hand, one call at a time. */
  function heldSleeps(clock: RunHarness["clock"]) {
    const calls: Array<{ readonly ms: number; readonly end: () => void }> = [];
    let called = Promise.withResolvers<void>();
    return {
      calls,
      sleep: (ms: number): Promise<void> => {
        const pause = Promise.withResolvers<void>();
        calls.push({
          ms,
          end: () => {
            clock.now += ms;
            pause.resolve();
          },
        });
        called.resolve();
        called = Promise.withResolvers<void>();
        return pause.promise;
      },
      reached: async (count: number): Promise<void> => {
        while (calls.length < count) await called.promise;
      },
    };
  }

  // Everything these runs wait on besides a held sleep settles in microtasks,
  // so by the next macrotask each run has gone as far as it can.
  const idle = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 0));

  it("looks again after 250 ms when the sandbox is awake but not ready yet", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = harness({ lists: [unreported(), ready()] }, true);

    const pauses = await pausesOfRun(built, built.deps, () => false);

    expect(pauses.map((pause) => pause.ms)).toEqual([250]);
    expect(stageOf().phase).toBe("handoff");
  });

  it("goes back to 2 s pauses once `applying` is 10 s old", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = harness({ lists: [unreported()] }, true);
    const { auth, clock, deps } = built;
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      clock.now += 1_000;
      return read();
    });

    const pauses = await pausesOfRun(
      built,
      deps,
      (taken) => (taken.at(-1)?.applyingFor ?? 0) >= 16_000,
    );

    const early = pauses.filter((pause) => (pause.applyingFor ?? 0) < 10_000);
    const late = pauses.filter((pause) => (pause.applyingFor ?? 0) >= 10_000);
    expect(new Set(early.map((pause) => pause.ms))).toEqual(new Set([250]));
    expect(late.length).toBeGreaterThan(1);
    expect(new Set(late.map((pause) => pause.ms))).toEqual(new Set([2_000]));
  });

  it("stops the quick pauses after 16 rounds, keeping list and settings reads under 20 in 10 s and the directory at one refresh per 2 s", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = harness({ lists: [ready()] }, true);
    const { auth, clock, deps, directory } = built;
    const listReadsAt: number[] = [];
    const settingsReadsAt: number[] = [];
    const refreshesAt: number[] = [];
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      listReadsAt.push(clock.now);
      return read();
    });
    vi.spyOn(directory, "refresh").mockImplementation(() => {
      // The create refreshes on its own, before the wait.
      if (stageOf().step === "applying") refreshesAt.push(clock.now);
      return Promise.resolve([]);
    });
    const start = clock.now;
    const pauses = await pausesOfRun(
      built,
      {
        ...deps,
        readSettings: () => {
          settingsReadsAt.push(clock.now);
          return Promise.resolve(null);
        },
      },
      () => clock.now - start >= 14_000,
    );
    const inWindow = (at: readonly number[]): number =>
      at.filter((time) => time - start < 10_000).length;

    expect(pauses.slice(0, 16).map((pause) => pause.ms)).toEqual(
      Array.from({ length: 16 }, () => 250),
    );
    expect(pauses.length).toBeGreaterThan(17);
    expect(new Set(pauses.slice(16).map((pause) => pause.ms))).toEqual(
      new Set([2_000]),
    );
    expect(inWindow(listReadsAt)).toBeLessThan(20);
    expect(inWindow(settingsReadsAt)).toBeLessThan(20);
    expect(inWindow(refreshesAt)).toBeGreaterThan(0);
    expect(inWindow(refreshesAt)).toBeLessThanOrEqual(10_000 / 2_000);
  });

  it.each([
    { window: "visible", readMs: 0, reads: 107, pauses: [16, 82, 8] },
    { window: "visible", readMs: 700, reads: 47, pauses: [11, 29, 6] },
    { window: "hidden", readMs: 700, reads: 31, pauses: [11, 0, 19] },
  ])(
    "waits for settings of 60 s with $reads reads of $readMs ms in a $window window: every 500 ms until 45 s after awake, but only while it is seen",
    async ({ window: shown, readMs, reads, pauses: expected }) => {
      setDesktopWindowOnScreen(shown === "visible");
      onTestFinished(() => setDesktopWindowOnScreen(true));
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const built = harness({ lists: [ready()] }, true);
      const { auth, clock, deps } = built;
      const list = auth.listSandboxes.bind(auth);
      const listReads = vi
        .spyOn(auth, "listSandboxes")
        .mockImplementation(() => {
          clock.now += readMs;
          return list();
        });
      let settingsReads = 0;

      const pauses = await pausesOfRun(
        built,
        {
          ...deps,
          readSettings: () => {
            settingsReads += 1;
            const { stepAt } = stageOf();
            const applied = clock.now - (stepAt ?? clock.now) >= 60_000;
            return Promise.resolve({
              ...LEGACY_READY_SETTINGS,
              receivedRevision: applied
                ? LEGACY_READY_SETTINGS.receivedRevision
                : null,
            });
          },
        },
        () => false,
      );

      const taken = (ms: number) => pauses.filter((pause) => pause.ms === ms);
      expect(stageOf().phase).toBe("handoff");
      expect(
        [taken(250), taken(500), taken(2_000)].map((of) => of.length),
      ).toEqual(expected);
      expect(
        taken(500).every((pause) => (pause.applyingFor ?? 0) < 45_000),
      ).toBe(true);
      expect(listReads).toHaveBeenCalledTimes(reads);
      expect(settingsReads).toBe(reads);
    },
  );

  it("shares one list read and one 250 ms pause between two held messages for a sandbox", async () => {
    const built = harness({ lists: [unreported()] }, true);
    const { auth, clock, deps } = built;
    const held = heldSleeps(clock);
    // The app's client: its key hash lets two reads of one list join.
    const shared = appQueryDeps({ ...deps, sleep: held.sleep });
    const keys = [surfaceKey, composerSurfaceKey(`second-${surfaceCount}`)];
    const start = (key: string): Promise<void> => {
      surfaceKey = key;
      useStagedSandboxStore.getState().stage(key, PERSONAL_NEW);
      return run(false, shared);
    };
    const first = start(keys[0]);
    await held.reached(1);
    // The second comes to its wait while the first one's pause is running.
    const second = start(keys[1]);
    await idle();
    expect(keys.map((key) => readStagedSandbox(key)?.step)).toEqual([
      "applying",
      "applying",
    ]);

    for (let round = 0; round < 3; round += 1) {
      const reads = auth.listReads;
      expect(held.calls.map((call) => call.ms)).toEqual(
        Array.from({ length: round + 1 }, () => 250),
      );
      held.calls[round].end();
      await held.reached(round + 2);
      await idle();
      expect(auth.listReads - reads).toBe(1);
    }

    keys.forEach((key) => useStagedSandboxStore.getState().cancel(key));
    held.calls.forEach((call) => call.end());
    await Promise.all([first, second]);
  });

  it("keeps a run still resuming at 2 s beside an awake run's 250 ms pauses", async () => {
    const otherHostId = "host-other";
    let creates = 0;
    let configured = false;
    const built = harness(
      {
        createSandbox: () => {
          creates += 1;
          if (creates === 1) return created;
          return {
            kind: "ok",
            accepted: {
              sandboxId: "sbx_other",
              hostId: otherHostId,
              sandbox: row({
                id: "sbx_other",
                hostId: otherHostId,
                state: "creating",
              }),
            },
          };
        },
      },
      true,
    );
    const { auth, clock, deps } = built;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        response: {
          sandboxes: [
            row(
              configured
                ? { state: "awake", guestConfigured: true, phase: "ready" }
                : { state: "awake" },
            ),
            row({ id: "sbx_other", hostId: otherHostId, state: "resuming" }),
          ],
        },
      }),
    );
    const held = heldSleeps(clock);
    const shared = appQueryDeps({ ...deps, sleep: held.sleep });

    const awakeKey = surfaceKey;
    useStagedSandboxStore.getState().stage(awakeKey, PERSONAL_NEW);
    const awake = run(false, shared);
    await held.reached(1);

    const resumingKey = composerSurfaceKey(`resuming-${surfaceCount}`);
    surfaceKey = resumingKey;
    useStagedSandboxStore.getState().stage(resumingKey, PERSONAL_NEW);
    const resuming = run(false, shared);
    await held.reached(2);
    expect(held.calls.map((call) => call.ms)).toEqual([250, 2_000]);

    // A new quick pause starts while the slow one is still held.
    held.calls[0].end();
    await held.reached(3);
    expect(held.calls[2].ms).toBe(250);
    configured = true;
    held.calls[2].end();
    await awake;
    expect(readStagedSandbox(awakeKey)?.phase).toBe("handoff");
    expect(held.calls).toHaveLength(3);

    held.calls[1].end();
    await held.reached(4);
    expect(held.calls[3].ms).toBe(2_000);

    useStagedSandboxStore.getState().cancel(resumingKey);
    held.calls[3].end();
    await resuming;
  });

  it("pauses 2 s every time while the sandbox is still resuming", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = harness(
      { lists: [listOf(row({ state: "resuming" }))] },
      true,
    );

    const pauses = await pausesOfRun(
      built,
      built.deps,
      (taken) => taken.length === 5,
    );

    expect(pauses.map((pause) => pause.ms)).toEqual(
      Array.from({ length: 5 }, () => 2_000),
    );
  });

  it("hands nothing off in the quick rounds on a ready row whose list read was not admitted", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = harness({}, true);
    observeSandboxSetup([offline], new Set());
    observeSandboxSetup([sandboxHostEntry(NEW_HOST_ID, null)], new Set());
    const record = vi
      .spyOn(setupEvidence, "recordSetupRead")
      .mockImplementation(() => undefined);
    onTestFinished(() => record.mockRestore());
    const readSettings = vi.fn(() => Promise.resolve("unsupported" as const));

    const pauses = await pausesOfRun(
      built,
      { ...built.deps, readSettings },
      (taken) => taken.length === 18,
    );

    expect(pauses.filter((pause) => pause.ms === 250)).toHaveLength(16);
    expect(readSettings).not.toHaveBeenCalled();
    expect(stageOf().phase).not.toBe("handoff");
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
  });

  it("reads the list no more after Cancel during a quick pause", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, clock, deps } = harness({ lists: [unreported()] }, true);
    const held = heldSleeps(clock);
    const running = run(false, { ...deps, sleep: held.sleep });
    await held.reached(1);
    expect(held.calls[0].ms).toBe(250);
    const reads = auth.listReads;

    useStagedSandboxStore.getState().cancel(surfaceKey);
    held.calls[0].end();
    await running;

    expect(auth.listReads).toBe(reads);
    expect(held.calls).toHaveLength(1);
  });
});

describe("handOff for a New bot dialog whose draft was moved", () => {
  const TEXT_DOC = {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text: "keep on picked host" }],
      },
    ],
  };
  const EMPTY_DOC = {
    type: "doc" as const,
    content: [{ type: "paragraph" as const }],
  };

  it.each([
    {
      holding: "text",
      fill: (epicId: string) =>
        useNewConversationModalStore.getState().setContent(epicId, TEXT_DOC),
    },
    {
      holding: "only a model",
      fill: (epicId: string) =>
        useNewConversationModalStore
          .getState()
          .setSettings(epicId, PICKED_SETTINGS),
    },
  ])(
    "keeps a draft with $holding on the computer a person picked while a New bot create ran, sets no pin, and clears the stage",
    async ({ fill }) => {
      const epicId = "epic-handoff-picked";
      surfaceKey = newConversationSurfaceKey(epicId);
      onTestFinished(() =>
        useNewConversationModalStore.getState().resetForTests(),
      );
      const { deps } = harness(
        {
          createSandbox: () => {
            fill(epicId);
            useNewConversationModalStore.getState().setPlacedHost(epicId, {
              hostId: "computer-a",
              chosenBy: "person",
            });
            return created;
          },
        },
        true,
      );
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

      await run(false, deps);

      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
          ?.placedHost,
      ).toEqual({ hostId: "computer-a", chosenBy: "person" });
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(epicId)
        ],
      ).toBeUndefined();
      expect(readStagedSandbox(surfaceKey)).toBeNull();
    },
  );

  it("takes the sandbox as usual when the draft is empty even though its host was picked", async () => {
    const epicId = "epic-handoff-empty";
    surfaceKey = newConversationSurfaceKey(epicId);
    onTestFinished(() =>
      useNewConversationModalStore.getState().resetForTests(),
    );
    const { deps } = harness(
      {
        createSandbox: () => {
          const drafts = useNewConversationModalStore.getState();
          drafts.setContent(epicId, EMPTY_DOC);
          drafts.setPlacedHost(epicId, {
            hostId: "computer-a",
            chosenBy: "person",
          });
          return created;
        },
      },
      true,
    );
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    await run(false, deps);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.placedHost,
    ).toBeUndefined();
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey(epicId)
      ],
    ).toBe(NEW_HOST_ID);
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
  });

  it("takes the sandbox as usual when the draft's host was only held", async () => {
    const epicId = "epic-handoff-held";
    surfaceKey = newConversationSurfaceKey(epicId);
    onTestFinished(() =>
      useNewConversationModalStore.getState().resetForTests(),
    );
    const { deps } = harness(
      {
        createSandbox: () => {
          const drafts = useNewConversationModalStore.getState();
          drafts.setContent(epicId, TEXT_DOC);
          drafts.setPlacedHost(epicId, {
            hostId: "computer-a",
            chosenBy: "hold",
          });
          return created;
        },
      },
      true,
    );
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);

    await run(false, deps);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.placedHost,
    ).toBeUndefined();
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey(epicId)
      ],
    ).toBe(NEW_HOST_ID);
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
  });
});
