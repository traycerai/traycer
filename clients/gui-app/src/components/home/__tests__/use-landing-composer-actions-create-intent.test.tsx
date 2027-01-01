import {
  defaultToolbar,
  editorHandleForPrompt,
  jsonContentForPrompt,
  landingMocks,
  queryClientWrapper,
  hostRuntimeWrapper,
  setupLandingComposerActions,
  SUBMITTED_PROMPT,
  TEST_HOST_ID,
  useTestPlacementTarget,
} from "./use-landing-composer-actions.fixture";

import {
  useLandingComposerActions,
  type LandingComposerActions,
} from "@/components/home/hooks/use-landing-composer-actions";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";
import {
  __resetTabNavigationHydrationForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  stopOpening,
  selectHasActiveInitialChatHandoffForEpic,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  taskReservationsSnapshot,
  usePendingTaskFailure,
} from "@/stores/home/pending-task";
import { tabItemId } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import {
  createEpicRequestSchemaV15,
  isEpicCreateIntentChatCommitted,
  type EpicCreateIntentStep,
  type TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  doorbellHosts,
  resetDoorbellHosts,
} from "@/providers/__tests__/cloud-recovery-doorbell-test-support";
import { OpeningIntentStreams } from "@/providers/opening-intent-streams";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostFatalError } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import {
  TEAM_MEMBERSHIP_REQUIRED,
  TEAM_MEMBERSHIP_REQUIRED_MESSAGE,
} from "@traycer-clients/shared/host-transport/local-open-auth";
import {
  readStagedWorktreeIntent,
  stagedWorktreeIntentRevision,
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { createLandingAttachmentFixture } from "./landing-attachment-fixture";
import { RunnerHostContext } from "@/providers/runner-host-context";
import * as registry from "@/lib/registries/chat-session-registry";
import {
  createLegacyChatStream,
  emitLegacySnapshot,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { NO_FILES } from "@/lib/composer/message-files";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

vi.mock(
  "@/hooks/host/use-host-directory-entry",
  async () =>
    (await import("@/providers/__tests__/cloud-recovery-doorbell-test-support"))
      .doorbellHostDirectoryEntryMock,
);
vi.mock(
  "@/lib/host/stream-auth-revalidator",
  async () =>
    (await import("@/providers/__tests__/cloud-recovery-doorbell-test-support"))
      .doorbellStreamAuthRevalidatorMock,
);
vi.mock(
  "@/hooks/host/use-host-stream-client-for",
  async () =>
    (await import("@/providers/__tests__/cloud-recovery-doorbell-test-support"))
      .doorbellStreamClientForMock,
);

interface SentCreateIds {
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly clientActionId: string;
}

function taskFixture(epicId: string) {
  return {
    epic: {
      light: {
        id: epicId,
        title: "Task",
        initialUserPrompt: SUBMITTED_PROMPT,
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "todo",
        createdAt: 1000,
        updatedAt: 1000,
        createdBy: "user-landing",
        version: "2.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
  };
}

function openDraftTab(draftId: string, prompt: string): void {
  useLandingDraftStore.getState().createDraftWithId(draftId, null);
  useLandingDraftStore
    .getState()
    .setDraftContent(draftId, jsonContentForPrompt(prompt), null);
  const draftRef = { kind: "draft" as const, id: draftId };
  useTabsStore.setState({
    items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
    activeItemId: tabItemId(draftRef),
    systemTabs: { history: null, settings: null },
    stripOrder: [draftRef],
  });
}

/** The task the selected tab shows, or `null` when it is not a task's tab. */
function epicIdOnScreen(): string | null {
  const ref = selectHostFocusedRef(useTabsStore.getState());
  return ref?.kind === "epic"
    ? (useEpicCanvasStore.getState().tabsById[ref.id]?.epicId ?? null)
    : null;
}

function MountedOpeningIntentStreams() {
  return <OpeningIntentStreams navigate={useNavigate()} />;
}

function handoffOf(epicId: string) {
  return selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
    hostId: TEST_HOST_ID,
    userId: useAuthStore.getState().profile?.userId ?? null,
    epicId,
  });
}

function epicCreateCalls() {
  return landingMocks.request.mock.calls.filter(
    (call) => call[0] === "epic.create",
  );
}

function sentIdsAt(index: number): SentCreateIds {
  const call = epicCreateCalls().at(index);
  if (call === undefined) {
    throw new Error(`expected epic.create call at index ${String(index)}`);
  }
  const parsed = createEpicRequestSchemaV15.parse(call[1]);
  const chat = parsed.chat ?? null;
  const initialMessage = chat?.initialMessage ?? null;
  if (chat === null || initialMessage === null) {
    throw new Error("expected chat and initialMessage on epic.create payload");
  }
  return {
    epicId: parsed.epic.id,
    chatId: chat.chatId,
    messageId: initialMessage.messageId,
    clientActionId: initialMessage.clientActionId,
  };
}

function createIntentAnswer(
  payload: unknown,
  revision: number,
  buildStep: (epicId: string) => EpicCreateIntentStep,
) {
  const parsed = createEpicRequestSchemaV15.parse(payload);
  const chat = parsed.chat ?? null;
  const initialMessage = chat?.initialMessage ?? null;
  if (chat === null || initialMessage === null) {
    throw new Error("expected chat and initialMessage on epic.create payload");
  }
  const step = buildStep(parsed.epic.id);
  let task: TaskLight | undefined = undefined;
  if ("task" in step) {
    task = step.task;
  } else if (isEpicCreateIntentChatCommitted(step)) {
    task = taskFixture(parsed.epic.id);
  }
  return {
    roomInfo: null,
    ...(task === undefined ? {} : { task, initialTurnStarted: false }),
    intent: {
      intentId: "intent-1",
      epicId: parsed.epic.id,
      chatId: chat.chatId,
      messageId: initialMessage.messageId,
      revision,
      step,
    },
  };
}

function setupActionsHarness(draftId: string) {
  const track = vi.spyOn(Analytics.getInstance(), "track");
  onTestFinished(() => track.mockRestore());

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  onTestFinished(() => queryClient.clear());

  const runtime = draftRuntimeRegistry.attach(draftId);
  if (runtime === null) {
    throw new Error("expected attached draft runtime");
  }
  onTestFinished(() => draftRuntimeRegistry.detachRuntime(runtime));

  const hook = renderHook(
    () => ({
      actions: useLandingComposerActions(useTestPlacementTarget()),
      failure: usePendingTaskFailure(runtime.pendingTask),
    }),
    { wrapper: queryClientWrapper(queryClient) },
  );

  return { ...hook, runtime, track };
}

function pressTask(
  actions: LandingComposerActions,
  draftId: string,
  prompt: string,
): void {
  const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
  if (runtime === null) throw new Error("expected draft runtime");
  act(() => {
    expect(
      actions.beginTask({
        runtime,
        content: jsonContentForPrompt(prompt),
        hostId: TEST_HOST_ID,
        toolbar: defaultToolbar(),
        slashCatalog: null,
      }),
    ).toBe(true);
  });
  if (!taskReservationsSnapshot().has(draftId)) {
    throw new Error("expected a task reservation");
  }
}

function submitDraft(
  actions: LandingComposerActions,
  draftId: string | null,
  prompt: string,
): void {
  act(() => {
    expect(
      actions.submit({
        draftId,
        editor: editorHandleForPrompt(prompt),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      }),
    ).toBeNull();
  });
}

/** A real Send of the draft: resolves, when its attempt ends, with whether the create was dispatched. */
function submitUntilSettled(
  actions: LandingComposerActions,
  draftId: string | null,
): Promise<boolean> {
  const settled = Promise.withResolvers<boolean>();
  act(() => {
    expect(
      actions.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: (dispatched) => {
          settled.resolve(dispatched);
        },
        toolbar: defaultToolbar(),
      }),
    ).toBeNull();
  });
  return settled.promise;
}

function loseFirstAnswer() {
  let savedAtDispatch: unknown = null;
  landingMocks.request.mockImplementation((method, payload) => {
    if (method !== "epic.create") return Promise.resolve({});
    const parsed = createEpicRequestSchemaV15.parse(payload);
    if (epicCreateCalls().length > 1) {
      // The replay's answer names the task but no intent.
      return Promise.resolve({
        roomInfo: null,
        task: taskFixture(parsed.epic.id),
        initialTurnStarted: false,
      });
    }
    savedAtDispatch = handoffOf(parsed.epic.id)?.opening ?? null;
    return Promise.reject(
      new HostRpcError({
        code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        message:
          "The original keyed request is still unresolved; its outcome is unknown and it will not be re-executed",
        requestId: "req-lost-answer",
        method: "epic.create",
        fatalDetails: null,
      }),
    );
  });
  return () => savedAtDispatch;
}

function retryFailure(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "req-retry",
    method: "epic.create",
    fatalDetails: null,
  });
}

function pick(path: string): WorktreeIntent {
  return {
    entries: [
      {
        kind: "local",
        workspacePath: path,
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };
}

function stageSentPick(draftId: string): WorktreeStagingKey {
  useLandingDraftStore.getState().addDraftResolvedFolders(
    draftId,
    ["/repo/sent", "/repo/newer"].map((path) => ({
      path,
      name: path.slice(1),
      repoIdentifier: null,
      hostId: TEST_HOST_ID,
    })),
  );
  const slot: WorktreeStagingKey = {
    surface: "landing",
    hostId: TEST_HOST_ID,
    draftId,
  };
  useWorktreeIntentStagingStore.getState().setIntent(slot, pick("/repo/sent"));
  return slot;
}

/**
 * A restart: both stores lose their memory, including the staging revision
 * counter, and only what already reached storage comes back.
 */
async function restartHandoffAndStaging(
  locks: ComposerWebLocks,
): Promise<void> {
  await locks.idle();
  const kept: Array<[string, string]> = [];
  for (let index = 0; index < window.localStorage.length; index++) {
    const key = window.localStorage.key(index);
    const value = key === null ? null : window.localStorage.getItem(key);
    if (key !== null && value !== null) kept.push([key, value]);
  }
  useInitialChatHandoffStore.getState().resetForTests();
  useWorktreeIntentStagingStore.getState().resetForTests();
  await locks.idle();
  window.localStorage.clear();
  for (const [key, value] of kept) window.localStorage.setItem(key, value);
  await act(async () => {
    await Promise.all([
      useInitialChatHandoffStore.persist.rehydrate(),
      useWorktreeIntentStagingStore.persist.rehydrate(),
    ]);
  });
}

/** Another window of the same person: its own module graph, so its own staging map over the same storage. */
async function otherWindowStaging() {
  vi.resetModules();
  const auth = await import("@/stores/auth/auth-store");
  const { status, profile, contextMetadata } = useAuthStore.getState();
  auth.useAuthStore.setState({ status, profile, contextMetadata });
  const { useWorktreeIntentStagingStore: other } =
    await import("@/stores/worktree/worktree-intent-staging-store");
  await other.persist.rehydrate();
  return other;
}

describe("useLandingComposerActions durable create intent", () => {
  setupLandingComposerActions();

  // A browser answer is saved under the composer lock shared with every tab.
  let locks: ComposerWebLocks;
  beforeEach(async () => {
    locks = installComposerWebLocks();
    await useComposerDraftStore.persist.rehydrate();
    await locks.idle();
  });
  afterEach(async () => {
    await locks.idle();
    removeComposerWebLocks();
  });

  it.each<{
    readonly label: string;
    readonly buildStep: (epicId: string) => EpicCreateIntentStep;
    readonly expectedMessage: string;
  }>([
    {
      label: "creating-task",
      buildStep: () => ({
        kind: "creating-task",
        backend: "records",
        retry: {
          reason: "service-unavailable",
          message: "Records is temporarily unavailable.",
        },
      }),
      expectedMessage: "Records is temporarily unavailable.",
    },
    {
      label: "committing-chat",
      buildStep: (epicId) => ({
        kind: "committing-chat",
        backend: "records",
        task: taskFixture(epicId),
        retry: null,
      }),
      expectedMessage:
        "Couldn’t finish creating the task yet. Retry to continue.",
    },
    {
      label: "awaiting-sign-in (pre-chat)",
      buildStep: () => ({
        kind: "awaiting-sign-in",
        chatKind: null,
      }),
      expectedMessage:
        "Sign back in with the original account to finish creating this task.",
    },
  ])(
    "keeps the handoff pending, skips fail/create analytics, surfaces Retry, and reuses exact IDs on Retry when intent.step is $label",
    async ({ buildStep, expectedMessage }) => {
      const draftId = "draft-pending-intent";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const { result, runtime, track } = setupActionsHarness(draftId);

      const observedHandoffStatuses: string[] = [];
      const stopHandoffWatch = useInitialChatHandoffStore.subscribe((state) => {
        for (const handoff of Object.values(state.handoffs)) {
          observedHandoffStatuses.push(handoff.status);
        }
      });
      onTestFinished(stopHandoffWatch);

      let createAttempt = 0;
      landingMocks.request.mockImplementation((method, payload) => {
        if (method !== "epic.create") return Promise.resolve({});
        createAttempt += 1;
        if (createAttempt === 1) {
          return Promise.resolve(createIntentAnswer(payload, 1, buildStep));
        }
        return Promise.resolve(
          createIntentAnswer(payload, 2, (epicId) => ({
            kind: "chat-committed",
            chatKind: "bot",
            task: taskFixture(epicId),
            permissionState: "verified",
            retry: null,
          })),
        );
      });

      const unregisterRetry = runtime.pendingTask.registerRetry(() => {
        pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
        submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);
      });
      onTestFinished(unregisterRetry);

      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

      await waitFor(() => {
        expect(result.current.failure).toEqual({
          message: expectedMessage,
          retryLabel: "Retry",
        });
      });
      await waitFor(() => {
        expect(result.current.actions.isPending).toBe(false);
      });

      const firstIds = sentIdsAt(0);
      expect(epicCreateCalls()).toHaveLength(1);
      expect(runtime.store.getState().isSubmitting).toBe(false);
      expect(runtime.pendingTask.view.getState()?.failed).toBe(true);
      expect(handoffOf(firstIds.epicId)).toMatchObject({
        status: "pending",
        failureReason: null,
      });
      expect(observedHandoffStatuses).not.toContain("failed");

      const firstEvents = track.mock.calls.map(([event]) => event);
      expect(firstEvents).toContain(AnalyticsEvent.TaskCreationStarted);
      expect(firstEvents).not.toContain(AnalyticsEvent.TaskCreationFailed);
      expect(firstEvents).not.toContain(AnalyticsEvent.TaskCreated);

      expect(landingMocks.navigate).not.toHaveBeenCalled();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toContain(draftId);
      expect(toast.error).toHaveBeenCalledWith(expectedMessage);

      act(() => {
        runtime.pendingTask.retry();
      });

      await waitFor(() => {
        expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(result.current.actions.isPending).toBe(false);
      });

      expect(epicCreateCalls()).toHaveLength(2);
      expect(sentIdsAt(1)).toEqual(firstIds);
      const openTabOrder = useEpicCanvasStore.getState().openTabOrder;
      expect(openTabOrder).toHaveLength(1);
      const landedTabId = openTabOrder[0];
      expect(useEpicCanvasStore.getState().tabsById[landedTabId]?.epicId).toBe(
        firstIds.epicId,
      );
      expect(useTabsStore.getState().stripOrder).toEqual([
        { kind: "epic", id: landedTabId },
      ]);
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).not.toContain(draftId);
      expect(handoffOf(firstIds.epicId)?.status).toBe("sending");
      expect(runtime.pendingTask.view.getState()).toBeNull();
      expect(result.current.failure).toBeNull();

      const allEvents = track.mock.calls.map(([event]) => event);
      expect(allEvents).not.toContain(AnalyticsEvent.TaskCreationFailed);
      expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreated, {
        mode: "chat",
      });
    },
  );

  it("abandoned (epoch-replaced) without reservation never reports created, tracks abandoned:epoch-replaced, marks handoff failed, and mints fresh IDs on resend", async () => {
    const draftId = "draft-abandoned-direct";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result, runtime, track } = setupActionsHarness(draftId);

    let createAttempt = 0;
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      createAttempt += 1;
      if (createAttempt === 1) {
        return Promise.resolve(
          createIntentAnswer(payload, 1, () => ({
            kind: "abandoned",
            reason: "epoch-replaced",
            message:
              "The Records store epoch was replaced before the task committed.",
            draftRecovery: null,
          })),
        );
      }
      return Promise.resolve(
        createIntentAnswer(payload, 2, (epicId) => ({
          kind: "chat-committed",
          chatKind: "bot",
          task: taskFixture(epicId),
          permissionState: "verified",
          retry: null,
        })),
      );
    });

    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(epicCreateCalls()).toHaveLength(1);
      expect(result.current.actions.isPending).toBe(false);
      expect(runtime.store.getState().isSubmitting).toBe(false);
    });

    const firstIds = sentIdsAt(0);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(useTabsStore.getState().stripOrder).toEqual([
      { kind: "draft", id: draftId },
    ]);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(draftId);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "The Records store epoch was replaced before the task committed.",
    );

    const events = track.mock.calls.map(([event]) => event);
    expect(events).not.toContain(AnalyticsEvent.TaskCreated);
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreationFailed, {
      source: "direct_ui",
      mode: "chat",
      blocker: "abandoned:epoch-replaced",
    });

    const handoff = handoffOf(firstIds.epicId);
    expect(handoff?.status).toBe("failed");
    expect(handoff?.failureReason).toBe("Couldn't create the task.");
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        firstIds.epicId,
        "user-landing",
      ),
    ).toBe(false);

    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    });

    const secondIds = sentIdsAt(1);
    expect(secondIds.epicId).not.toBe(firstIds.epicId);
    expect(secondIds.chatId).not.toBe(firstIds.chatId);
    expect(secondIds.messageId).not.toBe(firstIds.messageId);
    expect(secondIds.clientActionId).not.toBe(firstIds.clientActionId);
  });

  it("abandoned (epoch-replaced) after beginTask marks the handoff failed and frees issued IDs without polling existence on a follow-up send", async () => {
    const draftId = "draft-abandoned-reserved";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result, runtime, track } = setupActionsHarness(draftId);

    const observedFailedStates: Array<{
      readonly epicId: string;
      readonly status: string;
      readonly failureReason: string | null;
    }> = [];
    const stopHandoffWatch = useInitialChatHandoffStore.subscribe((state) => {
      for (const handoff of Object.values(state.handoffs)) {
        if (handoff.status === "failed") {
          observedFailedStates.push({
            epicId: handoff.epicId,
            status: handoff.status,
            failureReason: handoff.failureReason,
          });
        }
      }
    });
    onTestFinished(stopHandoffWatch);

    let createAttempt = 0;
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      createAttempt += 1;
      if (createAttempt === 1) {
        return Promise.resolve(
          createIntentAnswer(payload, 1, () => ({
            kind: "abandoned",
            reason: "epoch-replaced",
            message:
              "The Records store epoch was replaced before the task committed.",
            draftRecovery: null,
          })),
        );
      }
      return Promise.resolve(
        createIntentAnswer(payload, 2, (epicId) => ({
          kind: "chat-committed",
          chatKind: "bot",
          task: taskFixture(epicId),
          permissionState: "verified",
          retry: null,
        })),
      );
    });

    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const { leased } = await stopReservedTask(draftId);
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(1);
    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(result.current.failure).toEqual({
        message:
          "The Records store epoch was replaced before the task committed.",
        retryLabel: "Retry",
      });
    });
    await waitFor(() => {
      expect(result.current.actions.isPending).toBe(false);
      expect(runtime.store.getState().isSubmitting).toBe(false);
    });

    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
    expect(leased()).toBe(false);
    const firstIds = sentIdsAt(0);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(draftId);
    expect(track.mock.calls.map(([event]) => event)).not.toContain(
      AnalyticsEvent.TaskCreated,
    );
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreationFailed, {
      source: "direct_ui",
      mode: "chat",
      blocker: "abandoned:epoch-replaced",
    });
    expect(observedFailedStates).toContainEqual({
      epicId: firstIds.epicId,
      status: "failed",
      failureReason: "Couldn't create the task.",
    });
    expect(handoffOf(firstIds.epicId)).toBeNull();
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        firstIds.epicId,
        "user-landing",
      ),
    ).toBe(false);

    const nextPrompt = "Send again after epoch replacement";
    act(() => {
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, jsonContentForPrompt(nextPrompt), null);
      runtime.setSnapshot(jsonContentForPrompt(nextPrompt), null);
    });
    pressTask(result.current.actions, draftId, nextPrompt);
    submitDraft(result.current.actions, draftId, nextPrompt);

    await waitFor(() => {
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    });

    const secondIds = sentIdsAt(1);
    expect(secondIds.epicId).not.toBe(firstIds.epicId);
    expect(secondIds.chatId).not.toBe(firstIds.chatId);
    expect(secondIds.messageId).not.toBe(firstIds.messageId);
    expect(secondIds.clientActionId).not.toBe(firstIds.clientActionId);
    expect(
      landingMocks.request.mock.calls.filter(
        ([method]) => method === "epic.getTaskContexts",
      ),
    ).toEqual([]);
  });

  it("lands the task tab, marks handoff sending, and tracks TaskCreated when awaiting-sign-in arrives after chat commit (chatKind: bot)", async () => {
    const draftId = "draft-awaiting-sign-in-post-chat";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result, runtime, track } = setupActionsHarness(draftId);

    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      return Promise.resolve(
        createIntentAnswer(payload, 1, () => ({
          kind: "awaiting-sign-in",
          chatKind: "bot",
        })),
      );
    });

    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(result.current.actions.isPending).toBe(false);
    });

    const ids = sentIdsAt(0);
    const openTabOrder = useEpicCanvasStore.getState().openTabOrder;
    expect(openTabOrder).toHaveLength(1);
    const landedTabId = openTabOrder[0];
    expect(useEpicCanvasStore.getState().tabsById[landedTabId]?.epicId).toBe(
      ids.epicId,
    );
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).not.toContain(draftId);
    expect(handoffOf(ids.epicId)?.status).toBe("sending");
    expect(runtime.pendingTask.view.getState()).toBeNull();
    expect(result.current.failure).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();

    const allEvents = track.mock.calls.map(([event]) => event);
    expect(allEvents).not.toContain(AnalyticsEvent.TaskCreationFailed);
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreated, {
      mode: "chat",
    });
  });

  it("abandoned (create-failed) tracks abandoned:create-failed, marks handoff failed, and mints fresh IDs on resend", async () => {
    const draftId = "draft-abandoned-create-failed";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result, runtime, track } = setupActionsHarness(draftId);

    let createAttempt = 0;
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      createAttempt += 1;
      if (createAttempt === 1) {
        return Promise.resolve(
          createIntentAnswer(payload, 1, () => ({
            kind: "abandoned",
            reason: "create-failed",
            message: "Couldn't save the conversation locally.",
            draftRecovery: null,
          })),
        );
      }
      return Promise.resolve(
        createIntentAnswer(payload, 2, (epicId) => ({
          kind: "chat-committed",
          chatKind: "bot",
          task: taskFixture(epicId),
          permissionState: "verified",
          retry: null,
        })),
      );
    });

    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(epicCreateCalls()).toHaveLength(1);
      expect(result.current.actions.isPending).toBe(false);
      expect(runtime.store.getState().isSubmitting).toBe(false);
    });

    const firstIds = sentIdsAt(0);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't save the conversation locally.",
    );
    expect(track).toHaveBeenCalledWith(AnalyticsEvent.TaskCreationFailed, {
      source: "direct_ui",
      mode: "chat",
      blocker: "abandoned:create-failed",
    });
    expect(handoffOf(firstIds.epicId)?.status).toBe("failed");

    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);

    await waitFor(() => {
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    });

    const secondIds = sentIdsAt(1);
    expect(secondIds.epicId).not.toBe(firstIds.epicId);
    expect(secondIds.chatId).not.toBe(firstIds.chatId);
    expect(secondIds.messageId).not.toBe(firstIds.messageId);
  });

  it.each([
    "the same pick",
    "a later selection of the same pick",
    "a changed pick at the same revision",
  ] as const)(
    "after a lost answer and newer typing, Retry replays the saved create and checks %s",
    async (staged) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const draftId = "draft-lost-answer";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const slot = stageSentPick(draftId);
      const sentRevision = stagedWorktreeIntentRevision(slot);
      const first = setupActionsHarness(draftId);

      const savedAtDispatch = loseFirstAnswer();
      pressTask(first.result.current.actions, draftId, SUBMITTED_PROMPT);
      const completed = submitUntilSettled(
        first.result.current.actions,
        draftId,
      );
      await act(async () => {
        await completed;
        await locks.idle();
      });
      expect(first.result.current.actions.isPending).toBe(false);

      const firstCall = epicCreateCalls()[0];
      const firstIds = sentIdsAt(0);
      const unresolved = {
        draftId,
        request: firstCall[1],
        intent: null,
        committed: false,
      };
      expect(savedAtDispatch()).toMatchObject(unresolved);
      expect(handoffOf(firstIds.epicId)).toMatchObject({
        status: "pending",
        failureReason: null,
        opening: unresolved,
      });
      expect(landingMocks.navigate).not.toHaveBeenCalled();
      const firstEvents = first.track.mock.calls.map(([event]) => event);
      expect(firstEvents).not.toContain(AnalyticsEvent.TaskCreationFailed);
      expect(firstEvents).not.toContain(AnalyticsEvent.TaskCreated);

      // A restart: the attempt is settled, the window's runtime is gone, and the
      // saved row comes back from storage a minute later.
      first.unmount();
      first.runtime.pendingTask.dismiss();
      draftRuntimeRegistry.detachRuntime(first.runtime);
      vi.setSystemTime(Date.now() + 60_000);
      await act(() => useInitialChatHandoffStore.persist.rehydrate());
      const cold = setupActionsHarness(draftId);
      expect(cold.runtime).not.toBe(first.runtime);
      expect(handoffOf(firstIds.epicId)?.opening).toMatchObject(unresolved);

      act(() => {
        expect(
          cold.result.current.actions.beginTask({
            runtime: cold.runtime,
            content: jsonContentForPrompt(SUBMITTED_PROMPT),
            hostId: TEST_HOST_ID,
            toolbar: defaultToolbar(),
            slashCatalog: null,
          }),
        ).toBe(false);
      });
      expect(epicCreateCalls()).toHaveLength(1);

      // The person kept typing after the restart; that newer document must outlive the receipt.
      const newer = jsonContentForPrompt("newer words");
      act(() => {
        cold.runtime.setSnapshot(newer, null);
        cold.runtime.flush();
        const staging = useWorktreeIntentStagingStore.getState();
        if (staged === "a changed pick at the same revision") {
          staging.resetForTests();
          staging.setIntent(slot, pick("/repo/newer"));
        } else if (staged === "a later selection of the same pick") {
          staging.clear(slot);
          staging.setIntent(slot, pick("/repo/sent"));
        }
      });
      if (staged === "a changed pick at the same revision")
        expect(stagedWorktreeIntentRevision(slot)).toBe(sentRevision);
      const row = handoffOf(firstIds.epicId);
      if (row === null) throw new Error("expected the saved opening");

      await act(async () => {
        await cold.result.current.actions.retryOpening(row);
      });
      await act(() => locks.idle());
      expect(handoffOf(firstIds.epicId)?.status).toBe("sending");
      expect(epicCreateCalls()).toHaveLength(2);
      expect(sentIdsAt(1)).toEqual(firstIds);
      expect(epicCreateCalls()[1][1]).toEqual(firstCall[1]);
      expect(handoffOf(firstIds.epicId)?.opening).toMatchObject({
        ...unresolved,
        committed: true,
      });
      // The task opens in the background; the person stays on the landing page.
      expect(landingMocks.navigate).not.toHaveBeenCalled();
      expect(
        Object.values(useEpicCanvasStore.getState().tabsById).map(
          (tab) => tab?.epicId,
        ),
      ).toContain(firstIds.epicId);
      expect(cold.runtime.store.getState().content).toEqual(newer);
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(newer);
      const replacement =
        staged === "a changed pick at the same revision"
          ? "/repo/newer"
          : "/repo/sent";
      expect(readStagedWorktreeIntent(slot)).toEqual(
        staged === "the same pick" ? null : pick(replacement),
      );
    },
  );

  it.each([
    {
      before: "no change",
      retained: false,
      unrelated: null,
      laterWrite: false,
    },
    {
      before: "a direct identical setIntent",
      retained: true,
      unrelated: null,
      laterWrite: false,
    },
    {
      before: "a clear and the same pick staged again",
      retained: true,
      unrelated: null,
      laterWrite: false,
    },
    {
      before:
        "another window selecting the same pick and an unrelated change here",
      retained: true,
      unrelated: pick("/repo/newer"),
      laterWrite: false,
    },
    {
      before: "another window already bound before Send changing only metadata",
      retained: false,
      unrelated: pick("/repo/newer"),
      laterWrite: true,
    },
    {
      before:
        "another window already bound before Send changing metadata, then selecting the same pick",
      retained: true,
      unrelated: null,
      laterWrite: false,
    },
  ] as const)(
    "after a restart of both the staging store and the handoff, Retry leaves the pick retained only when it was restaged since Send: $before",
    async ({ before, retained, unrelated, laterWrite }) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const draftId = "draft-cold-restart";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const slot = stageSentPick(draftId);
      const elsewhere: WorktreeStagingKey = {
        surface: "landing",
        hostId: TEST_HOST_ID,
        draftId: null,
      };
      useWorkspaceFoldersStore.getState().addResolvedFolders(TEST_HOST_ID, [
        {
          path: "/repo/newer",
          name: "repo/newer",
          repoIdentifier: null,
          hostId: TEST_HOST_ID,
        },
      ]);
      onTestFinished(() => {
        useWorkspaceFoldersStore.setState({ byHost: {} });
      });
      const staging = useWorktreeIntentStagingStore.getState();
      // The original pick, staged again after another one: past revision 1.
      staging.setIntent(slot, pick("/repo/newer"));
      staging.setIntent(slot, pick("/repo/sent"));
      const sentRevision = stagedWorktreeIntentRevision(slot);
      expect(sentRevision).toBeGreaterThan(1);
      // Signed in and hydrated with the pick before Send binds it.
      const bound = before.startsWith("another window already bound")
        ? await otherWindowStaging()
        : null;
      const first = setupActionsHarness(draftId);

      loseFirstAnswer();
      pressTask(first.result.current.actions, draftId, SUBMITTED_PROMPT);
      const completed = submitUntilSettled(
        first.result.current.actions,
        draftId,
      );
      await act(async () => {
        await completed;
        await locks.idle();
      });
      expect(first.result.current.actions.isPending).toBe(false);
      const firstIds = sentIdsAt(0);
      const sentRow = handoffOf(firstIds.epicId);
      expect(sentRow?.opening?.source?.stagedRevision).toBe(sentRevision);
      // The other window selects the sent pick itself: its choice, not this one's.
      const other = before.startsWith("another window selecting")
        ? await otherWindowStaging()
        : null;
      act(() => {
        if (before === "a clear and the same pick staged again")
          staging.clear(slot);
        if (before !== "no change" && other === null && bound === null)
          staging.setIntent(slot, pick("/repo/sent"));
        if (bound !== null) {
          bound
            .getState()
            .setSuspendedWorkspacePaths(elsewhere, ["/repo/newer"]);
          if (retained) bound.getState().setIntent(slot, pick("/repo/sent"));
        }
        if (other !== null) {
          other.getState().setIntent(slot, pick("/repo/sent"));
          // Metadata only, and unrelated: it must not revive the invalidated action.
          staging.setSuspendedWorkspacePaths(elsewhere, ["/repo/newer"]);
          staging.setIntent(elsewhere, pick("/repo/newer"));
        }
      });

      first.unmount();
      first.runtime.pendingTask.dismiss();
      draftRuntimeRegistry.detachRuntime(first.runtime);
      vi.setSystemTime(Date.now() + 60_000);
      await restartHandoffAndStaging(locks);
      // Nothing of the old memory is left: the row is a fresh read of the
      // saved one, and the staging counter starts again below the press.
      const row = handoffOf(firstIds.epicId);
      if (row === null) throw new Error("expected the saved opening");
      expect(row).not.toBe(sentRow);
      expect(row.opening).toMatchObject({
        draftId,
        intent: null,
        committed: false,
      });
      expect(stagedWorktreeIntentRevision(slot)).toBeLessThan(sentRevision);
      expect(readStagedWorktreeIntent(slot)).toEqual(pick("/repo/sent"));

      const cold = setupActionsHarness(draftId);
      const newer = jsonContentForPrompt("newer words");
      act(() => {
        cold.runtime.setSnapshot(newer, null);
        cold.runtime.flush();
      });
      await act(async () => {
        await cold.result.current.actions.retryOpening(row);
      });
      await act(() => locks.idle());
      expect(handoffOf(firstIds.epicId)?.status).toBe("sending");
      if (bound !== null && laterWrite) {
        // That window still holds the pick A released, and now sets another slot.
        act(() => {
          bound.getState().setIntent(elsewhere, pick("/repo/newer"));
        });
        await act(() => useWorktreeIntentStagingStore.persist.rehydrate());
      }
      // Only the pick Send consumed, left unmodified, is released.
      expect(readStagedWorktreeIntent(slot)).toEqual(
        retained ? pick("/repo/sent") : null,
      );
      expect(readStagedWorktreeIntent(elsewhere)).toEqual(unrelated);
      expect(cold.runtime.store.getState().content).toEqual(newer);
    },
  );

  it.each(["after a reload", "in the same window"] as const)(
    "a direct submit of a draft whose saved opening is unresolved refuses before any send or sandbox hand-off %s, and Retry replays the original IDs",
    async (where) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      const draftId = "draft-unresolved-owner";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const first = setupActionsHarness(draftId);
      loseFirstAnswer();
      pressTask(first.result.current.actions, draftId, SUBMITTED_PROMPT);
      // A dispatched submit reports back once its attempt ends.
      const dispatched = Promise.withResolvers<boolean>();
      act(() => {
        expect(
          first.result.current.actions.submit({
            draftId,
            editor: editorHandleForPrompt(SUBMITTED_PROMPT),
            slashCatalog: null,
            owner: null,
            settled: (sent) => {
              dispatched.resolve(sent);
            },
            toolbar: {
              ...defaultToolbar(),
              historyOverride: {
                ...buildChatRunSettings(defaultToolbar()),
                model: "gpt-6-codex",
              },
            },
          }),
        ).toBeNull();
      });
      await act(async () => {
        await dispatched.promise;
      });
      const firstCall = epicCreateCalls()[0];
      const firstIds = sentIdsAt(0);
      const saved = handoffOf(firstIds.epicId);
      expect(saved?.opening).toMatchObject({
        draftId,
        request: firstCall[1],
        intent: null,
        committed: false,
      });

      let current = first;
      if (where === "after a reload") {
        first.unmount();
        first.runtime.pendingTask.dismiss();
        draftRuntimeRegistry.detachRuntime(first.runtime);
        await act(() => useInitialChatHandoffStore.persist.rehydrate());
        current = setupActionsHarness(draftId);
        expect(current.runtime).not.toBe(first.runtime);
      }
      const held = taskReservationsSnapshot().get(draftId);

      const refusal = {
        message: "Retry the previous task before sending another message.",
      };
      const settled = vi.fn();
      const hand = vi.fn(() => null);
      act(() => {
        expect(
          current.result.current.actions.submit({
            draftId,
            editor: editorHandleForPrompt(SUBMITTED_PROMPT),
            slashCatalog: null,
            owner: null,
            settled,
            toolbar: defaultToolbar(),
          }),
        ).toEqual(refusal);
        expect(
          current.result.current.actions.startTaskOnStagedSandbox({
            draftId,
            owner: null,
            text: SUBMITTED_PROMPT,
            hand,
          }),
        ).toEqual(refusal);
      });
      expect(settled).not.toHaveBeenCalled();
      expect(hand).not.toHaveBeenCalled();
      expect(taskReservationsSnapshot().get(draftId)).toBe(held);
      expect(epicCreateCalls()).toHaveLength(1);
      expect(handoffOf(firstIds.epicId)).toEqual(saved);
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toContain(draftId);

      const row = handoffOf(firstIds.epicId);
      if (row === null) throw new Error("expected the saved opening");
      await act(async () => {
        await current.result.current.actions.retryOpening(row);
      });
      expect(epicCreateCalls()).toHaveLength(2);
      expect(sentIdsAt(1)).toEqual(firstIds);
      expect(epicCreateCalls()[1][1]).toEqual(firstCall[1]);
      expect(
        useModelStandInStore.getState().byChatId[firstIds.chatId],
      ).toMatchObject({ chosenModel: "gpt-6-codex" });
    },
  );

  it.each(["the sent draft", "newer typing", "another task"] as const)(
    "opens the task Retry confirms according to the tab on screen: %s",
    async (shown) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      const draftId = "draft-retry-placement";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const otherTabId = useEpicCanvasStore
        .getState()
        .openEpicTabInBackground("epic-other", "Other task");
      const { result, runtime } = setupActionsHarness(draftId);
      loseFirstAnswer();
      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      const completed = submitUntilSettled(result.current.actions, draftId);
      await act(async () => {
        await completed;
        await locks.idle();
      });
      const { epicId } = sentIdsAt(0);
      const row = handoffOf(epicId);
      if (row === null) throw new Error("expected the saved opening");
      const newer = jsonContentForPrompt("newer words");
      if (shown === "newer typing") {
        act(() => {
          runtime.setSnapshot(newer, null);
          runtime.flush();
        });
      }
      if (shown === "another task") {
        act(() => {
          const ref = { kind: "epic" as const, id: otherTabId };
          useTabsStore.setState((state) => ({
            items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
            activeItemId: tabItemId(ref),
            stripOrder: [...state.stripOrder, ref],
          }));
        });
      }

      await act(async () => {
        await result.current.actions.retryOpening(row);
      });
      await act(() => locks.idle());

      expect(
        useLandingDraftStore
          .getState()
          .drafts.filter(({ id }) => id === draftId)
          .map(({ content }) => content),
      ).toEqual(shown === "newer typing" ? [newer] : []);
      expect(
        Object.values(useEpicCanvasStore.getState().tabsById).filter(
          (tab) => tab?.epicId === epicId,
        ),
      ).toHaveLength(1);
      expect(epicIdOnScreen()).toBe(
        {
          "the sent draft": epicId,
          "newer typing": null,
          "another task": "epic-other",
        }[shown],
      );
      expect(landingMocks.navigate).toHaveBeenCalledTimes(
        shown === "the sent draft" ? 1 : 0,
      );
    },
  );

  it.each([
    {
      reply: "no computer to ask",
      failure: () =>
        retryFailure(
          `Host '${TEST_HOST_ID}' does not expose a WebSocket endpoint`,
        ),
      shown: ["Couldn’t confirm task creation. Retry to check."],
    },
    {
      reply: "a computer of a team this person has left",
      failure: () =>
        hostFatalError(
          {
            kind: "fatalError",
            details: {
              code: TEAM_MEMBERSHIP_REQUIRED,
              reason: TEAM_MEMBERSHIP_REQUIRED_MESSAGE,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          "req-retry",
          "epic.create",
          "beforeRequest",
        ),
      shown: [
        TEAM_MEMBERSHIP_REQUIRED_MESSAGE,
        "Couldn’t confirm task creation. Retry to check.",
      ],
    },
    {
      reply: "a computer that needs an update",
      failure: () =>
        new HostBelowMinimumError({
          requestId: "req-retry",
          method: "epic.create",
        }),
      shown: [
        HOST_UPDATE_SKEW_COPY.title,
        "Couldn’t confirm task creation. Retry to check.",
      ],
    },
    {
      reply: "the computer's own refusal",
      failure: () => {
        const refusal = retryFailure("The task could not be created");
        markTargetAnswer(refusal);
        return refusal;
      },
      shown: [
        "Couldn't create task.",
        "Couldn’t confirm task creation. Retry to check.",
      ],
    },
  ])(
    "says the task was not created only when the computer answered Retry: $reply",
    async ({ failure, shown }) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      const draftId = "draft-retry-computer-away";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const { result } = setupActionsHarness(draftId);
      loseFirstAnswer();
      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      const completed = submitUntilSettled(result.current.actions, draftId);
      await act(async () => {
        await completed;
        await locks.idle();
      });
      const row = handoffOf(sentIdsAt(0).epicId);
      if (row === null) throw new Error("expected the saved opening");
      vi.mocked(toast).mockClear();
      vi.mocked(toast.error).mockClear();
      landingMocks.request.mockRejectedValue(failure());

      await act(async () => {
        await result.current.actions.retryOpening(row);
      });

      expect(epicCreateCalls()).toHaveLength(2);
      expect(
        [
          ...vi.mocked(toast).mock.calls,
          ...vi.mocked(toast.error).mock.calls,
        ].map(([title]) => title),
      ).toEqual(shown);
      expect(handoffOf(row.epicId)?.opening).toEqual(row.opening);
      expect(result.current.actions.isPending).toBe(false);
    },
  );

  async function stopReservedTask(draftId: string) {
    const reservation = taskReservationsSnapshot().get(draftId);
    if (!reservation?.userId)
      throw new Error("Expected a signed in reservation");
    const target = {
      ...reservation,
      userId: reservation.userId,
      snapshotHostId: reservation.hostId,
    };
    act(() => {
      stopOpening(target);
    });
    const chat = createLegacyChatStream();
    const { epicId, chatId, hostId, userId } = target;
    const sessions = registry.getChatSessionRegistry();
    const host = await createLandingAttachmentFixture({
      userId,
      hostId,
      token: "test",
      teamEnvironments: [],
    });
    const client = new QueryClient();
    const Runtime = hostRuntimeWrapper(host.binding);
    const Queries = queryClientWrapper(client);
    const wrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <RunnerHostContext value={host.runnerHost}>
        <Runtime>
          <Queries>{children}</Queries>
        </Runtime>
      </RunnerHostContext>
    );
    registry.__setChatStreamClientFactoryForTests(
      (epic, id, callbacks, servingHost) => {
        expect([epic, id, servingHost]).toEqual([epicId, chatId, hostId]);
        return chat.streamClientFactory(epic, id, callbacks);
      },
    );
    onTestFinished(() => {
      registry.__setChatStreamClientFactoryForTests(null);
      sessions.forceRelease(epicId, chatId, hostId);
      host.dispose();
      client.clear();
    });
    render(<MountedOpeningIntentStreams />, { wrapper });
    const leased = () =>
      sessions.hasSessionWhere(
        epicId,
        (id, computer, _handle, demand) =>
          id === chatId && computer === hostId && demand > 0,
      );
    const reopen = () => {
      const tile = renderHook(
        () => registry.useFollowedChatSessionHandle(epicId, chatId, hostId),
        { wrapper },
      );
      const handle = tile.result.current;
      if (!handle) throw new Error("Expected an open session");
      return handle;
    };
    const snapshot = (withdrawn: boolean) => {
      const { messageId } = target;
      const callbacks = chat.callbacks();
      emitLegacySnapshot(
        {
          ...callbacks,
          onSnapshot: (frame) =>
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                runStatus: withdrawn ? "idle" : "running",
                activeTurn: withdrawn
                  ? null
                  : {
                      agentMode: "regular",
                      sameTurnSteeringSupported: false,
                      turnId: "seed",
                      status: "starting",
                      harnessId: "claude",
                      model: "haiku",
                      profileId: null,
                      userMessageId: messageId,
                      startedAt: 2,
                      updatedAt: 2,
                      reasoningEffort: null,
                      serviceTier: null,
                    },
                messageDelivery: withdrawn
                  ? {
                      messageId,
                      revision: 2,
                      state: {
                        phase: "withdrawn",
                        code: "MESSAGE_START_INTERRUPTED",
                        reason: "Stopped",
                        missingHashes: [],
                        restore: {
                          content: jsonContentForPrompt(SUBMITTED_PROMPT),
                        },
                        restoreClaimed: false,
                      },
                      worktreeIntent: null,
                    }
                  : null,
              },
            }),
        },
        target,
        { pendingFallback: undefined, pendingReturn: undefined },
      );
    };
    return { chat, target, leased, reopen, snapshot };
  }

  it("keeps Stop across a lost answer, then restores a withdrawal once Retry confirms the opening", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "lost-stop";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result } = setupActionsHarness(draftId);
    loseFirstAnswer();
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const { chat, target, leased, reopen, snapshot } =
      await stopReservedTask(draftId);
    const { epicId, chatId, messageId, userId } = target;
    const queue = ["sent", "unsent"].map((text) => ({
      text,
      messageId: text,
      clientActionId: text,
      deliveryPolicy: "after_safe_point" as const,
    }));
    act(() => {
      useInitialChatHandoffStore
        .getState()
        .attachFollowUps(target, chatId, messageId, queue);
    });
    const completed = submitUntilSettled(result.current.actions, draftId);
    await act(async () => {
      await completed;
      await locks.idle();
    });
    expect(leased()).toBe(false);
    expect(epicCreateCalls()).toHaveLength(1);
    const saved = handoffOf(epicId);
    if (!saved) throw new Error("Expected retryable opening");
    expect(saved.opening?.committed).toBe(false);
    expect(saved.followUps).toEqual(queue);
    const handle = reopen();
    act(() => snapshot(false));
    expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "seed" }]);
    const draftTarget = plainRestoreTarget(epicId, chatId);
    const options = {
      handle,
      nodeId: chatId,
      profileUserId: userId,
      draftTarget,
      scope: target,
      getDraftBlobBridgeSupported: () => false,
      isQueueEditOpen: () => false,
      supplyFiles: () => {
        throw new Error("unexpected attachment");
      },
    };
    act(() => {
      useInitialChatHandoffStore
        .getState()
        .markFollowUpsSettled(saved, ["sent"]);
      snapshot(true);
    });
    renderHook(() => {
      const waitingForFollowUps = useInitialChatHandoffDriver(options);
      useChatMessageDeliveryRestoreDriver({ ...options, waitingForFollowUps });
    });
    await act(() => locks.idle());
    expect(chat.sent).toHaveLength(1);
    expect(handoffOf(epicId)?.followUps).toEqual(queue);
    await act(async () => {
      await result.current.actions.retryOpening(saved);
      await locks.idle();
    });
    await act(() => locks.idle());
    expect(sentIdsAt(1)).toEqual(sentIdsAt(0));
    expect(chat.sent.map((frame) => frame.kind)).toEqual([
      "stop",
      "messageDeliveryRestored",
    ]);
    const text = JSON.stringify(
      readComposerDraftSnapshot({ epicId, chatId }).content,
    );
    expect(text).toContain(SUBMITTED_PROMPT);
    expect(text.match(/"unsent"/g)).toHaveLength(1);
    expect(text).not.toContain('"sent"');
  });

  it("follows a hidden chat when the pending intent commits after Stop", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    onTestFinished(resetDoorbellHosts);
    const draftId = "hidden-stop";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result } = setupActionsHarness(draftId);
    const answer = Promise.withResolvers<void>();
    landingMocks.request.mockImplementation(async (method, payload) => {
      if (method !== "epic.create") return {};
      await answer.promise;
      return createIntentAnswer(payload, 2, () => ({
        kind: "creating-task",
        backend: "records",
        retry: null,
      }));
    });
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const completed = submitUntilSettled(result.current.actions, draftId);
    const { chat, leased, snapshot } = await stopReservedTask(draftId);
    await act(async () => {
      answer.resolve();
      await completed;
      await locks.idle();
    });
    expect(leased()).toBe(false);
    const stream = doorbellHosts.clients.get(TEST_HOST_ID)?.sessions.at(-1);
    if (!stream) throw new Error("Expected pending intent stream");
    const { intent } = createIntentAnswer(
      epicCreateCalls()[0][1],
      3,
      (epicId) => ({
        kind: "chat-committed",
        chatKind: "bot",
        task: taskFixture(epicId),
        permissionState: "verified",
        retry: null,
      }),
    );
    act(() =>
      stream.emit(
        { kind: "transition", hasBinaryPayload: false, intent },
        null,
      ),
    );
    await act(() => locks.idle());
    expect(leased()).toBe(true);
    act(() => snapshot(false));
    expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "seed" }]);
    act(() => snapshot(true));
    expect(leased()).toBe(false);
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });

  it("leaves the starting route alone when a frame confirms the task before the window's tabs load", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    onTestFinished(resetDoorbellHosts);
    const draftId = "draft-cold-start";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result } = setupActionsHarness(draftId);
    landingMocks.request.mockImplementation((method, payload) =>
      Promise.resolve(
        method === "epic.create"
          ? createIntentAnswer(payload, 2, () => ({
              kind: "creating-task",
              backend: "records",
              retry: null,
            }))
          : {},
      ),
    );
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const completed = submitUntilSettled(result.current.actions, draftId);
    await act(async () => {
      await completed;
      await locks.idle();
    });
    const { epicId } = sentIdsAt(0);

    __resetTabNavigationHydrationForTesting();
    render(<MountedOpeningIntentStreams />);
    const session = doorbellHosts.clients.get(TEST_HOST_ID)?.sessions.at(-1);
    if (session === undefined) throw new Error("expected an open stream");
    const { intent } = createIntentAnswer(epicCreateCalls()[0][1], 3, () => ({
      kind: "chat-committed",
      chatKind: "bot",
      task: taskFixture(epicId),
      permissionState: "verified",
      retry: null,
    }));
    act(() => {
      session.emit(
        { kind: "transition", hasBinaryPayload: false, intent },
        null,
      );
    });
    await act(() => locks.idle());
    const { result: navigate } = renderHook(() => useNavigate());
    act(() => {
      tabNavigationController.setHydrationReady(true, navigate.current, false);
    });

    expect(handoffOf(epicId)?.opening?.intent?.kind).toBe("chat-committed");
    expect(
      Object.values(useEpicCanvasStore.getState().tabsById).map(
        (tab) => tab?.epicId,
      ),
    ).toEqual([epicId]);
    expect(epicIdOnScreen()).toBeNull();
    expect(landingMocks.navigate).not.toHaveBeenCalled();
  });

  it.each([
    { when: "still waiting", committed: false, told: 1, moved: false },
    {
      when: "created from another window meanwhile",
      committed: true,
      told: 0,
      moved: false,
    },
    {
      when: "unconfirmed and its computer's owner changed",
      committed: false,
      told: 1,
      moved: true,
    },
  ])(
    "tells $told time(s) that a Retry sent nothing for its file with the task $when",
    async ({ committed, told, moved }) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      const file = await deviceFile("a.csv");
      const content = docOfDeviceFiles([file]);
      const draftId = "draft-retry-file";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) throw new Error("expected draft runtime");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => queryClient.clear());
      // One client throughout, as the app's: the fixture makes one per render.
      const { result: placement } = renderHook(() => useTestPlacementTarget());
      const { result } = renderHook(
        () => useLandingComposerActions(placement.current),
        { wrapper: queryClientWrapper(queryClient) },
      );
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<{
        missing: string[];
        unread: string[];
      }>();
      let asks = 0;
      landingMocks.request.mockImplementation((method, payload) => {
        if (method === "epic.create")
          return Promise.resolve(
            createIntentAnswer(payload, 2, () => ({
              kind: "creating-task",
              backend: "records",
              retry: null,
            })),
          );
        if (method !== "drafts.findFiles") return Promise.resolve({});
        asks += 1;
        if (asks === 1) return Promise.resolve({ missing: [], unread: [] });
        asked.resolve();
        return answer.promise;
      });
      const settled = Promise.withResolvers<boolean>();
      act(() => {
        result.current.beginTask({
          runtime,
          content,
          hostId: TEST_HOST_ID,
          toolbar: defaultToolbar(),
          slashCatalog: null,
        });
      });
      act(() => {
        result.current.submit({
          draftId,
          editor: {
            ...editorHandleForPrompt(SUBMITTED_PROMPT),
            getJSON: () => content,
          },
          slashCatalog: null,
          owner: null,
          settled: settled.resolve,
          toolbar: defaultToolbar(),
        });
      });
      await act(async () => {
        await settled.promise;
        await locks.idle();
      });
      const { epicId, clientActionId } = sentIdsAt(0);
      const row = handoffOf(epicId);
      if (row === null) throw new Error("expected the saved opening");
      // A team's computer refuses a file that nobody can supply.
      const team = sandboxHostEntry(TEST_HOST_ID, { id: "team-1", name: "T" });
      installHostDirectoryRows([
        moved ? sandboxHostEntry(TEST_HOST_ID, null) : team,
      ]);
      onTestFinished(resetHostDirectoryRows);
      vi.mocked(toast.error).mockClear();
      const warned = vi.mocked(toast.warning).mock.calls.length;

      await act(async () => {
        const retry = result.current.retryOpening(row);
        await asked.promise;
        installHostDirectoryRows([team]);
        if (committed) {
          useInitialChatHandoffStore.getState().recordOpeningAnswer(
            row,
            clientActionId,
            createIntentAnswer(epicCreateCalls()[0][1], 3, (id) => ({
              kind: "chat-committed",
              chatKind: "bot",
              task: taskFixture(id),
              permissionState: "verified",
              retry: null,
            })),
          );
          await locks.idle();
        }
        answer.resolve({ missing: [file.hash], unread: [] });
        await retry;
      });

      expect(handoffOf(epicId)?.opening?.committed).toBe(committed);
      expect(epicCreateCalls()).toHaveLength(1);
      expect(toast.error).toHaveBeenCalledTimes(told);
      if (moved)
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn’t confirm task creation. Retry to check.",
        );
      expect(vi.mocked(toast.warning).mock.calls).toHaveLength(warned);
    },
  );

  it("Retry releases the pick made before the draft existed and keeps newer typing", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    // A launch with no draft: the pick sits in the global slot until Send mints one.
    useWorkspaceFoldersStore.getState().addResolvedFolders(TEST_HOST_ID, [
      {
        path: "/repo/sent",
        name: "repo/sent",
        repoIdentifier: null,
        hostId: TEST_HOST_ID,
      },
    ]);
    onTestFinished(() => {
      useWorkspaceFoldersStore.setState({ byHost: {} });
    });
    const global: WorktreeStagingKey = {
      surface: "landing",
      hostId: TEST_HOST_ID,
      draftId: null,
    };
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(global, pick("/repo/sent"));
    loseFirstAnswer();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    onTestFinished(() => queryClient.clear());
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    const completed = submitUntilSettled(result.current, null);
    await act(async () => {
      await completed;
      await locks.idle();
    });
    expect(epicCreateCalls()).toHaveLength(1);
    expect(result.current.isPending).toBe(false);
    const minted = useLandingDraftStore.getState().drafts.at(0);
    if (minted === undefined) throw new Error("expected the minted draft");
    const runtime = draftRuntimeRegistry.getOrHydrate(minted.id);
    if (runtime === null)
      throw new Error("expected the minted draft's runtime");
    const row = handoffOf(sentIdsAt(0).epicId);
    if (row === null) throw new Error("expected the saved opening");
    expect(row.opening?.draftId).toBe(minted.id);

    const newer = jsonContentForPrompt("newer words");
    act(() => {
      runtime.setSnapshot(newer, null);
      runtime.flush();
    });
    await act(async () => {
      await result.current.retryOpening(row);
    });
    await act(() => locks.idle());
    expect(handoffOf(row.epicId)?.status).toBe("sending");

    // The pick this Send consumed is released; the person's typing stays.
    expect(readStagedWorktreeIntent(global)).toBeNull();
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === minted.id)
        ?.content,
    ).toEqual(newer);
    expect(runtime.store.getState().content).toEqual(newer);
  });

  it("keeps a pick selected in the sent draft's own slot after Send when the first answer commits the task", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "draft-selected-after-send";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    // Nothing is staged when Send is pressed; the folders are only resolvable.
    useLandingDraftStore.getState().addDraftResolvedFolders(
      draftId,
      ["/repo/sent"].map((path) => ({
        path,
        name: path.slice(1),
        repoIdentifier: null,
        hostId: TEST_HOST_ID,
      })),
    );
    const slot: WorktreeStagingKey = {
      surface: "landing",
      hostId: TEST_HOST_ID,
      draftId,
    };
    const { result } = setupActionsHarness(draftId);
    const issued = Promise.withResolvers<unknown>();
    const reply = Promise.withResolvers<unknown>();
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      issued.resolve(payload);
      return reply.promise;
    });
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);
    const payload = await issued.promise;
    const ids = sentIdsAt(0);
    // Chosen while the create is out, so Send never took it.
    act(() => {
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(slot, pick("/repo/sent"));
    });

    await act(async () => {
      reply.resolve(
        createIntentAnswer(payload, 3, (epicId) => ({
          kind: "chat-committed",
          chatKind: "bot",
          task: taskFixture(epicId),
          permissionState: "verified",
          retry: null,
        })),
      );
      await reply.promise;
    });
    await act(() => locks.idle());

    // The committed answer retired the sent draft, and the later pick stays.
    expect(handoffOf(ids.epicId)?.opening?.committed).toBe(true);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).not.toContain(draftId);
    expect(readStagedWorktreeIntent(slot)).toEqual(pick("/repo/sent"));
  });

  it.each(["stream frame", "Retry response"] as const)(
    "applies only the subscribed stream's valid frames to the opening an intent holds, and a %s commits it",
    async (commit) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      onTestFinished(resetDoorbellHosts);
      const draftId = "draft-stale-summary";
      useFirstTaskGuideStore.setState({ status: "active" });
      onTestFinished(() =>
        useFirstTaskGuideStore.setState({ status: "inactive" }),
      );
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const slot = stageSentPick(draftId);
      const { result } = setupActionsHarness(draftId);
      const step = (): EpicCreateIntentStep => ({
        kind: "creating-task",
        backend: "records",
        retry: {
          reason: "service-unavailable",
          message: "Records is temporarily unavailable.",
        },
      });
      const committed = (epicId: string): EpicCreateIntentStep => ({
        kind: "chat-committed",
        chatKind: "bot",
        task: taskFixture(epicId),
        permissionState: "verified",
        retry: null,
      });
      const retrySent = Promise.withResolvers<unknown>();
      const retryAnswer = Promise.withResolvers<unknown>();
      landingMocks.request.mockImplementation((method, payload) => {
        if (method !== "epic.create") return Promise.resolve({});
        if (epicCreateCalls().length === 1)
          return Promise.resolve(createIntentAnswer(payload, 2, step));
        retrySent.resolve(payload);
        return retryAnswer.promise;
      });

      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      const completed = submitUntilSettled(result.current.actions, draftId);
      await act(async () => {
        await completed;
        await locks.idle();
      });
      expect(result.current.actions.isPending).toBe(false);

      const ids = sentIdsAt(0);
      const held = handoffOf(ids.epicId)?.opening;
      expect(held?.intent).toMatchObject({ intentId: "intent-1", revision: 2 });
      const answer = createIntentAnswer(epicCreateCalls()[0][1], 2, step);
      // The subscribed stream is the only way the host's later frames reach the
      // handoff: a stale revision and another intent's frame change nothing.
      render(<MountedOpeningIntentStreams />);
      const client = doorbellHosts.clients.get(TEST_HOST_ID);
      const session = client?.sessions.at(-1);
      expect(client?.subscribes.at(-1)).toMatchObject({
        method: "epic.create.subscribe",
      });
      if (session === undefined) throw new Error("expected an open stream");
      const emit = (intent: typeof answer.intent): void => {
        act(() => {
          session.emit(
            { kind: "transition", hasBinaryPayload: false, intent },
            null,
          );
        });
      };
      emit({ ...answer.intent, revision: 1 });
      emit({ ...answer.intent, intentId: "intent-other", revision: 3 });
      expect(handoffOf(ids.epicId)?.opening).toEqual(held);

      const advancePending = async () => {
        emit({ ...answer.intent, revision: 3, step: step() });
        await locks.idle();
        expect(handoffOf(ids.epicId)?.opening?.intent).toMatchObject({
          revision: 3,
          kind: "creating-task",
        });
        expect(useFirstTaskGuideStore.getState().status).toBe("active");
      };
      if (commit === "stream frame") {
        await advancePending();
        emit({ ...answer.intent, revision: 4, step: committed(ids.epicId) });
      } else {
        const row = handoffOf(ids.epicId);
        if (!row) throw new Error("expected the saved opening");
        await act(async () => {
          const retry = result.current.actions.retryOpening(row);
          const payload = await retrySent.promise;
          await advancePending();
          retryAnswer.resolve(createIntentAnswer(payload, 4, committed));
          await retry;
        });
      }
      await act(() => locks.idle());
      expect(handoffOf(ids.epicId)?.opening?.intent).toMatchObject({
        intentId: "intent-1",
        revision: 4,
        kind: "chat-committed",
      });
      expect(useFirstTaskGuideStore.getState().status).toBe("finished");
      // The commit releases the pick it was sent with.
      expect(readStagedWorktreeIntent(slot)).toBeNull();
      // The person is still on the sent draft, so its tab shows the task.
      expect(epicIdOnScreen()).toBe(ids.epicId);
      expect(useTabsStore.getState().items).toHaveLength(1);
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["enqueue first", "frame first", "stream closed"] as const)(
    "serializes a delivered frame and a sibling enqueue with %s",
    async (order) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      onTestFinished(resetDoorbellHosts);
      const draftId = "draft-stale-tab";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const { result } = setupActionsHarness(draftId);
      const issued = Promise.withResolvers<unknown>();
      const reply = Promise.withResolvers<unknown>();
      landingMocks.request.mockImplementation((method, payload) => {
        if (method !== "epic.create") return Promise.resolve({});
        issued.resolve(payload);
        return reply.promise;
      });
      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);
      const payload = await issued.promise;
      const ids = sentIdsAt(0);
      const answer = createIntentAnswer(payload, 3, (epicId) => ({
        kind: "chat-committed",
        chatKind: "bot",
        task: taskFixture(epicId),
        permissionState: "verified",
        retry: null,
      }));
      const holdAnswer = locks.hold();
      try {
        await act(async () => {
          reply.resolve(answer);
          await reply.promise;
        });
        expect(handoffOf(ids.epicId)?.opening?.committed).toBe(false);
        landingMocks.getActiveHostId.mockReturnValue("host-other");
      } finally {
        holdAnswer.release();
      }
      await act(() => locks.idle());
      const view = render(<MountedOpeningIntentStreams />);
      const session = doorbellHosts.clients.get(TEST_HOST_ID)?.sessions.at(-1);
      if (session === undefined) throw new Error("expected an open stream");
      const row = handoffOf(ids.epicId);
      if (!row) throw new Error("expected the committed opening");
      expect(row.opening).toMatchObject({
        committed: true,
        intent: { revision: 3, kind: "chat-committed" },
      });

      // Another tab, signed in as the same person, with its own copy of the stores.
      vi.resetModules();
      const auth = await import("@/stores/auth/auth-store");
      const { profile, contextMetadata } = useAuthStore.getState();
      auth.useAuthStore.setState({
        status: "signed-in",
        profile,
        contextMetadata,
      });
      const drafts = await import("@/stores/composer/composer-draft-store");
      await drafts.useComposerDraftStore.persist.rehydrate();
      const other =
        await import("@/components/epic-canvas/renderers/chat-tile-opening");
      const queue = (): Promise<boolean> | boolean =>
        other.queueOpeningFollowUp(
          {
            userId: row.userId,
            hostId: TEST_HOST_ID,
            epicId: ids.epicId,
            chatId: ids.chatId,
          },
          {
            content: jsonContentForPrompt("from the other tab"),
            files: NO_FILES,
            contentText: "from the other tab",
            attachments: [],
            settings: row.settings,
            deliveryPolicy: "auto",
            restore: {
              content: jsonContentForPrompt("from the other tab"),
              browserAnnotations: [],
            },
            restartConfirmed: false,
          },
          false,
        );
      const delivered = (): void => {
        act(() => {
          session.emit(
            {
              kind: "transition",
              hasBinaryPayload: false,
              intent: {
                ...answer.intent,
                revision: 4,
                step: {
                  kind: "delivered",
                  chatKind: "bot",
                  turnId: "turn-1",
                  assistantMessageId: "assistant-1",
                  task: taskFixture(ids.epicId),
                },
              },
            },
            null,
          );
        });
      };

      const hold = locks.hold();
      let saved: Promise<boolean> | boolean = false;
      try {
        if (order === "frame first") delivered();
        saved = queue();
        if (order !== "frame first") delivered();
        if (order === "stream closed") view.unmount();
        // Neither the frame nor the queue is applied while the lock is held.
        expect(handoffOf(ids.epicId)?.opening?.intent).toMatchObject({
          revision: 3,
          kind: "chat-committed",
        });
      } finally {
        hold.release();
      }

      await act(async () => {
        expect(await saved).toBe(true);
        await locks.idle();
      });
      // The frame-first tab learns about a later append on its next read.
      await act(() => useInitialChatHandoffStore.persist.rehydrate());
      expect(handoffOf(ids.epicId)?.opening?.intent).toMatchObject(
        order === "stream closed"
          ? { revision: 3, kind: "chat-committed" }
          : { revision: 4, kind: "delivered" },
      );
      expect(handoffOf(ids.epicId)?.followUps?.map(({ text }) => text)).toEqual(
        ["from the other tab"],
      );
    },
  );

  it("keeps an answer held under the lock uncommitted when the account changes to another person and back before the grant runs", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "draft-account-round-trip";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result } = setupActionsHarness(draftId);
    const issued = Promise.withResolvers<unknown>();
    const reply = Promise.withResolvers<unknown>();
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      issued.resolve(payload);
      return reply.promise;
    });
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    submitDraft(result.current.actions, draftId, SUBMITTED_PROMPT);
    const payload = await issued.promise;
    const ids = sentIdsAt(0);
    const answer = createIntentAnswer(payload, 3, (epicId) => ({
      kind: "chat-committed",
      chatKind: "bot",
      task: taskFixture(epicId),
      permissionState: "verified",
      retry: null,
    }));
    const signedIn = useAuthStore.getState();
    const original = {
      status: signedIn.status,
      profile: signedIn.profile,
      contextMetadata: signedIn.contextMetadata,
    };
    onTestFinished(() => {
      useAuthStore.setState(original);
    });

    const holdAnswer = locks.hold();
    try {
      await act(async () => {
        reply.resolve(answer);
        await reply.promise;
      });
      expect(handoffOf(ids.epicId)?.opening?.committed).toBe(false);
      // Another person signs in and the first signs back in before the saved
      // answer's grant runs: the same owner, but not the lifetime it was made in.
      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          profile: {
            userId: "user-b",
            userName: "user-b",
            email: "user-b@example.test",
          },
          contextMetadata: { userId: "user-b", username: "user-b" },
        });
      });
      act(() => {
        useAuthStore.setState(original);
      });
    } finally {
      holdAnswer.release();
    }
    await act(() => locks.idle());

    expect(epicCreateCalls()).toHaveLength(1);
    expect(handoffOf(ids.epicId)?.opening).toMatchObject({
      draftId,
      committed: false,
    });
    expect(handoffOf(ids.epicId)?.opening?.intent).toBeNull();
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(
      Object.values(useEpicCanvasStore.getState().tabsById).map(
        (tab) => tab?.epicId,
      ),
    ).not.toContain(ids.epicId);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(draftId);
  });

  it("sends one ordinary create without a protected opening when the browser has no lock manager, and keeps a pick selected after Send", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "no-locks";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    // Nothing is staged when Send is pressed; the folder only resolves.
    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
      {
        path: "/repo/sent",
        name: "repo/sent",
        repoIdentifier: null,
        hostId: TEST_HOST_ID,
      },
    ]);
    const slot: WorktreeStagingKey = {
      surface: "landing",
      hostId: TEST_HOST_ID,
      draftId,
    };
    const { result } = setupActionsHarness(draftId);
    const issued = Promise.withResolvers<unknown>();
    const reply = Promise.withResolvers<unknown>();
    landingMocks.request.mockImplementation((method, payload) => {
      if (method !== "epic.create") return Promise.resolve({});
      issued.resolve(payload);
      return reply.promise;
    });
    removeComposerWebLocks();
    try {
      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      const settled = submitUntilSettled(result.current.actions, draftId);
      await issued.promise;
      const ids = sentIdsAt(0);
      // The create is ordinary: the handoff row exists, with no opening.
      expect(handoffOf(ids.epicId)).toMatchObject({ epicId: ids.epicId });
      expect(handoffOf(ids.epicId)?.opening).toBeUndefined();
      // Chosen while the create is out, so Send never took it.
      act(() => {
        useWorktreeIntentStagingStore
          .getState()
          .setIntent(slot, pick("/repo/sent"));
      });
      await act(async () => {
        reply.resolve({
          roomInfo: null,
          task: taskFixture(ids.epicId),
          initialTurnStarted: false,
        });
        await reply.promise;
        expect(await settled).toBe(true);
      });

      expect(epicCreateCalls()).toHaveLength(1);
      expect(readStagedWorktreeIntent(slot)).toEqual(pick("/repo/sent"));
    } finally {
      locks = installComposerWebLocks();
    }
  });

  it.each(["the lock manager disappearing", "a denied grant"] as const)(
    "keeps a protected create unresolved, sends nothing else and keeps Retry when %s ends its answer",
    async (loss) => {
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 7 },
      });
      const draftId = "protected-lock-lost";
      openDraftTab(draftId, SUBMITTED_PROMPT);
      const { result } = setupActionsHarness(draftId);
      const issued = Promise.withResolvers<unknown>();
      const reply = Promise.withResolvers<unknown>();
      landingMocks.request.mockImplementation((method, payload) => {
        if (method !== "epic.create") return Promise.resolve({});
        if (epicCreateCalls().length > 1)
          return Promise.resolve({
            roomInfo: null,
            task: taskFixture(
              createEpicRequestSchemaV15.parse(payload).epic.id,
            ),
            initialTurnStarted: false,
          });
        issued.resolve(payload);
        return reply.promise;
      });
      pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
      const settled = submitUntilSettled(result.current.actions, draftId);
      const payload = await issued.promise;
      const firstCall = epicCreateCalls()[0];
      const ids = sentIdsAt(0);
      expect(handoffOf(ids.epicId)?.opening).toMatchObject({
        draftId,
        request: firstCall[1],
        intent: null,
        committed: false,
      });

      // The protected create is out; the lock is lost before its answer is saved.
      const fake = loss === "a denied grant" ? installFakeWebLocks() : null;
      const allow = fake === null ? null : fake.refuseRequests();
      if (fake === null) removeComposerWebLocks();
      const restoreLock = (): void => {
        if (fake === null) {
          locks = installComposerWebLocks();
          return;
        }
        allow?.();
        fake.restore();
      };
      try {
        await act(async () => {
          reply.resolve(
            createIntentAnswer(payload, 3, (epicId) => ({
              kind: "chat-committed",
              chatKind: "bot",
              task: taskFixture(epicId),
              permissionState: "verified",
              retry: null,
            })),
          );
          await reply.promise;
          // The attempt itself ends: nothing more is sent after that.
          await settled;
        });
        expect(epicCreateCalls()).toHaveLength(1);
        expect(handoffOf(ids.epicId)?.opening).toMatchObject({
          committed: false,
          intent: null,
        });
        expect(handoffOf(ids.epicId)?.status).not.toBe("failed");
        expect(landingMocks.navigate).not.toHaveBeenCalled();
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toContain(draftId);
      } finally {
        restoreLock();
      }

      const row = handoffOf(ids.epicId);
      if (row === null) throw new Error("expected the saved opening");
      await act(async () => {
        await result.current.actions.retryOpening(row);
      });
      expect(epicCreateCalls()).toHaveLength(2);
      expect(sentIdsAt(1)).toEqual(ids);
      expect(epicCreateCalls()[1][1]).toEqual(firstCall[1]);
    },
  );

  it("reports an unsaved message instead of an unanswered create when another action takes the opening", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "draft-opening-replaced";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result } = setupActionsHarness(draftId);
    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const reserved = taskReservationsSnapshot().get(draftId);
    if (!reserved) throw new Error("Missing reserved task");
    const pressed = handoffOf(reserved.epicId);
    if (!pressed?.unsent) throw new Error("Missing opening at press");
    const other = crypto.randomUUID();
    act(() => {
      useInitialChatHandoffStore.getState().register({
        hostId: reserved.hostId,
        epicId: reserved.epicId,
        userId: reserved.userId,
        chatId: crypto.randomUUID(),
        content: jsonContentForPrompt("Other chat"),
        settings: pressed.settings,
        worktreeIntent: null,
        placement: null,
        opensNewTask: false,
        messageId: crypto.randomUUID(),
        clientActionId: other,
        createdAt: Date.now(),
      });
    });
    const settled = submitUntilSettled(result.current.actions, draftId);
    await act(async () => {
      await settled;
    });
    expect(epicCreateCalls()).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't create task.",
      expect.objectContaining({
        description: "Your message couldn't be saved. Try again.",
      }),
    );
    expect(handoffOf(reserved.epicId)?.clientActionId).toBe(other);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(draftId);
  });

  it("keeps the draft and sends nothing when the create cannot be saved before dispatch", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 7 },
    });
    const draftId = "draft-save-fails";
    openDraftTab(draftId, SUBMITTED_PROMPT);
    const { result, runtime } = setupActionsHarness(draftId);
    const setItem = window.localStorage.setItem.bind(window.localStorage);
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (value.includes(`"draftId":"${draftId}"`)) {
          throw new DOMException("quota", "QuotaExceededError");
        }
        setItem(key, value);
      });
    onTestFinished(() => refuse.mockRestore());

    pressTask(result.current.actions, draftId, SUBMITTED_PROMPT);
    const completed = submitUntilSettled(result.current.actions, draftId);
    await act(async () => {
      await completed;
      await locks.idle();
    });
    expect(result.current.actions.isPending).toBe(false);
    expect(epicCreateCalls()).toHaveLength(0);
    expect(runtime.store.getState().isSubmitting).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(draftId);
  });
});
