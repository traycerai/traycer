import { createElement, type ReactElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { HostRuntimeProvider, hostRpcRegistry } from "@/lib/host";
import { createAppQueryClient } from "@/lib/query-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createPendingStageStorage } from "@/lib/sandboxes/pending-stage-storage";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { useStagedSandboxSend } from "@/components/composer/use-staged-sandbox-send";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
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
import { environmentStatusResponseSchemaV11 } from "@traycer/protocol/host/environment-schemas";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCatalogueFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
  SandboxCreateFetchResult,
  SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_SHAPE_NOT_OFFERED,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
} from "@traycer/protocol/host/sandbox-control";
import { SANDBOX_RATE_LIMIT_FIXTURE } from "@traycer/protocol/host/__tests__/sandbox-rate-limit-fixture";
import {
  startFiniteSandboxWake,
  startSandboxWake,
} from "@/lib/sandboxes/sandbox-wake";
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
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type InstallLandingDraftInput,
} from "@/stores/home/landing-draft-store";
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
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  handoffOwnerLive,
  holdHandoffOwner,
  ownerGoneOnUnmount,
  handOverStagedSandbox,
  readStagedSandbox,
  stagedSandboxLineage,
  retireStagedCreatesBeforeSignOut,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import * as pendingStageAuthority from "@/lib/sandboxes/pending-stage-authority";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  created,
  DIALABLE,
  harness as baseHarness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  type RunHarness,
  SANDBOX_ID,
  SHAPE,
  ScriptedDirectory,
  type Script,
  WINDOW_SURFACE_KEY,
} from "./staged-sandbox-run-harness";

const TEAM_NEW: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
  shape: SHAPE,
  name: "review-box",
  wakeString: null,
};

const RESTING: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-resting",
  sandboxId: "sbx_resting",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

let surfaceCount = 0;
let surfaceKey = "";
const directories: ScriptedDirectory[] = [];

function harness(overrides: Partial<Script>, wakeResult: boolean) {
  const built = baseHarness(overrides, wakeResult, 1_000_000);
  directories.push(built.directory);
  return built;
}

function run(fresh: boolean, deps: StagedSandboxRunDeps): Promise<void> {
  return runWithRequest(fresh, false, deps);
}

function resumeRetained(deps: StagedSandboxRunDeps): Promise<void> {
  return runWithRequest(false, true, deps);
}

function runWithRequest(
  fresh: boolean,
  resume: boolean,
  deps: StagedSandboxRunDeps,
): Promise<void> {
  // A run starts from a send, made by a draft whose composer is mounted,
  // unless the case set up its own ask.
  const stage = readStagedSandbox(surfaceKey);
  if (stage !== null && !stage.sendTaken && !stage.openTerminal) {
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  }
  return runStagedSandbox(surfaceKey, fresh, { taskId: null, resume }, deps);
}

function stageOf() {
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error("nothing staged");
  return stage;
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

beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = composerSurfaceKey(`test-${surfaceCount}`);
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLandingPanelStore.getState().resetForTests();
});

afterEach(() => {
  while (directories.length > 0) directories.pop()?.dispose();
});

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
    store.stage(surfaceKey, PERSONAL_NEW);
    await run(false, deps);
    const previousRequestId = stageOf().clientRequestId;
    expect(stageOf()).toMatchObject({
      createdSandboxId: SANDBOX_ID,
      failure: { kind: "failed", code: "gone" },
    });

    const preflight = Promise.withResolvers<void>();
    const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
    const catalogueAnswer: SandboxCatalogueFetchResult = {
      kind: "ok",
      catalogue: { providers: [] },
    };
    onTestFinished(() => catalogue.resolve(catalogueAnswer));
    vi.spyOn(auth, "getSandboxCatalogue").mockImplementationOnce(() => {
      preflight.resolve();
      return catalogue.promise;
    });
    const running = run(true, deps);
    await preflight.promise;
    expect(stageOf().clientRequestId).not.toBe(previousRequestId);

    const discarded = store.pick(surfaceKey, RESTING, RESTING.hostId);
    catalogue.resolve(catalogueAnswer);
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

  it("repeats the create with the same key after a refusal, and a fresh run mints a new one", async () => {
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
    await run(false, deps);
    await run(true, deps);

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

describe("runStagedSandbox on a created sandbox the list has not shown yet", () => {
  const awake = listOf(row({ state: "awake", guestConfigured: true }));
  const missing = (): SandboxListFetchResult => ({
    kind: "ok",
    response: { sandboxes: [] },
  });

  function appQueryDeps(deps: StagedSandboxRunDeps): StagedSandboxRunDeps {
    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    return { ...deps, queryClient };
  }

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

describe("runStagedSandbox settling", () => {
  it("hands off once the row is awake, configured and its host is dialable: the stage moves to handoff and the surface is pinned to the new host", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps } = harness({}, true);

    await run(false, deps);

    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      step: "delivering",
      failure: null,
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
    expect(directory.refreshes).toBeGreaterThan(0);
  });

  it.each([
    { sendTaken: false, owner: false, request: NEW_HOST_ID, phase: null },
    { sendTaken: true, owner: true, request: null, phase: "handoff" },
    // The sending draft's page closed while it booted: nothing resubmits it.
    { sendTaken: true, owner: false, request: NEW_HOST_ID, phase: null },
  ])(
    "on a terminal ask, hands the terminal to the landing panel, sending nothing unless a send was taken ($sendTaken) by a draft still mounted ($owner)",
    async ({ sendTaken, owner, request, phase }) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { openTerminal: true, sendTaken });
      if (owner) {
        onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
      }
      const { deps } = harness({}, true);

      await run(false, deps);

      expect(readStagedSandbox(surfaceKey)?.phase ?? null).toBe(phase);
      expect(
        useLandingPanelStore.getState().terminalRequest?.hostId ?? null,
      ).toBe(request);
      expect(
        useSurfaceHostSelectionStore.getState().selections[surfaceKey],
      ).toBe(NEW_HOST_ID);
    },
  );

  describe("a release kept past the handoff", () => {
    async function failScopedList(deps: StagedSandboxRunDeps) {
      const key = sandboxQueryKeys.list(deps.auth, deps.userId);
      await deps.queryClient
        .fetchQuery({
          queryKey: key,
          queryFn: () => Promise.reject(new Error("offline")),
          staleTime: 0,
          retry: false,
        })
        .catch(() => undefined);
      return key;
    }

    it("a handed-off stage's release stops saying yes once a scoped list read fails, and a good answer does not revive it", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness({}, true);

      await run(false, deps);

      const stage = readStagedSandbox(surfaceKey);
      expect(stage?.phase).toBe("handoff");
      const release = stage && stagedSandboxLineage(stage).preparation.release;
      expect(release?.()).toBe(true);
      const key = await failScopedList(deps);
      expect(release?.()).toBe(false);
      deps.queryClient.setQueryData(key, {
        sandboxes: [row({ state: "awake", guestConfigured: true })],
      });
      expect(release?.()).toBe(false);
    });

    it("a deferred terminal's release stops saying yes once a scoped list read fails, and a good answer does not revive it", async () => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { openTerminal: true, sendTaken: false });
      const { deps } = harness({}, true);

      await run(false, deps);

      const request = useLandingPanelStore.getState().terminalRequest;
      expect(request).toMatchObject({ hostId: NEW_HOST_ID });
      expect(request?.release?.()).toBe(true);
      const key = await failScopedList(deps);
      expect(request?.release?.()).toBe(false);
      deps.queryClient.setQueryData(key, {
        sandboxes: [row({ state: "awake", guestConfigured: true })],
      });
      expect(request?.release?.()).toBe(false);
    });
  });

  describe("a landing draft staged under its own surface", () => {
    const OFFER_DRAFT = {
      sandboxSetupOrigin: {
        hostId: "host-origin",
        epicId: "epic-1",
        environmentId: "env-1",
        repository: { owner: "acme", repo: "api" },
      },
    };
    const FIX_DRAFT = {
      sandboxSetupFixFile: {
        environmentId: "env-1",
        versionId: "version-1",
        buildId: "build-1",
        nodeId: "node-1",
      },
    };

    function installSetupDraft(
      id: string,
      extra: Pick<
        InstallLandingDraftInput,
        "sandboxSetupOrigin" | "sandboxSetupFixFile"
      >,
    ): void {
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      onTestFinished(() => {
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      });
      const installed = useLandingDraftStore.getState().installLandingDraft({
        id,
        content: { type: "doc", content: [{ type: "paragraph" }] },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: null,
        durability: "in-memory",
        ...extra,
      });
      expect(installed).toBe(true);
    }

    function draftRow(id: string) {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      if (draft === undefined) throw new Error("draft is gone");
      return draft;
    }

    it.each([
      { name: "an adopted offer draft", extra: OFFER_DRAFT, adopted: true },
      { name: "an unadopted offer draft", extra: OFFER_DRAFT, adopted: false },
      { name: "a fix draft", extra: FIX_DRAFT, adopted: false },
    ])(
      "pins the window to the sandbox for $name and leaves its row untouched, so it stays an ordinary draft",
      async ({ extra, adopted }) => {
        const id = "draft-setup";
        installSetupDraft(id, extra);
        if (adopted) {
          useLandingDraftStore.setState((state) => ({
            drafts: state.drafts.map((draft) =>
              draft.id === id
                ? {
                    ...draft,
                    adoption: { state: "adopted", hostId: "host-mirror" },
                  }
                : draft,
            ),
          }));
        }
        const ownKey = landingDraftOwnSurfaceKey(id);
        useStagedSandboxStore.getState().stage(ownKey, PERSONAL_NEW);
        useStagedSandboxStore.getState().report(ownKey, { openTerminal: true });
        const before = structuredClone(draftRow(id));
        const { deps } = harness({}, true);

        await runStagedSandbox(
          ownKey,
          false,
          { taskId: null, resume: false },
          deps,
        );

        const { selections } = useSurfaceHostSelectionStore.getState();
        expect(readStagedSandbox(ownKey)).toBeNull();
        expect(selections[WINDOW_SURFACE_KEY]).toBe(NEW_HOST_ID);
        expect(selections[ownKey]).toBeUndefined();
        expect(useLandingPanelStore.getState().terminalRequest).toMatchObject({
          surfaceKey: WINDOW_SURFACE_KEY,
          hostId: NEW_HOST_ID,
        });
        expect(draftRow(id)).toEqual(before);
      },
    );

    it("keeps the stage in handoff under its own key when a mounted draft took the send, with the window pinned so the draft's placement reaches the host and resubmits", async () => {
      const ownKey = landingDraftOwnSurfaceKey("draft-sending");
      useStagedSandboxStore.getState().stage(ownKey, PERSONAL_NEW);
      useStagedSandboxStore.getState().report(ownKey, { sendTaken: true });
      onTestFinished(holdHandoffOwner(ownKey, null, ownerGoneOnUnmount));
      const { deps } = harness({}, true);

      await runStagedSandbox(
        ownKey,
        false,
        { taskId: null, resume: false },
        deps,
      );

      expect(readStagedSandbox(ownKey)?.phase).toBe("handoff");
      expect(
        useSurfaceHostSelectionStore.getState().selections[WINDOW_SURFACE_KEY],
      ).toBe(NEW_HOST_ID);
    });
  });

  it("ends a boot whose send was abandoned and not claimed again, on the new host with nothing sent", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    // A send started it; its draft closed mid-create (`holdHandoffOwner`).
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { sendTaken: false, openTerminal: false });
    const { deps } = harness({}, true);
    // Straight to the run: `run` would stand a send in for the abandoned one.
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    );

    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
  });

  it("hands a draft-started boot to the new host with nothing sent and no terminal, while its draft holds the stage", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { draftStart: true, ownerId: "draft-1" });
    onTestFinished(holdHandoffOwner(surfaceKey, "draft-1", ownerGoneOnUnmount));
    const { deps } = harness({}, true);

    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      deps,
    );

    expect(stageOf()).toMatchObject({
      phase: "handoff",
      createdHostId: NEW_HOST_ID,
      ownerId: "draft-1",
      sendTaken: false,
      openTerminal: false,
    });
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      NEW_HOST_ID,
    );
  });

  it("keeps polling until the host is dialable, then hands off", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { directory, deps, clock } = harness(
      { entries: [null, null, DIALABLE] },
      true,
    );

    await run(false, deps);

    expect(clock.sleeps).toBe(2);
    // The two empty polls and the dialable one, then the route is read again at the release.
    expect(directory.lookups).toBeGreaterThan(3);
    expect(stageOf().phase).toBe("handoff");
  });

  it("fails with the settings code when the sandbox is awake but its settings did not apply, and does not hand off", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(
            row({
              state: "awake",
              guestConfigured: false,
              failureCode: "SETTINGS_SYNC_FAILED",
            }),
          ),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "settings",
      code: "SETTINGS_SYNC_FAILED",
      steps: { applied: [], notApplied: ["Sandbox setup"] },
    });
    expect(stageOf().phase).toBe("creating");
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });

  describe("with the host's environment status", () => {
    interface StatusItem {
      readonly kind: string;
      readonly key: string;
      readonly os: string;
      readonly desiredRevision: number;
      readonly status: string;
      readonly code: string;
      readonly args: Readonly<Record<string, null>>;
      readonly brokerEnforced: null;
      readonly minimumHostVersion: null;
      readonly appliedAs: null;
    }
    const item = (kind: string, key: string, status: string): StatusItem => ({
      kind,
      key,
      os: "any",
      desiredRevision: 3,
      status,
      code: "ok",
      args: { exitStatus: null, stage: null, durationMs: null, kind: null },
      brokerEnforced: null,
      minimumHostVersion: null,
      appliedAs: null,
    });
    const statusOf = (
      receivedRevision: number | null,
      items: readonly StatusItem[],
    ) =>
      environmentStatusResponseSchemaV11.parse({
        principal: { kind: "personal" },
        reachability: "connected",
        bindingGeneration: 1,
        desiredRevision: receivedRevision,
        receivedRevision,
        appliedRevision: receivedRevision,
        receiptAgeMs: 0,
        remoteAccess: "on",
        pendingUploads: [],
        setup: null,
        items,
      });
    const settleWith = async (
      answer: StagedSandboxRunDeps["readSettings"],
    ): Promise<void> => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { deps } = harness({}, true);
      await run(false, { ...deps, readSettings: answer });
    };

    it("fails with the failed step named, never a raw item key, when an MCP server did not apply", async () => {
      await settleWith(() =>
        Promise.resolve(
          statusOf(5, [
            item("secret", "sec-1", "applied"),
            item("mcp_server", "github", "failed"),
          ]),
        ),
      );

      expect(stageOf().failure).toMatchObject({
        kind: "settings",
        steps: { applied: ["Secrets"], notApplied: ["MCP servers"] },
      });
      expect(stageOf().phase).toBe("creating");
    });

    it("hands off past a key the sandbox does not use: not_used is neither a failure nor a wait", async () => {
      await settleWith(() =>
        Promise.resolve(
          statusOf(5, [
            item("env_override", "claude:ANTHROPIC_API_KEY", "not_used"),
            item("variable", "REGION", "applied"),
          ]),
        ),
      );

      expect(stageOf().phase).toBe("handoff");
      expect(stageOf().failure).toBeNull();
    });

    it.each([
      ["a read that failed", () => Promise.resolve(null)],
      [
        "a status before the first revision was received",
        () => Promise.resolve(statusOf(null, [])),
      ],
      [
        "an explicit settings operation still pending",
        () =>
          Promise.resolve({
            ...statusOf(5, [item("variable", "REGION", "applied")]),
            sandboxSettingsOperationId: null,
          }),
      ],
      [
        "a status with no principal, though a received revision is cached",
        () =>
          Promise.resolve({
            ...statusOf(5, [item("variable", "REGION", "applied")]),
            principal: null,
          }),
      ],
      [
        "an item with a status this app does not know",
        () =>
          Promise.resolve(
            statusOf(5, [item("variable", "REGION", "some_future_status")]),
          ),
      ],
      [
        "an item still pending",
        () =>
          Promise.resolve(statusOf(5, [item("variable", "REGION", "pending")])),
      ],
    ])("holds the send on %s, never handing off", async (_name, answer) => {
      await settleWith(answer);

      expect(stageOf().phase).not.toBe("handoff");
      expect(stageOf().failure).toMatchObject({ kind: "timed-out" });
    });
  });

  it("fails with the row's code when the sandbox fails after the create was accepted", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      {
        lists: [
          listOf(
            row({ state: "failed", failureCode: "PROVIDER_CREATE_FAILED" }),
          ),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "booting",
      gone: false,
    });
  });

  it("ignores a failed read of the list and keeps waiting", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps, clock } = harness(
      {
        lists: [
          { kind: "network-error", detail: "offline" },
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
    );

    await run(false, deps);

    expect(clock.sleeps).toBe(1);
    expect(stageOf().phase).toBe("handoff");
  });

  it("hands off a Windows create beyond six minutes when the catalogue is unavailable", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: { ...SHAPE, os: "windows" },
      name: "",
      wakeString: null,
    });
    const creating = row({
      state: "creating",
      os: "windows",
      provider: "gce-windows",
    });
    const { auth, deps, clock } = harness({}, true);
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
      Promise.resolve(
        listOf(
          clock.now >= 1_000_000 + 12 * 60_000
            ? { ...creating, state: "awake", guestConfigured: true }
            : creating,
        ),
      ),
    );

    await run(false, deps);

    expect(clock.now - 1_000_000).toBeGreaterThanOrEqual(12 * 60_000);
    expect(stageOf().phase).toBe("handoff");
  });

  it("waits beyond the legacy deadline for a fresh 480 second provider create budget", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: budgetCatalogue(480_000),
    });
    const sleep = deps.sleep;
    let legacyDeadlinePhase: string | undefined;
    let legacyDeadlineFailure: object | null | undefined;
    await run(false, {
      ...deps,
      sleep: async (ms) => {
        await sleep(ms);
        if (clock.now - 1_000_000 === 360_000) {
          legacyDeadlinePhase = stageOf().phase;
          legacyDeadlineFailure = stageOf().failure;
        }
      },
    });
    expect(legacyDeadlinePhase).toBe("creating");
    expect(legacyDeadlineFailure).toBeNull();
    expect(clock.now - 1_000_000).toBe(480_000);
    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("offline"))],
    [
      "answers a network error",
      () =>
        Promise.resolve({ kind: "network-error" as const, detail: "offline" }),
    ],
  ])(
    "still sends the create and waits the 360 second floor when the fresh catalogue read %s, after reading the projected context",
    async (_name, answer) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const { auth, deps, clock } = harness(
        { lists: [listOf(row({ state: "creating" }))] },
        true,
      );
      const preflight = vi
        .spyOn(auth, "getSandboxCatalogue")
        .mockImplementation(answer);

      await run(false, deps);

      expect(preflight).toHaveBeenCalledTimes(1);
      expect(preflight).toHaveBeenCalledWith({
        environmentId: null,
        os: SHAPE.os,
        cpus: SHAPE.cpus,
        memoryMb: SHAPE.memoryMb,
        diskMb: SHAPE.diskMb,
        region: SHAPE.region,
      });
      expect(auth.requests).toHaveLength(1);
      expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
      expect(stageOf().createAttempt).toEqual({
        budgetMs: STAGED_CREATE_BUDGET_MS,
        startedAt: 1_000_000,
      });
      expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    },
  );

  it.each([
    [
      "accepts a late catalogue",
      (release: (result: SandboxCatalogueFetchResult) => void) =>
        release({ kind: "ok", catalogue: budgetCatalogue(600_000) }),
      "success",
    ],
    [
      "accepts a late rejection",
      (release: (result: SandboxCatalogueFetchResult) => void) =>
        release({ kind: "network-error", detail: "offline" }),
      "error",
    ],
  ] as const)(
    "bounds a stalled catalogue preflight at 2000 ms, then creates on the 360 second floor while the shared query still %s",
    async (_name, settle, queryStatus) => {
      vi.useFakeTimers();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
        const { auth, deps, clock } = harness(
          { lists: [listOf(row({ state: "creating" }))] },
          true,
        );
        let release: (result: SandboxCatalogueFetchResult) => void = () =>
          undefined;
        const preflight = vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(
          new Promise((resolve) => {
            release = resolve;
          }),
        );

        const running = run(false, deps);
        await vi.advanceTimersByTimeAsync(1_999);
        expect(preflight).toHaveBeenCalledTimes(1);
        expect(auth.requests).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(auth.requests).toHaveLength(1);
        await running;

        expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
        expect(stageOf().createAttempt).toEqual({
          budgetMs: STAGED_CREATE_BUDGET_MS,
          startedAt: 1_000_000,
        });

        // The query was not cancelled: the late answer still lands in it.
        settle(release);
        await vi.advanceTimersByTimeAsync(0);
        const [query] = deps.queryClient.getQueryCache().getAll();
        expect(query.state.status).toBe(queryStatus);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        vi.useRealTimers();
      }
    },
  );

  it("times out when the budget runs out with the sandbox still on its way", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { auth, deps, clock } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );

    await run(false, deps);

    expect(stageOf().failure).toEqual({ kind: "timed-out", step: "booting" });
    expect(stageOf().phase).toBe("creating");
    // The clock only moves by the loop's own sleeps: 360 s of 2 s polls.
    expect(clock.now - 1_000_000).toBe(STAGED_CREATE_BUDGET_MS);
    expect(auth.listReads).toBe(STAGED_CREATE_BUDGET_MS / 2_000);
  });

  it("stops reporting when the stage was cancelled during the wait", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const { deps } = harness(
      { lists: [listOf(row({ state: "creating" }))] },
      true,
    );
    const sleep = deps.sleep;
    let cancelled = false;
    const cancelling: StagedSandboxRunDeps = {
      ...deps,
      sleep: (ms) => {
        if (!cancelled) {
          cancelled = true;
          useStagedSandboxStore.getState().cancel(surfaceKey);
        }
        return sleep(ms);
      },
    };

    await run(false, cancelling);

    expect(stageOf()).toMatchObject({ phase: "staged", failure: null });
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
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(
      "host-resting",
      "send",
      expect.any(Function),
    );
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
    expect(wake).toHaveBeenCalledWith(
      NEW_HOST_ID,
      "send",
      expect.any(Function),
    );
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
    expect(wake).toHaveBeenCalledWith(
      NEW_HOST_ID,
      "send",
      expect.any(Function),
    );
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
    expect(wake).toHaveBeenCalledWith(
      NEW_HOST_ID,
      "send",
      expect.any(Function),
    );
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
      expect(wake).toHaveBeenCalledWith(
        "host-resting",
        "send",
        expect.any(Function),
      );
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
          capacityWaitSupported: supported ? (true as const) : undefined,
        } satisfies SandboxSummary;
        const { wake, deps } = harness(
          {
            lists: [
              listOf(waitingRow),
              listOf(waitingRow),
              listOf({
                ...RESTING_ROW("awake"),
                wakeOperationId: WAIT_OPERATION_ID,
              }),
            ],
            entries: [{ ...DIALABLE, hostId: "host-resting" }],
          },
          true,
        );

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
      { name: "missing", wakeOperationId: undefined },
      { name: "malformed", wakeOperationId: "not-an-operation-id" },
    ])(
      "does not hand off a bound wake whose awake row has a $name operation id",
      async ({ wakeOperationId }) => {
        stageWoken("booting");
        useStagedSandboxStore.getState().report(surfaceKey, {
          wakeOperationId: WAIT_OPERATION_ID,
        });
        const { wake, deps } = harness(
          {
            lists: [listOf({ ...RESTING_ROW("awake"), wakeOperationId })],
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
      },
    );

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
    expect(wake).toHaveBeenCalledWith(
      "host-resting",
      "send",
      expect.any(Function),
    );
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
      store.stage(surfaceKey, PERSONAL_NEW);
      const preflight = Promise.withResolvers<void>();
      const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
      const catalogueAnswer: SandboxCatalogueFetchResult = {
        kind: "ok",
        catalogue: { providers: [] },
      };
      onTestFinished(() => catalogue.resolve(catalogueAnswer));
      const { auth, deps } = harness({}, true);
      const generation = vi
        .spyOn(auth, "getAccountGeneration")
        .mockReturnValue(1);
      vi.spyOn(auth, "getSandboxCatalogue").mockImplementationOnce(() => {
        preflight.resolve();
        return catalogue.promise;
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
      catalogue.resolve(catalogueAnswer);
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

    await run(false, deps);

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

    await run(false, deps);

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
            }),
          ),
        ],
        entries: [{ ...DIALABLE, hostId: "host-resting" }],
      },
      true,
    );

    await run(false, deps);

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

  it("persists the post-preflight origin through the pending-stage serialized reload path", async () => {
    const sendId = "attempt-origin";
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
              listOf({
                ...queued,
                capacityWaitSupported: supported ? true : undefined,
              }),
              listOf({
                ...queued,
                capacityWaitSupported: supported ? true : undefined,
              }),
              listOf(
                row({
                  state: "awake",
                  guestConfigured: true,
                  wakeOperationId: WAIT_OPERATION_ID,
                }),
              ),
            ],
          },
          true,
        );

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

describe("a retained sandbox's wake identity", () => {
  const OPERATION_A = "550e8400-e29b-41d4-a716-446655440000";
  const OPERATION_B = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
  const awakeWith = (wakeOperationId: string | undefined) =>
    row({ state: "awake", guestConfigured: true, wakeOperationId });
  const stopped = () => row({ state: "stopped" });
  const awakeA: SandboxWakeOutcome = {
    kind: "awake",
    wakeOperationId: OPERATION_A,
  };

  function retainCreating(): void {
    retainStartedAttempt(STAGED_CREATE_BUDGET_MS);
    useStagedSandboxStore.getState().report(surfaceKey, { step: "creating" });
  }

  function supportedHarness(lists: SandboxListFetchResult[]) {
    const built = harness({ lists }, true);
    return built;
  }

  it("persists the wake's operation id before the handoff when it proves A and the next read is A's Awake", async () => {
    retainCreating();
    const { deps } = supportedHarness([
      listOf(stopped()),
      listOf(awakeWith(OPERATION_A)),
    ]);
    const wake = vi.fn<StagedSandboxRunDeps["wake"]>(() =>
      Promise.resolve(awakeA),
    );

    await resumeRetained({ ...deps, wake });

    expect(wake).toHaveBeenCalledTimes(1);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      wakeOperationId: OPERATION_A,
    });
  });

  it.each([
    { name: "another wake's id", id: OPERATION_B },
    { name: "no id", id: undefined },
  ])(
    "fails instead of handing off when the read after A's fast success carries $name",
    async ({ id }) => {
      retainCreating();
      const { deps } = supportedHarness([
        listOf(stopped()),
        listOf(awakeWith(id)),
      ]);
      const wake = vi.fn<StagedSandboxRunDeps["wake"]>(() =>
        Promise.resolve(awakeA),
      );

      await resumeRetained({ ...deps, wake });

      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "failed", code: "wake" },
      });
    },
  );

  it("lets a nested wake outlast the Create budget, then hands off on A's Awake", async () => {
    retainCreating();
    const { deps, clock } = supportedHarness([
      listOf(stopped()),
      listOf(awakeWith(OPERATION_A)),
    ]);
    const wake = vi.fn<StagedSandboxRunDeps["wake"]>(() => {
      clock.now += STAGED_CREATE_BUDGET_MS + 60_000;
      return Promise.resolve(awakeA);
    });
    // Configuration is slow too, and still has its own allowance.
    const readSettings = vi.fn(() => {
      clock.now += 60_000;
      return Promise.resolve<"unsupported">("unsupported");
    });

    await resumeRetained({ ...deps, wake, readSettings });

    expect(wake).toHaveBeenCalledTimes(1);
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      wakeOperationId: OPERATION_A,
    });
  });

  it("does not persist a queue B read during the pending POST as the stage's wake", async () => {
    retainCreating();
    const first = supportedHarness([listOf(stopped())]);
    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    const post = Promise.withResolvers<SandboxWakeOutcome | null>();
    const reached = Promise.withResolvers<void>();
    const wake = vi.fn<StagedSandboxRunDeps["wake"]>(() => {
      reached.resolve();
      return post.promise;
    });
    const running = resumeRetained({ ...first.deps, queryClient, wake });
    await reached.promise;
    expect(wake).toHaveBeenCalledWith(
      NEW_HOST_ID,
      expect.anything(),
      expect.any(Function),
    );

    // Another reader sees the sandbox in B's queue while A's POST is pending.
    vi.spyOn(first.auth, "listSandboxes").mockResolvedValue(
      listOf(
        row({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_B,
          capacityWait: { operationId: OPERATION_B, since: 1_000_000 },
        }),
      ),
    );
    await queryClient.fetchQuery({
      ...sandboxListQueryOptions(first.auth, first.deps.userId, true),
      staleTime: 0,
    });

    expect(stageOf().wakeOperationId ?? null).toBeNull();
    post.resolve(null);
    await running;
    expect(stageOf().phase).not.toBe("handoff");
  });

  it("persists a pending proof before the POST goes out, then the id it reports", async () => {
    retainCreating();
    const { deps } = supportedHarness([
      listOf(stopped()),
      listOf(awakeWith(OPERATION_A)),
    ]);
    const wake = vi.fn<StagedSandboxRunDeps["wake"]>(
      (_hostId, _gesture, onIdentity) => {
        onIdentity(null, false);
        expect(stageOf().wakeProofPending).toBe(true);
        onIdentity(OPERATION_A, false);
        return Promise.resolve(awakeA);
      },
    );

    await resumeRetained({ ...deps, wake });

    expect(wake).toHaveBeenCalledWith(
      NEW_HOST_ID,
      expect.anything(),
      expect.any(Function),
    );
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      wakeOperationId: OPERATION_A,
    });
  });

  it.each([
    {
      name: "queued B",
      rows: [
        row({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_B,
          capacityWait: { operationId: OPERATION_B, since: 1_000_000 },
        }),
        awakeWith(OPERATION_B),
      ],
    },
    { name: "Awake B", rows: [awakeWith(OPERATION_B)] },
  ])(
    "does not accept $name on a reload whose POST left a pending proof and no id",
    async ({ rows }) => {
      retainCreating();
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { wakeProofPending: true });
      const { deps, wake } = supportedHarness(rows.map(listOf));

      await resumeRetained(deps);

      expect(wake).not.toHaveBeenCalled();
      expect(stageOf().phase).not.toBe("handoff");
    },
  );

  it("joins a listed queue for A after a reload without a verb, then hands off on A's Awake", async () => {
    retainCreating();
    useStagedSandboxStore.getState().report(surfaceKey, {
      wakeOperationId: OPERATION_A,
    });
    const { deps, wake } = supportedHarness([
      listOf(
        row({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_A,
          capacityWait: { operationId: OPERATION_A, since: 1_000_000 },
        }),
      ),
      listOf(awakeWith(OPERATION_A)),
    ]);

    await resumeRetained(deps);

    expect(wake).not.toHaveBeenCalled();
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      wakeOperationId: OPERATION_A,
    });
  });

  it.each([
    {
      name: "a newer wake B appears",
      later: (at: number) => ({
        ...awakeWith(OPERATION_B),
        lastTransitionAt: at,
      }),
    },
    {
      name: "A's settings stop being applied",
      later: (at: number) => ({
        ...row({
          state: "awake",
          guestConfigured: false,
          wakeOperationId: OPERATION_A,
        }),
        lastTransitionAt: at,
      }),
    },
  ])(
    "rejects before the handoff when $name while the settings read is held after A's Awake",
    async ({ later }) => {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth } = supportedHarness([]);
      let listed = awakeWith(OPERATION_A);
      vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
        Promise.resolve(listOf(listed)),
      );
      const settings = Promise.withResolvers<"unsupported">();
      const reached = Promise.withResolvers<void>();
      const readSettings = vi.fn(() => {
        reached.resolve();
        return settings.promise;
      });

      const running = resumeRetained({ ...deps, readSettings });
      await reached.promise;
      listed = later(listed.lastTransitionAt + 1);
      settings.resolve("unsupported");
      await running;

      expect(stageOf().phase).not.toBe("handoff");
      expect(stageOf().failure).toMatchObject({ kind: "failed", code: "wake" });
    },
  );

  describe("a human staged Send joining an automatic finite flight", () => {
    const capableStopped = () =>
      row({ state: "stopped", capacityWaitSupported: true });

    /**
     * The automatic finite wake's first list read is held and its POST is
     * under the test's control. The staged Send joins it, as the composer's
     * `wake` dependency does, before that read answers. Everything held is
     * released by `settle`, so a failing assertion never leaks a flight into
     * the next case.
     */
    async function joinFiniteFlight(initial: SandboxSummary) {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      retainCreating();
      const { deps, auth } = supportedHarness([]);
      let listed = listOf(capableStopped());
      const firstRead = Promise.withResolvers<SandboxListFetchResult>();
      vi.spyOn(auth, "listSandboxes")
        .mockReturnValueOnce(firstRead.promise)
        .mockImplementation(() => Promise.resolve(listed));
      const post = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      const verb = vi
        .spyOn(auth, "runSandboxVerb")
        .mockReturnValue(post.promise);
      const { queryClient, directory } = deps;
      const finite = startFiniteSandboxWake(
        queryClient,
        { auth, directory },
        NEW_HOST_ID,
        "send",
      );
      await vi.advanceTimersByTimeAsync(0);
      const joined = Promise.withResolvers<void>();
      const wake: StagedSandboxRunDeps["wake"] = (hostId, gesture, onId) => {
        const outcome = startSandboxWake(
          queryClient,
          { auth, directory, onWakeIdentity: onId },
          hostId,
          gesture,
        );
        joined.resolve();
        return outcome;
      };
      const running = resumeRetained({ ...deps, wake });
      await joined.promise;
      await vi.advanceTimersByTimeAsync(0);
      const proofAtJoin = {
        pending: stageOf().wakeProofPending,
        id: stageOf().wakeOperationId,
      };
      return {
        verb,
        proofAtJoin,
        /** Releases the read and the POST, then ends both attempts. */
        async settle(
          reply: SandboxLifecycleVerbFetchResult,
          next: SandboxSummary,
        ): Promise<SandboxWakeOutcome | null> {
          listed = listOf(next);
          firstRead.resolve(listOf(initial));
          post.resolve(reply);
          await vi.advanceTimersByTimeAsync(130_000);
          await running;
          return finite;
        },
      };
    }

    it.each([
      {
        name: "a 409 conflict, then B's Awake",
        reply: refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
        next: () => awakeWith(OPERATION_B),
        finiteAwake: true,
      },
      {
        name: "a 409 conflict, then an unmarked Awake",
        reply: refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT),
        next: () => awakeWith(undefined),
        finiteAwake: false,
      },
      {
        name: "a lost answer, then B's Awake",
        reply: { kind: "network-error" as const, detail: "offline" },
        next: () => awakeWith(OPERATION_B),
        finiteAwake: false,
      },
      {
        name: "a successful POST with no id, then B's Awake",
        reply: {
          kind: "ok" as const,
          settled: false,
          state: null,
        },
        next: () => awakeWith(OPERATION_B),
        finiteAwake: false,
      },
    ])(
      "saves a pending proof at the join and never hands off after $name",
      async ({ reply, next, finiteAwake }) => {
        const flight = await joinFiniteFlight(capableStopped());

        const finite = await flight.settle(reply, next());

        expect(flight.proofAtJoin).toEqual({ pending: true, id: null });
        expect(stageOf().phase).not.toBe("handoff");
        expect(stageOf().wakeOperationId).not.toBe(OPERATION_B);
        expect(stageOf().failure).toMatchObject({
          kind: "failed",
          code: "wake",
        });
        expect(flight.verb).toHaveBeenCalledTimes(1);
        if (finiteAwake) expect(finite).toMatchObject({ kind: "awake" });
      },
    );

    it("hands off once the finite POST's own A is attributed and listed Awake", async () => {
      const flight = await joinFiniteFlight(capableStopped());

      await flight.settle(
        {
          kind: "ok",
          settled: false,
          state: null,
          wakeOperationId: OPERATION_A,
        },
        awakeWith(OPERATION_A),
      );

      expect(flight.proofAtJoin).toEqual({ pending: true, id: null });
      expect(stageOf()).toMatchObject({
        phase: "handoff",
        wakeOperationId: OPERATION_A,
      });
      expect(flight.verb).toHaveBeenCalledTimes(1);
    });

    it("still hands off on a legacy server that marks no operation", async () => {
      const flight = await joinFiniteFlight(row({ state: "stopped" }));

      await flight.settle(
        { kind: "ok", settled: true, state: "awake" },
        awakeWith(undefined),
      );

      expect(stageOf().phase).toBe("handoff");
      expect(flight.verb).toHaveBeenCalledTimes(1);
    });

    it("joins an already-active listed A with no verb, then hands off on A's Awake", async () => {
      const flight = await joinFiniteFlight(
        row({
          state: "starting",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_A,
          capacityWait: { operationId: OPERATION_A, since: 1_000_000 },
        }),
      );

      await flight.settle(
        { kind: "network-error", detail: "no verb expected" },
        awakeWith(OPERATION_A),
      );

      expect(flight.verb).not.toHaveBeenCalled();
      expect(stageOf()).toMatchObject({
        phase: "handoff",
        wakeOperationId: OPERATION_A,
      });
    });

    it("denies a human whose identified A reaches Awake with its settings not applied", async () => {
      const flight = await joinFiniteFlight(capableStopped());

      await flight.settle(
        {
          kind: "ok",
          settled: false,
          state: null,
          wakeOperationId: OPERATION_A,
        },
        row({
          state: "awake",
          guestConfigured: false,
          wakeOperationId: OPERATION_A,
        }),
      );

      expect(stageOf().phase).not.toBe("handoff");
    });
  });

  describe("retained wake route continuity", () => {
    const MOVED: HostDirectoryEntry = {
      ...DIALABLE,
      websocketUrl: "ws://host-moved.test",
    };
    const awakeIn = (environmentId: string | null) =>
      row({
        state: "awake",
        guestConfigured: true,
        wakeOperationId: OPERATION_A,
        environmentId,
      });

    /** A bound retained A with Awake A listed; `change` runs at the chosen step. */
    function retained(
      when: "settings" | "final list",
      change: (d: ScriptedDirectory, deps: StagedSandboxRunDeps) => void,
    ) {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth, directory } = supportedHarness([]);
      let reads = 0;
      vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
        reads += 1;
        if (when === "final list" && reads === 2) change(directory, deps);
        return Promise.resolve(listOf(awakeIn(null)));
      });
      const readSettings = vi.fn(() => {
        if (when === "settings") change(directory, deps);
        return Promise.resolve<"unsupported">("unsupported");
      });
      return { run: () => resumeRetained({ ...deps, readSettings }) };
    }

    it.each([{ when: "settings" as const }, { when: "final list" as const }])(
      "hands off when the same route is notified again during the $when",
      async ({ when }) => {
        const flight = retained(when, (d) => d.moveRoute(DIALABLE));

        await flight.run();

        expect(stageOf()).toMatchObject({
          phase: "handoff",
          wakeOperationId: OPERATION_A,
        });
      },
    );

    it.each([
      {
        when: "settings" as const,
        name: "a changed dialable endpoint",
        change: (d: ScriptedDirectory) => d.moveRoute(MOVED),
      },
      {
        when: "final list" as const,
        name: "a changed dialable endpoint",
        change: (d: ScriptedDirectory) => d.moveRoute(MOVED),
      },
      {
        when: "settings" as const,
        name: "the same endpoint removed and restored",
        change: (d: ScriptedDirectory) => {
          d.moveRoute(null);
          d.moveRoute(DIALABLE);
        },
      },
      {
        when: "final list" as const,
        name: "the same endpoint removed and restored",
        change: (d: ScriptedDirectory) => {
          d.moveRoute(null);
          d.moveRoute(DIALABLE);
        },
      },
    ])(
      "keeps the action and hands nothing off after $name during the $when",
      async ({ when, change }) => {
        const flight = retained(when, change);

        await flight.run();

        expect(stageOf()).toMatchObject({
          phase: "creating",
          sendTaken: true,
          handedOffSandboxId: null,
          failure: { kind: "failed", code: "wake" },
        });
      },
    );

    it("keeps the action and hands nothing off when the same endpoint's ready lease is lost and recovers during settings", async () => {
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: NEW_HOST_ID,
            kind: "sandbox",
            teamOwned: false,
            route: "relay",
          },
        ],
      });
      onTestFinished(() => useSelectionAuthorityStore.getState().reset());
      // The lease is ready before the run captures its proof.
      authority.connectComputer(NEW_HOST_ID);
      const flight = retained("settings", () => {
        authority.loseSession(NEW_HOST_ID);
        authority.connectComputer(NEW_HOST_ID);
      });

      await flight.run();

      expect(stageOf()).toMatchObject({
        phase: "creating",
        sendTaken: true,
        handedOffSandboxId: null,
        failure: { kind: "failed", code: "wake" },
      });
    });

    it("keeps the action and hands nothing off when the scoped list goes A, then B, then A again during settings", async () => {
      const flight = retained("settings", (_directory, deps) => {
        const key = sandboxQueryKeys.list(deps.auth, deps.userId);
        deps.queryClient.setQueryData(key, {
          sandboxes: [awakeWith(OPERATION_B)],
        });
        deps.queryClient.setQueryData(key, { sandboxes: [awakeIn(null)] });
      });

      await flight.run();

      expect(stageOf()).toMatchObject({
        phase: "creating",
        sendTaken: true,
        handedOffSandboxId: null,
        failure: { kind: "failed", code: "wake" },
      });
    });

    it("keeps the action and hands nothing off when a scoped list read fails during settings, even if a good answer follows", async () => {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth } = supportedHarness([]);
      vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
        Promise.resolve(listOf(awakeIn(null))),
      );
      const key = sandboxQueryKeys.list(deps.auth, deps.userId);
      const readSettings = vi.fn(async () => {
        // A refused refresh retains the old rows but is no longer a success.
        await deps.queryClient
          .fetchQuery({
            queryKey: key,
            queryFn: () => Promise.reject(new Error("offline")),
            staleTime: 0,
            retry: false,
          })
          .catch(() => undefined);
        // A later good answer must not revive the retired action.
        deps.queryClient.setQueryData(key, { sandboxes: [awakeIn(null)] });
        return "unsupported" as const;
      });

      await resumeRetained({ ...deps, readSettings });

      expect(stageOf()).toMatchObject({
        phase: "creating",
        sendTaken: true,
        handedOffSandboxId: null,
        failure: { kind: "failed", code: "wake" },
      });
    });

    it("fails on the wake, handing nothing off, when the final list read errors after the release was minted, even if the next read is a healthy Awake A", async () => {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth } = supportedHarness([]);
      let reads = 0;
      vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
        reads += 1;
        // Read 1 settles the row and mints the release; read 2 is the final
        // one before the handoff. Every later read is a healthy Awake A.
        return Promise.resolve(
          reads === 2
            ? { kind: "network-error" as const, detail: "offline" }
            : listOf(awakeIn(null)),
        );
      });
      const readSettings = vi.fn(() =>
        Promise.resolve<"unsupported">("unsupported"),
      );

      await resumeRetained({ ...deps, readSettings });

      // The healthy read after the error must not mint a new release and
      // submit without a new press: the person's own Retry does that.
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(stageOf()).toMatchObject({
        phase: "creating",
        sendTaken: true,
        handedOffSandboxId: null,
        failure: { kind: "failed", code: "wake" },
      });
    });
    it("keeps a failed LIST between settings polls retired even after the same Awake returns", async () => {
      retainCreating();
      useStagedSandboxStore
        .getState()
        .report(surfaceKey, { wakeOperationId: OPERATION_A });
      const { deps, auth } = supportedHarness([]);
      vi.spyOn(auth, "listSandboxes").mockResolvedValue(listOf(awakeIn(null)));
      const readSettings = vi
        .fn<StagedSandboxRunDeps["readSettings"]>()
        .mockResolvedValueOnce(null)
        .mockResolvedValue("unsupported");
      await resumeRetained({
        ...deps,
        readSettings,
        sleep: async (ms) => {
          if (readSettings.mock.calls.length === 1) {
            const queryKey = sandboxQueryKeys.list(deps.auth, deps.userId);
            await deps.queryClient
              .fetchQuery({
                queryKey,
                queryFn: () => Promise.reject(new Error("offline")),
                staleTime: 0,
                retry: false,
              })
              .catch(() => undefined);
            deps.queryClient.setQueryData(queryKey, {
              sandboxes: [awakeIn(null)],
            });
          }
          await deps.sleep(ms);
        },
      });
      expect(readSettings).toHaveBeenCalledTimes(1);
      expect(stageOf()).toMatchObject({
        phase: "creating",
        sendTaken: true,
        handedOffSandboxId: null,
        failure: { kind: "failed", code: "wake" },
      });
    });

    it.each([
      { name: "the saved environment", listed: "env-saved", handsOff: true },
      { name: "a changed environment", listed: "env-other", handsOff: false },
    ])(
      "on reload, $name against the stage's createdEnvironmentId",
      async ({ listed, handsOff }) => {
        retainCreating();
        useStagedSandboxStore.getState().report(surfaceKey, {
          wakeOperationId: OPERATION_A,
          createdEnvironmentId: "env-saved",
        });
        const { deps, auth } = supportedHarness([]);
        vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
          Promise.resolve(listOf(awakeIn(listed))),
        );

        await resumeRetained(deps);

        if (handsOff) {
          expect(stageOf()).toMatchObject({
            phase: "handoff",
            wakeOperationId: OPERATION_A,
          });
        } else {
          expect(stageOf()).toMatchObject({
            phase: "creating",
            sendTaken: true,
            handedOffSandboxId: null,
            failure: { kind: "failed", code: "wake" },
          });
        }
      },
    );
  });

  describe("a bound retained wake that sees Awake A just before it expires", () => {
    const LATE_MS = 1_000;

    /**
     * Awake A is read `STAGED_CREATE_BUDGET_MS - LATE_MS` into the wait; then
     * the settings read and the final read each take the fake time given. The
     * clock only moves where a case moves it, so nothing here sleeps.
     */
    function timed(takes: { settings: number; final: number }) {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth, clock, wake } = supportedHarness([]);
      let reads = 0;
      vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
        reads += 1;
        clock.now +=
          reads === 1 ? STAGED_CREATE_BUDGET_MS - LATE_MS : takes.final;
        return Promise.resolve(listOf(awakeWith(OPERATION_A)));
      });
      const readSettings = vi.fn(() => {
        clock.now += takes.settings;
        return Promise.resolve<"unsupported">("unsupported");
      });
      return {
        auth,
        wake,
        run: () => resumeRetained({ ...deps, readSettings }),
      };
    }

    it.each([
      {
        name: "the settings read completes exactly at expiry",
        takes: { settings: LATE_MS, final: 0 },
      },
      {
        name: "the settings read completes after expiry",
        takes: { settings: 2 * LATE_MS, final: 0 },
      },
      {
        name: "the final Awake A read completes exactly at expiry",
        takes: { settings: 0, final: LATE_MS },
      },
      {
        name: "the final Awake A read completes after expiry",
        takes: { settings: 0, final: 2 * LATE_MS },
      },
    ])(
      "times out locally with no handoff and no second verb when $name",
      async ({ takes }) => {
        const flight = timed(takes);

        await flight.run();

        expect(stageOf()).toMatchObject({
          phase: "creating",
          failure: { kind: "timed-out" },
          sendTaken: true,
          handedOffSandboxId: null,
        });
        expect(flight.auth.verbs).toEqual([]);
        expect(flight.wake).not.toHaveBeenCalled();
      },
    );

    it("hands off when the settings read and the final read both finish before expiry", async () => {
      const flight = timed({ settings: 0, final: 0 });

      await flight.run();

      expect(stageOf()).toMatchObject({
        phase: "handoff",
        wakeOperationId: OPERATION_A,
      });
      expect(flight.auth.verbs).toEqual([]);
      expect(flight.wake).not.toHaveBeenCalled();
    });
  });

  describe("renewing a retained wake's settle budget", () => {
    const START = 1_000_000;
    const ADVERTISED_MS = 2_738_948;
    const STEP_MS = 60_000;
    const FIRST_PARK_MS = 38 * 60_000 + 29_000;
    const active = (overrides: Partial<SandboxSummary>) =>
      row({
        state: "starting",
        capacityWaitSupported: true,
        wakeOperationId: OPERATION_A,
        lastTransitionAt: START + 1,
        ...overrides,
      });
    const queuedAt = (transition: number, since: number) =>
      active({
        lastTransitionAt: transition,
        capacityWait: { operationId: OPERATION_A, since },
      });

    /**
     * The list answers by how much time the run's fake clock has spent. Each
     * poll sleeps `sleeps[i]`, then `STEP_MS` once the list is exhausted, so a
     * read can land at an exact instant.
     */
    function scheduled(
      schedule: ReadonlyArray<{ from: number; row: SandboxSummary }>,
      sleeps: ReadonlyArray<number>,
    ) {
      retainCreating();
      useStagedSandboxStore.getState().report(surfaceKey, {
        wakeOperationId: OPERATION_A,
      });
      const { deps, auth, clock } = supportedHarness([]);
      const begin = clock.now;
      vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
        const elapsed = clock.now - begin;
        const due = schedule.filter((entry) => entry.from <= elapsed);
        return Promise.resolve(listOf(due[due.length - 1].row));
      });
      let slept = 0;
      return {
        elapsed: () => clock.now - begin,
        run: () =>
          resumeRetained({
            ...deps,
            sleep: () => {
              const ms = sleeps[slept] ?? STEP_MS;
              slept += 1;
              return deps.sleep(ms);
            },
          }),
      };
    }

    it("keeps repeated unchanged active rows with no queue finite, within one advertised wake budget", async () => {
      const run = scheduled(
        [
          { from: 0, row: active({ wakeBudgetMs: ADVERTISED_MS }) },
          // A regression that renews for ever ends here instead of hanging.
          { from: 3 * ADVERTISED_MS, row: awakeWith(OPERATION_A) },
        ],
        [],
      );

      await run.run();

      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "timed-out" },
      });
      expect(run.elapsed()).toBeGreaterThanOrEqual(ADVERTISED_MS);
      expect(run.elapsed()).toBeLessThanOrEqual(ADVERTISED_MS + 2 * STEP_MS);
    });

    it("renews a first park observed at exactly 38m29s, since Awake only comes after the advertised allowance", async () => {
      const parked = {
        ...queuedAt(START + 2, START),
        wakeBudgetMs: ADVERTISED_MS,
      };
      const run = scheduled(
        [
          { from: 0, row: active({ wakeBudgetMs: ADVERTISED_MS }) },
          { from: FIRST_PARK_MS, row: parked },
          { from: 50 * 60_000, row: awakeWith(OPERATION_A) },
        ],
        [FIRST_PARK_MS],
      );

      await run.run();

      expect(stageOf()).toMatchObject({
        phase: "handoff",
        wakeOperationId: OPERATION_A,
      });
      expect(run.elapsed()).toBeGreaterThan(ADVERTISED_MS);
    });

    it("leaves one launch allowance after the wake leaves its confirmed queue", async () => {
      const run = scheduled(
        [
          { from: 0, row: queuedAt(START + 1, START) },
          { from: 5 * STEP_MS, row: active({ lastTransitionAt: START + 2 }) },
          { from: 60 * STEP_MS, row: awakeWith(OPERATION_A) },
        ],
        [],
      );

      await run.run();

      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "timed-out" },
      });
      expect(run.elapsed()).toBeGreaterThanOrEqual(
        5 * STEP_MS + STAGED_CREATE_BUDGET_MS,
      );
      expect(run.elapsed()).toBeLessThanOrEqual(
        5 * STEP_MS + STAGED_CREATE_BUDGET_MS + 2 * STEP_MS,
      );
    });

    it.each([
      {
        name: "at the claim's own transition time",
        returned: queuedAt(START + 2, START),
        handsOff: true,
      },
      {
        name: "at the old queue's transition time",
        returned: queuedAt(START + 1, START),
        handsOff: false,
      },
      {
        name: "with a different queue clock",
        returned: queuedAt(START + 3, START + 500),
        handsOff: false,
      },
    ])(
      "after a claim, a queue that returns $name",
      async ({ returned, handsOff }) => {
        const run = scheduled(
          [
            { from: 0, row: queuedAt(START + 1, START) },
            { from: 5 * STEP_MS, row: active({ lastTransitionAt: START + 2 }) },
            { from: 9 * STEP_MS, row: returned },
            // Only a renewed wait is still listening when Awake comes.
            {
              from: 5 * STEP_MS + STAGED_CREATE_BUDGET_MS + 3 * STEP_MS,
              row: awakeWith(OPERATION_A),
            },
          ],
          [],
        );

        await run.run();

        if (handsOff) {
          expect(stageOf()).toMatchObject({
            phase: "handoff",
            wakeOperationId: OPERATION_A,
          });
        } else {
          expect(stageOf()).toMatchObject({
            phase: "creating",
            failure: { kind: "timed-out" },
          });
        }
      },
    );
  });

  it("does not renew the wait from a read that only answers after the deadline", async () => {
    retainCreating();
    useStagedSandboxStore.getState().report(surfaceKey, {
      wakeOperationId: OPERATION_A,
    });
    const { deps, auth, clock } = supportedHarness([]);
    let reads = 0;
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      reads += 1;
      if (reads > 1) return Promise.resolve(listOf(awakeWith(OPERATION_A)));
      clock.now += STAGED_CREATE_BUDGET_MS + 1;
      return Promise.resolve(
        listOf(
          row({
            state: "starting",
            capacityWaitSupported: true,
            wakeOperationId: OPERATION_A,
            capacityWait: { operationId: OPERATION_A, since: 1_000_000 },
          }),
        ),
      );
    });

    await resumeRetained(deps);

    expect(stageOf()).toMatchObject({
      phase: "creating",
      failure: { kind: "timed-out" },
    });
  });
});

describe("a Create answer that already carries queue A", () => {
  const OPERATION_A = "550e8400-e29b-41d4-a716-446655440000";
  const OPERATION_B = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
  const queuedA = row({
    state: "starting",
    capacityWaitSupported: true,
    wakeOperationId: OPERATION_A,
    capacityWait: { operationId: OPERATION_A, since: 1_000_000 },
  });
  const awakeB = row({
    state: "awake",
    guestConfigured: true,
    wakeOperationId: OPERATION_B,
  });

  function createWith(
    lists: SandboxListFetchResult[],
    sandbox: SandboxSummary,
  ) {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const accepted: typeof created = {
      kind: "ok",
      accepted: { ...created.accepted, sandbox },
    };
    const built = harness({ createSandbox: () => accepted, lists }, true);
    return built;
  }

  it("persists A before the first list read, then hands off on A's Awake", async () => {
    const { deps, auth } = createWith(
      [
        listOf(queuedA),
        listOf(
          row({
            state: "awake",
            guestConfigured: true,
            wakeOperationId: OPERATION_A,
          }),
        ),
      ],
      queuedA,
    );
    const persistedAtFirstRead: (string | null)[] = [];
    const read = auth.listSandboxes.bind(auth);
    vi.spyOn(auth, "listSandboxes").mockImplementation(() => {
      persistedAtFirstRead.push(stageOf().wakeOperationId ?? null);
      return read();
    });

    await run(true, deps);

    expect(persistedAtFirstRead[0]).toBe(OPERATION_A);
    expect(stageOf()).toMatchObject({
      phase: "handoff",
      wakeOperationId: OPERATION_A,
    });
  });

  it("keeps the created sandbox and host for cleanup when the accepted active A's proof save is refused", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const accepted: typeof created = {
      kind: "ok",
      accepted: { ...created.accepted, sandbox: queuedA },
    };
    const { deps, wake } = harness(
      {
        createSandbox: () => {
          // Another proof already owns the stage, so A's save is refused.
          useStagedSandboxStore
            .getState()
            .report(surfaceKey, { wakeOperationId: OPERATION_B });
          return accepted;
        },
        lists: [listOf(queuedA)],
      },
      true,
    );

    await run(true, deps);

    expect(stageOf()).toMatchObject({
      createdSandboxId: accepted.accepted.sandboxId,
      createdHostId: accepted.accepted.hostId,
      failure: { kind: "failed", code: "wake" },
    });
    expect(stageOf().phase).not.toBe("handoff");
    expect(wake).not.toHaveBeenCalled();
  });

  describe("an idempotent Create returning Awake A", () => {
    const awakeA = row({
      state: "awake",
      guestConfigured: true,
      wakeOperationId: OPERATION_A,
    });

    it("persists A before settings are read and hands off on A's Awake", async () => {
      const { deps } = createWith([listOf(awakeA), listOf(awakeA)], awakeA);
      const persistedAtSettings: (string | null)[] = [];
      const readSettings = vi.fn(() => {
        persistedAtSettings.push(stageOf().wakeOperationId ?? null);
        return Promise.resolve<"unsupported">("unsupported");
      });

      await run(true, { ...deps, readSettings });

      expect(persistedAtSettings).toEqual([OPERATION_A]);
      expect(stageOf()).toMatchObject({
        phase: "handoff",
        wakeOperationId: OPERATION_A,
      });
    });

    it.each([
      { name: "B's Awake", first: awakeB },
      {
        name: "an Awake with no wake id",
        first: row({ state: "awake", guestConfigured: true }),
      },
    ])(
      "never hands off when the first list read is $name",
      async ({ first }) => {
        const { deps } = createWith([listOf(first), listOf(awakeA)], awakeA);

        await run(true, deps);

        expect(stageOf().phase).not.toBe("handoff");
        expect(stageOf().failure).toMatchObject({
          kind: "failed",
          code: "wake",
        });
      },
    );

    it("never hands off when a replacement B appears while settings are read", async () => {
      const { deps, auth } = createWith([listOf(awakeA)], awakeA);
      let listed = awakeA;
      vi.spyOn(auth, "listSandboxes").mockImplementation(() =>
        Promise.resolve(listOf(listed)),
      );
      const settings = Promise.withResolvers<"unsupported">();
      const reached = Promise.withResolvers<void>();
      const readSettings = vi.fn(() => {
        reached.resolve();
        return settings.promise;
      });

      const running = run(true, { ...deps, readSettings });
      await reached.promise;
      listed = { ...awakeB, lastTransitionAt: awakeA.lastTransitionAt + 1 };
      settings.resolve("unsupported");
      await running;

      expect(stageOf().phase).not.toBe("handoff");
      expect(stageOf().failure).toMatchObject({ kind: "failed", code: "wake" });
    });
  });

  it.each([
    {
      name: "B's Awake",
      first: row({
        state: "awake",
        guestConfigured: true,
        wakeOperationId: OPERATION_B,
      }),
    },
    {
      name: "an unmarked Awake",
      first: row({ state: "awake", guestConfigured: true }),
    },
    {
      name: "B's queue",
      first: row({
        state: "starting",
        capacityWaitSupported: true,
        wakeOperationId: OPERATION_B,
        capacityWait: { operationId: OPERATION_B, since: 1_000_000 },
      }),
    },
  ])(
    "fails, with no handoff, when the first list read is $name",
    async ({ first }) => {
      // B's Awake after the first read keeps a regression from queueing forever.
      const { deps } = createWith([listOf(first), listOf(awakeB)], queuedA);

      await run(true, deps);

      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "failed", code: "wake" },
      });
    },
  );

  it.each([
    {
      name: "no id",
      sandbox: row({ state: "starting", capacityWaitSupported: true }),
    },
    {
      name: "an invalid id",
      sandbox: row({
        state: "starting",
        capacityWaitSupported: true,
        wakeOperationId: "not-an-operation-id",
      }),
    },
  ])(
    "fails before the handoff when the accepted active row carries $name and no queue",
    async ({ sandbox }) => {
      const { deps } = createWith([listOf(awakeB)], sandbox);

      await run(true, deps);

      expect(stageOf()).toMatchObject({
        phase: "creating",
        failure: { kind: "failed", code: "wake" },
      });
    },
  );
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
    expect(wake).toHaveBeenCalledWith(
      "host-resting",
      "send",
      expect.any(Function),
    );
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

  it("records a capacity-wait cancellation as a rest without consuming the pending message", async () => {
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
      failure: { kind: "rested" },
    });
    expect(usePendingSandboxSendStore.getState().sends[id]?.text).toBe(
      "fix the login bug",
    );
    expect(
      usePendingSandboxSendStore.getState().sends[id]?.delivery,
    ).toBeNull();
  });
});
