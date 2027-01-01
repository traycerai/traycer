import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  INITIAL_HANDOFF_CONTENT,
  INITIAL_HANDOFF_SETTINGS,
  PENDING_DRAFT_CONTENT,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  SEED,
  SESSION_SETTINGS,
  SETUP_BUILD_LOG,
  chatHarness,
  chatStarterRecord,
  chatTileTestTree,
  composerProvidersTestState,
  deliverBlockEvent,
  deliveredA2aUserMessage,
  dockChat,
  emitChatSnapshot,
  emitChatSnapshotWithMessages,
  getButtonByAriaLabel,
  getButtonContainingText,
  harness,
  hostUserMessage,
  installChatTileSuiteHooks,
  installSignedOutCodexAccounts,
  loadingSurfaceTestState,
  nextStepsAssistantMessage,
  pasteInlineEditText,
  planAssistantMessage,
  queryButtonByAriaLabel,
  renderChatTile,
  renderSwitchableChatTile,
  runningActiveTurn,
  setupAsk,
  setupProposalAssistantMessage,
  signedOutTerminalProvider,
  stageChatWorktreeDraft,
  streamingAssistantMessage,
  streamingInterviewAssistantMessage,
  toastTexts,
  waitForChatTileLoaded,
  workspaceRpcTestState,
  workspaceSelectorTestState,
  AGENT_PROSE,
  AUTO_SESSION_SETTINGS,
  BLANK_CHAT,
  EDIT_IMAGE_BYTES,
  EDIT_IMAGE_HASH,
  IMPORTED_SOURCE_PROVIDER,
  MOBILE_SEND_IMAGE_DRAFT,
  MOBILE_SEND_IMAGE_HASH,
  UPDATED_QUEUE_SETTINGS,
  approvalState,
  assistant,
  chatImportedEvent,
  chooseOwnMessageAction,
  codexModelWithRunOptions,
  draftImageResolverTestState,
  environmentHostReadTestState,
  getComposerToolbarLeftGroup,
  harnessCatalogRow,
  harnessCatalogTestState,
  hostUserMessageWithImage,
  installResolvedToolbarCatalog,
  measureFreeImageBytes,
  modelCatalogRow,
  openHydratedChat,
  pendingTodoIconSpy,
  pickSignedOutLocalCodexAccount,
  proseAssistantMessage,
  publishClaudeInstall,
  queuedBeforeFirstTurn,
  registerWaitingChatHandoff,
  replaceCodexModels,
  runningBashAssistantMessage,
  runningShellOnProject,
  seedTypedDraft,
  sendDraft,
  sendToPersonAssistantMessage,
  signedInTerminalCodex,
  skillNextStepsAssistantMessage,
  stoppingActiveTurn,
  testWorktreeBinding,
  trustedMarkupSpy,
  viewport,
} from "./chat-tile-test-support";
import { cloneChatOnHostSwitch } from "@/lib/commands/actions/clone-chat-on-host-switch";
import { createCloneSettingsReader } from "@/lib/commands/actions/clone-settings-read";
import { listedCloneComputer } from "../renderers/__tests__/listed-clone-wire-test-support";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import { createChatRequestSchemaV16 } from "@traycer/protocol/host/epic/unary-schemas";

import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  type ChatQueuedItem,
  type ChatAccumulatedFileChange,
  type ChatActiveTurn,
  type ChatApprovalState,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  cleanup,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { QueryClient } from "@tanstack/react-query";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { type ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { type Message } from "@traycer/protocol/persistence/epic/schemas";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  recordNegotiatedHostMethods,
  recordNegotiatedHostManifest,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { __chainCountForTests } from "@/lib/chats/chat-run-settings-write-queue";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { type ImageBytes } from "@/lib/attachments/image-bytes";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import * as landingSends from "@/lib/persist/landing-sends-port";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { type EpicHarnessSeed } from "./test-epic-session-harness";
import { type ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  type WorktreeBinding,
  type WorktreeFolderIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { type ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import {
  type ChatKind,
  type CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { drawQueueAsRows } from "./queue-rows-test-support";

describe("<ChatTile />", () => {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);

  describe("the workspace selector's owner-active guard", () => {
    function sendFromComposer(): void {
      const sendButton = screen.getByRole("button", { name: "Send" });
      fireEvent.click(sendButton);
    }

    it("is idle on an idle chat", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });

    it("reports a turn from Enter, before any host frame answers the send", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      sendFromComposer();

      expect(chatHarness.sent).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(true);
    });

    describe("a docked send the host queues", () => {
      async function mountDocked() {
        renderChatTile();
        await waitForChatTileLoaded();
        act(() => {
          chatHarness.callbacks().onTurnStateChanged({
            kind: "turnStateChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            runStatus: "idle",
            activeTurn: null,
            turnInProgress: false,
            sendWouldQueue: true,
          });
        });
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          CHAT_ARTIFACT.id,
          HOST_ID,
        );
        if (handle === null) throw new Error("expected chat session handle");
        act(() => {
          handle.store.getState().sendMessage({
            content: sendable(PENDING_DRAFT_CONTENT),
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
        const frame = chatHarness.sent.at(-1);
        if (frame === undefined || frame.kind !== "send") {
          throw new Error("expected a send frame");
        }
        const item: ChatQueuedItem = {
          kind: "prompt",
          queueItemId: `queue-${frame.messageId}`,
          messageId: frame.messageId,
          message: {
            kind: "user",
            content: PENDING_DRAFT_CONTENT,
            browserAnnotations: [],
          },
          sender: frame.sender,
          settings: frame.settings,
          accountContext: frame.accountContext,
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        };
        const emitQueue = (items: ReadonlyArray<ChatQueuedItem>): void => {
          act(() => {
            chatHarness.callbacks().onQueueChanged({
              kind: "queueChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              queue: { status: "running", items: [...items] },
            });
          });
        };
        return { handle, item, emitQueue };
      }

      it("stays owner-active while only the draining carry holds the prompt, with no turn named", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        emitQueue([]);
        const state = handle.store.getState();
        expect(state.drainingQueueItems?.length).toBe(1);
        expect(state.queue.items).toEqual([]);
        expect(state.runStatus).toBe("idle");
        expect(state.pendingTurn).toBeNull();
        expect(state.activeTurn).toBeNull();
        expect(state.queueTurnContinuity ?? false).toBe(false);

        await waitFor(() => {
          expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
        });
      });

      it("is not owner-active for a raw queued prompt parked in the dock with no carry", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        expect(handle.store.getState().drainingQueueItems ?? []).toEqual([]);
        expect(handle.store.getState().pendingTurn).toBeNull();
        await advanceLegendListTime(0);

        expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      });
    });

    it("stays locked for visible background work with no turn, without claiming a turn", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: null,
          turnInProgress: false,
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });
  });

  it("seeds settings-less composers from the initial permission mode before remembered settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual({
      ...QUEUED_SETTINGS,
      permissionMode: "full_access",
    });
  });

  it("keeps the remembered composer settings when the row has no initial mode", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store
      .getState()
      .applyChatRecords([chatStarterRecord(null)], null);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      QUEUED_SETTINGS,
    );
  });

  it("uses persisted chat settings ahead of an initial permission mode", async () => {
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      SESSION_SETTINGS,
    );
  });

  it("still asks for sign-in for a blank chat's signed-out default", async () => {
    installResolvedToolbarCatalog();
    composerProvidersTestState.providers = [
      signedOutTerminalProvider("codex", []),
    ];
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);
    await openHydratedChat(BLANK_CHAT);
    expect(screen.getByText(/Sign in to Codex/)).toBeTruthy();
  });

  it("asks for no folder control beside the composer in the assistant task", async () => {
    assistant.task = true;

    renderChatTile();
    await waitForChatTileLoaded();

    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-folderless"),
    ).toBe("true");
  });

  it("does not mount unresolved controls when switching back to a warm chat", async () => {
    const rendered = renderSwitchableChatTile();
    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);

    rendered.setChatVisible(false);
    loadingSurfaceTestState.unresolvedWorkspaceRenderCount = 0;
    rendered.setChatVisible(true);

    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  it.each([
    {
      chat: "a blank chat",
      settings: null,
      messages: [],
      queueItems: [],
      sentProfileId: "profile-work",
    },
    {
      chat: "a chat with a transcript",
      settings: null,
      messages: [hostUserMessage()],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a blank chat with its own settings",
      settings: QUEUED_SETTINGS,
      messages: [],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a chat with a queued prompt",
      settings: null,
      messages: [],
      queueItems: [queuedBeforeFirstTurn],
      sentProfileId: null,
    },
  ])(
    "sends from $chat on a signed-out Terminal login with account $sentProfileId",
    async ({ settings, messages, queueItems, sentProfileId }) => {
      installSignedOutCodexAccounts();

      await openHydratedChat({ settings, messages, queueItems });

      const sent = await sendDraft();
      expect(sent.harnessId).toBe("codex");
      expect(sent.profileId).toBe(sentProfileId);
    },
  );

  it.each(["epic", "global"] as const)(
    "a blank chat takes the picked account over the one in the %s last-run settings, keeping its model and effort",
    async (tier) => {
      installSignedOutCodexAccounts();
      const lastRun: ChatRunSettings = {
        ...QUEUED_SETTINGS,
        reasoningEffort: "high",
        profileId: "profile-work",
      };
      const runSettings = useComposerRunSettingsStore.getState();
      if (tier === "epic") {
        runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
      } else {
        runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
      }
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(HOST_ID, "codex", "profile-home");
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("codex", "profile-home");

      await openHydratedChat(BLANK_CHAT);

      expect(await sendDraft()).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        reasoningEffort: "high",
        profileId: "profile-home",
      });
    },
  );

  it("sends the first message of an unnamed Traycer clone on the viewer's default", async () => {
    const viewer = "owner-1";
    const preferences = boundAccountPreferences();
    const target = listedCloneComputer(HOST_ID, viewer);
    const queryClient = new QueryClient();
    bindAccountPreferences({ accountId: viewer, legacyEmail: null });
    onTestFinished(() => {
      useComposerRunSettingsStore.getState().resetForTests();
      queryClient.clear();
      target.requester.dispose();
      target.spine.dispose();
      bindAccountPreferences(preferences);
    });
    const source = {
      owner: "another-person",
      settings: {
        ...QUEUED_SETTINGS,
        harnessId: "traycer" as const,
        profileId: "traycer:team:" + birch.teamId,
      },
    };
    // The viewer has also used that model on Birch, but now picks Atlas.
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(target.hostId, source.settings, 1);
    installPayers(HOST_ID, birch);
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("traycer", "traycer:team:team-a");
    installResolvedToolbarCatalog();
    harnessCatalogTestState.harnesses = [
      {
        ...harnessCatalogRow({
          id: "traycer",
          supportedPermissionModes: ["supervised"],
        }),
        models: [modelCatalogRow("traycer", "queued-model")],
      },
    ];
    composerProvidersTestState.traycerProfileScope = "personal-and-seats";
    composerProvidersTestState.providers = [];
    const stop = new AbortController();
    const done = Promise.withResolvers<void>();
    const cancel = cloneChatOnHostSwitch({
      epicId: EPIC_ID,
      tabId: "tab-1",
      sourceChatId: "source",
      sourceOwnerUserId: source.owner,
      sourceHostId: "source-host",
      sourceTitle: "Build",
      targetHostId: target.hostId,
      directory: target.directory,
      // With the source offline the listing reveals only its harness.
      readRetryTuple: () => Promise.reject(new Error("Source offline")),
      listedFallback: {
        harnessSummary: source.settings.harnessId,
        viewer: { userId: viewer, generation: currentViewerGeneration() },
        queryClient,
        onDefaults: vi.fn(),
      },
      sourceReadDeadline: { signal: stop.signal, expiresAt: Infinity },
      readCloneHostSettings: createCloneSettingsReader(
        queryClient,
        viewer,
        stop.signal,
      ),
      signInUnchanged: () => true,
      globalClient: target.spine,
      createChat: (request, callbacks) => {
        void target.requester
          .request("epic.createChat", createChatRequestSchemaV16.parse(request))
          .then(callbacks.onSuccess, callbacks.onError);
      },
      onProfileFallbackToAmbient: vi.fn(),
      onPermissionModeUnsupported: vi.fn(),
      onHistoryUnavailable: vi.fn(),
      onCloneCreated: () => done.resolve(),
      onCloneFailed: () => done.reject(new Error("clone refused")),
      navigateNestedFocus: null,
    });
    onTestFinished(() => {
      cancel();
      stop.abort();
    });
    await done.promise;
    expect(target.requests).toHaveLength(2);
    const { settings } = createChatRequestSchemaV16.parse(target.requests[1]);
    expect(settings).toMatchObject({
      harnessId: "traycer",
      model: "queued-model",
    });
    if (!settings) throw new Error("Missing clone settings");
    await openHydratedChat({ ...BLANK_CHAT, settings });
    await sendDraft();
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toMatchObject([
      {
        settings: { harnessId: "traycer", profileId: "traycer:team:team-a" },
        accountContext: atlas,
      },
    ]);
    expect(settings.profileId).toBeNull();
  });

  it("sends a blank chat with its saved Work account when Terminal is signed in", async () => {
    installResolvedToolbarCatalog();
    composerProvidersTestState.providers = [signedInTerminalCodex()];
    const saved = {
      ...QUEUED_SETTINGS,
      reasoningEffort: "high",
      profileId: "profile-work",
    };
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, saved, 1);

    await openHydratedChat(BLANK_CHAT);

    expect(await sendDraft()).toMatchObject(saved);
  });

  it("an unedited blank chat returns to Terminal when it signs in, saving nothing", async () => {
    installSignedOutCodexAccounts();
    // A model the catalog lists: a healed one is only shown, never saved.
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );

    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    await waitFor(() =>
      expect(
        getFocusedComposerControls()?.catalogSelection.profileId,
      ).toBeNull(),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect((await sendDraft()).profileId).toBeNull();
  });

  function refuseFirstDesktopTrack() {
    vi.spyOn(landingSends, "desktopLandingSends").mockReturnValue(true);
    return vi
      .spyOn(landingSends, "trackDesktopChatDraftSend")
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
  }

  function refuseFirstDesktopTake() {
    const track = refuseFirstDesktopTrack();
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    fireEvent.click(send);
    expect(track).toHaveBeenCalledTimes(1);
    expect(send.getAttribute("aria-busy")).toBe("true");

    return track;
  }

  it("retries a desktop send with the saved account when the toolbar changes to Local", async () => {
    installSignedOutCodexAccounts();
    const settings = { ...QUEUED_SETTINGS, profileId: "profile-work" };
    await openHydratedChat({ ...BLANK_CHAT, settings });
    expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
      "profile-work",
    );
    refuseFirstDesktopTake();
    await pickSignedOutLocalCodexAccount();
    expect(getFocusedComposerControls()?.catalogSelection.profileId).toBeNull();
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(0);
    await advanceLegendListTime(250);
    const sends = chatHarness.sent.filter((frame) => frame.kind === "send");
    expect(sends).toHaveLength(1);
    expect(sends[0].settings.profileId).toBe("profile-work");
  });

  it.each(["renewed check", "another default", "local sign-in"] as const)(
    "keeps the draft instead of retrying a desktop send after %s",
    async (change) => {
      const local = signedInTerminalCodex();
      if (change === "renewed check") {
        installResolvedToolbarCatalog();
        composerProvidersTestState.providers = [local];
      } else {
        installSignedOutCodexAccounts();
      }
      await openHydratedChat(BLANK_CHAT);
      const profile = () =>
        getFocusedComposerControls()?.catalogSelection.profileId;
      expect(profile()).toBe(
        change === "renewed check" ? null : "profile-work",
      );

      const track = refuseFirstDesktopTake();
      act(() => {
        if (change === "renewed check") {
          composerProvidersTestState.publish([
            {
              ...local,
              authPending: true,
              auth: { ...local.auth, status: "unknown" },
              profiles: local.profiles.map((item) => ({
                ...item,
                auth: { ...item.auth, status: "unknown" as const },
              })),
            },
          ]);
        } else if (change === "another default") {
          composerProvidersTestState.publish([
            signedOutTerminalProvider("codex", [
              "profile-home",
              "profile-work",
              "profile-team",
              "profile-lab",
            ]),
          ]);
        } else {
          composerProvidersTestState.publish([local]);
        }
      });
      await advanceLegendListTime(0);
      const profileId = change === "another default" ? "profile-home" : null;
      expect(profile()).toBe(profileId);
      if (change === "renewed check")
        expect(
          screen
            .getByRole("button", { name: "Send" })
            .getAttribute("aria-disabled"),
        ).toBe("true");
      await advanceLegendListTime(250);
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(0);
      expect(screen.queryByText("Sends when reconnected")).toBeNull();
      expect(screen.queryByText("Sends after the message above.")).toBeNull();
      expect(track).toHaveBeenCalledTimes(1);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(PENDING_DRAFT_CONTENT);
      if (change === "renewed check") {
        act(() => composerProvidersTestState.publish([local]));
      }
      await advanceLegendListTime(2000);
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(0);
      expect(await sendDraft()).toMatchObject({
        harnessId: "codex",
        profileId,
      });
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1);
    },
  );

  async function startHeldImageSend() {
    installSignedOutCodexAccounts();
    const imageCapableCodexModel = {
      ...modelCatalogRow("codex", "queued-model"),
      metadata: { supportsImages: true },
    };
    replaceCodexModels([imageCapableCodexModel]);
    const read = Promise.withResolvers<ImageBytes | null>();
    draftImageResolverTestState.hash = MOBILE_SEND_IMAGE_HASH;
    draftImageResolverTestState.pending = read.promise;

    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, MOBILE_SEND_IMAGE_DRAFT, null);
    });
    const editor = screen.getByTestId("composer-editor");
    await waitFor(() =>
      expect(editor.textContent).toContain("mobile first draft"),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();
    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() =>
      expect(draftImageResolverTestState.calls).toEqual([
        MOBILE_SEND_IMAGE_HASH,
      ]),
    );
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );

    async function release() {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      draftImageResolverTestState.pending = null;
      draftImageResolverTestState.bytes = bytes;
      await act(async () => {
        read.resolve(bytes);
        await read.promise;
      });
    }
    return { release, imageCapableCodexModel, editor };
  }

  it("keeps an automatic desktop press from retrying after Local is picked during image preparation", async () => {
    const { release } = await startHeldImageSend();
    await pickSignedOutLocalCodexAccount();
    expect(getFocusedComposerControls()?.catalogSelection.profileId).toBeNull();
    const track = refuseFirstDesktopTrack();
    await release();
    await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
    expect(track.mock.calls[0][3].settings).toMatchObject({
      profileId: "profile-work",
    });
    await advanceLegendListTime(250);
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(0);
    expect(track).toHaveBeenCalledTimes(1);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(MOBILE_SEND_IMAGE_DRAFT);
  });

  it("keeps a mobile blank-chat draft when held image prep retries across a default-account change", async () => {
    viewport.mobile = true;
    const { release, imageCapableCodexModel, editor } =
      await startHeldImageSend();
    const revisionBeforeEdit =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.revision ?? 0;
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "edited while bytes load" : "",
      },
    });
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft?.revision).toBeGreaterThan(revisionBeforeEdit);
    });
    const editedDraft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    if (editedDraft === undefined) throw new Error("expected the edited draft");

    harnessCatalogTestState.pendingModelsProfileId = null;
    harnessCatalogTestState.failedModelsProfileId = null;
    replaceCodexModels([imageCapableCodexModel]);
    act(() =>
      composerProvidersTestState.publish([
        signedOutTerminalProvider("codex", [
          "profile-home",
          "profile-work",
          "profile-team",
          "profile-lab",
        ]),
      ]),
    );
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();

    await release();
    const currentSend = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
    await waitFor(() => expect(currentSend().disabled).toBe(false));
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(editedDraft.content);

    fireEvent.click(currentSend());
    await waitFor(() =>
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1),
    );
    const sent = chatHarness.sent.find((frame) => frame.kind === "send");
    if (sent?.kind !== "send") throw new Error("expected the second send");
    expect(sent.settings.profileId).toBe("profile-home");
  });

  it("the first edit of a blank chat saves the shown account, which outlasts cleared drafts and a Terminal sign-in", async () => {
    installSignedOutCodexAccounts();
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    const lastRun: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      reasoningEffort: "high",
      profileId: "profile-work",
    };
    const runSettings = useComposerRunSettingsStore.getState();
    runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
    runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const first = await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }

    // The suite's seeded draft holds text, so an edit pre-starts the runtime.
    act(() => composer.controls.setReasoning("medium"));

    const edited = { reasoningEffort: "medium", profileId: "profile-home" };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject(edited);
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    const recorded = useComposerRunSettingsStore.getState();
    expect(recorded.getGlobalRunSettings(HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    expect(recorded.getEpicRunSettings(EPIC_ID, HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });
    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("typing into a blank chat before the account list answers pre-starts once, on the account it then shows", async () => {
    installSignedOutCodexAccounts();
    const accounts = composerProvidersTestState.providers ?? [];
    const workModel = codexModelWithRunOptions(
      "shared-model",
      ["medium", "high"],
      "high",
      ["priority"],
    );
    replaceCodexModels([workModel]);
    const homeModel = codexModelWithRunOptions("shared-model", ["low"], "low", [
      "fast",
    ]);
    // The real query, which this suite's host never answers.
    composerProvidersTestState.providers = null;
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    useComposerRunSettingsStore.getState().setEpicRunSettings(
      EPIC_ID,
      HOST_ID,
      {
        ...QUEUED_SETTINGS,
        model: "shared-model",
        reasoningEffort: "high",
        serviceTier: "priority",
        profileId: "profile-work",
      },
      1,
    );
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /shared-model/ }),
    ).not.toBeNull();
    const editor = screen.getByTestId("composer-editor");

    // The editor reports an edit as the person's only while it is focused.
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });
    expect(editor.textContent).toBe("first words");
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => composer.controls.setReasoning("medium"));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    await advanceLegendListTime(50);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);

    harnessCatalogTestState.pendingModelsProfileId = "profile-home";
    act(() => composerProvidersTestState.publish([...accounts]));

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);
    expect(
      screen.getByRole("button", { name: /Select model, profile-home/ }),
    ).not.toBeNull();
    harnessCatalogTestState.pendingModelsProfileId = null;
    replaceCodexModels([homeModel]);
    act(() => composerProvidersTestState.publish([...accounts]));
    const homeSettings = {
      model: "shared-model",
      reasoningEffort: "low",
      serviceTier: null,
      profileId: "profile-home",
    };
    await waitFor(() =>
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject({
        ...homeSettings,
      }),
    );
    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        homeSettings,
      ),
    );
    expect(await sendDraft()).toMatchObject({
      ...homeSettings,
    });
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("pre-starts with the existing model when the selected account's catalog read failed", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.failedModelsProfileId = "profile-home";
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const settings: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      profileId: "profile-home",
    };
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, settings, 1);
    recordNegotiatedHostMethods(HOST_ID, ["chat.prestartRuntime"]);
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    const editor = screen.getByTestId("composer-editor");
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });

    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        profileId: "profile-home",
      }),
    );
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("a blank chat keeps an explicit local sign-in through an edit and cleared drafts", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
      (row) =>
        row.id === "codex"
          ? {
              ...row,
              models: [...row.models, modelCatalogRow("codex", "next-model")],
            }
          : row,
    );
    const first = await openHydratedChat(BLANK_CHAT);
    await pickSignedOutLocalCodexAccount();
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => {
      composer.controls.selectModel("codex", "next-model");
      composer.controls.setReasoning("high");
    });
    const edited = {
      model: "next-model",
      reasoningEffort: "high",
      profileId: null,
    };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("uses the composer send button as the running turn stop control", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.queryByText("Assistant turn")).toBeNull();
    // A bot's conversation says its turn is running on the working line above
    // the message box, whose verb and timer move, so its test id is asserted.
    expect(screen.getByTestId("courier-working-status")).not.toBeNull();

    const stopButton = screen.getByRole("button", { name: "Stop" });
    expect(stopButton).toBe(screen.getByTestId("chat-stop-button"));
    fireEvent.click(stopButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "stop") throw new Error("expected stop frame");
    expect(frame.turnId).toBe("turn-1");
  });

  it("keeps the running turn's live Stop while a draft behind it is cancelling", async () => {
    const { showSentDraft, markSentDraftDelivered, stopOpening } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const { queuedPrompt } =
      await import("@/stores/chats/__tests__/reaction-store-harness");
    const target = {
      userId: "owner-1",
      hostId: HOST_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      sentDraftId: "other-draft",
      messageId: "queued-b",
      clientActionId: "action-b",
    };
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => expect(chatHarness.streamCreations()).toBe(1));
    const callbacks = chatHarness.callbacks();
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      emitChatSnapshotWithMessages({
        callbacks,
        access: "owner",
        queueItems: [
          queuedPrompt({
            messageId: target.messageId,
            userId: target.userId,
            content: INITIAL_HANDOFF_CONTENT,
            status: "pending",
          }),
        ],
        settings: null,
        messages: [],
        activeTurn: runningActiveTurn(),
      });
    });
    const before = await screen.findByRole("button", { name: "Stop" });
    act(() => {
      showSentDraft({
        ...target,
        draftId: target.sentDraftId,
        content: INITIAL_HANDOFF_CONTENT,
        settings: INITIAL_HANDOFF_SETTINGS,
        worktreeIntent: null,
      });
      markSentDraftDelivered(target.sentDraftId);
      stopOpening(target);
    });
    expect(chatHarness.sent).toMatchObject([
      { kind: "queueCancel", queueItemId: "queue-queued-b" },
    ]);
    expect(screen.getByRole("button", { name: "Stop" })).toBe(before);
    fireEvent.click(before);
    expect(chatHarness.sent).toMatchObject([
      { kind: "queueCancel" },
      { kind: "stop", turnId: runningActiveTurn().turnId },
    ]);
  });

  it.each([
    "pending",
    "preparing",
    "successor",
    "mismatch",
    "late ack",
  ] as const)(
    "keeps a new task Stop on its first message (%s)",
    async (scenario) => {
      useComposerDraftStore.setState({ drafts: {} });
      registerInitialChatHandoff({
        hostId: HOST_ID,
        userId: "owner-1",
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        content: INITIAL_HANDOFF_CONTENT,
        settings: INITIAL_HANDOFF_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: "msg-test",
        clientActionId: "cai-test",
        createdAt: 1,
      });
      chatHarness.installDeferred();
      renderChatTile();
      await waitFor(() => expect(chatHarness.streamCreations()).toBe(1));
      const callbacks = chatHarness.callbacks();

      act(() => callbacks.onConnectionStatus("open", null, null, null));
      const snapshot = () =>
        emitChatSnapshotWithMessages({
          callbacks,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [],
          activeTurn: null,
          messageDelivery: {
            messageId: "msg-test",
            revision: 1,
            worktreeIntent: null,
            state: {
              phase: scenario === "preparing" ? "preparing" : "pending",
            },
          },
        });
      if (scenario === "preparing") act(snapshot);
      const button = await screen.findByRole("button", { name: "Stop" });
      expect(button.closest("[inert]")?.tagName).toBeUndefined();
      fireEvent.pointerDown(button);
      fireEvent.click(button);
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.map(({ stop }) => stop.target.messageId),
      ).toEqual(["msg-test"]);
      expect(
        screen
          .getByRole("button", { name: "Stopping" })
          .hasAttribute("disabled"),
      ).toBe(true);
      const stops = () =>
        chatHarness.sent.filter((frame) => frame.kind === "stop");
      expect(stops()).toHaveLength(0);
      if (scenario !== "preparing") {
        act(() =>
          callbacks.onConnectionStatus("reconnecting", null, null, null),
        );
        act(() => callbacks.onConnectionStatus("open", null, null, null));
        act(snapshot);
      }
      const turn = (userMessageId: string, turnId: string) =>
        act(() =>
          callbacks.onTurnStateChanged({
            kind: "turnStateChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            runStatus: "running",
            activeTurn: {
              ...runningActiveTurn(),
              status: "starting",
              userMessageId,
              turnId,
            },
          }),
        );
      if (scenario === "successor") {
        turn("message-1", "other");
        expect(stops()).toHaveLength(0);
        return;
      }
      turn("msg-test", "provisional");
      expect(stops().map((frame) => frame.turnId)).toEqual(["provisional"]);
      const first = stops()[0].clientActionId;
      if (scenario === "late ack" || scenario === "mismatch") {
        const mismatch = scenario === "mismatch";
        turn(mismatch ? "msg-test" : "message-1", "next");
        act(() =>
          callbacks.onActionAck({
            kind: "actionAck",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            clientActionId: first,
            action: "stop",
            status: mismatch ? "rejected" : "accepted",
            reason: mismatch ? "turn changed" : null,
            code: mismatch ? "TURN_MISMATCH" : null,
            backgroundStopTaskIds: [],
            token: null,
          }),
        );
        if (!mismatch)
          fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        expect(stops().map((frame) => frame.turnId)).toEqual([
          "provisional",
          "next",
        ]);
        expect(stops()[1].clientActionId).not.toBe(first);
      }
    },
  );

  it("names the step the running turn is in on a bot's working line, from the turn's own blocks", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), runningBashAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("courier-working-status").textContent).toBe(
        "Running a command",
      );
    });
  });

  it("draws the working row, not a 'Setting up' status, under an opening prompt the host is still preparing", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        delivery: {
          messageId: "message-1",
          revision: 1,
          state: { phase: "preparing" },
          worktreeIntent: null,
        },
      });
    });
    // Nothing else is on screen yet, so the row carries the wait itself.
    expect(screen.getByText(/ - Setting up$/)).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.getByTestId("assistant-run-indicator")).not.toBeNull();
    expect(screen.queryByText(/ - Setting up$/)).toBeNull();
  });

  it("does not re-read an in-flight transcript image when a new message streams in", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const acquire = vi.spyOn(imageBlobCache, "acquire");
    onTestFinished(() => {
      acquire.mockRestore();
    });
    const imageLeases = () =>
      acquire.mock.calls.filter(([hash]) => hash === EDIT_IMAGE_HASH);
    const attachmentReads = () =>
      workspaceRpcTestState.methods.filter(
        (method) => method === "epic.readChatAttachment",
      );
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessageWithImage()],
        activeTurn: null,
      });
    });
    await waitFor(() => expect(attachmentReads()).toHaveLength(1));

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessageWithImage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();
    expect(attachmentReads()).toHaveLength(1);
    expect(imageLeases()).toHaveLength(1);
  });

  // W-10. The helper-level cases in `landing-image-gc-holder-roots` and
  // `composer-holder-image-bytes` drive `useImageContentRoot` directly and
  // release it by UNMOUNTING, which is the park. That is not what Escape or
  // Cancel does: this tile stays mounted and its `currentContent` goes to null,
  // so those cases stayed green with the tile's hook call deleted and with the
  // ref's content update broken. This one goes through the real wiring - the
  // tile's own call, the reducer's begin and clear - and asserts the DELTA, so
  // it fails if the charge is wrong in either direction.
  it("charges an open inline edit's images and releases them on Cancel, without unmounting", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessageWithImage()],
        activeTurn: null,
      });
    });
    await waitForChatTileLoaded();

    // Before the edit exists, the message's own image is the transcript's, not
    // a holder's: nothing in this renderer is keeping those bytes alive.
    const beforeEdit = measureFreeImageBytes();

    await chooseOwnMessageAction(hostUserMessageWithImage().messageId, "Edit");

    // `beginInlineEdit` seeds `currentContent` from the saved message, so the
    // edit is now the holder and the image is charged.
    const duringEdit = measureFreeImageBytes();
    expect(beforeEdit - duringEdit).toBe(EDIT_IMAGE_BYTES);

    fireEvent.click(getButtonByAriaLabel("Cancel edit"));

    // Cancel clears the reducer's inline edit. The tile is STILL MOUNTED and
    // the hook is still registered - it is the content that went to null - and
    // the bytes have to come back anyway.
    expect(measureFreeImageBytes()).toBe(beforeEdit);
  });

  it("sends delete-message-suffix after inline confirmation", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Delete");
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(getButtonByAriaLabel("Confirm delete"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "deleteMessageSuffix") {
      throw new Error("expected deleteMessageSuffix frame");
    }
    expect(frame.fromMessageId).toBe("message-1");
  });

  it("resubmits an unchanged inline message with current composer settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission("full_access");
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    const sendEditButton = getButtonByAriaLabel("Send edit");
    if (!(sendEditButton instanceof HTMLButtonElement)) {
      throw new Error("expected send edit button");
    }
    expect(sendEditButton.disabled).toBe(false);
    fireEvent.click(sendEditButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.targetMessageId).toBe("message-1");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("clears the inline editor after an edit action is accepted", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    pasteInlineEditText(" updated");
    expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      const sendEditButton = getButtonByAriaLabel("Send edit");
      if (!(sendEditButton instanceof HTMLButtonElement)) {
        throw new Error("expected send edit button");
      }
      expect(sendEditButton.disabled).toBe(true);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(queryButtonByAriaLabel("Send edit")).toBeNull();
    });
  });

  it("returns to end-follow when an inline edit is submitted from scrollback", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    expect(chatHarness.sent[0]?.kind).toBe("editUserMessage");
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
  });

  it("returns to the reopened editor when an edit from scrollback is rejected", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    const originalMessageId = hostUserMessage().messageId;
    await chooseOwnMessageAction(originalMessageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "rejected",
        reason: "The host refused the edit.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
      const restoredRow = document.querySelector<HTMLElement>(
        `[data-message-id="${originalMessageId}"]`,
      );
      expect(restoredRow?.dataset.navigationHighlighted).toBe("true");
    });
  });

  it("seeds composer settings from last-used local settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.install("owner", []);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps an imported chat on its source provider over a resolved remembered pair", async () => {
    // The remembered pair is a RESOLVED Claude tuple, which is what made this a
    // defect rather than a seeding gap: the tile committed it as the chat's
    // live settings on mount, and from the next render on that commit outranked
    // the imported fallback the composer had already been handed.
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.installWithEvents("owner", [], null, [chatImportedEvent()]);

    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    // An inline edit runs on the tile's OWN settings chain rather than the
    // composer's picker store, so the frame it sends reads that chain directly.
    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.settings).toEqual({
      ...SESSION_SETTINGS,
      harnessId: IMPORTED_SOURCE_PROVIDER,
      // Empty on purpose: the seed hands the model back to the source
      // provider's own catalog rather than carrying Claude's slug across.
      model: "",
    });
  });

  it("keeps an imported chat on its source provider when it loads while its tile is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useComposerRunSettingsStore.setState({
        globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
      });
      chatHarness.teardown();
      installResolvedToolbarCatalog();
      chatHarness.installWithEvents("owner", [], null, [
        {
          ...chatImportedEvent(),
          metadata: {
            ...chatImportedEvent().metadata,
            sourceProvider: "codex",
          },
        },
      ]);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // The hidden transcript's catch-up is held back, so the tile has loaded
      // before it can see the import event: only a live read finds it.
      const heldCatchUps: Array<() => void> = [];
      window.requestIdleCallback = (run) => {
        heldCatchUps.push(() => {
          run({ didTimeout: false, timeRemaining: () => 0 });
        });
        return heldCatchUps.length;
      };
      window.cancelIdleCallback = () => undefined;
      // Hidden before the snapshot lands, as a tab restored behind another is.
      const mounted = render(
        <PaneVisibilityContext.Provider value={false}>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>,
      );
      await waitFor(() => expect(heldCatchUps.length).toBeGreaterThan(0));
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      mounted.rerender(
        <PaneVisibilityContext.Provider value>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>,
      );
      await screen.findByTestId("composer-editor");
      seedTypedDraft();

      // Opening the tab without running the idle callback keeps the import.
      expect((await sendDraft()).harnessId).toBe("codex");
    } finally {
      cleanup();
      Reflect.deleteProperty(window, "requestIdleCallback");
      Reflect.deleteProperty(window, "cancelIdleCallback");
      vi.useRealTimers();
    }
  });

  it("keeps permission editable during an active turn", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    // The toolbar stays editable mid-turn: a queued message live-mirrors the
    // settings and steering reconciles the turn-start-baked ones.
    //
    // This used to also assert the absence of a "New mode applies to the next
    // turn" note, which the toolbar no longer renders at all - the host honours
    // a mid-turn permission change immediately, so that sentence was false.
    // A `queryByText` for retired copy passes whatever the toolbar does, so it
    // is dropped rather than kept as coverage it no longer provides.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "idle",
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("keeps permission editable while approval is pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();

    // Approval-pending is still turn-in-progress, but the toolbar stays editable.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // And stays editable once the approval resolves - the state this case used
    // to describe through the retired note's absence.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("renders no next-turn note in the toolbar's left group, mid-turn or with an approval pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    // The retired "New mode applies to the next turn" note used to be an
    // `output[aria-live="polite"]` in this exact group. Assert its structural
    // absence rather than `queryByText` for the deleted copy, which would
    // pass trivially regardless of what the toolbar renders.
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-note-check",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();
  });

  it("renders file-edit approvals before generic approvals in the composer slot", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onFileEditApprovalRequested({
        kind: "fileEditApprovalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          approvalId: "file-approval-1",
          toolName: "apply_patch",
          description: "Edit source files",
          paths: ["/repo/src/app.ts"],
          operation: "edit",
          input: null,
          requestedAt: 2,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "bash",
          description: "Run tests",
          input: {
            metadata: { command: "bun test | head -50" },
            pattern: ["bun test", "head -50"],
          },
          planId: null,
          actions: [],
          requestedAt: 3,
          reason: null,
          reviewing: null,
        },
      });
    });

    const fileQueue = screen.getByTestId("file-edit-approval-prompt");
    const genericQueue = screen.getByTestId("approval-prompt");
    expect(
      fileQueue.compareDocumentPosition(genericQueue) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(fileQueue).getByText("/repo/src/app.ts")).not.toBeNull();
    expect(within(fileQueue).getByText("Edit")).not.toBeNull();
    expect(
      within(genericQueue).getByText("bun test | head -50"),
    ).not.toBeNull();

    fireEvent.click(within(fileQueue).getByRole("button", { name: "Approve" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "fileEditApprovalDecision") {
      throw new Error("expected fileEditApprovalDecision frame");
    }
    expect(frame.approvalId).toBe("file-approval-1");
    expect(frame.decision).toEqual({ approved: true });
  });

  describe("a chat whose stated kind is agent", () => {
    const AGENT_NOTICE =
      "Workers take their work from their bot. Message the bot instead.";
    const BOT_ID = "bot-of-chat-1";

    /** A chat record as the store takes it, with the kind it may state. */
    type KindedRecord = CompatibleChatRecordSummary;

    /** The tile's chat as a child of a bot, with `chatKind` as stated. */
    function publishRows(chatKind: ChatKind | null, revision: number): void {
      const bot: KindedRecord = {
        ...chatStarterRecord(null),
        chatId: BOT_ID,
        title: "The bot",
        chatKind: "bot",
        parentKind: "none",
      };
      const child: KindedRecord = {
        ...chatStarterRecord(null),
        parentChatId: BOT_ID,
        parentKind: "chat",
        revision,
        ...(chatKind === null ? {} : { chatKind }),
      };
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      act(() => {
        handle.store.getState().applyChatRecords([bot, child], null);
      });
    }

    function publishAgentVerdict(): void {
      act(() => {
        chatHarness.callbacks().onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "agent" },
          accessVerdict: { kind: "refused", code: "agent" },
          publication: { kind: "published" },
        });
      });
    }

    function positionRole(): string {
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      const state = handle.store.getState();
      const row = chatRow(state.chats.byId, CHAT_ARTIFACT.id);
      if (row === null) throw new Error("expected the chat's row");
      return classifyTaskChat(
        classifiableChat(row),
        censusOf({
          chatIds: Object.keys(state.chats.byId),
          uncheckedChatIds: [],
        }),
      );
    }

    it("keeps the message box of a bot's child with no stated kind, an agent only by position", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      publishRows(null, 2);

      expect(positionRole()).toBe("agent");
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
    });

    it("swaps the message box for the notice in place once the record says agent", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      publishRows(null, 2);
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      const tile = screen.getByTestId("chat-tile");

      publishRows("agent", 3);
      publishAgentVerdict();

      await waitFor(() => {
        expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      // The same tile, not one opened anew.
      expect(screen.getByTestId("chat-tile")).toBe(tile);
    });

    it.each([
      ["a next-step suggestion", "/implementation-validation all"],
      ["Implement", "Implement"],
    ] as const)(
      "offers no %s to send, and a click sends nothing",
      async (_name, label) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        renderChatTile();
        await waitForChatTileLoaded();
        publishRows("agent", 3);
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            chatRole: { kind: "agent" },
            accessVerdict: { kind: "refused", code: "agent" },
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages: [
              hostUserMessage(),
              label === "Implement"
                ? planAssistantMessage()
                : nextStepsAssistantMessage(),
            ],
            activeTurn: null,
          });
        });

        const button =
          label === "Implement"
            ? screen.getByRole("button", { name: "Implement" })
            : getButtonContainingText(label);
        if (!(button instanceof HTMLButtonElement)) {
          throw new Error("expected a button");
        }
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
        expect(chatHarness.sent).toHaveLength(0);
      },
    );

    it("sends nothing from a folder dialog armed before the label, and says why", async () => {
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      publishRows("agent", 3);
      publishAgentVerdict();
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent).toHaveLength(0);
      // Answered as a lost permission is: the dialog stays, with its reason.
      expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("sends no steer from the restart question armed before the label, and says why", async () => {
      dockChat.forced = true;
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.harnesses = [
        harnessCatalogRow({
          id: "claude",
          supportedPermissionModes: [
            "supervised",
            "auto_accept_edits",
            "full_access",
          ],
        }),
      ];
      chatHarness.teardown();
      chatHarness.installWithSettings(
        "owner",
        [
          {
            kind: "prompt" as const,
            queueItemId: "queue-next-turn",
            messageId: "message-next-turn",
            message: {
              kind: "user",
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            sender: { type: "user", userId: "owner-1" },
            settings: AUTO_SESSION_SETTINGS,
            accountContext: { type: "PERSONAL" as const },
            sentFromHostId: null,
            delivery: "next_turn",
            status: "fallback",
            targetTurnId: null,
            steerRequest: null,
            fallbackReason: "This input cannot be safely steered.",
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        AUTO_SESSION_SETTINGS,
      );

      renderChatTile();

      await waitForChatTileLoaded();

      // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
      // compares, so the decision is `silent_inject` and the send fires on one
      // click - `permissionMode` is deliberately excluded from that comparison
      // (it applies live, no restart needed), which is exactly why an
      // unclamped `"auto"` on this frame would be the queue-steer regression.
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            agentMode: "regular",
            sameTurnSteeringSupported: false,
            turnId: "turn-1",
            status: "running",
            harnessId: AUTO_SESSION_SETTINGS.harnessId,
            model: AUTO_SESSION_SETTINGS.model,
            profileId: AUTO_SESSION_SETTINGS.profileId,
            userMessageId: "message-active",
            startedAt: 4,
            updatedAt: 4,
            reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
            serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
          },
        });
      });

      const row = screen.getAllByTestId("queued-message-row").at(0);
      if (row === undefined) throw new Error("Expected a queued row");
      const steerButton = row.querySelector(
        'button[aria-label="Steer queued message now"]',
      );
      if (!(steerButton instanceof HTMLButtonElement)) {
        throw new Error("Expected steer action to render as a button");
      }
      expect(steerButton.disabled).toBe(false);

      fireEvent.click(steerButton);

      // Sent unconfirmed: nothing here says the turn must end.
      const first = chatHarness.sent.at(-1);
      if (first === undefined || first.kind !== "queueSteerNow") {
        throw new Error("expected queueSteerNow frame");
      }
      expect(first.restartConfirmed).toBe(false);
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

      // The host refuses it: steering would end the turn, for the images.
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: first.clientActionId,
          action: "queueSteerNow",
          status: "rejected",
          reason: "Steering this message now would end the current turn.",
          code: "QUEUE_STEER_RESTART_UNCONFIRMED",
          backgroundStopTaskIds: [],
          token: null,
          steerRestartReasons: ["images"],
        });
      });

      const dialog = await screen.findByTestId(
        "steer-settings-conflict-dialog",
      );
      expect(dialog.textContent).toContain(
        "This bot can't take images while its turn is running.",
      );
      expect(chatHarness.sent.at(-1)).toBe(first);

      publishRows("agent", 3);
      publishAgentVerdict();
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

      expect(chatHarness.sent.at(-1)).toBe(first);
      expect(screen.getByTestId("steer-settings-conflict-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("closes an edit open in the Detailed view when the label arrives", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

      publishRows("agent", 3);
      publishAgentVerdict();

      await waitFor(() => {
        expect(queryButtonByAriaLabel("Send edit")).toBeNull();
      });
      expect(chatHarness.sent).toHaveLength(0);
    });
  });

  describe("a bot's chat answers approvals in the classic queue", () => {
    function request(approval: ChatApprovalState): void {
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval,
        });
      });
    }

    function decisionsSent(): ReadonlyArray<readonly [string, boolean]> {
      return chatHarness.sent.flatMap((frame) =>
        frame.kind === "approvalDecision"
          ? [[frame.approvalId, frame.decision.approved] as const]
          : [],
      );
    }

    async function loadedAs(input: {
      readonly access: "owner" | "viewer";
      readonly canAct: boolean;
    }): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: input.access,
          canAct: input.canAct,
          queueItems: [],
          settings: null,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
    }

    /** Two the person can answer, one they must answer alone, one with the judge. */
    function requestMixed(): void {
      request(approvalState("answerable-a", "tool"));
      request(approvalState("answerable-b", "tool"));
      request({ ...approvalState("cautious", "tool"), cautious: true });
      request({
        ...approvalState("with-judge", "tool"),
        reviewing: "reviewing",
      });
    }

    it("still asks a simple question with the conversation's own question card, which answers at once", async () => {
      await loadedAs({ access: "owner", canAct: true });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: runningActiveTurn(),
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });

      const card = await screen.findByRole("region", {
        name: "Question from the agent",
      });
      expect(within(card).getByText("Which path should we take?")).toBeTruthy();
      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      fireEvent.click(within(card).getByRole("button", { name: "Option A" }));
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "interviewAnswer",
      ]);
    });

    it("puts the full question card in place of the message box once the bot's session has ended", async () => {
      await loadedAs({ access: "owner", canAct: true });
      const ask = (activeTurn: ChatActiveTurn | null) => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: null,
            messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
            activeTurn,
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          });
        });
      };

      ask(runningActiveTurn());
      await screen.findByRole("region", { name: "Question from the agent" });
      expect(screen.getByTestId("composer-editor")).toBeTruthy();

      ask(null);
      const card = await screen.findByTestId("interview-card");
      expect(within(card).getByText("Which path should we take?")).toBeTruthy();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
    });

    async function loadedWithProse(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), proseAssistantMessage()],
          activeTurn: null,
        });
      });
      await waitForChatTileLoaded();
    }

    it("draws none of the agent's prose in a bot's chat, and its pending approval in the queue below", async () => {
      await loadedWithProse();
      request(approvalState("approval-1", "tool"));

      // The bot layout: the person's message, with no Detailed-view menu.
      screen.getByText("Host chat content");
      expect(
        screen.queryByRole("button", { name: "Message actions" }),
      ).toBeNull();
      expect(screen.queryByText(AGENT_PROSE)).toBeNull();
      screen.getByTestId("approval-prompt");
    });

    it("draws the agent's prose in the Detailed view of the same chat", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await loadedWithProse();

      await screen.findByText(AGENT_PROSE);
    });

    it("draws the classic queue, not a card per approval", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));

      screen.getByTestId("approval-prompt");
      within(screen.getByTestId("approval-row")).getByRole("button", {
        name: "Approve",
      });
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("leaves the request pending when the person drafts a rule from 'Allow from now on…'", async () => {
      environmentHostReadTestState.override = { kind: "own_settings" };
      await loadedAs({ access: "owner", canAct: true });
      request({
        ...approvalState("approval-1", "tool"),
        input: { command: "git push --force" },
        reason: {
          rule: "Force push",
          text: "This rewrites history.",
          tier: "soft",
        },
      });

      fireEvent.click(screen.getByTestId("approval-allow-from-now-on"));

      expect(decisionsSent()).toEqual([]);
      screen.getByTestId("approval-row");
    });

    it("approves all but the cautious and the judge-held rows", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Approve all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", true],
        ["answerable-b", true],
      ]);
    });

    it("denies all but the judge-held row, the cautious one included", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Deny all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", false],
        ["answerable-b", false],
        ["cautious", false],
      ]);
    });

    it("disables the buttons for someone who is not a viewer but cannot act, and a press sends nothing", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-a", "tool"));
      request(approvalState("approval-b", "tool"));
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });

      const buttons = [
        screen.getByRole("button", { name: /Approve all/ }),
        screen.getByRole("button", { name: /Deny all/ }),
        ...screen.getAllByRole("button", { name: "Approve" }),
        ...screen.getAllByRole("button", { name: "Deny" }),
      ];
      expect(buttons).toHaveLength(6);
      for (const button of buttons) {
        expect(button).toHaveProperty("disabled", true);
        fireEvent.click(button);
      }
      expect(decisionsSent()).toEqual([]);
    });

    it("draws no approval surface for a viewer", async () => {
      await loadedAs({ access: "viewer", canAct: false });
      request(approvalState("approval-1", "tool"));

      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("sends one decision per request until the host refuses it, and then takes one again", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));
      const approve = (): void => {
        fireEvent.click(
          within(screen.getByTestId("approval-row")).getByRole("button", {
            name: "Approve",
          }),
        );
      };

      approve();
      approve();
      expect(decisionsSent()).toEqual([["approval-1", true]]);

      const frame = chatHarness.sent.find(
        (candidate) => candidate.kind === "approvalDecision",
      );
      if (frame === undefined) {
        throw new Error("expected a decision frame");
      }
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: frame.clientActionId,
          action: frame.kind,
          status: "rejected",
          reason: "The approval request is no longer pending.",
          code: "APPROVAL_NOT_FOUND",
          backgroundStopTaskIds: [],
          token: null,
        });
      });

      approve();
      expect(decisionsSent()).toEqual([
        ["approval-1", true],
        ["approval-1", true],
      ]);
    });
  });

  it("does not replace the composer for stale streaming interview blocks", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [],
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("renders an interview composer card only while the host marks it pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.getByText("Which path should we take?")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Regular Mode")).toBeNull();

    act(() => {
      chatHarness.callbacks().onInterviewErrored({
        kind: "interviewErrored",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        blockId: "question-1",
        reason: "interrupted",
        resolvedAt: 4,
        settlementId: null,
        settlementSource: null,
        outcome: null,
        draftAnswers: [],
        delivery: null,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("lands a jump on the pending interview card of a hidden tile and lets its highlight go 600ms after the tile is shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // A hidden tile mounts its dock on the live load and its transcript once
    // the snapshot catches up, so the list starts under the dock's inset. The
    // viewport metrics measure the dock as the whole viewport, which would
    // leave the list no room to draw a row; give it a dock's height.
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const viewportRect = rect.getMockImplementation();
    if (viewportRect === undefined) throw new Error("no viewport metrics");
    rect.mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-chat-lower-surfaces-overlay")
        ? new DOMRect(0, 0, 0, 100)
        : viewportRect.call(this);
    });
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // Kept mounted under `display:none`, as `TopLevelTabHost` keeps a task
      // that is not in front.
      const tree = (paneVisible: boolean) => (
        <PaneVisibilityContext.Provider value={paneVisible}>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>
      );
      const { rerender } = render(tree(false));
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: runningActiveTurn(),
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });
      const highlighted = (): string | null =>
        screen
          .getByRole("region", { name: "Question from the agent" })
          .closest("[data-block-id]")
          ?.getAttribute("data-navigation-highlighted") ?? null;

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: CHAT_ARTIFACT.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: {
            kind: "block",
            blockId: "question-1",
          },
        });
      });
      await waitFor(() => {
        expect(highlighted()).toBe("true");
      });
      // Hidden, the card cannot paint, so its ring's time has not started.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(highlighted()).toBe("true");

      // Only this test moves the clock from here, not the time its steps take.
      vi.setTimerTickMode("manual");
      rerender(tree(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBe("true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to client-local last-used settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: UPDATED_QUEUE_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("uses per-epic settings before global settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps an existing null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps a remounted null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    rendered.unmount();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("seeds composer settings from persisted chat settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("updates composer settings when the host publishes a changed settings snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps local composer settings when a host snapshot leaves persisted settings unchanged", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        SESSION_SETTINGS.harnessId,
        SESSION_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(SESSION_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        SESSION_SETTINGS.reasoningEffort ?? "",
      );
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], QUEUED_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps live toolbar settings over persisted chat settings after remount", async () => {
    installResolvedToolbarCatalog();
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);
    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        QUEUED_SETTINGS.harnessId,
        QUEUED_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(QUEUED_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        QUEUED_SETTINGS.reasoningEffort ?? "",
      );
    });

    rendered.unmount();
    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("toolbar changes inside an epic update that epic bucket immediately", async () => {
    installResolvedToolbarCatalog();
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_ID),
    ).toBeNull();
  });

  it("sends next-step clicks as current-setting slash commands during active turns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await advanceLegendListTime(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "implementation-validation",
                trigger: "/",
              },
            },
            { type: "text", text: " all" },
          ],
        },
      ],
    });
  });

  it.each([
    ["a next-step suggestion", "/implementation-validation all"],
    ["Implement", "Implement"],
    ["an edit's Send", "Send edit"],
  ] as const)(
    "holds %s until the chat's agent is installed",
    async (_name, label) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      publishClaudeInstall({ status: "downloading", percent: 40 });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [
            hostUserMessage(),
            ...(label === "Implement" ? [planAssistantMessage()] : []),
            ...(label === "/implementation-validation all"
              ? [nextStepsAssistantMessage()]
              : []),
          ],
          activeTurn: null,
        });
      });
      if (label === "Send edit") {
        await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      }
      const button = (): HTMLButtonElement => {
        if (label === "Send edit") return getButtonByAriaLabel(label);
        if (label === "Implement") {
          return screen.getByRole<HTMLButtonElement>("button", { name: label });
        }
        return getButtonContainingText(label);
      };
      const held = button();
      const toastsBefore = toastTexts().length;

      expect(held.disabled).toBe(false);
      expect(held.getAttribute("aria-disabled")).toBe("true");
      act(() => held.focus());
      fireEvent.click(held);
      expect(chatHarness.sent).toHaveLength(0);
      expect(toastTexts().slice(toastsBefore)).toEqual([
        "Preparing Claude Code… 40%",
      ]);

      publishClaudeInstall({ status: "installed" });

      expect(document.activeElement).toBe(held);
      expect(button()).toBe(held);
      expect(held.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(held);
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        label === "Send edit" ? "editUserMessage" : "send",
      ]);
    },
  );

  it("says how to go on when the chat's agent failed to install", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({
      status: "error",
      reason: "network",
      message: "Download failed",
      retryAtMs: null,
    });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    const toastsBefore = toastTexts().length;

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(toastTexts().slice(toastsBefore)).toEqual([
      "Claude Code setup failed - the download could not be reached. Retry when you're back online. In the agent picker, click Claude Code to retry or pick another agent.",
    ]);
  });

  it("gives no install reason to a person who may only read the chat", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({ status: "downloading", percent: 40 });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    const step = getButtonContainingText("/implementation-validation all");
    const toastsBefore = toastTexts().length;

    expect(step.disabled).toBe(true);
    expect(step.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(step);
    expect(toastTexts().slice(toastsBefore)).toEqual([]);
  });

  it("sends nothing from a folder dialog once the chat's agent starts installing, and says why", async () => {
    stageChatWorktreeDraft("/wt/a");
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({ status: "installed" });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    publishClaudeInstall({ status: "downloading", percent: 40 });
    const toastsBefore = toastTexts().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTexts().slice(toastsBefore)).toContain(
      "Preparing Claude Code… 40%",
    );

    publishClaudeInstall({ status: "installed" });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
  });

  it("sends the file a step carries after its prompt", async () => {
    installFreshIndexedDb();
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), setupProposalAssistantMessage()],
        activeTurn: null,
      });
    });

    fireEvent.click(getButtonContainingText("Ask with a file"));

    await expect(setupAsk.answer).resolves.toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Fix the setup." }],
        },
        {
          type: "paragraph",
          content: [{ type: "fileAttachment", attrs: SETUP_BUILD_LOG }],
        },
      ],
    });
  });

  it.each([
    {
      arrival: "a blocking approval",
      reason: "Resolve the pending approval before sending.",
    },
    {
      arrival: "the agent stopping",
      reason: "The agent is stopping — send again once it settles.",
    },
    { arrival: "the task's move", reason: TASK_MOVING_MESSAGE },
  ] as const)(
    "sends nothing and toasts the reason when $arrival arrives while checking a step's file",
    async ({ arrival, reason }) => {
      installFreshIndexedDb();
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<{
        readonly missing: string[];
        readonly unread: string[];
      }>();
      workspaceRpcTestState.answerFindFiles = () => {
        asked.resolve();
        return answer.promise;
      };
      onTestFinished(() => {
        workspaceRpcTestState.answerFindFiles = null;
        answer.resolve({ missing: [], unread: [] });
        useTaskMoveDialogStore.getState().reset();
      });

      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), setupProposalAssistantMessage()],
          activeTurn: runningActiveTurn(),
        });
      });

      const toastsBefore = toastTexts().length;
      fireEvent.click(getButtonContainingText("Ask with a file"));
      await asked.promise;

      act(() => {
        if (arrival === "the task's move") {
          useTaskMoveDialogStore.getState().setFrozenTask(EPIC_ID, {
            moveId: "move-1",
            toName: "Acme",
            line: "Moving to Acme",
          });
        } else if (arrival === "a blocking approval") {
          chatHarness.callbacks().onApprovalRequested({
            kind: "approvalRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            approval: approvalState("approval-1", "tool"),
          });
        } else {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages: [hostUserMessage(), setupProposalAssistantMessage()],
            activeTurn: stoppingActiveTurn(),
          });
        }
      });

      answer.resolve({ missing: [], unread: [] });
      await expect(setupAsk.answer).resolves.toBe(false);
      expect(chatHarness.sent).toEqual([]);
      expect(toastTexts().slice(toastsBefore)).toEqual([reason]);
    },
  );

  it("clamps a next-step send off the harness row when it does not list auto", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof: the catalog line is new enough to spell `auto` at all, so
    // the clamp below is decided by the ROW, not this half of the gate.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    // Installed as the CHAT's own persisted settings, and re-asserted with the
    // exact same tuple on the snapshot below: `chat-session-store` replaces a
    // live composer edit outright whenever a snapshot's settings differ from
    // what it last recorded (`authoritativeSettingsChanged`), so a toolbar
    // edit here would be clobbered the moment the next-steps message arrives.
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    // `auto`'s own declared fallback (`PERMISSION_FALLBACK_MODE.auto`), not
    // the row's most-restrictive supported mode - the row honors
    // `auto_accept_edits` too, so the walk stops there.
    expect(frame.settings.permissionMode).toBe("auto_accept_edits");
  });

  it("preserves auto on a next-step send when the harness row lists it", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("passes auto through a next-step send unclamped when the harness catalog has not answered", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof present (so the HOST half of the gate cannot be what lets
    // `auto` through), but no row for "claude" at all - `harnessCatalogTestState`
    // is left at its default empty array, the same "catalog never answers"
    // state every other test in this file already runs under.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send off the harness row when it does not list auto", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  it("asks before a queued steer the host would restart the turn for, and sends it confirmed", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    // Sent unconfirmed: nothing here says the turn must end.
    const first = chatHarness.sent.at(-1);
    if (first === undefined || first.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(first.restartConfirmed).toBe(false);
    expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

    // The host refuses it: steering would end the turn, for the images.
    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: first.clientActionId,
        action: "queueSteerNow",
        status: "rejected",
        reason: "Steering this message now would end the current turn.",
        code: "QUEUE_STEER_RESTART_UNCONFIRMED",
        backgroundStopTaskIds: [],
        token: null,
        steerRestartReasons: ["images"],
      });
    });

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(dialog.textContent).toContain(
      "This bot can't take images while its turn is running.",
    );
    expect(chatHarness.sent.at(-1)).toBe(first);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    const confirmed = chatHarness.sent.at(-1);
    if (confirmed === undefined || confirmed.kind !== "queueSteerNow") {
      throw new Error("expected a confirmed queueSteerNow frame");
    }
    expect(confirmed.clientActionId).not.toBe(first.clientActionId);
    expect(confirmed.queueItemId).toBe(first.queueItemId);
    expect(confirmed.newSettings).toEqual(first.newSettings);
    expect(confirmed.restartConfirmed).toBe(true);
    await waitFor(() => {
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();
    });
  });

  it("passes auto through a queued steer-now send when the harness row lists it", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send confirmed through the restart dialog", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Differs from `AUTO_SESSION_SETTINGS` only on `reasoningEffort` - a
    // field `decideSteerSettings` DOES compare - so the decision is
    // `interrupt_restart` instead of `silent_inject`: the click opens the
    // confirm dialog rather than sending immediately.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: "high",
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent).toHaveLength(0);
    const dialog = screen.getByTestId("steer-settings-conflict-dialog");
    const confirmButton = within(dialog).getByTestId(
      "steer-settings-conflict-confirm",
    );

    fireEvent.click(confirmButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  // A next-step click never touches the composer, so the chip has to come out of
  // `buildSubmittedChatJSONContent`. When that converter was `/`-only the `$`
  // prompt stayed prose, which cost more than the pill: with neither a
  // `slashCommand` node nor a leading `/name` in the text, the host resolved no
  // invocation at all and the skill silently never ran.
  it("sends a $-prefixed next step as a skill chip", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), skillNextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "$traycer-implement Implement the runtime ticket.",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "traycer-implement",
                harnessId: "claude",
                kind: "skill",
                description: "Implement a ticket",
                argumentHint: null,
                path: "/repo/.agents/skills/traycer-implement/SKILL.md",
                trigger: "$",
              },
            },
            { type: "text", text: " Implement the runtime ticket." },
          ],
        },
      ],
    });
  });

  it("disables next-step sends while a turn is stopping", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: stoppingActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("disables next-step sends while a stop request is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("stop");

    await waitFor(() => {
      expect(nextStepButton.disabled).toBe(true);
    });

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
  });

  it("disables next-step sends while a blocking approval is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps next-step sends enabled for plan-only approvals", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-plan-1", "plan"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends active permission updates when the toolbar permission changes during a turn", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: QUEUED_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.setPermission("full_access");
    });

    await waitFor(() => expect(chatHarness.sent).toHaveLength(1));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "activePermissionModeUpdate") {
      throw new Error("expected activePermissionModeUpdate frame");
    }
    expect(frame.permissionMode).toBe("full_access");
  });

  it("sends an initial handoff through chat.subscribe after owner readiness exactly once", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    expect(chatHarness.sent).toHaveLength(0);

    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.content).toEqual(INITIAL_HANDOFF_CONTENT);
    expect(frame.settings).toEqual(INITIAL_HANDOFF_SETTINGS);

    act(() => {
      chatHarness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        message: {
          role: "user",
          messageId: frame.messageId,
          sender: { type: "user", userId: "owner-1" },
          message: {
            kind: "user",
            content: INITIAL_HANDOFF_CONTENT,
            browserAnnotations: [],
          },
          timestamp: 3,
          sessionAnchor: null,
        },
      });
    });

    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs),
    ).toEqual([]);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("sends a later Enter after an unacknowledged initial handoff passes 30 seconds", async () => {
    registerWaitingChatHandoff();
    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => expect(chatHarness.sent).toHaveLength(1));
    const earlier = chatHarness.sent[0];
    if (earlier.kind !== "send") throw new Error("expected send frame");

    await advanceLegendListTime(30_000);
    act(() => {
      useComposerDraftStore.getState().replaceDraft(
        CHAT_ADDRESS,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "later text" }],
            },
          ],
        },
        null,
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "later text",
      ),
    );
    fireEvent.keyDown(screen.getByTestId("composer-editor"), {
      key: "Enter",
      code: "Enter",
    });
    await waitFor(() => expect(chatHarness.sent).toHaveLength(2));
    const later = chatHarness.sent[1];
    if (later.kind !== "send") throw new Error("expected send frame");
    expect(earlier.messageId).not.toBe(later.messageId);
    expect(extractPlainTextFromComposerJSONContent(later.content)).toBe(
      "later text",
    );
    expect(screen.getByText("later text")).toBeTruthy();
    expect(
      extractPlainTextFromComposerJSONContent(
        readComposerDraftSnapshot(CHAT_ADDRESS).content,
      ),
    ).toBe("");
    expect(
      chatHarness.sent.filter(
        (frame) =>
          frame.kind === "send" && frame.messageId === earlier.messageId,
      ),
    ).toHaveLength(1);
  });

  it("consumes an initial handoff after the send action is accepted", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toEqual([]);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(chatHarness.sent).toHaveLength(1);
  });

  // `-MPLN`, the CLASS: every restoration path ends at one unconditional
  // `replaceDraftContent`, so any of them could overwrite a newer unsent
  // draft. The accepted-send pass makes it typical rather than rare - queueing
  // a send and carrying on typing is the ordinary way to use a queue - but the
  // guard belongs at the consumption point, where all four paths arrive.
  it("keeps a newer composer draft and states the restored prompt instead", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    // The user has started a different message while the send was in flight.
    const newerDraft = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "a newer thought" }],
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, newerDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    // The handoff still settles - the restoration was consumed, not stranded.
    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // ...and the newer draft is untouched. The older prompt's own durability
    // is `stateFailedSendRestoration`'s job, asserted at the store level.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(newerDraft);
  });

  // `-NRiY`: submittability is text OR image atoms, and `contentIsSubmittable`
  // is the shared answer. A plain-text reading calls an attachment-only draft
  // empty and this guard then overwrites images the user could have SENT -
  // content that cannot be retyped at all.
  it("keeps an attachment-only newer draft and states the restored prompt", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    const attachmentOnlyDraft = {
      type: "doc" as const,
      content: [
        {
          type: "imageAttachment" as const,
          attrs: {
            id: "image-newer",
            fileName: "newer.png",
            b64content: "zzz",
            mimeType: "image/png",
            size: 64,
            byHashEligible: true,
          },
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, attachmentOnlyDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // The images survive - projecting to "" does not make them absent.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(attachmentOnlyDraft);
  });

  it("marks rejected initial handoffs failed and restores the prompt", async () => {
    registerWaitingChatHandoff();
    // The shared fixture seeds a non-empty draft for the send tests. A chat
    // opened FROM a landing prompt has an empty composer - the prompt went to
    // the host, not to the draft - so this is the precondition the case is
    // named for. With text already there the prompt is stated instead, which
    // the sibling test above pins.
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          CHAT_ADDRESS,
          { type: "doc", content: [{ type: "paragraph" }] },
          null,
        );
    });

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: "NOT_OWNER",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toMatchObject({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Initial landing prompt" }],
        },
      ],
    });
    const failed = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(failed).toMatchObject({ status: "failed" });
    // CONTAINS, not equals. `failureReason` carries the restoration's reason,
    // which is a COMPOSED statement - the host's sentence plus whatever
    // qualifications the send inherited (drift, delivery, worktree). Its exact
    // text is owned by `chat-queue-reconciler` and asserted there; pinning the
    // whole string here made this tile test fail for a qualification firing
    // correctly one layer down.
    expect(failed.failureReason).toContain(
      "Only the agent owner can perform this action.",
    );
  });

  it("does not send an initial handoff while the chat opens read-only", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("viewer", []);
    registerWaitingChatHandoff();

    renderChatTile();

    await waitForChatTileLoaded();

    expect(chatHarness.sent).toHaveLength(0);
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
    ).toMatchObject({
      status: "waitingChat",
      chatId: CHAT_ARTIFACT.id,
    });
    expect(await screen.findByText("Read-only viewer.")).not.toBeNull();
  });

  it("gates pending interview controls from the host access role", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(
      await screen.findByText("Which path should we take?"),
    ).not.toBeNull();
    // A choice in a bot's conversation answers at once, so the owner's is
    // found enabled rather than picked.
    const ownerChoice = screen.getByRole("button", { name: "Option A" });
    if (!(ownerChoice instanceof HTMLButtonElement)) {
      throw new Error("expected the question's choice");
    }
    expect(ownerChoice.disabled).toBe(false);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.queryByText("Which path should we take?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Option A" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("derives owner controls and off-open viewer flags from accessVerdict rather than stale snapshot.access", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        canAct: false,
        accessVerdict: { kind: "allowed" },
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(
      await screen.findByText("Which path should we take?"),
    ).not.toBeNull();
    const choice = screen.getByRole("button", { name: "Option A" });
    if (!(choice instanceof HTMLButtonElement)) {
      throw new Error("expected the question's choice");
    }
    expect(choice.disabled).toBe(false);
    expect(screen.queryByText("Read-only viewer.")).toBeNull();

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
  });

  async function loadChatWithDroppedShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  async function loadBusyChatWithShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  function submitComposerWithEnter(): void {
    // The composer's prompt editor is the only textbox while the inline
    // message editor is closed; its accessible name is the placeholder,
    // which varies with narrow/steer-hint state, so the bare role query is
    // the stable handle.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  }

  it("sends clean during a running turn when no workspace draft is staged", async () => {
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends clean during a running turn when the staged draft restates the binding", async () => {
    useWorktreeIntentStagingStore.getState().stageIntent(
      {
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      },
      {
        entries: [
          {
            kind: "local",
            workspacePath: "/Users/test/project",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    );
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  // The composer's own text through the dialog: kept while it asks, cleared
  // by the confirmed send (which used to leave it behind as a duplicate of
  // the queued message), kept by a dismiss.
  it("clears the composer once Send and switch dispatches its send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
    expect(screen.getByTestId("teardown-commit-immediate").textContent).toBe(
      "Send and switch",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("refuses a second gated send while the folder dialog asks about the first", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    // A next-step send arriving under the dialog must not replace the
    // composer send the dialog is about.
    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(JSON.stringify(frame.content)).not.toContain(
      "/implementation-validation",
    );
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("keeps the composer text when the folder dialog is dismissed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
  });

  // A bot's or a thread's chat runs a send once the turn has ended, so the
  // question about leaving the folder never lists the chat's own running turn
  // as something that will stop.
  async function loadBusyChat(
    managedCommands: ManagedCommand[],
  ): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands,
      });
    });
  }

  // A person's send while a turn runs never stops it, in any view of any chat:
  // it runs once the turn has ended, so the question about leaving the folder
  // never lists the chat's own running turn as something that will stop.
  it.each([
    ["a bot's chat in the bots view", false, false],
    ["a bot's chat in the Detailed view", true, false],
    ["a chat that is not a bot's", false, true],
  ] as const)(
    "in %s, a send during a running turn asks about the shell and not about the turn",
    async (_name, detailed, classic) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      dockChat.forced = classic;
      stageChatWorktreeDraft("/wt/a");
      await loadBusyChatWithShell();

      submitComposerWithEnter();

      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
      const labels = screen.getAllByTestId("teardown-holder-label");
      expect(labels).toHaveLength(1);
      expect(labels[0].textContent).toContain("Shell");
      expect(screen.getByTestId("teardown-disclosure").textContent).not.toMatch(
        /agent is still working|Agent .* will be stopped/,
      );
    },
  );

  it.each([
    ["a bot's chat in the bots view", false, false],
    ["a bot's chat in the Detailed view", true, false],
    ["a chat that is not a bot's", false, true],
  ] as const)(
    "in %s, a send during a running turn with no shell asks nothing and goes out with the folder change",
    async (_name, detailed, classic) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      dockChat.forced = classic;
      stageChatWorktreeDraft("/wt/a");
      await loadBusyChat([]);

      submitComposerWithEnter();

      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      expect(frame.worktreeIntent?.entries[0]).toMatchObject({
        kind: "import",
        worktreePath: "/wt/a",
      });
    },
  );

  // What a send from the composer asks of its host while a turn runs: in a
  // bot's chat shown as a conversation every send steers into the turn; in the
  // Detailed view Enter queues and Cmd/Ctrl+Enter steers, as in any chat.
  function sendKeys(chord: "enter" | "mod-enter"): void {
    fireEvent.keyDown(screen.getByRole("textbox"), {
      key: "Enter",
      ...(chord === "mod-enter" ? { ctrlKey: true } : {}),
    });
  }

  /** A turn the composer's own settings can join: same tuple, steerable. */
  async function loadSteerableTurn(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: {
          ...runningActiveTurn(),
          sameTurnSteeringSupported: true,
          harnessId: SESSION_SETTINGS.harnessId,
          model: SESSION_SETTINGS.model,
          reasoningEffort: SESSION_SETTINGS.reasoningEffort,
          serviceTier: SESSION_SETTINGS.serviceTier,
        },
      });
    });
  }

  async function policyOfSendFrom(chord: "enter" | "mod-enter") {
    await loadSteerableTurn();
    sendKeys(chord);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    return frame.deliveryPolicy;
  }

  it.each([["enter"], ["mod-enter"]] as const)(
    "in a bot's chat in the bots view, %s steers into the running turn, whatever the Steer setting says",
    async (chord) => {
      useSettingsStore.setState({ steerOnModEnterEnabled: false });

      expect(await policyOfSendFrom(chord)).toBe("after_safe_point");
    },
  );

  it.each([
    ["enter", "auto"],
    ["mod-enter", "after_safe_point"],
  ] as const)(
    "in a bot's chat in the Detailed view, %s sends as %s",
    async (chord, policy) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      useSettingsStore.setState({ steerOnModEnterEnabled: true });

      expect(await policyOfSendFrom(chord)).toBe(policy);
    },
  );

  it("in the same chat, Enter steers in the bots view and queues once the view is switched to Detailed", async () => {
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    expect(document.body.innerHTML).not.toContain("to queue");

    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));

    expect(document.body.innerHTML).toContain("to queue");
    sendKeys("enter");
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("auto");
  });

  it("in the Detailed view with the Steer setting off, Cmd/Ctrl+Enter queues too", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: false });

    expect(await policyOfSendFrom("mod-enter")).toBe("auto");
  });

  /** The running turn's settings differ from the composer's: a steer would end it. */
  function turnWithOtherSettings(): void {
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          ...runningActiveTurn(),
          sameTurnSteeringSupported: true,
          harnessId: SESSION_SETTINGS.harnessId,
          model: "claude-other",
          reasoningEffort: SESSION_SETTINGS.reasoningEffort,
          serviceTier: SESSION_SETTINGS.serviceTier,
        },
        turnInProgress: true,
        sendWouldQueue: true,
      });
    });
  }

  it("in a bot's chat in the bots view, a send under other settings than the turn's asks nothing and runs next", async () => {
    await loadSteerableTurn();
    turnWithOtherSettings();

    sendKeys("enter");

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("auto");
  });

  it("in the Detailed view, Cmd/Ctrl+Enter under other settings asks whether to send after the turn, and Send dispatches a send that joins no turn and ends none", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    turnWithOtherSettings();

    sendKeys("mod-enter");

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(chatHarness.sent).toHaveLength(0);
    expect(dialog.textContent).toContain("Send this after the current turn?");
    expect(dialog.textContent).toContain(
      "so this message can't join it. It will run next, under the new settings.",
    );
    expect(dialog.textContent).not.toContain("End the current turn");
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toMatch(/^Send/);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("after_safe_point");
    // The send frame carries no restart confirmation to hand the host.
    expect("restartConfirmed" in frame).toBe(false);
    expect(chatHarness.sent.some((sent) => sent.kind === "queueSteerNow")).toBe(
      false,
    );
  });

  it("in the Detailed view, a queued message's edit saved with Cmd/Ctrl+Enter under other settings keeps the end-the-turn question, and confirming steers it with the restart confirmed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt",
          queueItemId: "queue-edit-steer",
          messageId: "message-queue-edit-steer",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 2,
          updatedAt: 2,
        },
      ],
      SESSION_SETTINGS,
    );
    renderChatTile();
    await waitForChatTileLoaded();
    turnWithOtherSettings();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );

    sendKeys("mod-enter");

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(dialog.textContent).toContain(
      "End the current turn to send with new settings?",
    );
    expect(dialog.textContent).not.toContain(
      "Send this after the current turn",
    );
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toContain("End turn");

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    await waitFor(() => {
      expect(
        chatHarness.sent.some((sent) => sent.kind === "queueSteerNow"),
      ).toBe(true);
    });
    const steer = chatHarness.sent.find(
      (sent) => sent.kind === "queueSteerNow",
    );
    if (steer === undefined) throw new Error("expected queueSteerNow frame");
    expect(steer.restartConfirmed).toBe(true);
  });

  it("names both keys in the empty composer in the Detailed view, and not in the bots view", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    expect(document.body.innerHTML).toContain("to queue");

    cleanup();
    chatHarness.teardown();
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    chatHarness.install("owner", []);
    await loadSteerableTurn();

    expect(document.body.innerHTML).not.toContain("to queue");
  });

  it("gates a next-step click on a staged rebind with the teardown dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual(
        frame.worktreeIntent,
      );
    });
  });

  describe("the seeded worktree overlay", () => {
    const PROJECT = "/Users/test/project";
    const SIBLING = "/Users/test/sibling";

    function seededWorktree(
      workspacePath: string,
      branchName: string,
    ): WorktreeFolderIntent {
      return {
        kind: "worktree",
        workspacePath,
        repoIdentifier: null,
        isPrimary: workspacePath === PROJECT,
        branch: {
          type: "new",
          name: branchName,
          source: "main",
          carryUncommittedChanges: false,
        },
        scripts: null,
      };
    }

    const PROJECT_SEED = seededWorktree(PROJECT, "polite-turtle");
    const SIBLING_SEED = seededWorktree(SIBLING, "polite-otter");

    function seededDelivery(
      state: ChatMessageDeliveryV142["state"],
      entries: ReadonlyArray<WorktreeFolderIntent>,
    ): ChatMessageDeliveryV142 {
      return {
        messageId: "message-1",
        revision: 1,
        state,
        worktreeIntent: { entries: [...entries] },
      };
    }

    function emitSeededSnapshot(
      messageDelivery: ChatMessageDeliveryV142 | null,
      worktreeBinding: WorktreeBinding | null,
    ): void {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
          messageDelivery,
          worktreeBinding,
        });
      });
    }

    function emitDeliveryChanged(delivery: ChatMessageDeliveryV142): void {
      act(() => {
        chatHarness.callbacks().onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          delivery,
        });
      });
    }

    it.each([
      ["the placeholder local binding", testWorktreeBinding()],
      ["no binding yet", null],
    ])(
      "shows only the worktree entries from a pending snapshot over %s",
      async (_label, binding) => {
        renderChatTile();
        await waitForChatTileLoaded();

        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, [
            PROJECT_SEED,
            {
              kind: "local",
              workspacePath: SIBLING,
              repoIdentifier: null,
              isPrimary: false,
            },
          ]),
          binding,
        );

        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries: [PROJECT_SEED],
          });
        });
      },
    );

    const WITHDRAWN_STATE: ChatMessageDeliveryV142["state"] = {
      phase: "withdrawn",
      code: "WORKTREE_SETUP_FAILED",
      reason: "The worktree could not be created.",
      missingHashes: [],
      restore: null,
      restoreClaimed: false,
    };

    it.each<[string, ChatMessageDeliveryV142["state"]]>([
      [
        "started",
        { phase: "started", turnId: "turn-1", assistantMessageId: "reply-1" },
      ],
      ["withdrawn", WITHDRAWN_STATE],
    ])(
      "shows the owed worktree through preparing, then marks it failed at %s",
      async (_label, terminalState) => {
        renderChatTile();
        await waitForChatTileLoaded();
        const entries = [PROJECT_SEED];
        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, entries),
          testWorktreeBinding(),
        );

        emitDeliveryChanged(seededDelivery({ phase: "preparing" }, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries,
          });
        });
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([]);

        emitDeliveryChanged(seededDelivery(terminalState, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
            PROJECT,
          ]);
        });
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries,
        });
      },
    );

    it("drops a failed folder from the overlay and the failed list once the binding has its worktree", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery(WITHDRAWN_STATE, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          SIBLING,
        ]);
      });
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
        entries: [SIBLING_SEED],
      });
    });

    it("retires the overlay when the host nulls the intent during preparing", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      emitSeededSnapshot(
        seededDelivery({ phase: "preparing" }, [PROJECT_SEED]),
        testWorktreeBinding(),
      );
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED],
        });
      });

      emitDeliveryChanged({
        messageId: "message-1",
        revision: 2,
        state: { phase: "preparing" },
        worktreeIntent: null,
      });
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toBeNull();
      });
    });

    it("drops a landed folder and keeps its pending sibling", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery({ phase: "preparing" }, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED],
        });
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [SIBLING_SEED],
        });
      });
    });

    it("puts a newer dispatched intent after the seed, which is what lets it win that folder", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: seededDelivery({ phase: "preparing" }, [
            PROJECT_SEED,
            SIBLING_SEED,
          ]),
        });
      });

      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED, ...dispatched],
        });
      });
    });

    it("takes the folder a dispatched intent names off the failed list of a withdrawn seed", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: {
            ...seededDelivery(WITHDRAWN_STATE, [PROJECT_SEED, SIBLING_SEED]),
            // A withdrawn message is not part of the transcript; naming the
            // visible user message would hide the next-step button.
            messageId: "unrelated-message",
          },
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      const dispatchedPaths = dispatched.map((entry) => entry.workspacePath);
      const expectedFailed = [PROJECT, SIBLING].filter(
        (path) => !dispatchedPaths.includes(path),
      );
      expect(expectedFailed).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual(
          expectedFailed,
        );
      });
    });
  });

  it("sends a next-step click clean when no workspace draft is staged", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("refuses a confirmed next-step send when a blocking approval arrived under the dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-under-dialog", "tool"),
      });
    });

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(
      readStagedWorktreeIntent({
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      }),
    ).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-under-dialog",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("holds an implement-plan click to the next-step send rule under a blocking approval", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), planAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    // One send rule at every point: the Implement button disables exactly like
    // a next-step chip, a click stays refused with or without a staged rebind
    // (identical to the no-draft immediate path), and nothing is sent.
    const implementButton = screen.getByRole("button", { name: "Implement" });
    if (!(implementButton instanceof HTMLButtonElement)) {
      throw new Error("expected implement button");
    }
    expect(implementButton.disabled).toBe(true);
    fireEvent.click(implementButton);
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // Rule flips back with the approval: the click now reaches the rebind
    // gate, which discloses the staged rebind instead of sending silently.
    expect(implementButton.disabled).toBe(false);
    fireEvent.click(implementButton);
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("answers a setup card's ask once the person has confirmed the send", async () => {
    installFreshIndexedDb();
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), setupProposalAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("Ask with a file"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(setupAsk.answer).toBeInstanceOf(Promise);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await expect(setupAsk.answer).resolves.toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("re-discloses the next send while the draft stays staged after a deferral", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps the send confirmation open with a reason when it cannot proceed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(screen.getByTestId("teardown-commit-refusal").textContent).toBe(
      "You don't have permission to send.",
    );

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("re-discloses when staging mutates under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      stageChatWorktreeDraft("/wt/b");
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") {
      throw new Error("expected send frame");
    }
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/b",
    });
  });

  it("drops an armed send when the tile repoints to another chat", async () => {
    stageChatWorktreeDraft("/wt/a");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    rendered.rerender(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        id: "chat-2",
        instanceId: "inst-chat-2",
        name: "Chat 2",
      }),
    );
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("re-discloses when the holder set changes under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [
          runningShellOnProject(),
          {
            ...runningShellOnProject(),
            id: "sh-other",
            command: "sleep 1",
          },
        ],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "sleep 1",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  describe("turn-completed announcement title", () => {
    const REF_NAME = "Untitled agent";

    function seedChatTitled(title: string): EpicHarnessSeed {
      return {
        ...SEED,
        chats: SEED.chats.map((row) => ({ ...row, title })),
      };
    }

    function liveRegionText(): string {
      const region = document.querySelector(
        '[role="status"][aria-live="polite"][aria-atomic="true"]',
      );
      return region === null ? "" : region.textContent;
    }

    async function announcedAfterCompletedTurn(input: {
      readonly liveTitle: string;
      readonly stateTitle: string;
      readonly namesake: boolean;
      /** The turn that completes: one the bot's view draws, or not. */
      readonly turn: Message;
    }): Promise<string> {
      harness.teardown();
      chatHarness.teardown();
      harness.install(seedChatTitled(input.liveTitle), "editor");
      chatHarness.install("owner", []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // The tile ref keeps its opening-name snapshot, as a chat opened before
      // its title was generated does.
      render(
        chatTileTestTree(queryClient, true, {
          ...CHAT_ARTIFACT,
          name: REF_NAME,
          ...(input.namesake ? { ownerUserId: "owner-1" } : {}),
        }),
      );
      await waitForChatTileLoaded();

      if (input.namesake) {
        const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
        if (epic === null) throw new Error("missing epic");
        const state = epic.store.getState();
        const chat = state.chats.byId[CHAT_ARTIFACT.id];
        act(() => {
          state.applyChatRecordRefs(
            [
              {
                chatId: chat.id,
                ownerUserId: "namesake-owner",
                originHostId: HOST_ID,
                ownerEpoch: 0,
                title: input.liveTitle,
                publicId: null,
                pendingMove: false,
                runSettingsSummary: null,
              },
            ],
            null,
            true,
            "owner-1",
          );
          epic.store.setState({
            chats: {
              ...state.chats,
              byId: {
                ...state.chats.byId,
                [chat.id]: { ...chat, userId: "namesake-owner" },
              },
            },
          });
        });
      }
      const callbacks = chatHarness.callbacks();
      const withStateTitle: ChatStreamCallbacks = {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, title: input.stateTitle },
            },
          });
        },
      };
      const assistant = input.turn;
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: withStateTitle,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), assistant],
          activeTurn: null,
        });
      });
      await settleLegendList();
      return liveRegionText();
    }

    it("announces the projected live title, not the ref's opening-name snapshot", async () => {
      // Restoring `taskTitle={props.node.name}` announces "Untitled agent
      // finished responding." here: the ref name is REF_NAME while the store
      // holds "Real Title", so the exact-text assertion goes red.
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Real Title finished responding.");
    });

    it("falls back to the chat state title when the live title is empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("State Title finished responding.");
    });

    it("falls back to the ref name when both titles are empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Untitled agent finished responding.");
    });
    it("uses the authorized in-tile title when the task projection holds a namesake", async () => {
      expect(
        await announcedAfterCompletedTurn({
          liveTitle: "Namesake title",
          stateTitle: "Authorized session title",
          namesake: true,
          turn: sendToPersonAssistantMessage(),
        }),
      ).toBe("Authorized session title finished responding.");
    });
    it("announces nothing when a turn the bot's view hides finishes", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: nextStepsAssistantMessage(),
      });
      expect(text).toBe("");
    });

    it("announces a finishing turn that sends the person a message, as the control", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Real Title finished responding.");
    });
  });

  it("shows the store's OpenCode line hold beside the composer, and drops it when the store clears it", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();

    act(() => {
      handle.store.setState({
        opencodeLineHeld: { line: 1, reason: "model_unavailable" },
      });
    });
    expect(
      screen.getByTestId("chat-composer-opencode-line-held").textContent,
    ).toBe(
      "Stays on OpenCode 1.x because OpenCode 2.x can't run this message.",
    );

    act(() => {
      handle.store.setState({ opencodeLineHeld: undefined });
    });
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();
  });

  describe("the accumulated-changes panel while a turn streams", () => {
    const HOST_FILE_COUNT = 200;
    const LIVE_FILE = "src/live-only-file.ts";

    function hostChange(index: number): ChatAccumulatedFileChange {
      return {
        filePath: `src/host/file-${String(index).padStart(3, "0")}.ts`,
        operation: "edit",
        diffSource: "snapshot",
        beforeContent: "const a = 1;\n",
        afterContent: "const a = 2;\nconst b = 3;\n",
        reason: "snapshot",
        undoable: true,
        artifact: null,
      };
    }

    async function openPanelOverStreamingTurn(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          accumulatedFileChanges: Array.from(
            { length: HOST_FILE_COUNT },
            (_, index) => hostChange(index),
          ),
          activeTurn: runningActiveTurn(),
        });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("accumulated-changes-summary"),
        ).not.toBeNull();
      });
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          screen.getByText("file-199.ts", { exact: false }),
        ).not.toBeNull();
      });
    }

    it("does not re-render any row when a reasoning delta streams in", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      await advanceLegendListTime(500);
      trustedMarkupSpy.calls = 0;
      // Idle time alone repaints nothing, so a count after the delta is the delta's.
      await advanceLegendListTime(500);
      expect(trustedMarkupSpy.calls).toBe(0);

      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Picking the cheaper path.",
      });
      // The delta rides the flush coordinator, so it is on screen only once the
      // coordinator has applied it.
      await waitFor(() => {
        expect(
          screen.getByText("Picking the cheaper path.", { exact: false }),
        ).not.toBeNull();
      });
      await advanceLegendListTime(500);

      expect(trustedMarkupSpy.calls).toBe(0);
    });

    it("re-renders no panel row on a reasoning delta while the turn has its own file row", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-live",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      const panel = () => screen.getByTestId("accumulated-changes-panel");
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        trustedMarkupSpy.calls = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(trustedMarkupSpy.calls).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return trustedMarkupSpy.calls;
      };

      // The live file also has a card in the transcript, which re-renders with
      // its message on every delta and draws the same icon. Fold the panel away
      // to measure that alone, then the panel open must add nothing to it.
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).toBeNull();
      });
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });

    it("lists a file only the active turn wrote, and moves its counts on a later edit", async () => {
      await openPanelOverStreamingTurn();
      const rowText = (): string | null => {
        const undo = within(
          screen.getByTestId("accumulated-changes-panel"),
        ).queryByLabelText(`Undo changes to ${LIVE_FILE}`);
        return undo?.closest(".group")?.textContent ?? null;
      };

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-1",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+3\u22121$/);
      });

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-2",
        timestamp: 5,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "b".repeat(64),
        afterHash: "c".repeat(64),
        additions: 2,
        deletions: 0,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+5\u22121$/);
      });
    });
  });

  describe("the pinned todo list while a turn streams", () => {
    it("re-renders no todo row on a reasoning delta", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          activeTurn: runningActiveTurn(),
        });
      });
      deliverBlockEvent({
        type: "todo.updated",
        blockId: "todo-live",
        timestamp: 4,
        items: [
          { id: "todo-a", text: "Draft the plan", status: "pending" },
          { id: "todo-b", text: "Ship the fix", status: "pending" },
        ],
      });
      const panel = () => screen.getByTestId("pinned-todo-panel");
      await waitFor(() => {
        expect(panel()).not.toBeNull();
      });
      const toggle = () => within(panel()).getByRole("button");
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        pendingTodoIconSpy.renders = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(pendingTodoIconSpy.renders).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return pendingTodoIconSpy.renders;
      };

      // The same checklist may also be drawn in the transcript, and that card
      // re-renders with its message on every delta. Measure it alone with the
      // dock's list folded; opening the list must then add nothing to it.
      expect(screen.queryByTestId("pinned-todo-list")).toBeNull();
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(toggle());
      await waitFor(() => {
        expect(
          screen.getByText("Ship the fix", { selector: "span" }),
        ).not.toBeNull();
        expect(screen.getByTestId("pinned-todo-list")).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });
  });
});
