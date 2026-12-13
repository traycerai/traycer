import {
  setupLandingComposerActions,
  landingMocks,
  pollMocks,
  SUBMITTED_PROMPT,
  WORKSPACE_PATH,
  TEST_HOST_ID,
  useTestPlacementTarget,
  deferred,
  epicIdFromCreateEpicPayload,
  queryClientWrapper,
  defaultToolbar,
  editorHandleForPrompt,
  createdEpicIdFromRequests,
  imageStoreMocks,
  fixFileMocks,
  composerLiveImageRoots,
  holdRecordingDraftBlobClient,
  useNamedTestPlacementTarget,
  foldedChatIdFromCreateEpicPayload,
  deferWorktreeProvisioningFromCreateEpicPayload,
  DRAFT_WORKSPACE_PATH,
  GLOBAL_WORKSPACE_PATH,
  UNKNOWN_WORKSPACE_PATH,
  setGlobalWorkspaceFolders,
  jsonContentForPrompt,
} from "./use-landing-composer-actions.fixture";

import {
  clearLandedInitialChats,
  useInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import {
  useLandingComposerActions,
  type LandingComposerActions,
  type LandingPlacementRefusal,
} from "@/components/home/hooks/use-landing-composer-actions";
import { LandingComposerAttachmentStrip } from "@/components/home/composer/landing-composer";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
// Type-only, so it is erased before `vi.hoisted` runs and cannot re-enter the
// module this file mocks.
import { type HostRpcRegistry } from "@/lib/host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { epicDisplayTitle } from "@/lib/display-title";
import { createEpicName } from "@/lib/epic-name";
import { useAuthStore } from "@/stores/auth/auth-store";
import { refuseViewStorage } from "@/stores/courier/__tests__/refuse-view-storage";
import {
  setNewBotsDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  selectHasActiveInitialChatHandoffForEpic,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { useIntroDraftOwner } from "@/components/task-bots/intro-drafts";
import { readChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { tabItemId, type SplitStripItem } from "@/stores/tabs/layout";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
} from "@/stores/workspace/workspace-folders-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { toast } from "sonner";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  sessionCreatedEpicHostId,
  wasEpicCreatedThisSession,
  wasEpicCreatedRecentlyThisSession,
} from "@/lib/epics/session-created-epics";
import {
  clearEpicCreateSeedPending,
  EPIC_CREATE_SEED_HOLD_TIMEOUT_MS,
  readEpicCreateSeed,
} from "@/lib/worktree/pending-epic-create-seeds";
import * as cloudImageRecovery from "@/lib/drafts/cloud-draft-image-recovery";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createOutcomeIsDecidable } from "@/lib/epics/epic-existence-poll";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import {
  startHeldLandingSends,
  startLandingSendDeadline,
  type HeldLandingSendClient,
  type LandingSendDeadline,
} from "@/lib/epics/held-landing-sends";
import {
  applyDesktopClear,
  installedAccountPreferences,
  openDesktopPreferences,
  requestDesktopClear,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import * as mapConcurrency from "@/lib/map-with-concurrency";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";

import {
  applyLandingDraftDesktopProjection,
  flushLandingDraftProjection,
  setLandingDraftDesktopProjectionBridge,
} from "@/stores/home/landing-draft-store";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";

/** The epic and chat ids the folded `epic.create` carried. */
function foldedCreateIds(): {
  readonly epicId: string;
  readonly chatId: string;
} {
  const payload = landingMocks.request.mock.calls.find(
    (c) => c[0] === "epic.create",
  )?.[1];
  const epicId = epicIdFromCreateEpicPayload(payload);
  const chatId = foldedChatIdFromCreateEpicPayload(payload);
  if (epicId === null || chatId === null) {
    throw new Error("expected the folded epic and chat ids");
  }
  return { epicId, chatId };
}

/** Resolves once `settled()` holds, on a store's own change notification. */
function whenStoreSettles(
  subscribe: (listener: () => void) => () => void,
  settled: () => boolean,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (settled()) {
      resolve();
      return;
    }
    const unsubscribe = subscribe(() => {
      if (!settled()) return;
      unsubscribe();
      resolve();
    });
  });
}

function newLandingQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

/** Whether the folded create's chat is marked landed on the test host. */
function foldedChatMarkedLanded(): boolean {
  const { epicId, chatId } = foldedCreateIds();
  return renderHook(() => useInitialChatLanded(TEST_HOST_ID, epicId, chatId))
    .result.current;
}

describe("useLandingComposerActions", () => {
  setupLandingComposerActions();

  // Regression: consuming the landing session was gated on the SUBMITTING
  // host having an intent, so staging on host A and then submitting from a
  // folderless host B left A's slot alive - to seed the next landing session
  // (null draft) or linger against the staging cap (minted draft).
  it("consumes another host's staged pick even when the submitting host has none", async () => {
    const otherHostKey: WorktreeStagingKey = {
      surface: "landing",
      hostId: "host-other",
      draftId: null,
    };
    useWorktreeIntentStagingStore.getState().setIntent(otherHostKey, {
      entries: [
        {
          kind: "local",
          workspacePath: "/elsewhere/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    // The submitting host is folderless, so its own intent is null...
    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      chat: { worktreeIntent: null },
    });
    // ...and the other host's copy is still consumed with the session.
    await waitFor(() => {
      expect(
        useWorktreeIntentStagingStore.getState().intentByKey[
          worktreeStagingKeyString(otherHostKey)
        ],
      ).toBeUndefined();
    });

    queryClient.clear();
  });

  it("creates a folderless epic without a selected workspace folder", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      repoIdentifiers: [],
      workspaces: [],
      chat: {
        workspaceMode: "folderless",
        worktreeIntent: null,
      },
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(toast.error).not.toHaveBeenCalled();

    queryClient.clear();
  });

  it("refuses an offline named landing target, then creates on that computer when it is ready", async () => {
    const namedHostId = "named-landing-computer";
    landingMocks.namedTargetHostId = namedHostId;
    landingMocks.namedTargetHost = {
      hostId: namedHostId,
      label: "Named Workstation",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    };
    landingMocks.namedHostDead = true;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result, rerender } = renderHook(
      () => useLandingComposerActions(useNamedTestPlacementTarget(namedHostId)),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const submitArgs = {
      draftId: null,
      editor: editorHandleForPrompt(SUBMITTED_PROMPT),
      slashCatalog: null,
      owner: null,
      settled: null,
      toolbar: defaultToolbar(),
    } as const;

    let refusal: LandingPlacementRefusal | null = null;
    act(() => {
      refusal = result.current.submit(submitArgs);
    });
    expect(refusal).toEqual({
      message:
        "Local is offline. Start this from another device, or try again once it's back.",
    });
    expect(landingMocks.request).not.toHaveBeenCalled();
    expect(landingMocks.getActiveHostId()).toBe("host-landing");

    landingMocks.namedHostDead = false;
    rerender();
    act(() => {
      refusal = result.current.submit(submitArgs);
    });

    await waitFor(() => {
      expect(landingMocks.namedRequests).toContainEqual({
        hostId: namedHostId,
        method: "epic.create",
      });
    });
    expect(refusal).toBeNull();
    expect(landingMocks.namedRequests).toEqual([
      { hostId: namedHostId, method: "epic.create" },
    ]);
    expect(landingMocks.ambientRequests).not.toContainEqual({
      hostId: "host-landing",
      method: "epic.create",
    });

    queryClient.clear();
  });

  // `sentFromHostId` names the machine the user is TYPING on (the local host,
  // read from `readLocalHostIdSnapshot`), never `activeHostId` (the tab/target
  // host the chat is created on). This suite's default mocks already make the
  // two diverge - `getLocalHostId` answers "host-local-typing",
  // `getActiveHostId` answers "host-landing" - so a reader that was quietly
  // replaced by the target host would fail this alongside a reader replaced
  // by a constant.
  it("stamps the initial message's sentFromHostId with the local host id, not the target host", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      chat: {
        hostId: "host-landing",
        initialMessage: { sentFromHostId: "host-local-typing" },
      },
    });

    queryClient.clear();
  });

  // The first send carries the toolbar's saved Ultracode request on the
  // opening message: a Claude selection keeps it, any other harness states
  // false even when the toolbar still holds true.
  it.each([
    ["claude", "claude-opus-4-7", true],
    ["codex", "gpt-5-codex", false],
  ] as const)(
    "carries the toolbar's saved request for %s / %s on the opening message as %s",
    async (harnessId, modelSlug, expected) => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        {
          wrapper: queryClientWrapper(queryClient),
        },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: {
            ...defaultToolbar(),
            selection: { harnessId, modelSlug, profileId: null },
            ultracode: true,
          },
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });

      const createEpicCall = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      );
      expect(createEpicCall?.[1]).toMatchObject({
        chat: {
          initialMessage: { settings: { harnessId, ultracode: expected } },
        },
      });

      queryClient.clear();
    },
  );

  // Widening the divergence beyond the suite defaults: an explicit target
  // host that is neither `undefined` nor coincidentally equal to the local
  // host id, still pinned against the local id and not the target.
  it("stamps sentFromHostId with the local host id even when the target host is switched", async () => {
    landingMocks.getActiveHostId.mockReturnValue("host-target-different");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      chat: {
        hostId: "host-target-different",
        initialMessage: { sentFromHostId: "host-local-typing" },
      },
    });

    queryClient.clear();
  });

  // The null path stays pinned: a shell with no local host (browser, mobile,
  // or before the runtime has resolved a binding) sends no sender host,
  // rather than falling back to the target host.
  it("sends a null sentFromHostId when the directory has no local host", async () => {
    landingMocks.getLocalHostId.mockReturnValue(null);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      chat: { initialMessage: { sentFromHostId: null } },
    });

    queryClient.clear();
  });

  it("folds the SAME chat id into epic.create that the launch handoff carries", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    // ONE MINT. The launch tab is opened around `handoff.chatId` (see
    // `initial-chat-handoff.test.tsx`, which asserts the eager-opened tile
    // carries exactly that id) and the chat itself is created by the folded
    // seed on this request - so if these two ids could ever diverge, the tab
    // would sit on a chat id that exists on no host and in no cloud row while
    // the real chat lived under the other one.
    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    const foldedChatId = foldedChatIdFromCreateEpicPayload(createEpicCall?.[1]);
    const handoff = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    ).at(0);
    expect(foldedChatId).not.toBeNull();
    expect(handoff?.chatId).toBe(foldedChatId);

    queryClient.clear();
  });

  /** Press Send with the composer holding `editor`. */
  function pressSend(
    result: { readonly current: LandingComposerActions },
    editor: ComposerPromptEditorHandle,
  ): void {
    act(() => {
      result.current.submit({
        draftId: null,
        editor,
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
  }

  function mountLanding(queryClient: QueryClient) {
    return renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
  }

  function epicCreateSent(): boolean {
    return landingMocks.request.mock.calls.some((c) => c[0] === "epic.create");
  }

  function viewOfFoldedChat(): boolean {
    const { chatId } = foldedCreateIds();
    return renderHook(() => useCourierDetailedView(chatId)).result.current;
  }

  it("puts the new task's first chat in Detailed view when new bots default to it", async () => {
    setNewBotsDetailedView(true);
    const queryClient = newLandingQueryClient();
    const { result } = mountLanding(queryClient);

    pressSend(result, editorHandleForPrompt(SUBMITTED_PROMPT));
    await waitFor(() => {
      expect(epicCreateSent()).toBe(true);
    });

    expect(viewOfFoldedChat()).toBe(true);

    setNewBotsDetailedView(false);
    queryClient.clear();
  });

  it("gives the first chat the view shown when Send was pressed, though the default changes while the restored image's bytes are read", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    const imageGate = deferred<Uint8Array | undefined>();
    imageStoreMocks.getImageBytes.mockReturnValue(imageGate.promise);
    setNewBotsDetailedView(true);
    const queryClient = newLandingQueryClient();
    const { result } = mountLanding(queryClient);

    pressSend(result, editorHandleForHashImage("hash-restored", "restored"));
    expect(epicCreateSent()).toBe(false);
    setNewBotsDetailedView(false);
    await act(async () => {
      imageGate.resolve(HELLO_BYTES);
      await imageGate.promise;
    });
    await waitFor(() => {
      expect(epicCreateSent()).toBe(true);
    });

    expect(viewOfFoldedChat()).toBe(true);
    queryClient.clear();
  });

  it("still sends the task when this device's storage refuses the view's records", async () => {
    setNewBotsDetailedView(true);
    const allowWrites = refuseViewStorage();
    const queryClient = newLandingQueryClient();
    try {
      const { result } = mountLanding(queryClient);

      pressSend(result, editorHandleForPrompt(SUBMITTED_PROMPT));

      await waitFor(() => {
        expect(epicCreateSent()).toBe(true);
      });
      expect(
        landingMocks.request.mock.calls.filter((c) => c[0] === "epic.create"),
      ).toHaveLength(1);
    } finally {
      allowWrites();
    }
    setNewBotsDetailedView(false);
    queryClient.clear();
  });

  it("marks the folded chat landed on its host once the create is accepted", async () => {
    clearLandedInitialChats();
    setSingleWorkspace();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create"
        ? Promise.resolve({ roomInfo: null })
        : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await whenStoreSettles(
      useEpicCanvasStore.subscribe,
      () => useEpicCanvasStore.getState().openTabOrder.length === 1,
    );
    const { epicId, chatId } = foldedCreateIds();

    const onCreateHost = renderHook(() =>
      useInitialChatLanded(TEST_HOST_ID, epicId, chatId),
    );
    const onOtherHost = renderHook(() =>
      useInitialChatLanded("host-elsewhere", epicId, chatId),
    );
    expect(onCreateHost.result.current).toBe(true);
    expect(onOtherHost.result.current).toBe(false);

    clearLandedInitialChats();
    queryClient.clear();
  });

  it("leaves no landed marker when the create resolves after an identity switch", async () => {
    clearLandedInitialChats();
    setSingleWorkspace();
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    const { epicId, chatId } = foldedCreateIds();
    expect(wasEpicCreatedThisSession(epicId)).toBe(true);

    draftRuntimeRegistry.teardown();
    createGate.resolve({ roomInfo: null });
    // The retired arm clears the chat's pending-title mark: its completion.
    await whenStoreSettles(
      useEpicCanvasStore.subscribe,
      () =>
        !Object.hasOwn(useEpicCanvasStore.getState().pendingChatTitles, chatId),
    );

    const landed = renderHook(() =>
      useInitialChatLanded(TEST_HOST_ID, epicId, chatId),
    );
    expect(landed.result.current).toBe(false);

    queryClient.clear();
  });

  it("refuses launch while a staged worktree path has unresolved metadata", () => {
    setSingleWorkspace();
    const key = {
      surface: "landing" as const,
      hostId: TEST_HOST_ID,
      draftId: null,
    };
    useWorktreeIntentStagingStore.getState().stageIntent(key, {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "feat-unresolved",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    });
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(key, [WORKSPACE_PATH]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    expect(landingMocks.request).not.toHaveBeenCalled();
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString({
          surface: "landing",
          hostId: TEST_HOST_ID,
          draftId: null,
        })
      ],
    ).toBeDefined();
    queryClient.clear();
  });

  it("refuses an unverified session's create on a host without the local-first line, and admits it on one with it", async () => {
    // `epic.create@1.0` cannot say whether this host creates locally or sends
    // the create to the cloud on the retained credential; the host's
    // `epic.listTasks` line can, and it is negotiated.
    setSingleWorkspace();
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
      );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    // No manifest recorded for the host: fails closed.
    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    expect(refusal).not.toBeNull();
    expect(landingMocks.request).not.toHaveBeenCalled();

    // The host advertises the local-first line: the same session is admitted.
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 1 },
    });
    let admitted: { readonly message: string } | null = { message: "unset" };
    act(() => {
      admitted = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    expect(admitted).toBeNull();
    await waitFor(() => {
      expect(landingMocks.request).toHaveBeenCalled();
    });
    // The admitted create carries the floor, which is what makes it safe to
    // admit: the composer's own gate reads the negotiated-manifest registry,
    // and that registry can name a host process already replaced by the time
    // this create's handshake runs. The floor is what the connection carrying
    // the create answers for itself.
    expect(landingMocks.floorsRequested).toEqual([
      { method: "epic.create", version: { major: 1, minor: 1 } },
    ]);
    queryClient.clear();
  });

  it("threads a non-ambient profileId into the initial chat message's run settings", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: {
          ...defaultToolbar(),
          selection: {
            ...defaultToolbar().selection,
            profileId: "work-profile",
          },
        },
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    // `finalizeSubmission` writes the emitted settings to the sticky
    // run-settings store unconditionally (independent of the initial-message
    // path, which needs a signed-in profile this suite doesn't mock).
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(TEST_HOST_ID)
        ?.profileId,
    ).toBe("work-profile");

    queryClient.clear();
  });

  it("blocks epic creation while the model slug is unresolved", () => {
    setGlobalWorkspaceFolders({
      folders: [WORKSPACE_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: {
          ...defaultToolbar(),
          selection: { harnessId: "codex", modelSlug: "", profileId: null },
        },
      });
    });

    expect(landingMocks.request).not.toHaveBeenCalled();
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(TEST_HOST_ID),
    ).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);

    queryClient.clear();
  });

  it("creates an epic with workspace paths and repo identifiers, then navigates", async () => {
    setGlobalWorkspaceFolders({
      folders: [WORKSPACE_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    // Chat epics store an empty `title` (`""`) at create - the prompt is the
    // display-derivation source, carried on `initialUserPrompt`, not baked into
    // the stored title.
    expect(createEpicCall?.[1]).toMatchObject({
      epic: { title: "", initialUserPrompt: SUBMITTED_PROMPT },
      repoIdentifiers: [{ owner: "traycerai", repo: "traycer" }],
      workspaces: [{ workspacePath: WORKSPACE_PATH }],
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();

    const tabIds = useEpicCanvasStore.getState().openTabOrder;
    expect(tabIds).toHaveLength(1);
    const firstTab = useEpicCanvasStore.getState().tabsById[tabIds[0]];
    if (firstTab === undefined) throw new Error("expected created tab");
    // The tab carries the RAW empty title; the prompt slice is derived at render
    // via `epicDisplayTitle`, never persisted into the tab `name`.
    expect(firstTab.name).toBe("");
    expect(
      epicDisplayTitle({
        title: firstTab.name,
        initialUserPrompt: SUBMITTED_PROMPT,
      }),
    ).toBe(createEpicName(SUBMITTED_PROMPT));
    const expectedSettings = {
      ultracode: false,
      harnessId: "codex",
      model: "gpt-5-codex",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    };
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(TEST_HOST_ID),
    ).toEqual(expectedSettings);
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(firstTab.epicId, TEST_HOST_ID),
    ).toEqual(expectedSettings);

    queryClient.clear();
  });

  it("sends the shown account and records the inherited one in last-run", async () => {
    setSingleWorkspace();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: {
          ...defaultToolbar(),
          selection: {
            ...defaultToolbar().selection,
            profileId: "profile-home",
          },
          accountChosen: false,
          profileIdForHistory: "profile-work",
        },
      });
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      chat: { initialMessage: { settings: { profileId: "profile-home" } } },
    });
    const tabId = useEpicCanvasStore.getState().openTabOrder[0];
    const tab = useEpicCanvasStore.getState().tabsById[tabId];
    if (tab === undefined) throw new Error("expected created tab");
    const runSettings = useComposerRunSettingsStore.getState();
    expect(runSettings.getGlobalRunSettings(TEST_HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    expect(
      runSettings.getEpicRunSettings(tab.epicId, TEST_HOST_ID)?.profileId,
    ).toBe("profile-work");

    queryClient.clear();
  });

  it("re-inlines a same-session image synchronously and keeps navigation sync", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(HELLO_BYTES);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-same-session", "look here"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    // The session fast path resolves bytes without an await, but placement waits
    // for the one-shot create response and never steals foreground focus.
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(imageStoreMocks.getImageBytes).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    // The BYTES go on the wire, re-inlined, with no hash left for the host to
    // resolve. That is what "re-inlines a same-session image" claims.
    const sentAttrs = imageAttrsFromEpicCreate();
    expect(sentAttrs.b64content).toBe(HELLO_BASE64);
    // `?? null` because `inlineHashOnlyImageBytes` DROPS the `hash` attr
    // rather than nulling it - a re-inlined node is byte-for-byte the shape a
    // fresh inline paste produces, which is what makes an old host's ingest
    // work unchanged. Absent and explicit-null both mean the same thing here:
    // nothing left for the host to resolve.
    expect(sentAttrs.hash ?? null).toBeNull();
    // The handoff copy is the mirror image, and deliberately so: hash-only, so
    // nothing base64 is persisted under the handoff key, and the hash roots
    // those bytes against the image GC until the resend inlines them.
    const handoffNode = handoffImageNode();
    // `?? null` because ABSENT and explicit-null both mean "no bytes here": the
    // node this document started from never carried a `b64content` key, and
    // only the persist-time strip normalizes one to null. The invariant being
    // pinned is that nothing base64 reaches the handoff, either way.
    expect(handoffNode.attrs?.b64content ?? null).toBeNull();
    expect(handoffNode.attrs?.hash).toBe("hash-same-session");

    queryClient.clear();
  });

  // The workspace context is read for the host active at submit; on the
  // session-cold image path an IndexedDB await separates that read from the
  // create, and `epic.create` dispatches to whichever host is active THEN.
  // Creating on B with A's paths would bind the epic to a machine the user
  // never composed against and file its remembered intent under a host that
  // will never read it.
  it("does not trip the drift refusal when the binding flips mid-await - placement and context are both captured at submit", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    const imageGate = deferred<Uint8Array | undefined>();
    imageStoreMocks.getImageBytes.mockReturnValue(imageGate.promise);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-restored", "restored draft"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    // The app binding moves while the IndexedDB read is in flight. Under the
    // frozen-placement model the placement target AND the workspace context
    // were both captured at submit, so the flip cannot make them diverge -
    // the fail-closed divergence guard stays silent and the flow proceeds to
    // the create attempt (which this suite's stub client then rejects; that
    // host-error toast is the non-vacuity signal the flow really ran).
    landingMocks.getActiveHostId.mockReturnValue("host-switched");
    await act(async () => {
      imageGate.resolve(HELLO_BYTES);
      await imageGate.promise;
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(toast.error).not.toHaveBeenCalledWith(
      "Couldn't create task.",
      expect.objectContaining({
        description:
          "The active device changed while this was being prepared. Try again.",
      }),
    );

    landingMocks.getActiveHostId.mockReturnValue(TEST_HOST_ID);
    queryClient.clear();
  });

  it("awaits IndexedDB for a restored (session-cold) image before sending", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-restored", "restored draft"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    // Cold cache → the optimistic block waits on the async IndexedDB read; nothing
    // has navigated yet on the synchronous tick.
    expect(landingMocks.navigate).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(imageStoreMocks.getImageBytes).toHaveBeenCalledWith("hash-restored");

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    // The awaited bytes are what went out - the point of the await.
    const sentAttrs = imageAttrsFromEpicCreate();
    expect(sentAttrs.b64content).toBe(HELLO_BASE64);
    // Absent OR explicit null: the rewrite drops the attr (see above).
    expect(sentAttrs.hash ?? null).toBeNull();
    // And the persisted handoff still holds only the hash.
    const handoffNode = handoffImageNode();
    expect(handoffNode.attrs?.b64content ?? null).toBeNull();
    expect(handoffNode.attrs?.hash).toBe("hash-restored");

    queryClient.clear();
  });

  it("blocks the send with a toast when an image's bytes are missing", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-missing", "wiped image"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Couldn't attach an image.", {
        description: "Re-add the image and try sending again.",
      });
    });
    // The send is aborted: no navigation, no epic created.
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(
      landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
    ).toBe(false);

    queryClient.clear();
  });

  it("tells the caller its create went out only once a restored image is read, though the composer unmounted meanwhile", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    const read: { resolve: ((bytes: Uint8Array) => void) | null } = {
      resolve: null,
    };
    imageStoreMocks.getImageBytes.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        read.resolve = resolve;
      }),
    );
    const settled = vi.fn<(dispatched: boolean) => void>();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result, unmount } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-restored", "restored draft"),
        slashCatalog: null,
        owner: null,
        settled,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(imageStoreMocks.getImageBytes).toHaveBeenCalledWith(
        "hash-restored",
      );
    });
    // Another draft took the start page while the bytes were read.
    unmount();
    expect(settled).not.toHaveBeenCalled();

    await act(async () => {
      read.resolve?.(HELLO_BYTES);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    expect(settled.mock.calls).toEqual([[true]]);

    queryClient.clear();
  });

  it("tells the caller its send stopped short when an image's bytes are missing", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    const settled = vi.fn<(dispatched: boolean) => void>();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-missing", "wiped image"),
        slashCatalog: null,
        owner: null,
        settled,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(settled.mock.calls).toEqual([[false]]);
    });

    queryClient.clear();
  });

  it("a full resident budget still lands a fetched image, but only ephemerally", async () => {
    // The local leg misses (as the toast case above) and the host leg has no
    // acquired mirror client in this suite, so this exercises leg 3 - the
    // cloud recovery leg - which is enough to prove the same point: a landing
    // submit uses whatever verified bytes any leg hands back, whether or not
    // the budget let them become resident.
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    // Filled BEFORE rooting: `rootByteCost` prices an unhydrated rooted hash
    // at the per-image ceiling the instant it becomes a live root, so rooting
    // first would let the target itself eat into the capacity the filler
    // needs. See the sibling resolver-level tests in
    // `draft-blob-transport.test.ts` and `cloud-draft-image-recovery.test.ts`
    // for the same ordering.
    const filler = tryReserveLandingImageBudget([
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES },
    ]);
    if (filler === null) throw new Error("could not fill the budget");
    composerLiveImageRoots.add(HELLO_HASH);
    const cloudRequest = ((method: string, _payload: unknown) => {
      if (method === "epic.readCloudChatPayload") {
        return Promise.resolve({
          outcome: {
            status: "ok" as const,
            bytesBase64: HELLO_BASE64,
            byteLength: HELLO_BYTES.byteLength,
          },
        });
      }
      throw new Error(`unexpected ${method}`);
    }) as HostRequester<HostRpcRegistry>["request"];
    cloudImageRecovery.recordCloudDraftImageSources({
      identity: {
        taskId: "scp_landing",
        chatId: "draft-landing",
        ownerUserId: "user-landing",
      },
      hostId: "host-landing",
      client: { request: cloudRequest, requestWithOptions: cloudRequest },
      hashes: [HELLO_HASH],
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage(HELLO_HASH, "full budget"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    // Verified, ephemeral bytes still reach the send - the budget refusal is
    // not an availability failure, so there is nothing here for the toast.
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    expect(toast.error).not.toHaveBeenCalled();
    const sentAttrs = imageAttrsFromEpicCreate();
    expect(sentAttrs.b64content).toBe(HELLO_BASE64);
    expect(imageStoreMocks.putAtHash).not.toHaveBeenCalled();

    filler.release();
    cloudImageRecovery.resetCloudDraftImageRecoveryForTests();
    queryClient.clear();
  });

  it("keeps the live Send's cloud waiter when its preview surface hides", async ({
    signal,
  }) => {
    const testCleanup = registerTestCleanup();
    const reply = {
      outcome: {
        status: "ok" as const,
        bytesBase64: HELLO_BASE64,
        byteLength: HELLO_BYTES.byteLength,
      },
    };
    const cloudReply = deferred<typeof reply>();
    let cloudReadRestore: (() => void) | null = null;
    let queryClient: QueryClient | null = null;
    let unmountPreview: (() => void) | null = null;
    let deadline: LandingSendDeadline | null = null;
    testCleanup.set(() => {
      deadline?.expire();
      cloudReply.resolve(reply);
      deadline?.stop();
      unmountPreview?.();
      cloudReadRestore?.();
      queryClient?.clear();
      cloudImageRecovery.resetCloudDraftImageRecoveryForTests();
    });
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    const hash = await untilAborted(sha256HexForTest(HELLO_BYTES), signal);
    let cloudRequests = 0;
    const cloudRequest = ((method: string) => {
      if (method !== "epic.readCloudChatPayload")
        throw new Error(`unexpected ${method}`);
      cloudRequests += 1;
      return cloudReply.promise;
    }) as HostRequester<HostRpcRegistry>["request"];
    cloudImageRecovery.recordCloudDraftImageSources({
      identity: {
        taskId: "scp_landing",
        chatId: "draft-preview-send",
        ownerUserId: "user-landing",
      },
      hostId: TEST_HOST_ID,
      client: { request: cloudRequest, requestWithOptions: cloudRequest },
      hashes: [hash],
    });
    const actualCloudRead = cloudImageRecovery.readCloudDraftImageBytes;
    const waiterStarted = [
      deferred<AbortSignal | undefined>(),
      deferred<AbortSignal | undefined>(),
    ];
    let waiterIndex = 0;
    const cloudRead = vi
      .spyOn(cloudImageRecovery, "readCloudDraftImageBytes")
      .mockImplementation((requestedHash, requestSignal) => {
        const reading = actualCloudRead(requestedHash, requestSignal);
        waiterStarted[waiterIndex]?.resolve(requestSignal);
        waiterIndex += 1;
        return reading;
      });
    cloudReadRestore = () => cloudRead.mockRestore();
    const activeQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    queryClient = activeQueryClient;
    const createStarted = deferred<void>();
    const sendSettled = deferred<boolean>();
    landingMocks.request.mockImplementation((method) => {
      if (method === "epic.create") {
        createStarted.resolve();
        return Promise.resolve({ roomInfo: null });
      }
      return Promise.resolve({});
    });
    try {
      const preview = render(
        <TabSurfaceActivityProvider
          activity={{ visible: true, focused: true }}
        >
          <LandingComposerAttachmentStrip
            content={jsonContentForHashImage(hash, "preview")}
            onRemoveImage={() => undefined}
            hostId={TEST_HOST_ID}
          />
        </TabSurfaceActivityProvider>,
      );
      unmountPreview = preview.unmount;
      const previewWait = waiterStarted[0];
      if (previewWait === undefined) {
        throw new Error("expected the preview waiter barrier");
      }
      const previewSignal = await untilAborted(previewWait.promise, signal);
      if (previewSignal === undefined) {
        throw new Error("expected the preview's focused cloud waiter");
      }

      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(activeQueryClient) },
      );
      const activeDeadline = startLandingSendDeadline(Date.now());
      deadline = activeDeadline;
      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForHashImage(hash, "send while preview hides"),
          slashCatalog: null,
          owner: null,
          settled: (dispatched) => sendSettled.resolve(dispatched),
          toolbar: defaultToolbar(),
          deadline: activeDeadline,
        });
      });
      const sendWait = waiterStarted[1];
      if (sendWait === undefined) {
        throw new Error("expected the Send waiter barrier");
      }
      const sendSignal = await untilAborted(sendWait.promise, signal);
      if (sendSignal === undefined) {
        throw new Error("expected the Send's independent cloud waiter");
      }
      expect(sendSignal).not.toBe(previewSignal);
      expect(cloudRequests).toBe(1);

      preview.rerender(
        <TabSurfaceActivityProvider
          activity={{ visible: false, focused: false }}
        >
          <LandingComposerAttachmentStrip
            content={jsonContentForHashImage(hash, "preview")}
            onRemoveImage={() => undefined}
            hostId={TEST_HOST_ID}
          />
        </TabSurfaceActivityProvider>,
      );
      expect(previewSignal.aborted).toBe(true);
      expect(sendSignal.aborted).toBe(false);
      await act(async () => {
        cloudReply.resolve(reply);
        await cloudReply.promise;
      });
      await untilAborted(createStarted.promise, signal);
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
      ).toHaveLength(1);
      expect(await untilAborted(sendSettled.promise, signal)).toBe(true);
      expect(imageAttrsFromEpicCreate().b64content).toBe(HELLO_BASE64);
      expect(cloudRequests).toBe(1);
    } finally {
      await testCleanup.run();
    }
  });

  it("ends the expired Send waiter while a visible preview keeps its cloud flight", async ({
    signal,
  }) => {
    const testCleanup = registerTestCleanup();
    let images: readonly TestHashImage[] = [];
    let localGates: Array<{
      readonly promise: Promise<Uint8Array | undefined>;
      resolve(value: Uint8Array | undefined): void;
    }> = [];
    const cloudGates = new Map<
      string,
      { readonly promise: Promise<CloudImageReply>; resolve(value: CloudImageReply): void }
    >();
    let deadline: LandingSendDeadline | null = null;
    let fakeTimersInstalled = false;
    let unmountPreview: (() => void) | null = null;
    let releaseDraftBlobClient: (() => void) | null = null;
    let cloudReadRestore: (() => void) | null = null;
    let mapSpy: { mockRestore(): void } | null = null;
    let queryClient: QueryClient | null = null;
    testCleanup.set(() => {
      deadline?.expire();
      for (const gate of localGates) gate.resolve(undefined);
      for (const image of images) {
        const gate = cloudGates.get(image.hash);
        gate?.resolve({
          outcome: {
            status: "ok",
            bytesBase64: toBase64ForTest(image.bytes),
            byteLength: image.bytes.byteLength,
          },
        });
      }
      deadline?.stop();
      releaseDraftBlobClient?.();
      unmountPreview?.();
      cloudReadRestore?.();
      mapSpy?.mockRestore();
      queryClient?.clear();
      cloudImageRecovery.resetCloudDraftImageRecoveryForTests();
      if (fakeTimersInstalled) vi.useRealTimers();
    });
    setSingleWorkspace();
    images = await untilAborted(makeTestImageSet(4), signal);
    const hashes = images.map((image) => image.hash);
    const bytesByHash = new Map(
      images.map((image) => [image.hash, image.bytes]),
    );
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-cloud-waiter-expiry", null);
    const editor = editorHandleForManyHashImages(
      images,
      false,
      "keep the prompt after timeout",
    );
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, editor.getJSON(), null);
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    const localReadCounts = new Map<string, number>();
    localGates = images.slice(0, 3).map(() =>
      deferred<Uint8Array | undefined>(),
    );
    const localReadsStarted = deferred<void>();
    imageStoreMocks.getImageBytes.mockImplementation((hash: string) => {
      const count = (localReadCounts.get(hash) ?? 0) + 1;
      localReadCounts.set(hash, count);
      const index = hashes.indexOf(hash);
      if (count === 1 && index >= 0 && index < localGates.length) {
        if ([...localReadCounts.values()].filter((value) => value === 1).length === 3) {
          localReadsStarted.resolve();
        }
        return localGates[index]?.promise ?? Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });
    for (const image of images) {
      cloudGates.set(image.hash, deferred<CloudImageReply>());
    }
    const cloudRequestsByHash = new Map<string, number>();
    const cloudRequestsStarted = deferred<void>();
    const cloudRequest = ((
      method: string,
      params: { readonly ref: { readonly sha256: string } },
    ) => {
      if (method !== "epic.readCloudChatPayload")
        throw new Error(`unexpected ${method}`);
      const hash = params.ref.sha256;
      cloudRequestsByHash.set(hash, (cloudRequestsByHash.get(hash) ?? 0) + 1);
      if (cloudRequestsByHash.size === 3) cloudRequestsStarted.resolve();
      const gate = cloudGates.get(hash);
      if (gate === undefined) throw new Error("missing cloud transfer gate");
      return gate.promise;
    }) as HostRequester<HostRpcRegistry>["request"];
    const sendCloudWaits: Promise<unknown>[] = [];
    const sendCloudWaitsStarted = deferred<void>();
    let captureSendWaits = true;
    const sendCloudWaitStartedAt: number[] = [];
    const previewCloudWaitStarted = deferred<{
      readonly wait: Promise<unknown>;
      readonly signal: AbortSignal | undefined;
    }>();
    const actualCloudRead = cloudImageRecovery.readCloudDraftImageBytes;
    const cloudRead = vi
      .spyOn(cloudImageRecovery, "readCloudDraftImageBytes")
      .mockImplementation((hash, signal) => {
        const reading = actualCloudRead(hash, signal);
        if (captureSendWaits) {
          sendCloudWaits.push(reading);
          sendCloudWaitStartedAt.push(Date.now());
          if (sendCloudWaits.length === 3) sendCloudWaitsStarted.resolve();
        } else {
          previewCloudWaitStarted.resolve({ wait: reading, signal });
        }
        return reading;
      });
    cloudReadRestore = () => cloudRead.mockRestore();
    const activeQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    queryClient = activeQueryClient;
    const settled = deferred<boolean>();
    const activeMapSpy = vi.spyOn(mapConcurrency, "mapWithConcurrency");
    mapSpy = activeMapSpy;
    try {
      const mirrorReady = deferred<void>();
      releaseDraftBlobClient = holdRecordingDraftBlobClient({
        hostId: TEST_HOST_ID,
        streamClient: signallingDraftStreamClient(() => mirrorReady.resolve()),
        timing: undefined,
      });
      await untilAborted(mirrorReady.promise, signal);
      cloudImageRecovery.recordCloudDraftImageSources({
        identity: {
          taskId: "scp_landing",
          chatId: draftId,
          ownerUserId: "user-landing",
        },
        hostId: TEST_HOST_ID,
        client: { request: cloudRequest, requestWithOptions: cloudRequest },
        hashes,
      });
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      fakeTimersInstalled = true;
      const sendDeadline = startLandingSendDeadline(Date.now());
      deadline = sendDeadline;
      const rendered = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(activeQueryClient) },
      );
      act(() => {
        rendered.result.current.submit({
          draftId,
          editor,
          slashCatalog: null,
          owner: null,
          settled: (dispatched) => settled.resolve(dispatched),
          toolbar: defaultToolbar(),
          deadline: sendDeadline,
        });
      });
      await untilAborted(localReadsStarted.promise, signal);
      await untilAborted(
        act(async () => {
          await vi.advanceTimersByTimeAsync(82_000);
        }),
        signal,
      );
      await untilAborted(
        act(async () => {
          for (const gate of localGates) gate.resolve(undefined);
          await untilAborted(sendCloudWaitsStarted.promise, signal);
          await untilAborted(cloudRequestsStarted.promise, signal);
        }),
        signal,
      );
      expect(cloudRequestsByHash.size).toBe(3);

      await untilAborted(
        act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        }),
        signal,
      );
      captureSendWaits = false;
      const preview = render(
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <LandingComposerAttachmentStrip
            content={jsonContentForHashImage(hashes[0] ?? "", "retained preview")}
            onRemoveImage={() => undefined}
            hostId={TEST_HOST_ID}
          />
        </TabSurfaceActivityProvider>,
      );
      unmountPreview = preview.unmount;
      const previewWait = await untilAborted(
        previewCloudWaitStarted.promise,
        signal,
      );
      const previewCloudWait = previewWait.wait;
      const previewSignal = previewWait.signal;
      const sendSignal = cloudRead.mock.calls[0]?.[1];
      if (previewSignal === undefined || sendSignal === undefined) {
        throw new Error("expected the real Send and preview wait signals");
      }
      expect(previewSignal.aborted).toBe(false);
      expect(sendSignal.aborted).toBe(false);
      expect(cloudRequestsByHash.size).toBe(3);

      await untilAborted(
        act(async () => {
          await vi.advanceTimersByTimeAsync(8_000);
        }),
        signal,
      );
      expect(sendDeadline.signal.aborted).toBe(true);
      expect(await untilAborted(settled.promise, signal)).toBe(false);
      expect(sendSignal.aborted).toBe(true);
      expect(previewSignal.aborted).toBe(false);

      let fallbackResolution: Promise<unknown> | null = null;
      for (let index = 0; index < activeMapSpy.mock.calls.length; index++) {
        const call = activeMapSpy.mock.calls[index];
        const input = call?.[0];
        if (
          Array.isArray(input) &&
          input.length === hashes.length &&
          hashes.every((hash, hashIndex) => input[hashIndex] === hash)
        ) {
          const mapped = activeMapSpy.mock.results[index];
          if (mapped?.type === "return" && mapped.value instanceof Promise) {
            fallbackResolution = mapped.value;
          }
        }
      }
      if (fallbackResolution === null) {
        throw new Error("expected the real image fallback fan-out promise");
      }
      expect(sendCloudWaitStartedAt).toHaveLength(3);
      expect(
        sendCloudWaitStartedAt.every((startedAt) => Date.now() - startedAt < 10_000),
      ).toBe(true);
      const sendWaitResults = await untilAborted(Promise.all(sendCloudWaits), signal);
      expect(sendWaitResults).toEqual([null, null, null]);
      await untilAborted(fallbackResolution, signal);
      expect(localReadCounts.get(hashes[3] ?? "")).toBeUndefined();
      expect(cloudRequestsByHash.size).toBe(3);
      expect(
        landingMocks.request.mock.calls.filter(([method]) => method === "epic.create"),
      ).toHaveLength(0);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.content,
      ).toEqual(editor.getJSON());

      for (const image of images) {
        const gate = cloudGates.get(image.hash);
        if (gate === undefined) throw new Error("missing cloud transfer gate");
        gate.resolve({
          outcome: {
            status: "ok",
            bytesBase64: toBase64ForTest(image.bytes),
            byteLength: image.bytes.byteLength,
          },
        });
      }
      const previewBytes = await untilAborted(previewCloudWait, signal);
      expect(previewBytes).toEqual(images[0]?.bytes);

      expect(cloudRequestsByHash.size).toBe(3);
      expect(
        landingMocks.request.mock.calls.filter(([method]) => method === "epic.create"),
      ).toHaveLength(0);

      imageStoreMocks.getImageBytes.mockImplementation((hash: string) =>
        Promise.resolve(bytesByHash.get(hash)),
      );
      const retryCreateStarted = deferred<void>();
      const retrySettled = deferred<boolean>();
      landingMocks.request.mockImplementation((method) => {
        if (method === "epic.create") {
          retryCreateStarted.resolve();
          return Promise.resolve({ roomInfo: null });
        }
        return Promise.resolve({});
      });
      act(() => {
        rendered.result.current.submit({
          draftId,
          editor,
          slashCatalog: null,
          owner: null,
          settled: (dispatched) => retrySettled.resolve(dispatched),
          toolbar: defaultToolbar(),
        });
      });
      await untilAborted(retryCreateStarted.promise, signal);
      expect(await untilAborted(retrySettled.promise, signal)).toBe(true);
      expect(
        landingMocks.request.mock.calls.filter(([method]) => method === "epic.create"),
      ).toHaveLength(1);
    } finally {
      await testCleanup.run();
    }
  });

  it("a rejected IndexedDB read falls through to the other legs and still aborts audibly", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockRejectedValue(
      new Error("idb unavailable"),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("hash-error", "unreadable image"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    // Submission resolves through the THREE-LEG resolver now, not the partition
    // alone, and that resolver CONTAINS an IndexedDB fault by design: a broken
    // local store is precisely when the host and cloud legs matter. So a
    // rejected read no longer aborts on the spot with a storage message - it
    // becomes a leg-1 miss, the other two are tried, and the create is refused
    // only when all three come back empty.
    //
    // What this test has always guaranteed is unchanged and is what it still
    // asserts: the failure is NOT silent, and no epic is created behind it.
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't attach an image.",
        expect.objectContaining({
          description: "Re-add the image and try sending again.",
        }),
      );
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(
      landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
    ).toBe(false);

    queryClient.clear();
  });

  it("guards a double submit while a restored image resolves (creates one epic)", async () => {
    setSingleWorkspace();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    // Two synchronous submits before the async IndexedDB read resolves. The second
    // hits the in-flight guard; without it, both would resolve and finalize → two
    // epics.
    act(() => {
      const editor = editorHandleForHashImage(
        "hash-restored",
        "restored draft",
      );
      result.current.submit({
        draftId: null,
        editor,
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
      result.current.submit({
        draftId: null,
        editor,
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    // Let any second (unguarded) dispatch flush before asserting.
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      landingMocks.request.mock.calls.filter((c) => c[0] === "epic.create"),
    ).toHaveLength(1);
    expect(landingMocks.navigate).not.toHaveBeenCalled();

    // The guarded submit still STARTED an attempt before bailing, and each
    // `draftId: null` resolves to its own draft - so the guard has to settle
    // the attempt it is refusing. Otherwise that second draft keeps a composer
    // disabled forever with nothing left in flight to release it.
    const stillSubmitting = useLandingDraftStore
      .getState()
      .drafts.filter(
        (draft) =>
          draftRuntimeRegistry.getOrHydrate(draft.id)?.store.getState()
            .isSubmitting === true,
      );
    expect(stillSubmitting).toEqual([]);

    queryClient.clear();
  });

  it("marks the first valid optimistic workspace binding as primary", async () => {
    setGlobalWorkspaceFolders({
      folders: [UNKNOWN_WORKSPACE_PATH, WORKSPACE_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const seededBindings = queryClient.getQueriesData<{
      readonly rows: ReadonlyArray<{
        readonly runningDir: string;
        readonly isPrimary: boolean;
      }>;
    }>({
      queryKey: hostQueryKeys.methodScope(
        "host-landing",
        "worktree.listBindingsForEpic",
      ),
    });
    expect(seededBindings.map(([, data]) => data?.rows)).toEqual([
      [
        expect.objectContaining({
          runningDir: WORKSPACE_PATH,
          isPrimary: true,
        }),
      ],
    ]);

    queryClient.clear();
  });

  it("emits associations primary-first and restamps the outgoing intent when the explicit primary isn't the first folder", async () => {
    const SECOND_PATH = "/tmp/second-workspace";
    setGlobalWorkspaceFolders({
      folders: [WORKSPACE_PATH, SECOND_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
        [SECOND_PATH]: {
          path: SECOND_PATH,
          name: "second",
          repoIdentifier: null,
          hostId: TEST_HOST_ID,
        },
      },
      // The user explicitly switched primary to the SECOND folder.
      primaryPath: SECOND_PATH,
    });
    // The staged intent still carries a STALE primary bit on the first
    // folder (staged before the switch) - launch must restamp it by path.
    useWorktreeIntentStagingStore.getState().setIntent(
      { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
      {
        entries: [
          {
            kind: "local",
            workspacePath: WORKSPACE_PATH,
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            isPrimary: true,
          },
          {
            kind: "local",
            workspacePath: SECOND_PATH,
            repoIdentifier: null,
            isPrimary: false,
          },
        ],
      },
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    // Associations are emitted primary-first for the legacy order-sensitive
    // host creation; picker display order is untouched (store still holds
    // [first, second]).
    expect(createEpicCall?.[1]).toMatchObject({
      workspaces: [
        { workspacePath: SECOND_PATH },
        { workspacePath: WORKSPACE_PATH },
      ],
      chat: {
        worktreeIntent: {
          entries: [
            expect.objectContaining({
              workspacePath: WORKSPACE_PATH,
              isPrimary: false,
            }),
            expect.objectContaining({
              workspacePath: SECOND_PATH,
              isPrimary: true,
            }),
          ],
        },
      },
    });
    expect(
      selectWorkspaceFoldersBucket(
        useWorkspaceFoldersStore.getState(),
        TEST_HOST_ID,
      ).folders,
    ).toEqual([WORKSPACE_PATH, SECOND_PATH]);

    queryClient.clear();
  });

  it("never lets a ghost folder from corrupt persisted state reach the launch payload or intent restamp", async () => {
    // The corrupt-persistence scenario, end to end: a persisted
    // payload whose folder array carries a ghost path with no metadata, a
    // staged intent still naming that ghost as primary - after rehydration
    // + submit, neither the associations nor the intent may carry the ghost,
    // and the real folder must be the (single) primary.
    window.localStorage.setItem(
      "traycer-gui-app:workspace-folders",
      JSON.stringify({
        version: 1,
        state: {
          folders: ["/tmp/ghost", WORKSPACE_PATH],
          folderInfoByPath: {
            [WORKSPACE_PATH]: {
              path: WORKSPACE_PATH,
              name: "traycer",
              repoIdentifier: { owner: "traycerai", repo: "traycer" },
              hostId: TEST_HOST_ID,
            },
          },
          primaryPath: "/tmp/ghost",
        },
      }),
    );
    await useWorkspaceFoldersStore.persist.rehydrate();
    useWorktreeIntentStagingStore.getState().setIntent(
      { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
      {
        entries: [
          {
            kind: "local",
            workspacePath: "/tmp/ghost",
            repoIdentifier: null,
            isPrimary: true,
          },
          {
            kind: "local",
            workspacePath: WORKSPACE_PATH,
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            isPrimary: false,
          },
        ],
      },
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      workspaces: [{ workspacePath: WORKSPACE_PATH }],
      chat: {
        worktreeIntent: {
          entries: [
            expect.objectContaining({
              workspacePath: WORKSPACE_PATH,
              isPrimary: true,
            }),
          ],
        },
      },
    });

    queryClient.clear();
  });

  it("synthesizes a local entry for a NON-GIT primary that was never staged, instead of launching with zero primaries", async () => {
    // The mixed git/non-git regression. Only git folders are ever auto-staged
    // (the seeding effect iterates git summaries), so a non-git folder has NO
    // staged entry. Promoting it to primary restamps the only staged (git)
    // entry to `isPrimary: false` and has nothing to promote in its place -
    // so the launch boundary MUST synthesize a `local` entry for it, or the
    // outgoing intent carries zero primaries.
    const NON_GIT_PATH = "/tmp/non-git-workspace";
    setGlobalWorkspaceFolders({
      folders: [WORKSPACE_PATH, NON_GIT_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
        [NON_GIT_PATH]: {
          path: NON_GIT_PATH,
          name: "non-git",
          repoIdentifier: null,
          hostId: TEST_HOST_ID,
        },
      },
      // The user clicked the pin on the NON-GIT folder.
      primaryPath: NON_GIT_PATH,
    });
    // What `setPrimaryFolder`'s restamp actually leaves behind: the git
    // folder's worktree entry, demoted, and no entry at all for the non-git
    // folder it was demoted in favour of.
    useWorktreeIntentStagingStore.getState().setIntent(
      { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
      {
        entries: [
          {
            kind: "worktree",
            scripts: null,
            workspacePath: WORKSPACE_PATH,
            repoIdentifier: { owner: "traycerai", repo: "traycer" },
            isPrimary: false,
            branch: {
              type: "new",
              name: "traycer/feature",
              source: "main",
              carryUncommittedChanges: false,
            },
          },
        ],
      },
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      workspaces: [
        { workspacePath: NON_GIT_PATH },
        { workspacePath: WORKSPACE_PATH },
      ],
      chat: {
        worktreeIntent: {
          // Entries follow workspace order. The git folder survives its
          // demotion with its branch selection intact, and the non-git folder
          // gains a synthesized `local` entry carrying the primary flag - so
          // the set holds EXACTLY ONE primary (`toMatchObject` pins the array
          // length, so a third entry or a second primary fails here).
          entries: [
            expect.objectContaining({
              kind: "worktree",
              workspacePath: WORKSPACE_PATH,
              isPrimary: false,
              // The demoted git folder keeps its branch selection intact -
              // demotion restamps `isPrimary`, it never rebuilds the entry.
              branch: {
                type: "new",
                name: "traycer/feature",
                source: "main",
                carryUncommittedChanges: false,
              },
            }),
            expect.objectContaining({
              kind: "local",
              workspacePath: NON_GIT_PATH,
              repoIdentifier: null,
              isPrimary: true,
            }),
          ],
        },
      },
    });

    queryClient.clear();
  });

  it("clears pre-seeded epic settings when epic creation fails", async () => {
    landingMocks.request.mockRejectedValue(new Error("create failed"));
    setGlobalWorkspaceFolders({
      folders: [WORKSPACE_PATH],
      folderInfoByPath: {
        [WORKSPACE_PATH]: {
          path: WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });
    // The create flow does not materialize a tab before the one-shot create succeeds, so a
    // rejected request leaves no optimistic result to clean up.
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(TEST_HOST_ID),
    ).toEqual({
      ultracode: false,
      harnessId: "codex",
      model: "gpt-5-codex",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    });

    queryClient.clear();
  });

  it("places a success after close once in the background without navigating", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-closing", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    expect(tabCommandCoordinator.closeRef(draftRef)).toBe(true);
    createGate.resolve({ roomInfo: null });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    // The draft had no tab to replace, so the sent text must not stay a draft.
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId),
    ).toBe(false);
    expect(toast.info).toHaveBeenCalledWith("Task created in the background.");
    queryClient.clear();
  });

  it("deletes a still-current draft's row when it has no tab to replace", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-tabless", null);
    useTabsStore.setState({
      items: [],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
      stripOrder: [],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    createGate.resolve({ roomInfo: null });

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Task created in the background.",
      );
    });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId),
    ).toBe(false);
    queryClient.clear();
  });

  it("re-preflights a moved draft ref and replaces its current location", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-moving", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    // Another layout mutation moves the same ref; success must not revive the
    // captured original item id.
    useTabsStore.setState({
      items: [{ kind: "tab", id: "moved-draft-item", ref: draftRef }],
      activeItemId: "moved-draft-item",
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    createGate.resolve({ roomInfo: null });

    await waitFor(() => {
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "tab",
        ref: { kind: "epic" },
      });
    });
    expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });

  it("keeps Settings open when a submitted draft finishes creating", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-settings-race", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });

    // Settings opens while epic.create is still in flight. It is URL-backed,
    // so the success navigation must carry its search flag onto the new Epic
    // route instead of dismissing the modal.
    setSystemTabModalApi({
      active: { kind: "settings", section: "general" },
      openSettings: () => undefined,
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      promoteToTab: () => undefined,
      isOverlayActive: (kind) => kind === "settings",
    });
    createGate.resolve({ roomInfo: null });

    await waitFor(() => {
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    });
    const search = landingMocks.navigate.mock.calls[0]?.[0].search;
    if (search === undefined) {
      throw new Error("expected created-task navigation to preserve search");
    }
    expect(search({ settingsOverlay: true })).toEqual({
      settingsOverlay: true,
    });
    expect(useTabsStore.getState().items[0]).toMatchObject({
      kind: "tab",
      ref: { kind: "epic" },
    });
    queryClient.clear();
  });

  it("creates an epic from the active draft workspace instead of the global workspace", async () => {
    setGlobalWorkspaceFolders({
      folders: [DRAFT_WORKSPACE_PATH],
      folderInfoByPath: {
        [DRAFT_WORKSPACE_PATH]: {
          path: DRAFT_WORKSPACE_PATH,
          name: "draft-workspace",
          repoIdentifier: { owner: "traycerai", repo: "draft-workspace" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const draftId = useLandingDraftStore.getState().createDraft(null);
    setGlobalWorkspaceFolders({
      folders: [GLOBAL_WORKSPACE_PATH],
      folderInfoByPath: {
        [GLOBAL_WORKSPACE_PATH]: {
          path: GLOBAL_WORKSPACE_PATH,
          name: "global-workspace",
          repoIdentifier: { owner: "traycerai", repo: "global-workspace" },
          hostId: TEST_HOST_ID,
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(true);
    });

    const createEpicCall = landingMocks.request.mock.calls.find(
      (c) => c[0] === "epic.create",
    );
    expect(createEpicCall?.[1]).toMatchObject({
      repoIdentifiers: [{ owner: "traycerai", repo: "draft-workspace" }],
      workspaces: [{ workspacePath: DRAFT_WORKSPACE_PATH }],
    });
    expect(JSON.stringify(createEpicCall?.[1])).not.toContain(
      GLOBAL_WORKSPACE_PATH,
    );

    queryClient.clear();
  });

  it("retires a started create at identity teardown without opening, navigating, or updating its handoff", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-retired", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    const handoffBefore = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(handoffBefore.status).toBe("pending");

    draftRuntimeRegistry.teardown();
    createGate.resolve({ initialTurnStarted: true });

    await act(async () => {
      await Promise.resolve();
    });
    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: tabItemId(draftRef), ref: draftRef },
    ]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    const handoffAfter = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(handoffAfter.status).toBe("pending");
    queryClient.clear();
  });

  it("retires a REJECTED create at identity teardown without marking its handoff failed", async () => {
    // The mirror of the test above on the failure arm. A late rejection after
    // teardown must not write `failed` back onto the torn-down identity: the
    // bridge has already moved on, so the next identity would inherit a
    // failure banner for a submission it never made.
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-retired-reject", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0].status,
    ).toBe("pending");

    draftRuntimeRegistry.teardown();
    createGate.reject(new Error("epic.create rejected after teardown"));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0].status,
    ).toBe("pending");
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    queryClient.clear();
  });

  it("preserves a newer exact-draft snapshot and backgrounds the earlier create", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-post-intent-edit", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        editor: editorHandleForPrompt("first request"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected draft runtime");
    const newerContent = jsonContentForPrompt("newer unsent draft");
    runtime.setSnapshot(newerContent, null);
    runtime.flush();

    createGate.resolve({ roomInfo: null });
    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.content,
    ).toEqual(newerContent);
    expect(useTabsStore.getState().stripOrder).toEqual([draftRef]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Task created in the background.");
    queryClient.clear();
  });

  it.each([{ outcome: "resolves" }, { outcome: "rejects" }])(
    "frees a setup-fix draft edited while its file is prepared once the preparation $outcome, and sends no create",
    async ({ outcome }) => {
      const draftId = useLandingDraftStore
        .getState()
        .createDraftWithId("draft-fix-file-edited", null);
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.map((draft) =>
          draft.id === draftId
            ? {
                ...draft,
                sandboxSetupFixFile: {
                  environmentId: "env-1",
                  versionId: "version-1",
                  buildId: "build-1",
                  nodeId: "node-1",
                },
              }
            : draft,
        ),
      }));
      const draftRef = { kind: "draft" as const, id: draftId };
      useTabsStore.setState({
        items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
        activeItemId: tabItemId(draftRef),
        systemTabs: { history: null, settings: null },
        stripOrder: [draftRef],
      });
      const preparation = deferred<void>();
      fixFileMocks.prepare.mockReturnValue(preparation.promise);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId,
          editor: editorHandleForPrompt("fix the build"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
      await waitFor(() => {
        expect(fixFileMocks.prepare).toHaveBeenCalledTimes(1);
      });
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) throw new Error("expected draft runtime");
      expect(runtime.store.getState().isSubmitting).toBe(true);
      runtime.setSnapshot(jsonContentForPrompt("edited while preparing"), null);

      if (outcome === "resolves") preparation.resolve();
      else preparation.reject(new Error("upload failed"));

      await waitFor(() => {
        expect(runtime.store.getState().isSubmitting).toBe(false);
      });
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(false);
      expect(
        runtime.startSubmission(
          {
            refKey: "draft-fix-file-edited",
            activeItemId: null,
            focusedRefKey: null,
            layoutRevision: "",
          },
          null,
        ),
      ).not.toBeNull();
      queryClient.clear();
    },
  );

  it("replaces the draft in place when only the caret moves after submit", async () => {
    // Under the event-driven contract, `setEditable(!disabled, false)` no
    // longer re-emits a document `update` on submit, and selection moves go
    // through `setSelection` (no contentRevision bump). A caret-only path
    // after submit must keep settlement current so the epic replaces the
    // draft tab in place - not a background tab with the sent prompt left
    // behind on the landing page.
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-editable-echo", null);
    const draftRef = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
      activeItemId: tabItemId(draftRef),
      systemTabs: { history: null, settings: null },
      stripOrder: [draftRef],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId,
        // A fresh object per `getJSON()` call, exactly like the real editor.
        editor: {
          ...editorHandleForPrompt(SUBMITTED_PROMPT),
          getJSON: () => jsonContentForPrompt(SUBMITTED_PROMPT),
        },
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });

    // Caret-only after submit - must not retire the placement.
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected draft runtime");
    runtime.setSelection({ from: 2, to: 2 });

    createGate.resolve({ roomInfo: null });
    await waitFor(() => {
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "tab",
        ref: { kind: "epic" },
      });
    });
    expect(useTabsStore.getState().items).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalledWith(
      "Task created in the background.",
    );
    queryClient.clear();
  });

  it("keeps foreground suppressed when focus was acquired after submit intent", async () => {
    const draftA = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-a", null);
    const draftB = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-b", null);
    const refA = { kind: "draft" as const, id: draftA };
    const refB = { kind: "draft" as const, id: draftB };
    useTabsStore.setState({
      items: [splitItem("focus-split", refA, refB, "right")],
      activeItemId: "focus-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: draftA,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    useTabsStore.setState({
      items: [splitItem("focus-split", refA, refB, "left")],
      activeItemId: "focus-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    // Focus away and back after intent cannot retroactively grant ownership.
    useTabsStore.setState({
      items: [splitItem("focus-split", refA, refB, "right")],
      activeItemId: "focus-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    useTabsStore.setState({
      items: [splitItem("focus-split", refA, refB, "left")],
      activeItemId: "focus-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });

    createGate.resolve({ roomInfo: null });
    await waitFor(() => {
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "split",
        left: { kind: "tab", ref: { kind: "epic" } },
        right: { kind: "tab", ref: refB },
        focusedSide: "left",
      });
    });
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("replaces a moved draft in its current split side without disturbing its partner or focus", async () => {
    const draftA = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-move-a", null);
    const draftB = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-move-b", null);
    const refA = { kind: "draft" as const, id: draftA };
    const refB = { kind: "draft" as const, id: draftB };
    useTabsStore.setState({
      items: [splitItem("move-split", refA, refB, "left")],
      activeItemId: "move-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    const createGate = deferred<unknown>();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create" ? createGate.promise : Promise.resolve({}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: draftA,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    useTabsStore.setState({
      items: [splitItem("move-split", refB, refA, "right")],
      activeItemId: "move-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refB, refA],
    });

    createGate.resolve({ roomInfo: null });
    await waitFor(() => {
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "split",
        id: "move-split",
        left: { kind: "tab", ref: refB },
        right: { kind: "tab", ref: { kind: "epic" } },
        focusedSide: "right",
        routeBackingSide: "right",
      });
    });
    expect(useTabsStore.getState().stripOrder).toEqual([
      refB,
      expect.objectContaining({ kind: "epic" }),
    ]);
    expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });

  it("settles simultaneous exact-draft submissions in their own split members and preserves newer focus", async () => {
    const draftA = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-dual-a", null);
    const draftB = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-dual-b", null);
    const refA = { kind: "draft" as const, id: draftA };
    const refB = { kind: "draft" as const, id: draftB };
    useTabsStore.setState({
      items: [splitItem("dual-split", refA, refB, "left")],
      activeItemId: "dual-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    const firstCreate = deferred<unknown>();
    const secondCreate = deferred<unknown>();
    let createCount = 0;
    landingMocks.request.mockImplementation((method) => {
      if (method !== "epic.create") return Promise.resolve({});
      createCount += 1;
      return createCount === 1 ? firstCreate.promise : secondCreate.promise;
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: draftA,
        editor: editorHandleForPrompt("submit A"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => expect(createCount).toBe(1));
    useTabsStore.setState({
      items: [splitItem("dual-split", refA, refB, "right")],
      activeItemId: "dual-split",
      systemTabs: { history: null, settings: null },
      stripOrder: [refA, refB],
    });
    act(() => {
      result.current.submit({
        draftId: draftB,
        editor: editorHandleForPrompt("submit B"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => expect(createCount).toBe(2));

    firstCreate.resolve({ roomInfo: null });
    secondCreate.resolve({ roomInfo: null });
    await waitFor(() => {
      expect(useTabsStore.getState().items[0]).toMatchObject({
        kind: "split",
        left: { kind: "tab", ref: { kind: "epic" } },
        right: { kind: "tab", ref: { kind: "epic" } },
        focusedSide: "right",
      });
    });
    expect(useTabsStore.getState().activeItemId).toBe("dual-split");
    expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });

  it("retains a staged intent when image preparation aborts before create", async () => {
    setSingleWorkspace();
    const stagingKey = {
      surface: "landing" as const,
      hostId: TEST_HOST_ID,
      draftId: null,
    };
    const stagedIntent = worktreeIntentFor(WORKSPACE_PATH, "retry-precreate");
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, stagedIntent);
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    const imageGate = deferred<Uint8Array | undefined>();
    imageStoreMocks.getImageBytes.mockReturnValue(imageGate.promise);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForHashImage("retry-image", "retry"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).not.toBeNull();
    });
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected generated draft");
    draftRuntimeRegistry.close(draftId);
    imageGate.resolve(HELLO_BYTES);
    await act(async () => {
      await Promise.resolve();
    });
    expect(landingMocks.request).not.toHaveBeenCalled();
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString({
          surface: "landing",
          hostId: TEST_HOST_ID,
          draftId: null,
        })
      ],
    ).toEqual(stagedIntent);
    queryClient.clear();
  });

  it("retains a staged intent when the one-shot create rejects", async () => {
    setSingleWorkspace();
    const stagingKey = {
      surface: "landing" as const,
      hostId: TEST_HOST_ID,
      draftId: null,
    };
    const stagedIntent = worktreeIntentFor(WORKSPACE_PATH, "retry-reject");
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, stagedIntent);
    landingMocks.request.mockRejectedValue(new Error("create rejected"));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt("retry create"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString({
          surface: "landing",
          hostId: TEST_HOST_ID,
          draftId: null,
        })
      ],
    ).toEqual(stagedIntent);
    queryClient.clear();
  });

  it("retains a staged intent and opens nothing when the create is REFUSED", async () => {
    // The third member of the retain-for-retry class above, and the one the
    // other two cannot stand in for: a refusal RESOLVES. `epic.create@1.1`
    // carries it as an optional key on an ordinary response, so the fulfilled
    // continuation runs for a create that did not happen - and everything in
    // it is staged on the assumption that the epic exists.
    setSingleWorkspace();
    const stagingKey = {
      surface: "landing" as const,
      hostId: TEST_HOST_ID,
      draftId: null,
    };
    const stagedIntent = worktreeIntentFor(WORKSPACE_PATH, "retry-refused");
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, stagedIntent);
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create"
        ? Promise.resolve({
            roomInfo: null,
            refusal: {
              kind: "local-store-unavailable",
              message: "Traycer can't open this device's local store.",
              remedy: "Quit the other Traycer on this machine, then rebind.",
            },
          })
        : Promise.resolve({}),
    );
    // `gcTime: Infinity` for the same reason as the accepted-create control
    // below: under the shared `gcTime: 0` the observer-less seed is collected
    // the moment it is written, so the rollback assertion at the end of this
    // test would read `undefined` whether or not a rollback happened. It did
    // exactly that on first run, and only the control caught it.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt("refused create"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // The retry must see the exact intent the user staged.
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(stagingKey)
      ],
    ).toEqual(stagedIntent);
    // And the optimistic binding seed is ROLLED BACK. This is the third
    // continuation on the create promise - the one inside `createLandingEpic`
    // itself, which runs before either call site's - and its rollback lived
    // only in `.catch`, which a resolving refusal never reaches. Left seeded,
    // the in-epic chip and the palette's Files/Diff openers would list folders
    // for an epic id the host never created.
    expect(
      queryClient.getQueryData(
        hostQueryKeys.method(TEST_HOST_ID, "worktree.listBindingsForEpic", {
          epicId: createdEpicIdFromRequests(),
        }),
      ),
    ).toBeUndefined();
    // And nothing was opened or navigated to. In this flow the tile open and
    // the navigation both live INSIDE the fulfilled continuation, so a missing
    // refusal branch would land the user on an epic route whose
    // `epic.subscribe` then fails - a second, unrelated-looking error for one
    // refusal.
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    // The initial-chat handoff registered at submit time must not outlive
    // the epic it names: a REFUSED create now settles it to `failed` instead
    // of leaving it `pending` forever.
    const refusedEpicId = createdEpicIdFromRequests();
    const handoffAfterRefusal = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(handoffAfterRefusal.status).toBe("failed");
    expect(handoffAfterRefusal.failureReason).toBe("Couldn't create the task.");
    expect(
      selectHasActiveInitialChatHandoffForEpic(
        useInitialChatHandoffStore.getState(),
        refusedEpicId,
        "user-landing",
      ),
    ).toBe(false);
    // A refused create never landed, so its chat is not marked landed.
    expect(foldedChatMarkedLanded()).toBe(false);
    queryClient.clear();
  });

  it("keeps the optimistic binding seed when the create is ACCEPTED", async () => {
    // The positive control for the rollback above, and it is load-bearing:
    // `toBeUndefined()` passes just as well if the seed is never written - if
    // the staged folders did not reach `buildOptimisticWorkspaceBindingRows`,
    // or the key is built differently than this test builds it. This row
    // proves the key and the seed are real, so the other row's absence is a
    // rollback rather than a miss.
    setSingleWorkspace();
    landingMocks.request.mockImplementation((method) =>
      method === "epic.create"
        ? Promise.resolve({ roomInfo: null })
        : Promise.resolve({}),
    );
    // `gcTime: Infinity`, unlike every other case in this file. The seed is a
    // `setQueryData` with no observer in this harness - no epic route is
    // mounted to subscribe to it - and under the shared `gcTime: 0` such an
    // entry is collected the instant it is written. Reading it back would then
    // answer `undefined` whether or not the rollback ran, which is exactly how
    // the refusal assertion below first passed while proving nothing.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      {
        wrapper: queryClientWrapper(queryClient),
      },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt("accepted create"),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => {
      expect(
        landingMocks.request.mock.calls.some(
          (call) => call[0] === "epic.create",
        ),
      ).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      queryClient.getQueryData(
        hostQueryKeys.method(TEST_HOST_ID, "worktree.listBindingsForEpic", {
          epicId: createdEpicIdFromRequests(),
        }),
      ),
    ).toEqual({
      rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
    });
    queryClient.clear();
  });

  /**
   * `isPending`, the field `landing-composer.tsx`'s `isSubmitting` reads
   * (`runtimeState.isSubmitting || actions.isPending`). These pins
   * are on the hook that backs it, exercising the REAL
   * `useEpicCreateForClient(target.client)` mutation this suite's harness
   * already wires (a deferred `landingMocks.request`, not a mocked
   * `isPending`), so a regression back to a second, uncalled observer would
   * fail this.
   */
  describe("the list's New task and New factory draft", () => {
    const FACTORY_INTRO: LandingDraftIntro = {
      kind: "factory",
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      badgeColor: "green",
      openedAt: 7,
      accountId: "user-landing",
      hostId: TEST_HOST_ID,
    };
    const TASK_INTRO: LandingDraftIntro = {
      ...FACTORY_INTRO,
      kind: "task",
      badgeColor: null,
    };
    /** What the composer itself would send were the draft not marked. */
    const COMPOSER_TEAM = { teamId: "team-acme", slug: "acme" };

    function markedDraft(
      id: string,
      intro: LandingDraftIntro,
      prompt: string,
    ): string {
      const draftId = useLandingDraftStore
        .getState()
        .createDraftWithId(id, null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, jsonContentForPrompt(prompt), null);
      useLandingDraftStore.getState().setDraftIntro(draftId, intro);
      return draftId;
    }

    function introOf(draftId: string): LandingDraftIntro | undefined {
      return useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.intro;
    }

    function hasDraft(draftId: string): boolean {
      return useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId);
    }

    /** A new window reads the drafts this one stored, under both their keys. */
    async function reloadDrafts(): Promise<void> {
      const keys = [
        LANDING_DRAFT_PERSIST_KEY,
        `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
      ];
      const stored = keys.flatMap((key) => {
        const value = window.localStorage.getItem(key);
        return value === null ? [] : [[key, value] as const];
      });
      draftRuntimeRegistry.resetForTesting();
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      for (const [key, value] of stored)
        window.localStorage.setItem(key, value);
      await useLandingDraftStore.persist.rehydrate();
    }

    function renderActions(draftId: string, queryClient: QueryClient) {
      return renderHook(
        () => ({
          actions: useLandingComposerActions(useTestPlacementTarget()),
          owner: useIntroDraftOwner(draftId, COMPOSER_TEAM),
        }),
        { wrapper: queryClientWrapper(queryClient) },
      );
    }

    function submitDraft(
      current: {
        readonly actions: LandingComposerActions;
        readonly owner: LandingOwnerTeam | null;
      },
      draftId: string,
      prompt: string,
    ): void {
      act(() => {
        current.actions.submit({
          draftId,
          editor: editorHandleForPrompt(prompt),
          slashCatalog: null,
          owner: current.owner,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
    }

    function createPayload(): unknown {
      return landingMocks.request.mock.calls.find(
        (call) => call[0] === "epic.create",
      )?.[1];
    }

    function persistedFactoryColor(epicId: string): unknown {
      const raw = window.localStorage.getItem(
        persistKey(STORE_KEYS.factoryLandings),
      );
      const stored: unknown = raw === null ? null : JSON.parse(raw);
      if (!isRecord(stored) || !isRecord(stored.state)) return null;
      const byEpicId = stored.state.byEpicId;
      if (!isRecord(byEpicId)) return null;
      const landing = byEpicId[epicId];
      if (!isRecord(landing) || !isRecord(landing.appearance)) return null;
      return landing.appearance.color;
    }

    const ambiguousDrop = (): HostTransportFailureError =>
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "WebSocket closed before next frame",
        requestId: "req-drop",
        method: "epic.create",
        fatalDetails: null,
      });

    afterEach(() => {
      pollMocks.pollEpicExistence.mockReset();
      pollMocks.pollEpicExistence.mockResolvedValue("unknown");
      useHostLocalTasksStore.setState(
        useHostLocalTasksStore.getInitialState(),
        true,
      );
    });

    it("sends a factory draft closed and restored by a reload as it was opened: under Personal, a factory, in its colour", async () => {
      const draftId = markedDraft(
        "draft-factory",
        FACTORY_INTRO,
        "Build the release factory",
      );
      useLandingDraftStore.getState().closeDraft(draftId);
      await reloadDrafts();
      expect(introOf(draftId)).toEqual(FACTORY_INTRO);
      useLandingDraftStore.getState().openDraft(draftId);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);

      submitDraft(result.current, draftId, "Build the release factory");

      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      const payload = createPayload();
      // Personal, whatever owner the composer itself holds.
      expect(isRecord(payload) ? payload.owner : "absent").toBeNull();
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      await waitFor(() => {
        expect(readChatGreeting(chatId)).toMatchObject({
          taskId: epicId,
          script: "factory",
          at: FACTORY_INTRO.openedAt,
        });
      });
      expect(persistedFactoryColor(epicId)).toBe("green");
      queryClient.clear();
    });

    it("lands a create as the draft was marked when sent, though it is marked a factory before the reply, and keeps the draft with that newer marker", async () => {
      const draftId = markedDraft("draft-remarked", TASK_INTRO, "Plan it");
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);
      submitDraft(result.current, draftId, "Plan it");
      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      const payload = createPayload();
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }

      useLandingDraftStore.getState().setDraftIntro(draftId, FACTORY_INTRO);
      createGate.resolve({ roomInfo: null });

      // Landed in the background: the draft is not what was sent any more.
      await waitFor(() => {
        expect(
          useEpicCanvasStore.getState().mostRecentTabIdByEpicId[epicId],
        ).toBeDefined();
      });
      // It was sent as a new task: no greeting, and not a factory.
      expect(readChatGreeting(chatId)).toBeNull();
      expect(persistedFactoryColor(epicId)).toBeNull();
      // Its text is the one sent, but it is a new factory now: it stays.
      expect(hasDraft(draftId)).toBe(true);
      expect(introOf(draftId)).toEqual(FACTORY_INTRO);
      queryClient.clear();
    });

    it("lands a create sent and still marked as sent, and the draft goes with its marker", async () => {
      const draftId = markedDraft("draft-as-sent", TASK_INTRO, "Plan it");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);
      submitDraft(result.current, draftId, "Plan it");
      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      const chatId = foldedChatIdFromCreateEpicPayload(createPayload());
      if (chatId === null) throw new Error("expected a chat id");

      const epicId = epicIdFromCreateEpicPayload(createPayload());
      if (epicId === null) throw new Error("expected an epic id");
      await waitFor(() => {
        expect(hasDraft(draftId)).toBe(false);
      });
      // A new task opens on no greeting, so its first chat keeps none.
      expect(readChatGreeting(chatId)).toBeNull();
      expect(persistedFactoryColor(epicId)).toBeNull();
      expect(useHostLocalTasksStore.getState().accountId).toBe("user-landing");
      expect(
        useHostLocalTasksStore.getState().syncingTasks.get(epicId),
      ).toMatchObject({
        hostId: TEST_HOST_ID,
        teamId: null,
      });
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toContainEqual(
        expect.objectContaining({
          epicId,
          taskEnvironment: { teamId: null, environmentId: null },
        }),
      );
      queryClient.clear();
    });

    it("keeps the provisional team on the create handoff when the directory has not answered at Send", async () => {
      const draftId = markedDraft(
        "draft-team",
        {
          ...TASK_INTRO,
          provisional: true,
          environment: {
            id: "env-acme",
            bucket: "team",
            ownerId: "team-acme",
            hostId: null,
          },
        },
        "Plan it",
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);
      submitDraft(result.current, draftId, "Plan it");
      await waitFor(() => expect(hasDraft(draftId)).toBe(false));
      const epicId = epicIdFromCreateEpicPayload(createPayload());
      if (epicId === null) throw new Error("expected an epic id");
      const target = { teamId: "team-acme", environmentId: "env-acme" };
      expect(
        useHostLocalTasksStore.getState().syncingTasks.get(epicId),
      ).toMatchObject({
        hostId: TEST_HOST_ID,
        teamId: target.teamId,
      });
      expect(
        useHostLocalTasksStore.getState().teamEnvironmentIds.get(target.teamId),
      ).toBe(target.environmentId);
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toContainEqual(
        expect.objectContaining({ epicId, taskEnvironment: target }),
      );
      queryClient.clear();
    });

    it("does not record an explicitly computer-only task as syncing", async () => {
      const draftId = markedDraft(
        "draft-local",
        {
          ...TASK_INTRO,
          environment: {
            id: `local:${TEST_HOST_ID}`,
            bucket: "local",
            ownerId: null,
            hostId: TEST_HOST_ID,
          },
        },
        "Plan it",
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);
      submitDraft(result.current, draftId, "Plan it");
      await waitFor(() => expect(hasDraft(draftId)).toBe(false));
      const epicId = epicIdFromCreateEpicPayload(createPayload());
      if (epicId === null) throw new Error("expected an epic id");
      expect(useHostLocalTasksStore.getState().syncingTasks.has(epicId)).toBe(
        false,
      );
      const handoff = Object.values(
        useInitialChatHandoffStore.getState().handoffs,
      ).find((entry) => entry.epicId === epicId);
      expect(handoff).toBeDefined();
      expect(handoff).not.toHaveProperty("taskEnvironment");
      queryClient.clear();
    });

    it("never stores a landed draft, or its text, among the shared drafts", async () => {
      const prompt = "Plan the private launch";
      const draftId = markedDraft("draft-private-landing", TASK_INTRO, prompt);
      const sharedWrites: string[] = [];
      const setItem = Storage.prototype.setItem.bind(window.localStorage);
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (key === LANDING_DRAFT_PERSIST_KEY) sharedWrites.push(value);
          setItem(key, value);
        });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      try {
        const { result } = renderActions(draftId, queryClient);
        submitDraft(result.current, draftId, prompt);
        await waitFor(() => {
          expect(createPayload()).toBeDefined();
        });
        await waitFor(() => {
          expect(hasDraft(draftId)).toBe(false);
        });
      } finally {
        spy.mockRestore();
        queryClient.clear();
      }

      // The row went, so the shared key was written at least that once.
      expect(sharedWrites.length).toBeGreaterThan(0);
      for (const written of sharedWrites) {
        const stored: unknown = JSON.parse(written);
        const rows: unknown =
          isRecord(stored) && isRecord(stored.state) ? stored.state.drafts : [];
        expect(
          Array.isArray(rows)
            ? rows.map((row: unknown) => (isRecord(row) ? row.id : null))
            : [],
        ).not.toContain(draftId);
        expect(written).not.toContain(prompt);
      }
    });

    it("keeps the draft and its marker when the create is refused", async () => {
      const draftId = markedDraft("draft-refused", TASK_INTRO, "Plan it");
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create"
          ? Promise.resolve({
              roomInfo: null,
              refusal: {
                kind: "local-store-unavailable",
                message: "Traycer can't open this device's local store.",
                remedy: "Quit the other Traycer on this machine, then rebind.",
              },
            })
          : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);

      submitDraft(result.current, draftId, "Plan it");

      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(hasDraft(draftId)).toBe(true);
      expect(introOf(draftId)).toEqual(TASK_INTRO);
      const chatId = foldedChatIdFromCreateEpicPayload(createPayload());
      expect(chatId === null ? null : readChatGreeting(chatId)).toBeNull();
      queryClient.clear();
    });

    it("settles a positive existence lookup after expiry when the unstamped create was already sent", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const draftId = markedDraft("draft-lost-after-deadline", TASK_INTRO, "Plan it");
      const deadline = startLandingSendDeadline(Date.now());
      deadline.transfer();
      const existence = deferred<"exists" | "unknown">();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create"
          ? Promise.reject(ambiguousDrop())
          : Promise.resolve({}),
      );
      pollMocks.pollEpicExistence.mockReturnValue(existence.promise);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const { result } = renderActions(draftId, queryClient);

      act(() => {
        result.current.actions.submit({
          draftId,
          editor: editorHandleForPrompt("Plan it"),
          slashCatalog: null,
          owner: result.current.owner,
          settled: null,
          toolbar: defaultToolbar(),
          deadline,
        });
      });

      try {
        await vi.waitFor(() => expect(createPayload()).toBeDefined());
        const { epicId, chatId } = foldedCreateIds();
        expect(deadline.pastDeadline()).toBe(false);
        await vi.waitFor(() =>
          expect(pollMocks.pollEpicExistence).toHaveBeenCalledOnce(),
        );

        await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
        expect(deadline.pastDeadline()).toBe(true);
        await act(async () => {
          existence.resolve("exists");
          await existence.promise;
        });

        await vi.waitFor(() => {
          expect(
            useEpicCanvasStore.getState().mostRecentTabIdByEpicId[epicId],
          ).toBeDefined();
          expect(hasDraft(draftId)).toBe(false);
        });
        expect(readChatGreeting(chatId)).toBeNull();
        expect(epicIdFromCreateEpicPayload(createPayload())).toBe(epicId);
        expect(
          landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
        ).toHaveLength(1);
        expect(toast.error).not.toHaveBeenCalled();
      } finally {
        deadline.stop();
        queryClient.clear();
        vi.useRealTimers();
      }
    });



    it("lands a create whose reply was lost through the existence poll, and the marker goes", async () => {
      const draftId = markedDraft("draft-lost", TASK_INTRO, "Plan it");
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create"
          ? Promise.reject(ambiguousDrop())
          : Promise.resolve({}),
      );
      pollMocks.pollEpicExistence.mockResolvedValue("exists");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const { result } = renderActions(draftId, queryClient);

      submitDraft(result.current, draftId, "Plan it");

      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      const chatId = foldedChatIdFromCreateEpicPayload(createPayload());
      if (chatId === null) throw new Error("expected a chat id");
      await waitFor(() => {
        expect(introOf(draftId)).toBeUndefined();
      });
      expect(readChatGreeting(chatId)).toBeNull();
      queryClient.clear();
    });

    it("still has the draft, with its marker, after a lost reply and a reload: the stated cost", async () => {
      const draftId = markedDraft("draft-lost-reload", TASK_INTRO, "Plan it");
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create"
          ? Promise.reject(ambiguousDrop())
          : Promise.resolve({}),
      );
      // The window goes before the poll can say.
      pollMocks.pollEpicExistence.mockImplementation(
        () => new Promise(() => undefined),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderActions(draftId, queryClient);
      submitDraft(result.current, draftId, "Plan it");
      await waitFor(() => {
        expect(createPayload()).toBeDefined();
      });
      cleanup();

      await reloadDrafts();

      expect(hasDraft(draftId)).toBe(true);
      expect(introOf(draftId)).toEqual(TASK_INTRO);
      queryClient.clear();
    });
  });

  describe("isPending", () => {
    it("is false before any submit", () => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      expect(result.current.isPending).toBe(false);
      queryClient.clear();
    });

    it("goes true while epic.create is in flight, and false again once it settles", async () => {
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      expect(result.current.isPending).toBe(false);

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some(
            (call) => call[0] === "epic.create",
          ),
        ).toBe(true);
      });
      await waitFor(() => {
        expect(result.current.isPending).toBe(true);
      });

      createGate.resolve({ roomInfo: null });

      await waitFor(() => {
        expect(result.current.isPending).toBe(false);
      });
      queryClient.clear();
    });

    it("goes false again after epic.create REJECTS - a failed create must not strand the composer disabled", async () => {
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
      await waitFor(() => {
        expect(result.current.isPending).toBe(true);
      });

      createGate.reject(new Error("create rejected"));

      await waitFor(() => {
        expect(result.current.isPending).toBe(false);
      });
      queryClient.clear();
    });
  });

  // `markEpicCreatedThisSession` fires once before `epic.create` (for the
  // existence reconciler) and again in each flow's SUCCESS handler, to
  // re-anchor `CREATE_RACE_WINDOW_MS` (2 minutes) on COMPLETION rather than on
  // the request. `epic.create` can legitimately hold a 30s host RPC deadline
  // (longer under retry), so anchoring on the request alone would let a slow
  // create hand an already-expired seed to the session that opens right after
  // it - reintroducing the exact NOT_FOUND race this marker exists to
  // prevent. `Date` is faked (not the timer queue) so the clock is fully
  // controllable while `waitFor`'s own real-timer polling - and every
  // TanStack Query internal `setTimeout(0)` hop the mutation pipeline relies
  // on - keeps working unmodified.
  describe("create-race window re-anchoring on completion", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps the create-race window open 90s after a GUI-chat create resolves, even though the request itself took 60s", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      setSingleWorkspace();
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      const createEpicCall = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      );
      const epicId = epicIdFromCreateEpicPayload(createEpicCall?.[1]);
      if (epicId === null) throw new Error("expected an epic id");

      // The request is still pending - advance 60s before it resolves.
      vi.advanceTimersByTime(60_000);

      await act(async () => {
        createGate.resolve({ roomInfo: null });
        await createGate.promise;
      });
      await waitFor(() => {
        expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
      });

      // 90s after completion - 150s after the request, past the 2-minute
      // window if it were still anchored there. Only the success handler's
      // re-anchor keeps this seed alive.
      vi.advanceTimersByTime(90_000);

      expect(sessionCreatedEpicHostId(epicId)).toBe(TEST_HOST_ID);
      expect(wasEpicCreatedRecentlyThisSession(epicId)).toBe(true);

      queryClient.clear();
    });
  });

  describe("deferWorktreeProvisioning opt-in", () => {
    it("a plain local-folder create on a 1.2 host ships no deferWorktreeProvisioning key and marks seedRows only", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      const payload = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      )?.[1];
      expect(deferWorktreeProvisioningFromCreateEpicPayload(payload)).toBe(
        "absent",
      );
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      expect(readEpicCreateSeed(epicId, chatId)).toMatchObject({
        seedRows: true,
        heldForDeferredCreate: false,
      });

      createGate.resolve({ roomInfo: null });
      clearEpicCreateSeedPending(epicId, chatId);
      queryClient.clear();
    });

    it("a worktree-intent create on a 1.2 host ships true and marks held", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      useWorktreeIntentStagingStore.getState().setIntent(
        { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
        {
          entries: [
            {
              kind: "worktree",
              scripts: null,
              workspacePath: WORKSPACE_PATH,
              repoIdentifier: null,
              isPrimary: true,
              branch: {
                type: "new",
                name: "feat-defer",
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        },
      );
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      const payload = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      )?.[1];
      expect(deferWorktreeProvisioningFromCreateEpicPayload(payload)).toBe(
        true,
      );
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      expect(readEpicCreateSeed(epicId, chatId)).toMatchObject({
        seedRows: true,
        heldForDeferredCreate: true,
      });

      createGate.resolve({ roomInfo: null });
      clearEpicCreateSeedPending(epicId, chatId);
      queryClient.clear();
    });

    it("a null negotiated read ships no deferWorktreeProvisioning key", async () => {
      setSingleWorkspace();
      useWorktreeIntentStagingStore.getState().setIntent(
        { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
        {
          entries: [
            {
              kind: "worktree",
              scripts: null,
              workspacePath: WORKSPACE_PATH,
              repoIdentifier: null,
              isPrimary: true,
              branch: {
                type: "new",
                name: "feat-no-handshake",
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        },
      );
      const createGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create" ? createGate.promise : Promise.resolve({}),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });
      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      const payload = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      )?.[1];
      expect(deferWorktreeProvisioningFromCreateEpicPayload(payload)).toBe(
        "absent",
      );
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      expect(readEpicCreateSeed(epicId, chatId)?.heldForDeferredCreate).toBe(
        false,
      );

      createGate.resolve({ roomInfo: null });
      clearEpicCreateSeedPending(epicId, chatId);
      queryClient.clear();
    });
  });

  describe("recovered-success hold lifecycle (B3-3)", () => {
    afterEach(() => {
      vi.useRealTimers();
      pollMocks.pollEpicExistence.mockReset();
      pollMocks.pollEpicExistence.mockResolvedValue("unknown");
    });

    it("restores the binding seed and arms the backstop when a lost response's create actually landed", async () => {
      // The ambiguous post-send drop `createOutcomeIsDecidable` accepts -
      // checked directly here so the rest of this test is built on a real
      // classification of the fixture error, not an assumption about what
      // "ambiguous" means.
      const ambiguousDrop = new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "WebSocket closed before next frame",
        requestId: "req-drop",
        method: "epic.create",
        fatalDetails: null,
      });
      expect(createOutcomeIsDecidable(ambiguousDrop)).toBe(true);

      setSingleWorkspace();
      landingMocks.request.mockImplementation((method) =>
        method === "epic.create"
          ? Promise.reject(ambiguousDrop)
          : Promise.resolve({}),
      );
      pollMocks.pollEpicExistence.mockResolvedValue("exists");

      // `gcTime: Infinity` - see the accepted-create control above: an
      // observer-less seed under the shared `gcTime: 0` is collected the
      // instant it is written, and reading it back would answer `undefined`
      // whether or not the restore ran.
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });

      // Fake timers from BEFORE submit, and for the whole test: the backstop
      // this case has to prove is armed by a REAL `window.setTimeout` call
      // made inside the recovery closure, and timers faked only after that
      // call would never see it - advancing them later would do nothing.
      // Nothing between submit and the recovery closure running needs a
      // timer of its own (the rejection and the mocked poll are both plain
      // microtasks), so installing this early costs nothing.
      vi.useFakeTimers();

      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForPrompt("recovered success"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      // Drain the promise chain to its end: the rejection, the decidability
      // check, the mocked poll's resolution and the recovery closure it
      // runs - all plain microtasks, so no `waitFor`/real-interval polling
      // is used here. This suite installs no `jest` global, so `waitFor`
      // never recognizes fake timers as active and would schedule its own
      // polling `setInterval` as a FAKE one that nothing is advancing -
      // exactly the hang this drain avoids.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const payload = landingMocks.request.mock.calls.find(
        (c) => c[0] === "epic.create",
      )?.[1];
      const epicId = epicIdFromCreateEpicPayload(payload);
      const chatId = foldedChatIdFromCreateEpicPayload(payload);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      // The poll proves only that the task exists, not that the chat does.
      expect(foldedChatMarkedLanded()).toBe(false);

      // (a) the entry is back, and matches the submit-time entry -
      // `heldForDeferredCreate` especially: a recovery that re-registered
      // with the wrong value would hand a deferred create's epic to the
      // first refetch that asked.
      expect(readEpicCreateSeed(epicId, chatId)).toMatchObject({
        hostId: TEST_HOST_ID,
        seedRows: true,
        heldForDeferredCreate: false,
      });

      // (b) the seeded bindings query data is back.
      expect(
        queryClient.getQueryData(
          hostQueryKeys.method(TEST_HOST_ID, "worktree.listBindingsForEpic", {
            epicId,
          }),
        ),
      ).toEqual({
        rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
      });

      // (c) the backstop is ARMED - proved by its effect, not by a spy:
      // advance past its ceiling and the entry must be gone.
      act(() => {
        vi.advanceTimersByTime(EPIC_CREATE_SEED_HOLD_TIMEOUT_MS);
      });
      expect(readEpicCreateSeed(epicId, chatId)).toBeNull();

      queryClient.clear();
    });
  });

  describe("missing-attachment-bytes refusal retry survives the seed (B3-7)", () => {
    // Held, not unheld: an UNHELD entry is cleared by the success arm's own
    // `clearUnheldEpicCreateSeed` the moment the create accepts, which would
    // make "the seed survives" true whether or not the retry behaved - a
    // worktree intent (`heldForDeferredCreate: true`) is what keeps the
    // entry alive past a plain success, so its survival here is evidence
    // about the REFUSAL never reaching the teardown, not about the create
    // having merely succeeded.
    it("the seed and its seeded bindings survive a first refusal the retry then succeeds past", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      useWorktreeIntentStagingStore.getState().setIntent(
        { surface: "landing", hostId: TEST_HOST_ID, draftId: null },
        {
          entries: [
            {
              kind: "worktree",
              scripts: null,
              workspacePath: WORKSPACE_PATH,
              repoIdentifier: null,
              isPrimary: true,
              branch: {
                type: "new",
                name: "feat-mab-retry",
                source: "main",
                carryUncommittedChanges: false,
              },
            },
          ],
        },
      );
      const hash = "hash-mab-retry";
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      let epicCreateCalls = 0;
      landingMocks.request.mockImplementation((method) => {
        if (method === "drafts.putBlob") {
          return Promise.resolve({ ok: true });
        }
        if (method === "epic.create") {
          const call = epicCreateCalls;
          epicCreateCalls += 1;
          return Promise.resolve(
            call === 0
              ? {
                  roomInfo: null,
                  refusal: {
                    kind: "missing-attachment-bytes",
                    message:
                      "Traycer couldn't find the bytes for one of these images.",
                    remedy: "Re-upload the image and try again.",
                  },
                }
              : { roomInfo: null, initialTurnStarted: true },
          );
        }
        return Promise.resolve({});
      });
      // `gcTime: Infinity` - same reason as the recovered-success control
      // above: an observer-less seed under the shared `gcTime: 0` is
      // collected the instant it is written.
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForByHashImage(hash, "retry past a refusal"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      // Both the refusal AND the retry's redispatch happened under this one
      // `submit()` - proof the retry actually ran, not just that the create
      // eventually succeeded some other way.
      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.filter((c) => c[0] === "epic.create"),
        ).toHaveLength(2);
      });
      // The re-upload the refusal's remedy drives - a second `drafts.putBlob`
      // for the same hash, since the retry bypasses the confirmed-blob memo
      // on purpose.
      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.filter(
            (c) => c[0] === "drafts.putBlob",
          ),
        ).toHaveLength(2);
      });

      const finalCall = landingMocks.request.mock.calls
        .filter((c) => c[0] === "epic.create")
        .at(-1);
      const epicId = epicIdFromCreateEpicPayload(finalCall?.[1]);
      const chatId = foldedChatIdFromCreateEpicPayload(finalCall?.[1]);
      if (epicId === null || chatId === null) {
        throw new Error("expected epic and chat ids");
      }
      const createDispatches = landingMocks.dispatchOptions.filter(
        (call) => call.method === "epic.create",
      );
      expect(createDispatches).toHaveLength(2);
      expect(
        createDispatches.map((call) => call.options.idempotencyKey),
      ).toEqual([epicId, epicId]);
      const createPayloads = landingMocks.request.mock.calls
        .filter((call) => call[0] === "epic.create")
        .map((call) => call[1]);
      expect(createPayloads).toHaveLength(2);
      expect(createPayloads[0]).toEqual(createPayloads[1]);
      expect(createPayloads[0]).not.toHaveProperty("deadline");
      expect(createPayloads[0]).not.toHaveProperty("repairSignal");

      await waitFor(() => {
        expect(readEpicCreateSeed(epicId, chatId)).not.toBeNull();
      });
      // The intervening refusal never reached `createLandingEpic`'s own
      // `.then` - which would have torn this down UNCONDITIONALLY, held or
      // not - because only the mutation's FINAL, already-retried response
      // ever reaches it.
      expect(readEpicCreateSeed(epicId, chatId)).toMatchObject({
        hostId: TEST_HOST_ID,
        heldForDeferredCreate: true,
      });
      expect(
        queryClient.getQueryData(
          hostQueryKeys.method(TEST_HOST_ID, "worktree.listBindingsForEpic", {
            epicId,
          }),
        ),
      ).toEqual({
        rows: [expect.objectContaining({ workspacePath: WORKSPACE_PATH })],
      });

      clearEpicCreateSeedPending(epicId, chatId);
      queryClient.clear();
    });
  });

  describe("attachments by hash - the landing composer's gate", () => {
    it.for([
      { route: "inline fallback", byHashEligible: false, minor: 1 },
      { route: "unconfirmed by-hash fallback", byHashEligible: true, minor: 2 },
    ])(
      "stops $route local reads at the stamped deadline and allows a later retry",
      async ({ byHashEligible, minor }, { signal }) => {
        const testCleanup = registerTestCleanup();
        let fallbackGates: Array<{
          readonly promise: Promise<Uint8Array | undefined>;
          resolve(value: Uint8Array | undefined): void;
        }> = [];
        let deadline: LandingSendDeadline | null = null;
        let fakeTimersInstalled = false;
        let releaseDraftBlobClient: (() => void) | null = null;
        let mapSpy: { mockRestore(): void } | null = null;
        let queryClient: QueryClient | null = null;
        testCleanup.set(() => {
          deadline?.expire();
          for (const gate of fallbackGates) gate.resolve(undefined);
          deadline?.stop();
          releaseDraftBlobClient?.();
          mapSpy?.mockRestore();
          queryClient?.clear();
          cloudImageRecovery.resetCloudDraftImageRecoveryForTests();
          if (fakeTimersInstalled) vi.useRealTimers();
        });
        setSingleWorkspace();
        const images = await untilAborted(makeTestImageSet(4), signal);
        const hashes = images.map((image) => image.hash);
        const bytesByHash = new Map(
          images.map((image) => [image.hash, image.bytes]),
        );
        const draftId = useLandingDraftStore
          .getState()
          .createDraftWithId(`draft-expired-image-${String(minor)}`, null);
        const editor = editorHandleForManyHashImages(
          images,
          byHashEligible,
          "preserve this text",
        );
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, editor.getJSON(), null);
        recordNegotiatedHostManifest(TEST_HOST_ID, {
          "epic.create": { major: 1, minor },
        });
        imageStoreMocks.sessionImageBytes.mockReturnValue(null);
        const readCounts = new Map<string, number>();
        fallbackGates = images.slice(0, 3).map(() =>
          deferred<Uint8Array | undefined>(),
        );
        const fallbackHashesStarted: string[] = [];
        const firstFallbackRead = deferred<void>();
        imageStoreMocks.getImageBytes.mockImplementation((hash: string) => {
          const count = (readCounts.get(hash) ?? 0) + 1;
          readCounts.set(hash, count);
          if (byHashEligible && count === 1) {
            return Promise.resolve(bytesByHash.get(hash));
          }
          const index = hashes.indexOf(hash);
          if (index >= 0 && index < fallbackGates.length) {
            fallbackHashesStarted.push(hash);
            firstFallbackRead.resolve();
            return fallbackGates[index]?.promise ?? Promise.resolve(undefined);
          }
          if (index >= fallbackGates.length) {
            fallbackHashesStarted.push(hash);
          }
          return Promise.resolve(undefined);
        });
        let retrying = false;
        let cloudRequests = 0;
        const cloudRequest = ((
          method: string,
          params: { readonly ref: { readonly sha256: string } },
        ) => {
          if (method !== "epic.readCloudChatPayload")
            throw new Error(`unexpected ${method}`);
          cloudRequests += 1;
          const image = images.find(
            (candidate) => candidate.hash === params.ref.sha256,
          );
          if (image === undefined) throw new Error("missing test image");
          return Promise.resolve({
            outcome: {
              status: "ok" as const,
              bytesBase64: toBase64ForTest(image.bytes),
              byteLength: image.bytes.byteLength,
            },
          });
        }) as HostRequester<HostRpcRegistry>["request"];
        landingMocks.request.mockImplementation((method) => {
          if (method === "drafts.putBlob")
            return Promise.resolve({ ok: retrying });
          if (method === "epic.create") return Promise.resolve({ roomInfo: null });
          return Promise.resolve({});
        });
        const settled = deferred<boolean>();
        const activeMapSpy = vi.spyOn(mapConcurrency, "mapWithConcurrency");
        mapSpy = activeMapSpy;
        const activeQueryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        queryClient = activeQueryClient;
        const { result } = renderHook(
          () => useLandingComposerActions(useTestPlacementTarget()),
          { wrapper: queryClientWrapper(activeQueryClient) },
        );
        try {
          const mirrorReady = deferred<void>();
          releaseDraftBlobClient = holdRecordingDraftBlobClient({
            hostId: TEST_HOST_ID,
            streamClient: signallingDraftStreamClient(() =>
              mirrorReady.resolve(),
            ),
            timing: undefined,
          });
          await untilAborted(mirrorReady.promise, signal);
          cloudImageRecovery.recordCloudDraftImageSources({
            identity: {
              taskId: "scp_landing",
              chatId: draftId,
              ownerUserId: "user-landing",
            },
            hostId: TEST_HOST_ID,
            client: { request: cloudRequest, requestWithOptions: cloudRequest },
            hashes,
          });
          expect(
            landingMocks.draftBlobRequests.filter(
              (call) => call.method === "drafts.list",
            ),
          ).toHaveLength(1);
          vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
          fakeTimersInstalled = true;
          const sendDeadline = startLandingSendDeadline(Date.now());
          deadline = sendDeadline;
          act(() => {
            result.current.submit({
              draftId,
              editor,
              slashCatalog: null,
              owner: null,
              settled: (dispatched) => settled.resolve(dispatched),
              toolbar: defaultToolbar(),
              deadline: sendDeadline,
            });
          });
          await untilAborted(firstFallbackRead.promise, signal);
          expect(fallbackHashesStarted).toHaveLength(3);
          let fallbackResolution: Promise<unknown> | null = null;
          for (let index = 0; index < activeMapSpy.mock.calls.length; index++) {
            const call = activeMapSpy.mock.calls[index];
            const input = call?.[0];
            if (
              Array.isArray(input) &&
              input.length === hashes.length &&
              hashes.every((hash, hashIndex) => input[hashIndex] === hash)
            ) {
              const mapped = activeMapSpy.mock.results[index];
              if (mapped?.type === "return" && mapped.value instanceof Promise) {
                fallbackResolution = mapped.value;
              }
            }
          }
          if (fallbackResolution === null) {
            throw new Error("expected the real image fallback fan-out promise");
          }
          await untilAborted(
            act(async () => {
              await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
            }),
            signal,
          );
          expect(sendDeadline.signal.aborted).toBe(true);
          expect(await untilAborted(settled.promise, signal)).toBe(false);
          expect(
            draftRuntimeRegistry.getOrHydrate(draftId)?.store.getState()
              .isSubmitting,
          ).toBe(false);

          await untilAborted(
            act(async () => {
              for (const gate of fallbackGates) gate.resolve(undefined);
              await untilAborted(fallbackResolution, signal);
            }),
            signal,
          );
          expect(fallbackHashesStarted).toHaveLength(3);
          expect(
            landingMocks.draftBlobRequests.filter(
              (call) => call.method === "drafts.readBlob",
            ),
          ).toHaveLength(0);
          expect(cloudRequests).toBe(0);
          expect(
            landingMocks.request.mock.calls.filter(
              ([method]) => method === "epic.create",
            ),
          ).toHaveLength(0);
          expect(
            useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === draftId)?.content,
          ).toEqual(editor.getJSON());

          retrying = true;
          imageStoreMocks.getImageBytes.mockImplementation((hash: string) =>
            Promise.resolve(bytesByHash.get(hash)),
          );
          const retryCreateStarted = deferred<void>();
          const retrySettled = deferred<boolean>();
          landingMocks.request.mockImplementation((method) => {
            if (method === "drafts.putBlob") return Promise.resolve({ ok: true });
            if (method === "epic.create") {
              retryCreateStarted.resolve();
              return Promise.resolve({ roomInfo: null });
            }
            return Promise.resolve({});
          });
          act(() => {
            result.current.submit({
              draftId,
              editor,
              slashCatalog: null,
              owner: null,
              settled: (dispatched) => retrySettled.resolve(dispatched),
              toolbar: defaultToolbar(),
            });
          });
          await untilAborted(retryCreateStarted.promise, signal);
          expect(await untilAborted(retrySettled.promise, signal)).toBe(true);
          expect(
            landingMocks.request.mock.calls.filter(
              ([method]) => method === "epic.create",
            ),
          ).toHaveLength(1);
        } finally {
          await testCleanup.run();
        }
      },
    );

    it("uploads an eligible hash then ships a hash-only create on a @1.2 host", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      landingMocks.request.mockImplementation((method) =>
        method === "drafts.putBlob"
          ? Promise.resolve({ ok: true })
          : Promise.resolve({ roomInfo: null }),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForByHashImage("hash-eligible-1", "by hash"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      // Positive control: the upload actually happened, keyed on the blob's
      // own digest, before the create - not a document that silently took the
      // inline arm and passed while proving nothing.
      const putBlobCall = landingMocks.dispatchOptions.find(
        (c) => c.method === "drafts.putBlob",
      );
      if (putBlobCall === undefined) {
        throw new Error("expected a drafts.putBlob dispatch");
      }
      expect(putBlobCall.options).toMatchObject({
        idempotencyKey: "hash-eligible-1",
      });
      expect(attachmentsByHashFromEpicCreate()).toBe(true);
      const sentAttrs = imageAttrsFromEpicCreate();
      expect(sentAttrs.hash).toBe("hash-eligible-1");
      expect(sentAttrs.b64content ?? null).toBeNull();

      queryClient.clear();
    });

    it("stays on the inline path when the host has not negotiated epic.create@1.2", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 1 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForByHashImage("hash-old-host", "inline please"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      expect(
        landingMocks.dispatchOptions.some((c) => c.method === "drafts.putBlob"),
      ).toBe(false);
      expect(attachmentsByHashFromEpicCreate()).toBe(false);
      const sentAttrs = imageAttrsFromEpicCreate();
      expect(sentAttrs.b64content).toBe(HELLO_BASE64);
      // Absent OR explicit null: the rewrite drops the attr (see above).
      expect(sentAttrs.hash ?? null).toBeNull();

      queryClient.clear();
    });

    it("stays on the inline path for a node the preparer did not mark by-hash eligible", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForIneligibleHashImage(
            "hash-ineligible",
            "not eligible",
          ),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      expect(
        landingMocks.dispatchOptions.some((c) => c.method === "drafts.putBlob"),
      ).toBe(false);
      expect(attachmentsByHashFromEpicCreate()).toBe(false);
      const sentAttrs = imageAttrsFromEpicCreate();
      expect(sentAttrs.b64content).toBe(HELLO_BASE64);

      queryClient.clear();
    });

    it("inlines only the unconfirmed hash and keeps the confirmed one hash-only (mixed document)", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      // "confirmed" has local bytes and acks; "unconfirmed" has local bytes
      // (so the inline fallback can still fill it in) but the host digest-
      // mismatches its upload - the case `confirmAttachmentsByHash` diffs
      // against the ack, not the upload attempt, to catch.
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      landingMocks.request.mockImplementation((method, payload) => {
        if (method === "drafts.putBlob") {
          const body = payload as { readonly sha256: string };
          return Promise.resolve({ ok: body.sha256 === "hash-confirmed" });
        }
        return Promise.resolve({ roomInfo: null });
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForTwoByHashImages(
            "hash-confirmed",
            "hash-unconfirmed",
            "mixed",
          ),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      expect(attachmentsByHashFromEpicCreate()).toBe(true);
      const call = landingMocks.request.mock.calls.find(
        (entry) => entry[0] === "epic.create",
      );
      if (call === undefined) throw new Error("expected an epic.create call");
      const allAttrs = allImageAttrsFromEpicCreatePayload(call[1]);
      expect(allAttrs).toHaveLength(2);
      const confirmedAttrs = allAttrs.find(
        (attrs) => attrs.hash === "hash-confirmed",
      );
      const unconfirmedAttrs = allAttrs.find(
        (attrs) => attrs.b64content === HELLO_BASE64,
      );
      if (confirmedAttrs === undefined || unconfirmedAttrs === undefined) {
        throw new Error("expected one hash-only and one inlined node");
      }
      expect(confirmedAttrs.b64content ?? null).toBeNull();
      // Absent OR explicit null: the rewrite drops the attr (see above).
      expect(unconfirmedAttrs.hash ?? null).toBeNull();

      queryClient.clear();
    });

    it("refuses over the per-message hash cap with a toast, before uploading anything", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForManyByHashImages(33),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith("Too many images to attach.", {
          description:
            "A single message can carry at most 32 images. Remove some and try again.",
        });
      });
      expect(
        landingMocks.dispatchOptions.some((c) => c.method === "drafts.putBlob"),
      ).toBe(false);
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(false);

      queryClient.clear();
    });

    it("reports isPending while the by-hash upload is in flight and clears it after", async () => {
      setSingleWorkspace();
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(HELLO_BYTES);
      const putBlobGate = deferred<unknown>();
      landingMocks.request.mockImplementation((method) =>
        method === "drafts.putBlob"
          ? putBlobGate.promise
          : Promise.resolve({ roomInfo: null }),
      );
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      expect(result.current.isPending).toBe(false);
      act(() => {
        result.current.submit({
          draftId: null,
          editor: editorHandleForByHashImage("hash-pending", "pending"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
        });
      });

      await waitFor(() => {
        expect(result.current.isPending).toBe(true);
      });
      expect(
        landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
      ).toBe(false);

      await act(async () => {
        putBlobGate.resolve({ ok: true });
        await putBlobGate.promise;
      });

      await waitFor(() => {
        expect(
          landingMocks.request.mock.calls.some((c) => c[0] === "epic.create"),
        ).toBe(true);
      });
      await waitFor(() => {
        expect(result.current.isPending).toBe(false);
      });

      queryClient.clear();
    });
  });

  it("keeps a stamped repair from uploading late bytes after deadline or Clear", async ({ signal }) => {
    const session = new DesktopStateTestAuthSession();
    session.set({
      status: "signed-in",
      token: "test-token",
      profile: {
        userId: "user-landing",
        userName: "U",
        email: "u@example.com",
      },
      credentialVersion: 0,
    });
    const preferenceWork = DesktopStateTestMain.createWithSession(session);
    const preferenceMain = await untilAborted(preferenceWork, signal).catch((error: unknown) => {
      void preferenceWork.then((late) => late.close(), () => undefined).catch(() => undefined);
      throw error;
    });
    let desktop: LandingSendsTestMain | null = null;
    let stopAccountEdge: (() => void) | null = null;
    let stopAccountWatch: (() => void) | null = null;
    let stopDriver: (() => void) | null = null;
    let stopStampWatch: (() => void) | null = null;
    let stopMutationWatch: (() => void) | null = null;
    let deadline: LandingSendDeadline | null = null;
    let unmount: (() => void) | null = null;
    const accountInstalled = deferred<void>();
    let repairReadStarted = deferred<void>();
    let lateBytes = deferred<Uint8Array | undefined>();
    const lookupStarted = deferred<void>();
    const releaseLookup = deferred<void>();
    const driverSettled = deferred<void>();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    function watchCreateError(epicId: string): Promise<void> {
      const matches = queryClient.getMutationCache().getAll().filter(
        (mutation) => epicIdFromCreateEpicPayload(mutation.state.variables) === epicId,
      );
      expect(matches).toHaveLength(1);
      const mutation = matches[0];
      if (mutation === undefined || mutation.state.status !== "pending")
        throw new Error("expected the matching create mutation to be pending");
      const finished = deferred<void>();
      stopMutationWatch?.();
      stopMutationWatch = queryClient.getMutationCache().subscribe((event) => {
        if (event.type === "updated" && event.mutation === mutation && event.action.type === "error")
          finished.resolve();
      });
      return finished.promise;
    }
    let cleanupPromise: Promise<void> | null = null;
    const cleanup = (): Promise<void> => {
      if (cleanupPromise !== null) return cleanupPromise;
      cleanupPromise = (async () => {
        deadline?.expire();
        stopMutationWatch?.();
        releaseLookup.resolve();
        lateBytes.resolve(undefined);
        stopDriver?.();
        stopStampWatch?.();
        stopAccountEdge?.();
        stopAccountWatch?.();
        unmount?.();
        deadline?.stop();
        queryClient.clear();
        setLandingDraftDesktopProjectionBridge(null);
        vi.useRealTimers();
        await desktop?.remove();
        await preferenceMain.close();
      })();
      return cleanupPromise;
    };
    onTestFinished(cleanup);
    try {
      await untilAborted(openDesktopPreferences(preferenceMain.bridge), signal);
      stopAccountWatch = subscribeAccountPreferences(() => {
        if (installedAccountPreferences() === "user-landing")
          accountInstalled.resolve();
      });
      stopAccountEdge = startAccountPreferenceEdge({
        onLaterEdge: () => undefined,
      });
      if (installedAccountPreferences() === "user-landing")
        accountInstalled.resolve();
      await untilAborted(accountInstalled.promise, signal);

      const desktopWork = LandingSendsTestMain.attachWithDraftAccount(
        preferenceMain.service,
        preferenceMain.directory,
        new ManualSendsClock(),
        session,
      );
      desktop = await untilAborted(desktopWork, signal).catch((error: unknown) => {
        void desktopWork.then((late) => late.remove(), () => undefined).catch(() => undefined);
        throw error;
      });
      const origin = desktop.openWindow("origin");
      const sibling = desktop.openWindow("deadline-driver");
      installDesktopLandingSends(origin.landingSends);
      setLandingDraftDesktopProjectionBridge(
        createDesktopPerWindowProjectionBridge({
          update: origin.updateWindowState,
        }),
      );
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);

      recordNegotiatedHostManifest(TEST_HOST_ID, {
        "epic.create": { major: 1, minor: 2 },
      });
      const draftId = useLandingDraftStore
        .getState()
        .createDraftWithId("draft-repair-held-deadline", null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, jsonContentForPrompt("keep this draft"), null);
      await untilAborted(flushLandingDraftProjection(), signal);

      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pressedAt = Date.now() - HELD_LANDING_SEND_DEADLINE_MS + 1_000;
      const sendDeadline = startLandingSendDeadline(pressedAt);
      deadline = sendDeadline;
      let epicCreateCalls = 0;
      let imageReads = 0;
      const lookedUpEpicIds: string[] = [];
      imageStoreMocks.getImageBytes.mockImplementation(() => {
        imageReads += 1;
        if (epicCreateCalls === 0) return Promise.resolve(HELLO_BYTES);
        repairReadStarted.resolve();
        return lateBytes.promise;
      });
      landingMocks.request.mockImplementation((method) => {
        if (method === "drafts.putBlob") return Promise.resolve({ ok: true });
        if (method === "epic.create") {
          epicCreateCalls += 1;
          return Promise.resolve({
            roomInfo: null,
            refusal: {
              kind: "missing-attachment-bytes",
              message: "The image bytes are missing.",
              remedy: "Re-upload the image and try again.",
            },
          });
        }
        return Promise.resolve({});
      });

      const rendered = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      unmount = rendered.unmount;
      act(() => {
        rendered.result.current.submit({
          draftId,
          editor: editorHandleForByHashImage("hash-repair-held", "keep this draft"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
          deadline: sendDeadline,
        });
      });
      await untilAborted(repairReadStarted.promise, signal);
      expect(desktop.stamps()[draftId]).toBeDefined();
      const { epicId } = foldedCreateIds();
      const mutationFinished = watchCreateError(epicId);
      expect(epicCreateCalls).toBe(1);
      expect(imageReads).toBeGreaterThan(1);

      installDesktopLandingSends(sibling.landingSends);
      const stampWatch = sibling.landingSends.onChange((view) => {
        if (view?.stamps[draftId] === undefined) driverSettled.resolve();
      });
      stopStampWatch = () => stampWatch.dispose();
      const lookup = (async (
        _method: string,
        params: { readonly taskIds: readonly string[] },
      ) => {
        lookupStarted.resolve();
        lookedUpEpicIds.push(...params.taskIds);
        await releaseLookup.promise;
        return {
          tasks: Object.fromEntries(
            params.taskIds.map((taskId) => [
              taskId,
              { status: "confirmed-absent" },
            ]),
          ),
        };
      }) as HostRequester<HostRpcRegistry>["request"];
      stopDriver = startHeldLandingSends({
        windowStartedAt: pressedAt,
        clientFor: (hostId) =>
          hostId === TEST_HOST_ID
            ? {
                request: lookup,
                requestWithSignal: lookup as HeldLandingSendClient["requestWithSignal"],
              }
            : null,
      });

      await untilAborted(vi.advanceTimersByTimeAsync(1_000), signal);
      await untilAborted(lookupStarted.promise, signal);
      expect(sendDeadline.signal.aborted).toBe(true);
      expect(lookedUpEpicIds).toContain(epicId);
      await act(async () => {
        await untilAborted(mutationFinished, signal);
        await untilAborted(vi.advanceTimersByTimeAsync(1), signal);
      });
      expect(rendered.result.current.isPending).toBe(false);
      expect(desktop.stamps()[draftId]).toBeDefined();
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
      ).toHaveLength(1);
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "drafts.putBlob"),
      ).toHaveLength(1);
      expect(toast.error).not.toHaveBeenCalled();

      lateBytes.resolve(HELLO_BYTES);
      await untilAborted(lateBytes.promise, signal);
      await Promise.resolve();
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
      ).toHaveLength(1);
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "drafts.putBlob"),
      ).toHaveLength(1);

      releaseLookup.resolve();
      await untilAborted(driverSettled.promise, signal);
      expect(toast.error).toHaveBeenCalledOnce();
      expect(toast.error).toHaveBeenCalledWith("Couldn't create task.");
      expect(desktop.stamps()[draftId]).toBeUndefined();
      expect(
        useLandingDraftStore.getState().drafts.some((draft) => draft.id === draftId),
      ).toBe(true);

      sendDeadline.stop();
      const clearDraftId = useLandingDraftStore
        .getState()
        .createDraftWithId("draft-repair-clear-lifetime", null);
      useLandingDraftStore
        .getState()
        .setDraftContent(
          clearDraftId,
          jsonContentForPrompt("clear this draft"),
          null,
        );
      const clearProjection = flushLandingDraftProjection();
      await untilAborted(
        Promise.all([desktop.disk.flush(), clearProjection]),
        signal,
      );
      installDesktopLandingSends(origin.landingSends);
      setLandingDraftDesktopProjectionBridge(
        createDesktopPerWindowProjectionBridge({
          update: origin.updateWindowState,
        }),
      );
      applyLandingDraftDesktopProjection(origin.firstSnapshot());
      origin.onSnapshot(applyLandingDraftDesktopProjection);

      const clearDeadline = startLandingSendDeadline(Date.now());
      deadline = clearDeadline;
      repairReadStarted = deferred<void>();
      lateBytes = deferred<Uint8Array | undefined>();
      epicCreateCalls = 0;
      imageReads = 0;
      act(() => {
        rendered.result.current.submit({
          draftId: clearDraftId,
          editor: editorHandleForByHashImage("hash-repair-clear", "clear this draft"),
          slashCatalog: null,
          owner: null,
          settled: null,
          toolbar: defaultToolbar(),
          deadline: clearDeadline,
        });
      });
      await untilAborted(repairReadStarted.promise, signal);
      expect(desktop.stamps()[clearDraftId]).toBeDefined();
      const clearCreateCall = landingMocks.request.mock.calls.filter(
        (call) => call[0] === "epic.create",
      ).at(-1);
      const clearEpicId = epicIdFromCreateEpicPayload(clearCreateCall?.[1]);
      if (clearEpicId === null) throw new Error("expected Clear create id");
      const clearMutationFinished = watchCreateError(clearEpicId);
      expect(clearDeadline.signal.aborted).toBe(false);

      const clearResult = await untilAborted(requestDesktopClear(), signal);
      if (clearResult === null)
        throw new Error("expected the real desktop Clear reply");
      act(() => applyDesktopClear(clearResult));
      await act(async () => {
        await untilAborted(clearMutationFinished, signal);
        await untilAborted(vi.advanceTimersByTimeAsync(1), signal);
      });
      expect(rendered.result.current.isPending).toBe(false);
      expect(clearDeadline.signal.aborted).toBe(false);
      expect(clearResult.revision).toBeGreaterThan(0);
      expect(desktop.stamps()[clearDraftId]).toBeUndefined();
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
      ).toHaveLength(2);
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "drafts.putBlob"),
      ).toHaveLength(2);
      expect(toast.error).toHaveBeenCalledOnce();

      lateBytes.resolve(HELLO_BYTES);
      await untilAborted(lateBytes.promise, signal);
      await Promise.resolve();
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "epic.create"),
      ).toHaveLength(2);
      expect(
        landingMocks.request.mock.calls.filter((call) => call[0] === "drafts.putBlob"),
      ).toHaveLength(2);
      expect(toast.error).toHaveBeenCalledOnce();
    } finally {
      await cleanup();
    }
  });
});

function editorHandleForHashImage(
  hash: string,
  prompt: string,
): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              hash,
              mimeType: "image/png",
              size: 5,
            },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  return {
    ...editorHandleForPrompt(prompt),
    getJSON: () => content,
  };
}

// A hash-only image node the preparer marked `byHashEligible: true` - the
// shape `planAttachmentsByHash` needs to route a node into `eligible` rather
// than `ineligible`.
function editorHandleForByHashImage(
  hash: string,
  prompt: string,
): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              hash,
              mimeType: "image/png",
              size: 5,
              byHashEligible: true,
            },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  return {
    ...editorHandleForPrompt(prompt),
    getJSON: () => content,
  };
}

// Same shape as {@link editorHandleForHashImage} - `byHashEligible` absent,
// which `imageAttachmentByHashEligible` reads as ineligible - so the gate's
// "at least one eligible node" condition is deliberately unmet.
function editorHandleForIneligibleHashImage(
  hash: string,
  prompt: string,
): ComposerPromptEditorHandle {
  return editorHandleForHashImage(hash, prompt);
}

function editorHandleForTwoByHashImages(
  hashA: string,
  hashB: string,
  prompt: string,
): ComposerPromptEditorHandle {
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-a",
              fileName: "a.png",
              hash: hashA,
              mimeType: "image/png",
              size: 5,
              byHashEligible: true,
            },
          },
          {
            type: "imageAttachment",
            attrs: {
              id: "img-b",
              fileName: "b.png",
              hash: hashB,
              mimeType: "image/png",
              size: 5,
              byHashEligible: true,
            },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  return {
    ...editorHandleForPrompt(prompt),
    getJSON: () => content,
  };
}

function editorHandleForManyByHashImages(
  count: number,
): ComposerPromptEditorHandle {
  const imageNodes: JsonContent[] = [];
  for (let i = 0; i < count; i++) {
    imageNodes.push({
      type: "imageAttachment",
      attrs: {
        id: `img-${String(i)}`,
        fileName: `shot-${String(i)}.png`,
        hash: `hash-cap-${String(i)}`,
        mimeType: "image/png",
        size: 5,
        byHashEligible: true,
      },
    });
  }
  const content: JsonContent = {
    type: "doc",
    content: [{ type: "paragraph", content: imageNodes }],
  };
  return {
    ...editorHandleForPrompt(""),
    getJSON: () => content,
  };
}

interface TestHashImage {
  readonly hash: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

interface CloudImageReply {
  readonly outcome: {
    readonly status: "ok";
    readonly bytesBase64: string;
    readonly byteLength: number;
  };
}

function registerTestCleanup(): {
  set(cleanup: () => void | Promise<void>): void;
  run(): Promise<void>;
} {
  let cleanup: () => void | Promise<void> = () => undefined;
  let finished: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (finished !== null) return finished;
    finished = Promise.resolve().then(cleanup);
    return finished;
  };
  onTestFinished(run);
  return {
    set(nextCleanup) {
      cleanup = nextCleanup;
    },
    run,
  };
}

async function makeTestImageSet(count: number): Promise<readonly TestHashImage[]> {
  const images: TestHashImage[] = [];
  for (let index = 0; index < count; index++) {
    const bytes = new Uint8Array([
      31 + index,
      73 + index * 3,
      109 + index * 5,
      151 + index * 7,
    ]);
    images.push({ hash: await sha256HexForTest(bytes), bytes });
  }
  return images;
}

async function sha256HexForTest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64ForTest(bytes: Uint8Array<ArrayBuffer>): string {
  return btoa(String.fromCharCode(...bytes));
}

function jsonContentForHashImage(hash: string, prompt: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `img-${hash.slice(0, 8)}`,
              fileName: "recovered.png",
              hash,
              b64content: null,
              mimeType: "image/png",
              size: 4,
            },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
}

function editorHandleForManyHashImages(
  images: readonly TestHashImage[],
  byHashEligible: boolean,
  prompt: string,
): ComposerPromptEditorHandle {
  const imageNodes: JsonContent[] = images.map((image, index) => ({
    type: "imageAttachment",
    attrs: {
      id: `img-expired-${String(index)}`,
      fileName: `expired-${String(index)}.png`,
      hash: image.hash,
      mimeType: "image/png",
      size: image.bytes.byteLength,
      ...(byHashEligible ? { byHashEligible: true } : {}),
    },
  }));
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [...imageNodes, { type: "text", text: prompt }],
      },
    ],
  };
  return {
    ...editorHandleForPrompt(prompt),
    getJSON: () => content,
  };
}

function findImageNode(node: JsonContent): JsonContent | null {
  if (node.type === "imageAttachment") return node;
  for (const child of node.content ?? []) {
    const found = findImageNode(child);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The handoff's image node, which is HASH-ONLY by design.
 *
 * This helper used to be read as "the canonical source of the submitted
 * content". It is not, and has not been since the composer went hash-first:
 * `finalizeSubmission` builds the handoff entry from `hashOnlyContent` and the
 * wire payload from `resolvedContent`, deliberately, because the handoff is
 * PERSISTED - keeping base64 out of it is what keeps it out of `localStorage`,
 * and the hash is what lets the entry root those bytes against the image GC
 * until the resend inlines them itself. A case about re-inlined BYTES reads
 * {@link imageAttrsFromEpicCreate}; this one is for asserting the hash.
 */
function handoffImageNode(): JsonContent {
  const handoffs = Object.values(
    useInitialChatHandoffStore.getState().handoffs,
  );
  if (handoffs.length !== 1) {
    throw new Error(`expected exactly one handoff, got ${handoffs.length}`);
  }
  const imageNode = findImageNode(handoffs[0].content);
  if (imageNode === null) throw new Error("expected an image node in content");
  return imageNode;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The image attrs on the document `epic.create` actually carried - the only
 * place the re-inlined bytes exist. Walked from `unknown` rather than typed,
 * because the request mock is `(method: string, payload: unknown)`; each step
 * throws with what was missing so a shape change reads as a shape change
 * rather than as `undefined`.
 */
function imageAttrsFromEpicCreate(): Readonly<Record<string, unknown>> {
  const call = landingMocks.request.mock.calls.find(
    (entry) => entry[0] === "epic.create",
  );
  if (call === undefined) throw new Error("expected an epic.create call");
  const payload = call[1];
  if (!isRecord(payload))
    throw new Error("epic.create payload is not an object");
  const chat = payload.chat;
  if (!isRecord(chat)) throw new Error("epic.create carried no chat");
  const initialMessage = chat.initialMessage;
  if (!isRecord(initialMessage)) {
    throw new Error("epic.create carried no initialMessage");
  }
  const attrs = findImageAttrs(initialMessage.content);
  if (attrs === null) {
    throw new Error("expected an image node on the epic.create content");
  }
  return attrs;
}

function findImageAttrs(
  value: unknown,
): Readonly<Record<string, unknown>> | null {
  if (!isRecord(value)) return null;
  if (value.type === "imageAttachment" && isRecord(value.attrs)) {
    return value.attrs;
  }
  const content = value.content;
  if (!Array.isArray(content)) return null;
  for (const child of content) {
    const found = findImageAttrs(child);
    if (found !== null) return found;
  }
  return null;
}

// All image nodes' attrs on a raw `epic.create` payload, for a mixed
// document carrying more than one - {@link imageAttrsFromEpicCreate} only
// finds the first.
function allImageAttrsFromEpicCreatePayload(
  payload: unknown,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  const found: Array<Readonly<Record<string, unknown>>> = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    if (!isRecord(value)) return;
    if (value.type === "imageAttachment" && isRecord(value.attrs)) {
      found.push(value.attrs);
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(payload);
  return found;
}

// The wire-level `attachmentsByHash` flag on the dispatched `epic.create` -
// absent reads as `false`, matching the spread-only-when-true encoding
// `finalizeSubmission` writes it with.
function attachmentsByHashFromEpicCreate(): boolean {
  const call = landingMocks.request.mock.calls.find(
    (entry) => entry[0] === "epic.create",
  );
  if (call === undefined) throw new Error("expected an epic.create call");
  const payload = call[1];
  if (!isRecord(payload))
    throw new Error("epic.create payload is not an object");
  const chat = payload.chat;
  if (!isRecord(chat)) throw new Error("epic.create carried no chat");
  const initialMessage = chat.initialMessage;
  if (!isRecord(initialMessage)) {
    throw new Error("epic.create carried no initialMessage");
  }
  return initialMessage.attachmentsByHash === true;
}

const HELLO_BYTES = new Uint8Array([104, 101, 108, 108, 111]);
const HELLO_BASE64 = "aGVsbG8=";
// The real SHA-256 of `HELLO_BYTES` ("hello"), which recovery verifies.
const HELLO_HASH =
  "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

function setSingleWorkspace(): void {
  setWorkspace(WORKSPACE_PATH, "traycer");
}

function setWorkspace(path: string, name: string): void {
  setGlobalWorkspaceFolders({
    folders: [path],
    folderInfoByPath: {
      [path]: {
        path,
        name,
        repoIdentifier: { owner: "traycerai", repo: name },
        hostId: TEST_HOST_ID,
      },
    },
  });
}

// Typed as the real store item so a change to the split shape (a renamed
// `routeBackingSide`, say) fails these fixtures instead of letting them keep
// compiling against a layout contract that no longer exists.
function splitItem(
  id: string,
  left: { readonly kind: "draft"; readonly id: string },
  right: { readonly kind: "draft"; readonly id: string },
  focusedSide: "left" | "right",
): SplitStripItem {
  return {
    kind: "split" as const,
    id,
    left: { kind: "tab" as const, ref: left },
    right: { kind: "tab" as const, ref: right },
    focusedSide,
    routeBackingSide: focusedSide,
    leftRatio: 0.5,
  };
}

function worktreeIntentFor(workspacePath: string, branchName: string) {
  return {
    entries: [
      {
        kind: "worktree" as const,
        scripts: null,
        workspacePath,
        repoIdentifier: { owner: "traycerai", repo: "traycer" },
        isPrimary: true,
        branch: {
          type: "new" as const,
          name: branchName,
          source: "main",
          carryUncommittedChanges: false,
        },
      },
    ],
  };
}
