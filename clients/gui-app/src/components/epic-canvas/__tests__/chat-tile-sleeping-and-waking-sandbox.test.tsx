/**
 * `<ChatTile />` composer picks made while the chat's sandbox sleeps and the
 * message box while the chat's sandbox wakes.
 */
import {
  BLANK_CHAT,
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  LATE_LINE,
  PENDING_DRAFT_CONTENT,
  PERSONAL_SANDBOX_ENVIRONMENT,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  READ_ON_ITS_HOST,
  SEED,
  SESSION_SETTINGS,
  type TeamHostState,
  approvalState,
  chatDraftPlainText,
  chatHarness,
  chatStarterRecord,
  chatTileProviders,
  chatTileTestTree,
  chooseOwnMessageAction,
  claimWaitingMessageInAnotherTab,
  cloudChatListTestState,
  composerProvidersTestState,
  emitChatSnapshotWithMessages,
  expectNoticeUntilRelease,
  expectPressSays,
  getButtonByAriaLabel,
  getButtonContainingText,
  harness,
  harnessCatalogRow,
  harnessCatalogTestState,
  hostUserMessage,
  installChatTileSuiteHooks,
  installHostDirectory,
  installResolvedToolbarCatalog,
  modelCatalogRow,
  mountOwnTeamChatOverSandbox,
  mountedPoolWire,
  nextStepsAssistantMessage,
  openHydratedChat,
  otherTabWaiting,
  placeFreshPoolTile,
  planAssistantMessage,
  poolChatRoutingTestState,
  poolComposerActionsTestState,
  poolDirectoryListeners,
  poolWindowedSnapshot,
  prepareShortChat,
  publishClaudeInstall,
  publishPoolDirectoryChange,
  queryButtonByAriaLabel,
  remoteSessionTestState,
  renderChatTile,
  renderRestingCopy,
  renderServedAtRest,
  runStatusForActiveTurn,
  runningActiveTurn,
  runningShellOnProject,
  sandboxCatalogueTestState,
  seedTypedDraft,
  sendDraft,
  setTeamHost,
  signedInTerminalCodex,
  stageChatWorktreeDraft,
  streamingInterviewAssistantMessage,
  taskSandboxTestState,
  teamListTestState,
  testWorktreeBinding,
  toastTexts,
  waitForChatTileLoaded,
  workspaceRpcTestState,
  workspaceSelectorTestState,
} from "./chat-tile-test-support";
import { toast } from "sonner";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { sandboxQueryKeys } from "@/lib/query-keys/sandbox-query-keys";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";
import type { SandboxLifecycleVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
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
  type RenderResult,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { QueryClient } from "@tanstack/react-query";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import { resetHostOlderThanDataRefusalsForTests } from "@/lib/chats/host-older-than-data-refusals";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { createAppQueryClient } from "@/lib/query-client";
import { sandboxListReadSentAt } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatActiveTurn,
  ChatPendingInterviewState,
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { environmentStatusResponseSchemaV11 } from "@traycer/protocol/host/environment-schemas";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  userSubscription,
  teamSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { openMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useChangeHostDialogStore } from "@/stores/chats/change-host-dialog-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { pendingFileAttachmentIds } from "@/lib/composer/file-attachments";
import { readFileAttachmentUploadStatus } from "@/lib/composer/file-attachment-upload";
import { buildComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import { fileTransfer } from "@/lib/composer/__tests__/file-drop-fixtures";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";
import { forgetListedSandboxStates } from "@/stores/sandboxes/listed-sandbox-states-store";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { drawQueueAsRows } from "./queue-rows-test-support";

describe("<ChatTile />", () => {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);

  describe("picks made while the chat's sandbox sleeps", () => {
    const OWN: ChatRunSettings = {
      harnessId: "codex",
      model: "queued-model",
      permissionMode: "full_access",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    };
    const ON_AUTO: ChatRunSettings = { ...OWN, permissionMode: "auto" };
    const PICKED_MODEL = "claude-live, Thinking high";
    const AUTO_LABEL = "Auto — Experimental";

    function catalogRow(
      id: GuiHarnessCatalogEntry["id"],
      supportedPermissionModes: GuiHarnessCatalogEntry["supportedPermissionModes"],
      slug: string,
    ): GuiHarnessCatalogEntry {
      return {
        ...harnessCatalogRow({ id, supportedPermissionModes }),
        models: [modelCatalogRow(id, slug)],
      };
    }

    const EVERY_MODE: GuiHarnessCatalogEntry["supportedPermissionModes"] = [
      "supervised",
      "full_access",
      "auto",
    ];

    beforeEach(() => {
      // The line Auto is offered from.
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.toolbarModelsReady = true;
      harnessCatalogTestState.harnesses = [
        catalogRow("claude", EVERY_MODE, "claude-live"),
        catalogRow("codex", EVERY_MODE, "queued-model"),
        catalogRow("cursor", ["full_access"], "composer-live"),
      ];
      workspaceRpcTestState.answerSettingsWrite = null;
    });

    afterEach(() => {
      workspaceRpcTestState.answerSettingsWrite = null;
      useKeptPicksStore.setState({ byChat: {} });
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
    });

    function composer() {
      const focused = getFocusedComposerControls();
      if (focused === null) throw new Error("expected composer controls");
      return focused;
    }

    /** A model with its effort, and Auto, as a person picks them in the box. */
    function pickModelAndAuto(): void {
      act(() => composer().controls.selectModel("claude", "claude-live"));
      act(() => composer().controls.setReasoning("high"));
      act(() => composer().controls.setPermission("auto"));
    }

    interface SleepingCopy {
      readonly copy: string;
      readonly render: (handle: ChatSessionStoreHandle) => RenderResult;
    }

    const PERSONAL: SleepingCopy = {
      copy: "a personal sandbox's copy",
      render: (handle) => renderRestingCopy(handle, READ_ON_ITS_HOST),
    };
    const COPIES: ReadonlyArray<SleepingCopy> = [
      PERSONAL,
      {
        copy: "a team sandbox's chat the cloud serves",
        render: (handle) =>
          renderServedAtRest({ ...handle, servingHostId: POOL_HOST_ID }),
      },
    ];

    /** Opens the live chat on `own`, closes it, and gives back its session. */
    async function closedChat(
      own: ChatRunSettings,
    ): Promise<ChatSessionStoreHandle> {
      const live = await openHydratedChat({ ...BLANK_CHAT, settings: own });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the live session");
      live.unmount();
      return handle;
    }

    async function showCopy(
      copy: SleepingCopy,
      handle: ChatSessionStoreHandle,
    ) {
      const rendered = copy.render(handle);
      await waitFor(() => expect(getFocusedComposerControls()).not.toBeNull());
      await advanceLegendListTime(0);
      return rendered;
    }

    async function sleepingChat(copy: SleepingCopy, own: ChatRunSettings) {
      return showCopy(copy, await closedChat(own));
    }

    /** The host's snapshot of the chat once it is awake, or again. */
    function hostShows(input: {
      readonly settings: ChatRunSettings;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly messages: ReadonlyArray<Message>;
      readonly activeTurn: ChatActiveTurn | null;
      readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
    }): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          ...input,
        });
      });
    }

    const IDLE = {
      queueItems: [],
      messages: [hostUserMessage()],
      activeTurn: null,
      pendingInterviews: [],
    };

    /** The live tile after the wake, before the host has said anything. */
    async function wakingTile() {
      chatHarness.teardown();
      chatHarness.installDeferred();
      const rendered = renderChatTile();
      await advanceLegendListTime(0);
      return rendered;
    }

    async function wake(settings: ChatRunSettings) {
      const rendered = await wakingTile();
      hostShows({ ...IDLE, settings });
      await settleLegendList();
      return rendered;
    }

    function heldMessages() {
      return Object.values(usePendingSandboxSendStore.getState().sends);
    }

    function sentFrames(kind: ChatSubscribeClientFrame["kind"]) {
      return chatHarness.sent.filter((frame) => frame.kind === kind);
    }

    describe.each(COPIES)("over $copy", (copy) => {
      it("sends the host nothing at the pick, and puts a picked model, effort and Auto in the live box and on the host after the wake", async () => {
        const asleep = await sleepingChat(copy, OWN);
        pickModelAndAuto();
        await advanceLegendListTime(0);
        expect(workspaceRpcTestState.settingsWrites).toEqual([]);
        expect(chatHarness.sent).toEqual([]);
        asleep.unmount();

        await wake(OWN);

        expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
        expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
        expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toEqual({
          ...ON_AUTO,
          harnessId: "claude",
          model: "claude-live",
          reasoningEffort: "high",
        });
      });

      it("keeps a permission mode the host changed meanwhile when only the model was picked", async () => {
        const asleep = await sleepingChat(copy, OWN);
        act(() => composer().controls.selectModel("claude", "claude-live"));
        act(() => composer().controls.setReasoning("high"));
        asleep.unmount();

        await wake(ON_AUTO);

        expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
        expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toEqual({
          ...ON_AUTO,
          harnessId: "claude",
          model: "claude-live",
          reasoningEffort: "high",
        });
      });

      it("shows the pick in a reopened tile and in a second one, and a message sent there carries it", async () => {
        const handle = await closedChat(OWN);
        const first = await showCopy(copy, handle);
        pickModelAndAuto();
        first.unmount();

        await showCopy(copy, handle);
        await showCopy(copy, handle);

        const models = screen.getAllByRole("button", { name: PICKED_MODEL });
        expect(models).toHaveLength(2);
        expect(
          screen.getAllByRole("button", { name: AUTO_LABEL }),
        ).toHaveLength(2);
        fireEvent.click(screen.getAllByRole("button", { name: "Send" })[0]);
        expect(heldMessages().map((held) => held.settings)).toEqual([
          {
            ...ON_AUTO,
            harnessId: "claude",
            model: "claude-live",
            reasoningEffort: "high",
          },
        ]);
      });
    });

    it("gives the host a model picked over a chat stored on a mode that was removed", async () => {
      const stored: ChatRunSettings = { ...OWN, permissionMode: "supervised" };
      const asleep = await sleepingChat(PERSONAL, stored);
      act(() => composer().controls.selectModel("claude", "claude-live"));
      asleep.unmount();

      await wake(stored);

      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    it("keeps nothing, and writes nothing more, when a down session comes back already on the model picked", async () => {
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({ hostId: HOST_ID }),
      ];
      await openHydratedChat({ ...BLANK_CHAT, settings: OWN });
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      const [written] = workspaceRpcTestState.writtenRunSettings;
      workspaceRpcTestState.writtenRunSettings.length = 0;

      hostShows({ ...IDLE, settings: written });
      await settleLegendList();

      expect(useKeptPicksStore.getState().byChat).toEqual({});
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    it.each([
      {
        other: "another account",
        chat: { userId: "owner-2", epicId: EPIC_ID, hostId: HOST_ID },
      },
      {
        other: "a chat with the same id in another task",
        chat: { userId: "owner-1", epicId: "epic-other", hostId: HOST_ID },
      },
      {
        other: "the chat on another host",
        chat: { userId: "owner-1", epicId: EPIC_ID, hostId: "host-other" },
      },
    ])("shows nothing picked for $other", async ({ chat }) => {
      useKeptPicksStore
        .getState()
        .keep(
          { ...chat, chatId: CHAT_ARTIFACT.id },
          { agent: null, permissionMode: "auto" },
          OWN,
          null,
        );

      await sleepingChat(PERSONAL, OWN);

      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(queryButtonByAriaLabel(AUTO_LABEL)).toBeNull();
    });

    function failedTurnMessage(): Message {
      const base = streamingInterviewAssistantMessage();
      if (base.role !== "assistant")
        throw new Error("expected an assistant row");
      return {
        ...base,
        messageId: "failed-turn-msg",
        turnId: "turn-failed",
        blocks: [
          {
            type: "error",
            blockId: "failed-turn-block",
            status: "completed",
            timestamp: 2,
            message: "The provider stopped answering",
            recoverable: true,
            code: null,
            failure: null,
          },
        ],
      };
    }

    async function pickAutoWhileAsleep(): Promise<void> {
      const asleep = await sleepingChat(PERSONAL, OWN);
      act(() => composer().controls.setPermission("auto"));
      asleep.unmount();
    }

    it("shows the live chat, with its failed turn, question and approval, only once the host has Auto", async () => {
      await pickAutoWhileAsleep();
      let take: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          take = () => resolve({ updated: true });
        });
      await wakingTile();
      hostShows({
        ...IDLE,
        settings: OWN,
        messages: [
          hostUserMessage(),
          failedTurnMessage(),
          streamingInterviewAssistantMessage(),
        ],
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
      act(() => {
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
      await advanceLegendListTime(1_000);

      expect(
        screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeTruthy();
      expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
      expect(screen.queryByText("Which path should we take?")).toBeNull();

      act(() => take());
      await settleLegendList();

      expect(screen.getByText("The bot couldn't reply.")).toBeTruthy();
      expect(screen.getByText("Which path should we take?")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
      expect(screen.queryByText(LATE_LINE)).toBeNull();
    });

    it.each([
      {
        answer: "refuses Auto",
        write: () => Promise.reject(new Error("refused")),
      },
      {
        answer: "never answers",
        // Answered only when the case ends: writes to one chat go out in turn,
        // so one left open would hold back every later case's.
        write: () =>
          new Promise<{ updated: boolean }>((resolve) => {
            onTestFinished(() => resolve({ updated: true }));
          }),
      },
      {
        answer: "takes no update",
        write: () => Promise.resolve({ updated: false }),
      },
    ])(
      "shows the chat on Full access after ten seconds when the host $answer",
      async ({ write }) => {
        await pickAutoWhileAsleep();
        workspaceRpcTestState.answerSettingsWrite = write;
        await wakingTile();
        hostShows({ ...IDLE, settings: OWN });
        await advanceLegendListTime(9_000);
        expect(
          screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
        ).toBeTruthy();

        await advanceLegendListTime(1_000);
        await settleLegendList();

        expect(screen.getByText(LATE_LINE)).toBeTruthy();
        expect(getButtonByAriaLabel("Full access")).toBeTruthy();
        expect((await sendDraft()).permissionMode).toBe("full_access");
      },
    );

    /** Full access picked while asleep, over a chat on Auto with work open. */
    async function wakeBusyWithFullAccessKept(
      messages: ReadonlyArray<Message>,
    ): Promise<void> {
      // The view that lists the waiting messages with their own buttons.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.setPermission("full_access"));
      asleep.unmount();
      await wakingTile();
      hostShows({
        settings: ON_AUTO,
        queueItems: [waitingMessage()],
        messages,
        // On the chat's own model, so a waiting message can be steered into it.
        activeTurn: {
          ...runningActiveTurn(),
          model: ON_AUTO.model,
          reasoningEffort: ON_AUTO.reasoningEffort,
          sameTurnSteeringSupported: true,
        },
        pendingInterviews: [],
      });
      act(() => {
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
      await settleLegendList();
    }

    function waitingMessage(): ChatQueuedPromptItem {
      return {
        kind: "prompt",
        queueItemId: "queue-waiting",
        messageId: "message-waiting",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: ON_AUTO,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
    }

    it("sends nothing for a kept Full access until the person sends a message, which carries it", async () => {
      await wakeBusyWithFullAccessKept([hostUserMessage()]);

      expect(chatHarness.sent).toEqual([]);
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);

      answerApprovalElsewhere();
      fireEvent.click(
        screen.getByRole("button", { name: "Steer queued message now" }),
      );
      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "queueSteerNow"
            ? [frame.newSettings?.permissionMode]
            : [],
        ),
      ).toEqual(["auto"]);

      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      expect(
        workspaceRpcTestState.writtenRunSettings.map((written) => [
          written.model,
          written.permissionMode,
        ]),
      ).toEqual([["claude-live", "auto"]]);
      expect(sentFrames("activePermissionModeUpdate")).toEqual([]);
      expect(sentFrames("approvalDecision")).toEqual([]);

      // The turn still runs, so the next message goes by Enter and waits.
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "send" ? [frame.settings.permissionMode] : [],
        ),
      ).toEqual(["full_access"]);
    });

    /** An open approval holds back a next step and a steer alike. */
    function answerApprovalElsewhere(): void {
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
    }

    it("carries a kept Full access on a next step", async () => {
      await wakeBusyWithFullAccessKept([
        hostUserMessage(),
        nextStepsAssistantMessage(),
      ]);

      answerApprovalElsewhere();
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );

      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "send" ? [frame.settings.permissionMode] : [],
        ),
      ).toEqual(["full_access"]);
    });

    it("shows a picked Cursor with Full access over a chat on Auto, writes nothing after the wake, and sends both with the next message", async () => {
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.selectModel("cursor", "composer-live"));
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("cursor");
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      asleep.unmount();

      await wake(ON_AUTO);

      expect(composer().catalogSelection.harnessId).toBe("cursor");
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);
      expect(chatHarness.sent).toEqual([]);
      expect(await sendDraft()).toMatchObject({
        harnessId: "cursor",
        model: "composer-live",
        permissionMode: "full_access",
      });
    });

    function unlisted(
      id: GuiHarnessCatalogEntry["id"],
    ): GuiHarnessCatalogEntry {
      return {
        ...harnessCatalogRow({ id, supportedPermissionModes: EVERY_MODE }),
        modelsLoading: true,
      };
    }

    /** The computer lists `id`'s models, and the host speaks again. */
    async function listModels(
      id: GuiHarnessCatalogEntry["id"],
      slug: string,
    ): Promise<void> {
      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) => (row.id === id ? catalogRow(id, EVERY_MODE, slug) : row),
      );
      hostShows({ ...IDLE, settings: OWN });
      await advanceLegendListTime(0);
    }

    function writtenAgents() {
      return workspaceRpcTestState.writtenRunSettings.map((written) => [
        written.harnessId,
        written.model,
      ]);
    }

    async function wakeWithUnlistedProviderKept(): Promise<void> {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
        unlisted("amp"),
      ];
      const asleep = await sleepingChat(PERSONAL, OWN);
      act(() => composer().controls.switchHarness("opencode"));
      asleep.unmount();
      // The live computer has answered providers.list. Only its model
      // list is outstanding when this sandbox wakes.
      composerProvidersTestState.providers = [];
      await wake(OWN);
    }

    it("holds a provider with no listed models in the live box without sending, and gives it to the host once listed", async () => {
      await wakeWithUnlistedProviderKept();

      expect(composer().catalogSelection.harnessId).toBe("opencode");
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(writtenAgents()).toEqual([]);

      await listModels("opencode", "open-live");

      expect(writtenAgents().at(-1)).toEqual(["opencode", "open-live"]);
    });

    it("stays on a second provider with no listed models picked in the live box, and gives that one to the host", async () => {
      await wakeWithUnlistedProviderKept();

      act(() => composer().controls.switchHarness("amp"));
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("amp");
      // The chat's mode changes on the host before amp's models are listed.
      hostShows({ ...IDLE, settings: ON_AUTO });
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("amp");

      await listModels("amp", "amp-live");

      expect(composer().catalogSelection.harnessId).toBe("amp");
      expect(writtenAgents().at(-1)).toEqual(["amp", "amp-live"]);
    });

    /** The store of the live chat's session, as the app's driver has it. */
    function liveSession(): ChatSessionStoreHandle["store"] {
      const session = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (!session) throw new Error("the chat has no session");
      return session.store;
    }

    it("shows a model picked after the press all the time, and writes it only once the chat shows the held message", async () => {
      const asleep = await sleepingChat(PERSONAL, OWN);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const [held] = heldMessages();
      act(() => composer().controls.selectModel("claude", "claude-live"));
      act(() => composer().controls.setReasoning("high"));
      asleep.unmount();
      // The held message waits on: waking the tile must not drop it.
      expect(heldMessages()).toEqual([held]);

      await wake(OWN);
      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents()).toEqual([]);

      // What the app's driver records when the host takes the message.
      const messageId = "message-held";
      act(() => {
        useKeptPicksStore.getState().messageSent(
          {
            userId: "owner-1",
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            hostId: HOST_ID,
          },
          {
            messageId,
            settings: OWN,
            answeredOver: liveSession().getState().chat,
          },
        );
        usePendingSandboxSendStore.setState({ sends: {} });
      });
      await advanceLegendListTime(0);
      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents()).toEqual([]);

      hostShows({
        ...IDLE,
        settings: OWN,
        queueItems: [
          {
            ...waitingMessage(),
            messageId,
            settings: OWN,
          },
        ],
      });
      await settleLegendList();

      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    it("writes a pick made while a sandbox's session is down, and keeps it for after the wake", async () => {
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({ hostId: HOST_ID }),
      ];
      const live = await openHydratedChat({ ...BLANK_CHAT, settings: OWN });
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      expect(writtenAgents()).toEqual([["claude", "claude-live"]]);
      live.unmount();
      workspaceRpcTestState.writtenRunSettings.length = 0;

      // The sandbox slept before the write reached the chat.
      await wake(OWN);

      expect(composer().catalogSelection.harnessId).toBe("claude");
      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    const THIS_CHAT = {
      userId: "owner-1",
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: HOST_ID,
    };
    const AUTO_PICK = { agent: null, permissionMode: "auto" } as const;

    /** The tile's text a second after the host refuses the chat's stream. */
    function hostCloses(code: string): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code,
              reason: "The chat could not be opened.",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    async function textOfRefusedChat(code: string): Promise<string | null> {
      const rendered = await wakingTile();
      hostCloses(code);
      await advanceLegendListTime(1_000);
      const text = rendered.container.textContent;
      rendered.unmount();
      return text;
    }

    it.each([
      "CHAT_STORE_UNUSABLE",
      "CHAT_NOT_VISIBLE",
      HOST_OLDER_THAN_DATA_FATAL_CODE,
    ])(
      "shows a chat refused with %s before it loaded as it does without a pick",
      async (code) => {
        const without = await textOfRefusedChat(code);
        resetHostOlderThanDataRefusalsForTests();
        useKeptPicksStore.getState().keep(THIS_CHAT, AUTO_PICK, OWN, null);

        expect(await textOfRefusedChat(code)).toBe(without);
      },
    );

    it("shows the chat at once when the host closes one that a kept Auto holds closed", async () => {
      useKeptPicksStore.getState().keep(THIS_CHAT, AUTO_PICK, OWN, null);
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          onTestFinished(() => resolve({ updated: true }));
        });
      await wakingTile();
      hostShows({ ...IDLE, settings: OWN });
      await advanceLegendListTime(1_000);
      const preContent = `chat-tile-pre-content-${CHAT_ARTIFACT.id}`;
      expect(screen.getByTestId(preContent)).toBeTruthy();

      hostCloses(HOST_OLDER_THAN_DATA_FATAL_CODE);
      await settleLegendList();

      expect(screen.queryByTestId(preContent)).toBeNull();
      expect(screen.getByText("Host chat content")).toBeTruthy();
    });

    it("opens a chat whose agent knows no Auto at once, on Full access, and says Auto is not on", async () => {
      harnessCatalogTestState.harnesses = [
        {
          ...catalogRow("claude", EVERY_MODE, "claude-live"),
          models: [
            modelCatalogRow("claude", "claude-live"),
            modelCatalogRow("claude", "claude-other"),
          ],
        },
        catalogRow("cursor", ["full_access"], "composer-live"),
      ];
      const asleep = await sleepingChat(PERSONAL, {
        ...OWN,
        harnessId: "claude",
        model: "claude-live",
      });
      act(() => composer().controls.selectModel("claude", "claude-other"));
      act(() => composer().controls.setPermission("auto"));
      asleep.unmount();

      await wake({ ...OWN, harnessId: "cursor", model: "composer-live" });

      expect(
        screen.queryByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeNull();
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(screen.getByText(LATE_LINE)).toBeTruthy();
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);
    });

    it("shows the cloud's copy at once with Auto kept, and the live chat of the same tile only once the host has Auto", async () => {
      let take: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          take = () => resolve({ updated: true });
        });
      // jsdom draws no transcript row without a height.
      setLegendListScrollContainerScrollHeightOverride(700);
      const tabId = "team-chat-kept-auto";
      // The viewer is in this chat's team, so the cloud's copy takes their
      // messages and shows its box.
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      cloudChatListTestState.creatorUserId = "owner-1";
      cloudChatListTestState.ownerUserId = "env_team";
      teamListTestState.teamIds = ["env_team"];
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          state: "stopped",
          environmentId: "team-env",
        }),
      ];
      poolComposerActionsTestState.auth.getTeamEnvironment.mockResolvedValue({
        kind: "ok",
        environmentId: "team-env",
      });
      poolComposerActionsTestState.account.user = userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 100,
        }),
        [teamSubscription(100)],
      );
      sandboxCatalogueTestState.catalogue = { providers: [] };
      const { node } = placeFreshPoolTile(tabId, "env_team");
      useKeptPicksStore
        .getState()
        .keep({ ...THIS_CHAT, chatId: node.id }, AUTO_PICK, OWN, null);
      function snapshot(messageText: string, canAct: boolean) {
        const frame = poolWindowedSnapshot({
          ownerUserId: "env_team",
          messageText,
          canAct,
        });
        return {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, settings: OWN },
          },
        };
      }
      const { opened } = mountedPoolWire(node, true, tabId, null);
      await advanceLegendListTime(0);

      act(() =>
        opened[0].session.emit(snapshot("The cloud's copy", false), null),
      );
      await settleLegendList();

      expect(screen.getByText("The cloud's copy")).toBeTruthy();
      expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      act(() => setTeamHost("running"));
      await advanceLegendListTime(0);
      act(() => opened[1].session.emit(snapshot("The live chat", true), null));
      await settleLegendList();

      expect(screen.queryByText("The live chat")).toBeNull();

      act(() => take());
      await settleLegendList();

      expect(screen.getByText("The live chat")).toBeTruthy();
      expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
    });

    async function keepUnlistedProvider(own: ChatRunSettings): Promise<void> {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const asleep = await sleepingChat(PERSONAL, own);
      act(() => composer().controls.switchHarness("opencode"));
      asleep.unmount();
      // The live computer has answered providers.list. Only its model
      // list is outstanding when this sandbox wakes.
      composerProvidersTestState.providers = [];
    }

    it.each([
      [
        "a next-step suggestion",
        nextStepsAssistantMessage,
        () => getButtonContainingText("/implementation-validation all"),
      ],
      [
        "Implement",
        planAssistantMessage,
        () =>
          screen.getByRole<HTMLButtonElement>("button", { name: "Implement" }),
      ],
      [
        "an edited message",
        nextStepsAssistantMessage,
        async () => {
          await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
          return getButtonByAriaLabel("Send edit");
        },
      ],
    ] as const)(
      "does not send %s while a kept provider has no listed models, and says why",
      async (_name, answer, button) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        await keepUnlistedProvider(OWN);
        await wakingTile();
        hostShows({
          ...IDLE,
          settings: OWN,
          messages: [hostUserMessage(), answer()],
        });
        await settleLegendList();

        expectPressSays(
          await button(),
          "The agent's model is loading — try again in a moment.",
        );
      },
    );

    it("keeps React off while a kept provider has no listed models, saying why, and sends the reaction once they are listed", async () => {
      // React is offered on a bot's bubble, on a chat line that takes it.
      setCourierDetailedView(CHAT_ARTIFACT.id, false);
      setLegendListScrollContainerScrollHeightOverride(700);
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR },
          ],
        ]),
      );
      onTestFinished(() => resetNegotiatedStreamVersions());
      await keepUnlistedProvider(OWN);
      await wakingTile();
      const conversation = {
        ...IDLE,
        settings: OWN,
        messages: [opening(), botSend()],
      };
      hostShows(conversation);
      await settleLegendList();
      const react = (): HTMLButtonElement =>
        screen.getByRole<HTMLButtonElement>("button", { name: "React" });

      expectPressSays(
        react(),
        "The agent's model is loading — try again in a moment.",
      );

      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) =>
          row.id === "opencode"
            ? catalogRow("opencode", EVERY_MODE, "open-live")
            : row,
      );
      hostShows(conversation);
      await advanceLegendListTime(0);

      expect(react().getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(react());
      fireEvent.click(await screen.findByRole("button", { name: "Heart" }));
      expect(sentFrames("send")).toHaveLength(1);
    });

    it("refuses a next step confirmed after a provider with no listed models was picked, and says why", async () => {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.setPermission("full_access"));
      asleep.unmount();
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await wakingTile();
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: ON_AUTO,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      await settleLegendList();
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      act(() => composer().controls.switchHarness("opencode"));
      await advanceLegendListTime(0);
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(sentFrames("send")).toEqual([]);
      expect(toastTexts().slice(toastsBefore)).toContain(
        "The agent's model is loading — try again in a moment.",
      );
    });

    it("ends a provider picked over the copy when the chat got another model before that provider's models were listed", async () => {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const handle = await closedChat(OWN);
      const copy = await showCopy(PERSONAL, handle);
      act(() => composer().controls.switchHarness("opencode"));
      const moved: ChatRunSettings = { ...OWN, model: "other-model" };
      hostShows({ ...IDLE, settings: moved });
      await advanceLegendListTime(0);
      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) =>
          row.id === "opencode"
            ? catalogRow("opencode", EVERY_MODE, "open-live")
            : row,
      );
      hostShows({ ...IDLE, settings: moved });
      await advanceLegendListTime(0);
      expect(
        Object.values(useKeptPicksStore.getState().byChat).map(
          (kept) => kept.agent?.model,
        ),
      ).toEqual(["open-live"]);
      copy.unmount();

      await wake(moved);

      expect(useKeptPicksStore.getState().byChat).toEqual({});
      expect(writtenAgents()).toEqual([]);
    });
  });

  describe("the message box while the chat's sandbox wakes", () => {
    const SANDBOX_NAME = "resting-box";
    const AWAKE_SOON = `You can send once ${SANDBOX_NAME} is awake.`;

    function boxRow(overrides: Partial<SandboxSummary>): SandboxSummary {
      return sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: SANDBOX_NAME,
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        ...overrides,
      });
    }

    /**
     * A viewer whose sandbox starts are sent and stay unanswered. The sign-in
     * is the case's own, so it joins no start an earlier case left open.
     */
    function signInWithStartsHeldOpen() {
      const { chosenSignIn, signInCurrent, runSandboxVerb } =
        poolComposerActionsTestState.auth;
      const signIn = {
        identityGeneration: 0,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "owner-1",
      };
      chosenSignIn.mockReturnValue(signIn);
      signInCurrent.mockImplementation((asked) => asked === signIn);
      runSandboxVerb.mockImplementation(() => new Promise(() => undefined));
      onTestFinished(() => {
        chosenSignIn.mockReset();
        signInCurrent.mockReset();
        runSandboxVerb.mockReset();
      });
      return { runSandboxVerb };
    }

    /** The viewer's own sandbox under the live chat, as the list first says it. */
    async function mountOverSandbox(first: SandboxSummary) {
      poolChatRoutingTestState.directoryEnabled = true;
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      poolComposerActionsTestState.auth.supportsCapacityWait.mockReturnValue(
        true,
      );
      // jsdom has no Web Locks, and only the window holding a confirmed
      // message's lock may give it back.
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: (
            _name: string,
            _options: LockOptions,
            granted: () => Promise<void>,
          ) => Promise.resolve().then(granted),
        },
      });
      onTestFinished(() => {
        if (originalLocks === undefined)
          Reflect.deleteProperty(navigator, "locks");
        else Object.defineProperty(navigator, "locks", originalLocks);
        listSandboxes.mockReset();
        poolComposerActionsTestState.auth.supportsCapacityWait.mockReset();
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      });
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [first];
      sandboxCatalogueTestState.catalogue = { providers: [] };
      const queryClient = createAppQueryClient();
      onTestFinished(() => queryClient.clear());
      const view = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
      await waitForChatTileLoaded();
      return { ...view, queryClient };
    }

    async function listAnswers(
      queryClient: QueryClient,
      row: SandboxSummary,
    ): Promise<void> {
      taskSandboxTestState.sandboxes = [row];
      await act(() =>
        queryClient.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
      );
      await advanceLegendListTime(0);
    }

    function pasteIntoBox(text: string): void {
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? text : ""),
        },
      });
    }

    /** A box that takes a file: its sandbox's owner is known, `null` for the viewer. */
    function attachesFilesOver(
      team: { readonly id: string; readonly name: string } | null,
    ): void {
      installHostDirectory([sandboxHostEntry(HOST_ID, team)]);
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        resetHostConnectionRegistryForTest();
        vi.unstubAllGlobals();
      });
    }

    function attachToBox(files: File[]): void {
      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: fileTransfer(files),
      });
    }

    function pasteImage(): void {
      const html = buildComposerClipboardHtml(
        {
          type: "doc",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "pasted-image",
                fileName: "shot.png",
                b64content: btoa("image-bytes"),
                mimeType: "image/png",
                size: 11,
              },
            },
          ],
        },
        "",
      );
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html"],
          getData: (type: string) => (type === "text/html" ? html : ""),
        },
      });
    }

    function boxContent(): string {
      return JSON.stringify(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      );
    }

    function sendButton(): HTMLElement {
      return screen.getByRole("button", { name: "Send" });
    }

    function boxSelection() {
      return useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.selection;
    }

    const ANY_MOMENT = `${SANDBOX_NAME} is suspending. You can send again in a moment.`;

    /** The live chat on screen as `messages` and `queueItems`, on its way to sleep. */
    async function suspendUnder(input: {
      readonly messages: ReadonlyArray<Message>;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly settings: ChatRunSettings;
    }) {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const mounted = await mountOverSandbox(boxRow({ state: "awake" }));
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: input.queueItems,
          settings: input.settings,
          messages: input.messages,
          activeTurn: null,
        });
      });
      await settleLegendList();
      await listAnswers(mounted.queryClient, boxRow({ state: "suspending" }));
      return mounted;
    }

    /** Claude with two models and Auto, as the box offers it. */
    function offerAutoOnClaude(): void {
      // The line Auto is offered from.
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.toolbarModelsReady = true;
      harnessCatalogTestState.harnesses = [
        {
          ...harnessCatalogRow({
            id: "claude",
            supportedPermissionModes: ["supervised", "full_access", "auto"],
          }),
          models: [
            modelCatalogRow("claude", "claude-live"),
            modelCatalogRow("claude", "claude-other"),
          ],
        },
      ];
      onTestFinished(() => {
        useKeptPicksStore.setState({ byChat: {} });
        workspaceRpcTestState.answerSettingsWrite = null;
      });
    }

    function controls() {
      const focused = getFocusedComposerControls();
      if (focused === null) throw new Error("expected composer controls");
      return focused.controls;
    }

    it("shows Auto and writes it again when a pick made as the sandbox suspended did not arrive", async () => {
      offerAutoOnClaude();
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      let lose: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((_resolve, reject) => {
          lose = () => reject(new Error("the connection closed"));
        });
      workspaceRpcTestState.writtenRunSettings.length = 0;

      act(() => controls().setPermission("auto"));
      await advanceLegendListTime(0);
      const onAuto = { ...SESSION_SETTINGS, permissionMode: "auto" };
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([onAuto]);
      expect(
        Object.values(useKeptPicksStore.getState().byChat).map(
          (kept) => kept.permissionMode,
        ),
      ).toEqual(["auto"]);

      // The host never answers: the write fails with the connection.
      workspaceRpcTestState.answerSettingsWrite = null;
      await act(async () => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        lose();
        await Promise.resolve();
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      await listAnswers(queryClient, boxRow({ state: "awake" }));
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();

      expect(getButtonByAriaLabel("Auto — Experimental")).toBeTruthy();
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([
        onAuto,
        onAuto,
      ]);
    });

    it("takes a write the host answered as made: no line while the sandbox suspends, after a refused suspend, or in a reopened tile", async () => {
      offerAutoOnClaude();
      const mounted = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      act(() => controls().setPermission("auto"));
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      // The suspend was refused: the same session, and no newer record.
      await listAnswers(mounted.queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      mounted.unmount();
      render(chatTileTestTree(mounted.queryClient, true, CHAT_ARTIFACT));
      await advanceLegendListTime(0);

      expect(
        screen.queryByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeNull();
      expect(screen.queryByText(LATE_LINE)).toBeNull();
    });

    it.each([
      {
        answer: "takes no update",
        write: () => Promise.resolve({ updated: false }),
      },
      {
        answer: "refuses",
        write: () => Promise.reject(new Error("refused")),
      },
    ])(
      "keeps Auto and says it is not on after ten seconds when the host $answer the write made as the sandbox suspended",
      async ({ write }) => {
        offerAutoOnClaude();
        await suspendUnder({
          messages: [hostUserMessage()],
          queueItems: [],
          settings: SESSION_SETTINGS,
        });
        workspaceRpcTestState.answerSettingsWrite = write;
        act(() => controls().setPermission("auto"));
        await advanceLegendListTime(10_000);

        expect(screen.getByText(LATE_LINE)).toBeTruthy();
        expect(
          Object.values(useKeptPicksStore.getState().byChat).map(
            (kept) => kept.permissionMode,
          ),
        ).toEqual(["auto"]);
      },
    );

    it("never writes Auto with the old model after a model picked while awake", async () => {
      offerAutoOnClaude();
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "awake" }),
      );
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();
      workspaceRpcTestState.writtenRunSettings.length = 0;
      act(() => controls().selectModel("claude", "claude-other"));
      await advanceLegendListTime(0);
      expect(
        workspaceRpcTestState.writtenRunSettings.map((sent) => sent.model),
      ).toEqual(["claude-other"]);

      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      workspaceRpcTestState.writtenRunSettings.length = 0;
      act(() => controls().setPermission("auto"));
      await settleLegendList();

      expect(
        workspaceRpcTestState.writtenRunSettings.map((sent) => [
          sent.model,
          sent.permissionMode,
        ]),
      ).toEqual([["claude-other", "auto"]]);
    });

    describe("one message box through a sandbox's sleep and wake", () => {
      const TEAM_ENVIRONMENT = "team-env";

      function teamRow(state: SandboxSummary["state"]): SandboxSummary {
        return boxRow({ state, environmentId: TEAM_ENVIRONMENT });
      }

      const CONNECTING = `Connecting to ${SANDBOX_NAME}…`;
      const ONCE_CONNECTED = `You can send once Traycer is connected to ${SANDBOX_NAME}.`;

      /** The list's answers: `answer` replaces the rows, `hold` keeps one read open. */
      function sandboxList(first: SandboxSummary) {
        taskSandboxTestState.sandboxes = [first];
        const { listSandboxes } = poolComposerActionsTestState.auth;
        const rows = () =>
          Promise.resolve({
            kind: "ok" as const,
            response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
          });
        listSandboxes.mockImplementation(rows);
        return {
          hold: () => {
            const held = Promise.withResolvers<void>();
            listSandboxes.mockImplementation(() => held.promise.then(rows));
            return {
              answer: (next: SandboxSummary) => {
                taskSandboxTestState.sandboxes = [next];
                held.resolve();
              },
              fail: () => held.reject(new Error("the list read failed")),
            };
          },
        };
      }

      /**
       * The creator's chat on a team sandbox, served by Traycer cloud while the
       * sandbox is away and by the sandbox while it runs.
       */
      async function mountTeamSandboxChat(first: SandboxSummary) {
        return mountTeamSandboxTile(
          first,
          { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
          null,
          "owner-1",
        );
      }

      /** `tabId` draws the tile from that canvas tab, and `node` from the tree. */
      async function mountTeamSandboxTile(
        first: SandboxSummary,
        node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
        tabId: string | null,
        creator: "owner-1" | "somebody-else",
      ) {
        installResolvedToolbarCatalog();
        setLegendListScrollContainerScrollHeightOverride(700);
        const list = sandboxList(first);
        const { listSandboxes, getTeamEnvironment } =
          poolComposerActionsTestState.auth;
        getTeamEnvironment.mockResolvedValue({
          kind: "ok",
          environmentId: TEAM_ENVIRONMENT,
        });
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
        onTestFinished(() => {
          listSandboxes.mockReset();
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
          useWokenSandboxStore.setState({ byHostId: {} });
          remoteSessionTestState.hostIds.clear();
        });
        sandboxCatalogueTestState.catalogue = { providers: [] };
        poolComposerActionsTestState.account.user = userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 100,
          }),
          [teamSubscription(100)],
        );
        cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
        cloudChatListTestState.creatorUserId = creator;
        cloudChatListTestState.ownerUserId = "env_team";
        teamListTestState.teamIds = ["env_team"];
        const mounted = mountedPoolWire(node, true, tabId, null);
        const sessionOf = (hostId: string): FakeStreamSession => {
          const open = mounted.opened.findLast((o) => o.hostId === hostId);
          if (open === undefined) throw new Error(`no session with ${hostId}`);
          return open.session;
        };
        const emit = async (
          hostId: string,
          frame: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
        ): Promise<void> => {
          act(() => sessionOf(hostId).emit(frame, null));
          await settleLegendList();
        };
        const host = async (state: TeamHostState): Promise<void> => {
          act(() => setTeamHost(state));
          await advanceLegendListTime(0);
        };
        const cloudFrame = () => {
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            messageText: "Cloud copy",
          });
          return {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              access: {
                role: "viewer" as const,
                ownerUserId: "env_team",
                canAct: false,
              },
            },
          };
        };
        const hostFrame = () => {
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            hostId: HOST_ID,
            messageText: "Host copy",
            canAct: true,
          });
          // A chat's own folder binding: the send gate reads it.
          return {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              worktreeBinding: testWorktreeBinding(),
            },
          };
        };
        const cloudCopy = () => emit(POOL_HOST_ID, cloudFrame());
        const hostCopy = () => emit(HOST_ID, hostFrame());
        await advanceLegendListTime(0);
        return {
          ...mounted,
          list,
          sessionOf,
          emit,
          host,
          cloudFrame,
          hostFrame,
          cloudCopy,
          hostCopy,
          rows: (row: SandboxSummary) => listAnswers(mounted.queryClient, row),
        };
      }

      interface TeamSandboxChat {
        readonly sessionOf: (hostId: string) => FakeStreamSession;
        readonly emit: (
          hostId: string,
          frame: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
        ) => Promise<void>;
        readonly host: (state: TeamHostState) => Promise<void>;
        readonly rows: (row: SandboxSummary) => Promise<void>;
        readonly cloudFrame: () => Parameters<
          ChatStreamCallbacks["onWindowedSnapshot"]
        >[0];
        readonly hostFrame: () => Parameters<
          ChatStreamCallbacks["onWindowedSnapshot"]
        >[0];
        readonly cloudCopy: () => Promise<void>;
        readonly hostCopy: () => Promise<void>;
      }

      /** The chat of an awake sandbox, with the host's copy on screen. */
      async function mountAwakeChat() {
        const chat = await mountTeamSandboxChat(teamRow("awake"));
        await chat.host("running");
        await chat.hostCopy();
        return chat;
      }

      const box = (): HTMLElement => screen.getByTestId("composer-editor");
      const boxText = (): string => box().textContent;
      const sendIsOff = (): boolean =>
        sendButton().getAttribute("aria-disabled") === "true";

      async function refusalShown(): Promise<string> {
        fireEvent.keyDown(box(), { key: "Enter", code: "Enter" });
        return (await screen.findByRole("tooltip")).textContent;
      }

      it("keeps one box, with its text and undo, from the cloud's copy to the host's", async () => {
        prepareShortChat();
        signInWithStartsHeldOpen();
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        const editor = box();
        // Send stays on over the sleeping sandbox, and this wake is not its
        // own: a message held here would keep Send off after it.
        expect(sendIsOff()).toBe(false);
        const before = boxText();
        const typed = () => boxText().slice(before.length);
        pasteIntoBox("a");

        await chat.rows(teamRow("resuming"));
        pasteIntoBox("b");
        await chat.rows(teamRow("awake"));
        pasteIntoBox("c");
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        expect(sendIsOff()).toBe(true);
        expect(await refusalShown()).toContain(ONCE_CONNECTED);
        await chat.host("running");
        pasteIntoBox("d");
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        const caret = boxSelection();
        await chat.hostCopy();
        expect(boxSelection()).toEqual(caret);
        pasteIntoBox("e");

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(screen.queryByText("Cloud copy")).toBeNull();
        expect(box()).toBe(editor);
        expect(typed()).toBe("abcde");
        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(sendIsOff()).toBe(false);
        fireEvent.keyDown(editor, { key: "z", code: "KeyZ", ctrlKey: true });
        expect(typed()).not.toBe("abcde");
        expect("abcde".startsWith(typed())).toBe(true);
      });

      /** A tile with no owner key, over a chat the team sandbox's record names. */
      async function mountUntaggedTile(state: SandboxSummary["state"]) {
        harness.teardown();
        harness.install(
          {
            ...SEED,
            chats: [
              listedChatRecord({
                chatId: CHAT_ARTIFACT.id,
                title: CHAT_ARTIFACT.name,
                parentChatId: null,
                ownerUserId: "env_team",
                originHostId: HOST_ID,
                docResident: true,
              }),
            ],
          },
          "editor",
        );
        const tabId = "untagged-tab";
        const canvas = useEpicCanvasStore.getState();
        canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
        onTestFinished(() => {
          useEpicCanvasStore.getState().discardTabState(tabId);
        });
        canvas.openTileInTab(tabId, CHAT_ARTIFACT);
        const chat = await mountTeamSandboxTile(
          teamRow(state),
          CHAT_ARTIFACT,
          tabId,
          "owner-1",
        );
        const ownerKey = () =>
          Object.values(
            useEpicCanvasStore.getState().canvasByTabId[tabId]
              ?.tilesByInstanceId ?? {},
          ).map((ref) =>
            ref?.type === "chat" ? (ref.ownerUserId ?? null) : null,
          );
        return { ...chat, ownerKey };
      }

      it("gives a tile with no owner key the one its chat's record names, so its creator keeps a box while the sandbox sleeps", async () => {
        const chat = await mountUntaggedTile("awake");
        // The cloud's list says that the chat has a copy.
        cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
          headSha256: "a".repeat(64),
        });
        await chat.host("running");
        await chat.hostCopy();

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(chat.ownerKey()).toEqual(["env_team"]);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBeTruthy();
      });

      /** The cloud's list comes to say that the chat has a copy. */
      async function listPublishes(): Promise<void> {
        cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
          headSha256: "a".repeat(64),
        });
        cloudChatListTestState.revision += 1;
        act(() => {
          for (const listener of cloudChatListTestState.listeners) listener();
        });
        await settleLegendList();
      }

      it.each([
        {
          rows: "another person's row ahead of its creator's",
          namesake: "env_other",
          listedOwner: "env_team",
          tag: "env_team",
        },
        {
          rows: "another person's row alone",
          namesake: null,
          listedOwner: "env_other",
          tag: null,
        },
      ])(
        "tags a tile with the owner its chat's record names, when the cloud's list has $rows",
        async ({ namesake, listedOwner, tag }) => {
          const chat = await mountUntaggedTile("suspended");
          await chat.host("away");
          cloudChatListTestState.namesakeOwnerUserId = namesake;
          cloudChatListTestState.ownerUserId = listedOwner;

          await listPublishes();

          expect(chat.ownerKey()).toEqual([tag]);
        },
      );

      it("tags a tile and shows the cloud's copy while its awake sandbox is not connected yet", async () => {
        cloudChatListTestState.honorsEnabled = true;
        const chat = await mountUntaggedTile("awake");
        await chat.host("connecting");

        await listPublishes();
        await chat.cloudCopy();

        expect(chat.ownerKey()).toEqual(["env_team"]);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
      });

      /** The awake chat with a waiting message open for editing, changed. */
      async function mountEditingAWaitingMessage() {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const chat = await mountAwakeChat();
        const listing = (items: ReadonlyArray<ChatQueuedItem>) => {
          const frame = chat.hostFrame();
          return chat.emit(HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              queue: { status: "idle", items: [...items] },
            },
          });
        };
        await listing([queuedBehindTheTurn]);
        fireEvent.click(
          screen.getByRole("button", { name: "Edit queued message" }),
        );
        pasteIntoBox(" changed");
        signInWithStartsHeldOpen();
        const edits = () =>
          chat.opened
            .flatMap((o) => o.session.sentFrames)
            .filter((frame) => frame.kind === "queueEdit");
        const sleepAndWake = async (items: ReadonlyArray<ChatQueuedItem>) => {
          await chat.rows(teamRow("awake"));
          await chat.host("running");
          await listing(items);
        };
        return { ...chat, edits, sleepAndWake, text: boxText() };
      }

      it("keeps an open edit through the sandbox's sleep and wake, starts it on Send, and saves once it is back", async () => {
        const chat = await mountEditingAWaitingMessage();
        const editor = box();
        const toasts = toastTexts().length;

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(box()).toBe(editor);
        expect(boxText()).toBe(chat.text);
        expect(toastTexts().slice(toasts)).toEqual([]);
        expect(sendIsOff()).toBe(false);
        const release = await claimWaitingMessageInAnotherTab();
        vi.mocked(startSandboxWake).mockClear();
        fireEvent.click(sendButton());
        expect(startSandboxWake).not.toHaveBeenCalled();
        expect(chat.edits()).toEqual([]);
        expect(box()).toBe(editor);
        expect(boxText()).toBe(chat.text);
        expectNoticeUntilRelease(release);

        fireEvent.click(sendButton());
        await advanceLegendListTime(0);
        expect(
          poolComposerActionsTestState.auth.runSandboxVerb.mock.calls,
        ).toEqual([
          [teamRow("suspended").id, "resume", "send", expect.any(Number)],
        ]);
        expect(await refusalShown()).toContain(
          `You can send once ${SANDBOX_NAME} is awake.`,
        );
        expect(chat.edits()).toEqual([]);
        expect(boxText()).toBe(chat.text);

        await chat.sleepAndWake([queuedBehindTheTurn]);
        expect(box()).toBe(editor);
        fireEvent.click(sendButton());
        await advanceLegendListTime(0);

        expect(chat.edits()).toHaveLength(1);
      });

      it("keeps the changed text as a draft, with a notice, when the message has left the queue by the wake", async () => {
        const chat = await mountEditingAWaitingMessage();
        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();
        const toasts = toastTexts().length;

        await chat.sleepAndWake([]);
        // Another window cancelled it while the sandbox slept.
        act(() =>
          chat.sessionOf(HOST_ID).emit(
            {
              kind: "eventAppended",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              event: {
                eventId: "event-queue-cancelled",
                type: "queue.cancelled",
                timestamp: 20,
                clientActionId: null,
                actor: null,
                message: null,
                turnId: null,
                messageId: queuedBehindTheTurn.messageId,
                queueItemId: queuedBehindTheTurn.queueItemId,
                approvalId: null,
                blockId: null,
                severity: "info",
                metadata: {},
              },
            },
            null,
          ),
        );
        await settleLegendList();

        // The box of a finished edit is a new one, with the text.
        expect(boxText()).toContain(chat.text);
        expect(toastTexts().slice(toasts)).toEqual([
          expect.stringContaining("removed"),
        ]);
        expect(chat.edits()).toEqual([]);
      });

      it("keeps the cloud's copy until the host has an Auto picked over the sleeping sandbox", async () => {
        recordNegotiatedHostManifest(HOST_ID, {
          "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
        });
        const written = Promise.withResolvers<{ updated: boolean }>();
        workspaceRpcTestState.answerSettingsWrite = () => written.promise;
        onTestFinished(() => {
          workspaceRpcTestState.answerSettingsWrite = null;
          useKeptPicksStore.setState({ byChat: {} });
        });
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        harnessCatalogTestState.harnesses = [
          {
            ...harnessCatalogRow({
              id: "codex",
              supportedPermissionModes: ["supervised", "full_access", "auto"],
            }),
            models: [modelCatalogRow("codex", "queued-model")],
          },
        ];
        await chat.cloudCopy();
        const editor = box();
        act(() => {
          const composer = getFocusedComposerControls();
          if (composer === null) throw new Error("expected composer controls");
          composer.controls.setPermission("auto");
        });
        await chat.rows(teamRow("awake"));
        await chat.host("running");
        const frame = chat.hostFrame();
        const hostRuns = (permissionMode: ChatRunSettings["permissionMode"]) =>
          chat.emit(HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                settings: { ...SESSION_SETTINGS, permissionMode },
              },
            },
          });

        await hostRuns("full_access");

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);

        written.resolve({ updated: true });
        await hostRuns("auto");

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      const LATE = `${SANDBOX_NAME} is running, but Traycer can’t connect`;

      it("says after two minutes that it can't connect, keeps the box, and turns Send on once the host's copy is there", async () => {
        const chat = await mountWakingChat("connecting");
        const editor = box();

        await advanceLegendListTime(119_000);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.getByText(LATE)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
        expect(box()).toBe(editor);
        expect(sendIsOff()).toBe(true);

        await chat.host("running");
        await advanceLegendListTime(0);
        // There is a session, and the host's copy is not here yet.
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);
        await chat.hostCopy();

        expect(screen.queryByText(LATE)).toBeNull();
        expect(box()).toBe(editor);
        expect(sendIsOff()).toBe(false);
      });

      it("picks another host in the box over the cloud's copy, from the chat's own sandbox", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        onTestFinished(() =>
          useChangeHostDialogStore.setState(
            useChangeHostDialogStore.getInitialState(),
            true,
          ),
        );

        fireEvent.click(screen.getByTestId("chat-host-picker"));

        expect(
          Object.values(useChangeHostDialogStore.getState().byTabId),
        ).toMatchObject([
          {
            chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
            pickedHostId: "host-next",
          },
        ]);
      });

      it("offers the pick over the cloud's copy again once the wait for the sandbox is late", async () => {
        await mountWakingChat("connecting");
        expect(screen.queryByTestId("chat-host-picker")).toBeNull();

        await advanceLegendListTime(121_000);

        expect(screen.getByText(LATE)).toBeTruthy();
        expect(
          screen.getByTestId("chat-host-picker").getAttribute("data-host"),
        ).toBe(HOST_ID);
      });

      it("offers Change host, where a box would be, only once the chat's team is known to be the viewer's", async () => {
        const chat = await mountTeamSandboxChat({
          ...teamRow("suspended"),
          environmentId: "payer-not-known",
          createdBy: { userId: "somebody-else", displayName: null },
        });
        readTeams(null);
        await chat.cloudCopy();

        expect(screen.getByText(/Checking whose credits it uses/)).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Change host" }),
        ).toBeNull();

        readTeams(["env_team"]);

        expect(
          screen.getByRole("button", { name: "Change host" }),
        ).toBeTruthy();
      });

      it("stops waiting 10 seconds after a late session that brings no copy", async () => {
        const chat = await mountWakingChat("connecting");
        await advanceLegendListTime(121_000);
        await chat.host("running");

        await advanceLegendListTime(9_000);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      it("shows today's screen after two minutes for a chat the awake sandbox has dropped, though there is a session with it", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        await chat.host("running");
        await chat.rows(teamRow("awake"));
        expect(screen.getByText(CONNECTING)).toBeTruthy();

        await advanceLegendListTime(121_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      it("shows today's screen in a window loaded after the wake", async () => {
        const chat = await mountTeamSandboxChat(teamRow("awake"));
        await chat.cloudCopy();
        expect(screen.queryByText(CONNECTING)).toBeNull();

        await advanceLegendListTime(121_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      describe("before a conversation is on screen", () => {
        const loadingBody = (): HTMLElement =>
          screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`);
        const footer = (): Element | null =>
          document.querySelector("[data-chat-sandbox-footer]");

        it("says the sandbox's wait in the loading line's place, and under the chat once the cloud's copy is there", async () => {
          const chat = await mountTeamSandboxChat(teamRow("resuming"));
          expect(
            within(loadingBody()).getByText(
              `Resuming ${SANDBOX_NAME} · pending`,
            ),
          ).toBeTruthy();
          expect(footer()).toBeNull();

          await chat.rows(teamRow("awake"));
          await chat.host("connecting");
          expect(within(loadingBody()).getByText(CONNECTING)).toBeTruthy();
          expect(footer()).toBeNull();

          await chat.cloudCopy();
          expect(screen.getAllByText(CONNECTING)).toHaveLength(1);
          expect(footer()?.textContent).toBe(CONNECTING);
        });

        it("loads a chat opened after the app reached the woken sandbox as on any computer", async () => {
          useWokenSandboxStore.setState({
            byHostId: { [HOST_ID]: { awakeAt: Date.now(), reached: true } },
          });
          const chat = await mountTeamSandboxChat(teamRow("awake"));
          await chat.host("running");

          expect(loadingBody().getAttribute("data-arm")).toBe("loading");
          expect(screen.queryByText(CONNECTING)).toBeNull();
          expect(footer()).toBeNull();
        });
      });

      it("lists from the sandbox as soon as there is a session with it, while the cloud's copy is still shown", async () => {
        const chat = await mountWakingChat("connecting");
        const partial = `The rest is listed once ${SANDBOX_NAME} is running.`;
        pasteIntoBox(" @");
        await advanceLegendListTime(0);
        expect(screen.getByText(partial)).toBeTruthy();

        await chat.host("running");
        await advanceLegendListTime(0);

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByText(partial)).toBeNull();
      });

      it("says it is connecting, where a box would be, while the viewer's teams are not read", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        readTeams(null);
        await chat.cloudCopy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();

        await chat.rows(teamRow("awake"));

        const line = screen.getByText(CONNECTING);
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        // The read-only notice that takes the box's place, not the footer.
        expect(line.closest("[data-mobile-shell-touch-scope]")).not.toBeNull();
      });

      it("uses a toast for a refused Implement only when a full interview replaces the box", async () => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        const frame = poolWindowedSnapshot({
          ownerUserId: "env_team",
          messageText: "Cloud copy",
          additionalMessages: [
            openMessageSchema.parse(planAssistantMessage()),
            streamingInterviewAssistantMessage(),
          ],
        });
        const activeTurn = runningActiveTurn();
        await chat.emit(POOL_HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            access: { role: "viewer", ownerUserId: "env_team", canAct: false },
            activeTurn,
            runStatus: runStatusForActiveTurn(activeTurn),
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          },
        });
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        await claimWaitingMessageInAnotherTab();
        const before = toastTexts().length;
        fireEvent.click(screen.getByRole("button", { name: "Implement" }));
        expect(toastTexts().slice(before)).toEqual([otherTabWaiting]);
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });

      it("keeps the box when a simple question comes to stand above it", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        const frame = poolWindowedSnapshot({
          ownerUserId: "env_team",
          hostId: HOST_ID,
          messageText: "Host copy",
          canAct: true,
          additionalMessages: [streamingInterviewAssistantMessage()],
        });
        const activeTurn = runningActiveTurn();

        await chat.emit(HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            worktreeBinding: testWorktreeBinding(),
            activeTurn,
            runStatus: runStatusForActiveTurn(activeTurn),
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          },
        });

        await screen.findByRole("region", { name: "Question from the agent" });
        expect(box()).toBe(editor);
      });

      it("keeps the box when the connection drops before the list says the sandbox sleeps", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        pasteIntoBox("half a thought");
        const written = boxText();
        const read = chat.list.hold();

        act(() => chat.sessionOf(HOST_ID).emitStatus("reconnecting"));
        await chat.host("connecting");

        expect(box()).toBe(editor);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        expect(sendIsOff()).toBe(true);

        read.answer(teamRow("suspended"));
        await advanceLegendListTime(0);
        await chat.host("away");
        await chat.cloudCopy();

        expect(box()).toBe(editor);
        expect(boxText()).toBe(written);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(sendIsOff()).toBe(false);
      });

      it("says it is connecting only until a list read that fails has failed", async () => {
        const chat = await mountAwakeChat();
        const read = chat.list.hold();
        act(() => chat.sessionOf(HOST_ID).emitStatus("reconnecting"));
        await advanceLegendListTime(0);
        expect(screen.getByText(CONNECTING)).toBeTruthy();

        read.fail();
        await advanceLegendListTime(60_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
      });

      /** A chat whose sandbox is awake, with the cloud's copy still on screen. */
      async function mountWakingChat(host: "connecting" | "running") {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        attachesFilesOver(null);
        await chat.cloudCopy();
        await chat.rows(teamRow("awake"));
        await chat.host(host);
        return chat;
      }

      async function sandboxGoesToSleep(chat: TeamSandboxChat): Promise<void> {
        await chat.rows(teamRow("suspended"));
        await chat.host("away");
      }

      function composeWord(word: string): () => Promise<void> {
        const editor = box();
        const paragraph = editor.querySelector("p");
        if (paragraph === null) throw new Error("expected a paragraph");
        fireEvent.compositionStart(editor);
        paragraph.appendChild(document.createTextNode(word));
        return async () => {
          fireEvent.compositionEnd(editor);
          await settleLegendList();
        };
      }

      it("waits for a word being composed before it shows the host's copy, and has that word once", async () => {
        const chat = await mountWakingChat("running");
        const editor = box();
        const endWord = composeWord("composedword");

        await chat.hostCopy();

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        await endWord();
        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
        expect(boxText().split("composedword")).toHaveLength(2);
      });

      it("stops waiting for a word that has been composed for 30 seconds", async () => {
        const chat = await mountWakingChat("running");
        composeWord("composedword");
        await chat.hostCopy();

        await advanceLegendListTime(29_000);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.getByText("Host copy")).toBeTruthy();
      });

      it.each([
        {
          menu: "the model picker",
          open: () => {
            fireEvent.click(
              screen.getByRole("button", {
                name: /^(gpt-5-codex|queued-model)/,
              }),
            );
          },
          shown: () => screen.getByLabelText("Select model"),
        },
        {
          menu: "the @ menu",
          open: () => pasteIntoBox(" @"),
          shown: () => screen.getByRole("listbox"),
        },
      ])(
        "keeps $menu open from the cloud's copy to the host's",
        async ({ open, shown }) => {
          const chat = await mountWakingChat("running");
          open();
          await advanceLegendListTime(0);
          const menu = shown();

          await chat.hostCopy();

          expect(screen.getByText("Host copy")).toBeTruthy();
          expect(shown()).toBe(menu);
        },
      );

      it("keeps a file that waits for the sandbox from the cloud's copy to the host's", async () => {
        const chat = await mountWakingChat("running");
        attachToBox([
          new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
        ]);
        const file = await screen.findByLabelText("Attached file report.pdf");

        await chat.hostCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(screen.getByLabelText("Attached file report.pdf")).toBe(file);
      });

      it("keeps a file that is uploading from the host's copy to the cloud's", async () => {
        attachesFilesOver(null);
        const chat = await mountAwakeChat();
        pasteIntoBox("read this");
        // A local copy would settle the file as soon as the sandbox sleeps.
        const write = vi
          .spyOn(IDBObjectStore.prototype, "put")
          .mockImplementation(() => {
            throw new DOMException("no room", "QuotaExceededError");
          });
        onTestFinished(() => write.mockRestore());
        const put = Promise.withResolvers<{ ok: true }>();
        const started = Promise.withResolvers<void>();
        workspaceRpcTestState.answerPutBlob = () => {
          started.resolve();
          return put.promise;
        };
        onTestFinished(() => {
          workspaceRpcTestState.answerPutBlob = null;
          put.resolve({ ok: true });
        });
        attachToBox([
          new File(["%PDF pending over sleep"], "report.pdf", {
            type: "application/pdf",
          }),
        ]);
        const file = await screen.findByLabelText("Attached file report.pdf");
        const draft = readComposerDraftSnapshot(CHAT_ADDRESS).content;
        const [id] = pendingFileAttachmentIds(draft);
        // The chip appears before the second read, digest and encoding.
        // Put the sandbox to sleep only once its host has the PDF request.
        await started.promise;
        expect(
          workspaceRpcTestState.calls.find(
            (call) => call.method === "drafts.putBlob",
          ),
        ).toMatchObject({
          hostId: HOST_ID,
          params: {
            kind: "file",
            fileName: "report.pdf",
            bytesBase64: btoa("%PDF pending over sleep"),
          },
        });

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        const release = await claimWaitingMessageInAnotherTab();
        expect(readFileAttachmentUploadStatus(id)).toBe("uploading");
        vi.mocked(startSandboxWake).mockClear();
        fireEvent.click(sendButton());
        expect(startSandboxWake).not.toHaveBeenCalled();
        expect(screen.getByLabelText("Attached file report.pdf")).toBe(file);
        expect(readComposerDraftSnapshot(CHAT_ADDRESS).content).toEqual(draft);
        expect(readFileAttachmentUploadStatus(id)).toBe("uploading");
        expectNoticeUntilRelease(release);
        put.resolve({ ok: true });
        await waitFor(() =>
          expect(readFileAttachmentUploadStatus(id)).toBe("stored"),
        );
      });

      /** What the viewer's list of environments says, and its read. */
      function readTeams(teamIds: ReadonlyArray<string> | null): void {
        act(() => {
          teamListTestState.teamIds = teamIds;
          teamListTestState.revision += 1;
          for (const listener of teamListTestState.listeners) listener();
        });
      }

      function teamsBeingRead(fetchStatus: "idle" | "fetching"): void {
        act(() => {
          teamListTestState.fetchStatus = fetchStatus;
          teamListTestState.revision += 1;
          for (const listener of teamListTestState.listeners) listener();
        });
      }

      it.each([
        { member: "who started the chat", creator: "owner-1" },
        { member: "who did not start the chat", creator: "someone-else" },
      ])(
        "holds the message of a team member $member over the sleeping sandbox, once",
        async ({ creator }) => {
          signInWithStartsHeldOpen();
          const chat = await mountTeamSandboxChat(teamRow("suspended"));
          cloudChatListTestState.creatorUserId = creator;
          // Written before the sandbox slept: typing here would start it, and
          // hold Send off until it is up.
          act(() => {
            useComposerDraftStore
              .getState()
              .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
          });
          await chat.cloudCopy();
          const held = () =>
            Object.values(usePendingSandboxSendStore.getState().sends);

          fireEvent.click(sendButton());
          await advanceLegendListTime(0);

          expect(held()).toMatchObject([
            {
              text: "pending message",
              request: {
                kind: "message",
                chatId: CHAT_ARTIFACT.id,
                hostId: HOST_ID,
              },
            },
          ]);
          expect(chatDraftPlainText()).toBe("");

          await chat.rows(teamRow("awake"));
          await chat.host("running");
          await chat.hostCopy();

          // The window's driver sends what is held; the tile adds no second.
          expect(held()).toHaveLength(1);
        },
      );

      it.each([
        {
          who: "a person outside the team",
          ownerUserId: "env_team",
          teamIds: ["env_other"],
        },
        {
          who: "a viewer of another person's own chat",
          ownerUserId: "another-person",
          teamIds: ["env_team"],
        },
      ])(
        "has no box over the sleeping sandbox for $who",
        async ({ ownerUserId, teamIds }) => {
          const chat = await mountTeamSandboxTile(
            teamRow("suspended"),
            { ...CHAT_ARTIFACT, ownerUserId },
            null,
            "somebody-else",
          );
          cloudChatListTestState.ownerUserId = ownerUserId;
          readTeams(teamIds);
          const frame = chat.cloudFrame();
          await chat.emit(POOL_HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, userId: ownerUserId },
              access: { role: "viewer", ownerUserId, canAct: false },
            },
          });

          expect(screen.getByText("Cloud copy")).toBeTruthy();
          expect(screen.queryByTestId("composer-editor")).toBeNull();
          expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
        },
      );

      it("has no box over the sleeping sandbox for a team member on an agent's chat", async () => {
        const chat = await mountTeamSandboxTile(
          teamRow("suspended"),
          { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
          null,
          "somebody-else",
        );
        act(() => {
          useComposerDraftStore
            .getState()
            .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
        });
        // A resume an earlier case's held message staged outlives the store's
        // own reset, so only what this chat adds counts.
        const staged = useStagedSandboxStore.getState().bySurface;
        const frame = chat.cloudFrame();
        await chat.emit(POOL_HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chatRole: { kind: "agent" },
            accessVerdict: { kind: "refused", code: "not-owner" },
          },
        });

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(useStagedSandboxStore.getState().bySurface).toEqual(staged);
        expect(chatDraftPlainText()).toBe("pending message");
      });

      it("gives the box over the sleeping sandbox when the list of teams answers, without a new open", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        readTeams(null);
        await chat.cloudCopy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        const opens = chat.opened.length;

        readTeams(["env_team"]);
        await advanceLegendListTime(0);

        expect(box()).toBeTruthy();
        expect(chat.opened).toHaveLength(opens);
      });

      it("keeps the box through the sandbox's arrival while the list of teams is read again", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        const editor = box();

        teamsBeingRead("fetching");
        await chat.rows(teamRow("awake"));
        await chat.host("running");
        await chat.hostCopy();

        expect(box()).toBe(editor);
      });

      it("keeps the host's copy and the member's box while who may write is still being read", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        teamsBeingRead("fetching");

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);

        teamsBeingRead("idle");
        await advanceLegendListTime(0);

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      it("keeps the cloud's copy until the host has said the chat may be written", async () => {
        const chat = await mountWakingChat("running");
        const editor = box();
        const frame = chat.hostFrame();

        await chat.emit(HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            access: { role: "owner", ownerUserId: "env_team", canAct: false },
            accessVerdict: {
              kind: "unavailable",
              reason: "task-role-unconfirmed",
            },
          },
        });

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);

        await chat.hostCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      async function relistHost(
        change: Partial<RemoteHostDirectoryEntry>,
      ): Promise<void> {
        const entry = poolComposerActionsTestState.directoryEntry;
        if (entry === null || !isRemoteHostDirectoryEntry(entry))
          throw new Error("expected the sandbox's host entry");
        const relisted: RemoteHostDirectoryEntry = { ...entry, ...change };
        poolComposerActionsTestState.directoryEntry = relisted;
        act(() => {
          for (const listener of poolDirectoryListeners) listener();
        });
        await advanceLegendListTime(0);
      }

      it("keeps the transcript and the message box when the same host comes back under another key", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        await sandboxGoesToSleep(chat);
        expect(screen.getByText("Host copy")).toBeTruthy();

        await relistHost({ publicKey: "another-key" });

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      it.each([
        {
          end: "the pool refuses its session",
          happen: async (chat: TeamSandboxChat) => {
            act(() =>
              chat
                .sessionOf(POOL_HOST_ID)
                .emitFatalWithCode("CHAT_NOT_VISIBLE", "not visible"),
            );
            await settleLegendList();
          },
        },
        {
          end: "the held host session loses the task",
          happen: async (chat: TeamSandboxChat) => {
            const frame = chat.hostFrame();
            await chat.emit(HOST_ID, {
              ...frame,
              snapshot: {
                ...frame.snapshot,
                accessVerdict: { kind: "refused", code: "task-denied" },
              },
            });
          },
        },
        {
          end: "the host comes back under another owner",
          happen: () =>
            relistHost({
              owner: { kind: "team", id: "another-team", name: "Another team" },
            }),
        },
      ])("drops the old transcript at once when $end", async ({ happen }) => {
        const chat = await mountAwakeChat();
        await sandboxGoesToSleep(chat);
        // The host's session is held while the pool's loads.
        expect(screen.getByText("Host copy")).toBeTruthy();

        await happen(chat);

        expect(screen.queryByText("Host copy")).toBeNull();
      });

      it("shows today's screen 10 seconds after the sandbox sleeps with no cloud copy", async () => {
        const chat = await mountAwakeChat();
        await sandboxGoesToSleep(chat);

        await advanceLegendListTime(9_000);
        expect(screen.getByText("Host copy")).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.queryByText("Host copy")).toBeNull();
      });

      it.each(["suspending", "resuming"] as const)(
        "promises a viewer no send on a next step while the sandbox is %s",
        async (state) => {
          setCourierDetailedView(CHAT_ARTIFACT.id, true);
          const chat = await mountTeamSandboxTile(
            teamRow(state),
            { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
            null,
            "somebody-else",
          );
          readTeams(["env_other"]);
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            messageText: "Cloud copy",
            additionalMessages: [
              openMessageSchema.parse(nextStepsAssistantMessage()),
            ],
          });
          await chat.emit(POOL_HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              access: {
                role: "viewer",
                ownerUserId: "env_team",
                canAct: false,
              },
            },
          });
          const button = getButtonContainingText(
            "/implementation-validation all",
          );

          expect(button.disabled).toBe(true);
          expect(button.getAttribute("aria-disabled")).toBeNull();
          expect(document.body.textContent).not.toContain("You can send");
        },
      );

      describe("a person's own sandbox's chat", () => {
        /**
         * The viewer's own chat on their own sandbox: served by Traycer cloud
         * until the app has a session with the sandbox.
         */
        async function mountOwnSandboxChat(first: SandboxSummary) {
          installResolvedToolbarCatalog();
          setLegendListScrollContainerScrollHeightOverride(700);
          sandboxList(first);
          taskSandboxTestState.personalEnvironmentId =
            PERSONAL_SANDBOX_ENVIRONMENT;
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
          const { runSandboxVerb } = signInWithStartsHeldOpen();
          onTestFinished(() => {
            poolComposerActionsTestState.auth.listSandboxes.mockReset();
            usePendingSandboxSendStore.setState({ sends: {} });
            useStagedSandboxStore.getState().clearAll();
            useWokenSandboxStore.setState({ byHostId: {} });
            forgetListedSandboxStates();
          });
          sandboxCatalogueTestState.catalogue = { providers: [] };
          poolComposerActionsTestState.account.user = userWith(
            userSubscription({
              totalPlanCredits: 100,
              consumedFromPlan: 0,
              bonusCredits: 0,
              consumedFromBonus: 0,
              bundleRemaining: 100,
            }),
            [],
          );
          cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
          cloudChatListTestState.creatorUserId = "owner-1";
          cloudChatListTestState.ownerUserId = "owner-1";
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          const mounted = mountedPoolWire(
            { ...CHAT_ARTIFACT, ownerUserId: "owner-1" },
            false,
            null,
            null,
          );
          const { authority } = mounted;
          if (authority === null) throw new Error("expected an authority");
          const emit = async (
            hostId: string,
            messageText: string,
            additionalMessages: ReadonlyArray<OpenMessage>,
          ) => {
            const open = mounted.opened.findLast((o) => o.hostId === hostId);
            if (open === undefined)
              throw new Error(`no session with ${hostId}`);
            const frame = poolWindowedSnapshot({
              ownerUserId: "owner-1",
              hostId,
              messageText,
              canAct: hostId === HOST_ID,
              additionalMessages,
            });
            act(() =>
              open.session.emit(
                {
                  ...frame,
                  snapshot: {
                    ...frame.snapshot,
                    worktreeBinding: testWorktreeBinding(),
                  },
                },
                null,
              ),
            );
            await settleLegendList();
          };
          await advanceLegendListTime(0);
          return {
            ...mounted,
            runSandboxVerb,
            cloudCopy: () => emit(POOL_HOST_ID, "Cloud copy", []),
            /** The copy, with the bot's messages after the person's. */
            cloudCopyWith: (messages: ReadonlyArray<OpenMessage>) =>
              emit(POOL_HOST_ID, "Cloud copy", messages),
            hostCopy: () => emit(HOST_ID, "Host copy", []),
            rows: (row: SandboxSummary) =>
              listAnswers(mounted.queryClient, row),
            /** The sandbox is up: the list says so and the app reaches it. */
            wake: async () => {
              await listAnswers(
                mounted.queryClient,
                boxRow({ state: "awake" }),
              );
              act(() => {
                authority.connectComputer(HOST_ID);
              });
              await advanceLegendListTime(0);
            },
          };
        }

        it("keeps one box from the cloud's copy to the sandbox's, with the pressed message held once", async () => {
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );
          await chat.cloudCopy();
          const editor = box();
          const pressed = chatDraftPlainText();
          fireEvent.click(sendButton());
          await settleLegendList();
          pasteIntoBox("next words");
          const written = chatDraftPlainText();
          const caret = boxSelection();
          const held = () =>
            Object.values(usePendingSandboxSendStore.getState().sends);
          expect(held()).toHaveLength(1);
          // Once: a second holder would draw its own row for it.
          const drawn = () =>
            document.body.textContent.split(pressed).length - 1;
          expect(drawn()).toBe(1);

          await chat.rows(boxRow({ state: "resuming" }));
          await chat.wake();
          await chat.hostCopy();

          expect(screen.getByText("Host copy")).toBeTruthy();
          expect(box()).toBe(editor);
          expect(chatDraftPlainText()).toBe(written);
          expect(boxSelection()).toEqual(caret);
          expect(drawn()).toBe(1);
        });

        it("keeps the sleeping sandbox draft on Enter while another tile owns a reconnect send and still allows Resume", async () => {
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );
          await chat.cloudCopy();
          await claimWaitingMessageInAnotherTab();
          const draft = chatDraftPlainText();
          expect(draft).not.toBe("");
          vi.mocked(startSandboxWake).mockClear();

          const notice = vi.spyOn(toast, "info");
          try {
            fireEvent.keyDown(box(), { key: "Enter", code: "Enter" });
            expect(await screen.findByText(otherTabWaiting)).toBeTruthy();
            expect(notice).not.toHaveBeenCalled();
          } finally {
            notice.mockRestore();
          }
          expect(chatDraftPlainText()).toBe(draft);
          expect(boxText()).toContain(draft);
          expect(usePendingSandboxSendStore.getState().sends).toEqual({});
          expect(startSandboxWake).not.toHaveBeenCalled();
          expect(chat.runSandboxVerb).not.toHaveBeenCalled();

          fireEvent.click(screen.getByRole("button", { name: "Resume" }));
          await waitFor(() =>
            expect(chat.runSandboxVerb).toHaveBeenCalledOnce(),
          );
          expect(chat.runSandboxVerb.mock.calls[0]).toContain("resume");
          expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        });

        const offers = [
          {
            way: "a next step",
            message: nextStepsAssistantMessage,
            stageFolder: false,
            button: () =>
              getButtonContainingText("/implementation-validation all"),
          },
          {
            way: "Implement on a plan",
            message: planAssistantMessage,
            stageFolder: true,
            button: () =>
              screen.getByRole<HTMLButtonElement>("button", {
                name: "Implement",
              }),
          },
        ];

        it.each(offers)(
          "refuses $way on the suspended copy before a sibling's waiting message",
          async ({ message, button, stageFolder }) => {
            setCourierDetailedView(CHAT_ARTIFACT.id, true);
            const chat = await mountOwnSandboxChat(
              boxRow({ state: "suspended" }),
            );
            await chat.cloudCopyWith([openMessageSchema.parse(message())]);
            if (stageFolder) stageChatWorktreeDraft("/wt/a");
            const release = await claimWaitingMessageInAnotherTab();
            vi.mocked(startSandboxWake).mockClear();
            const before = toastTexts().length;

            fireEvent.click(button());

            expect(toastTexts().slice(before)).toEqual([]);
            expectNoticeUntilRelease(release);
            expect(usePendingSandboxSendStore.getState().sends).toEqual({});
            expect(startSandboxWake).not.toHaveBeenCalled();
            expect(chat.runSandboxVerb).not.toHaveBeenCalled();
          },
        );

        it.each(offers)(
          "gives the sandbox's reason for $way over the cloud's copy while the sandbox resumes",
          async ({ message, button }) => {
            setCourierDetailedView(CHAT_ARTIFACT.id, true);
            const chat = await mountOwnSandboxChat(
              boxRow({ state: "suspended" }),
            );
            await chat.cloudCopyWith([openMessageSchema.parse(message())]);
            await chat.rows(boxRow({ state: "resuming" }));

            act(() => button().focus());
            expect(document.activeElement).toBe(button());
            expectPressSays(button(), AWAKE_SOON);
            expect(
              chat.opened.flatMap((open) =>
                open.session.sentFrames.filter(
                  (frame) => frame.kind === "send",
                ),
              ),
            ).toEqual([]);
          },
        );

        it("keeps the message box, with Send off and a host to pick, over a sandbox that runs and cannot be connected to", async () => {
          const chat = await mountOwnSandboxChat(boxRow({ state: "awake" }));

          await chat.cloudCopy();

          expect(screen.getByText(LATE)).toBeTruthy();
          expect(box()).toBeTruthy();
          expect(sendIsOff()).toBe(true);
          expect(
            screen.getByTestId("chat-host-picker").getAttribute("data-host"),
          ).toBe(HOST_ID);
          expect(document.body.textContent).not.toContain("offline");
        });

        it("keeps the transcript of an awake sandbox it cannot reach for minutes", async () => {
          const chat = await mountOwnSandboxChat(boxRow({ state: "awake" }));
          await chat.cloudCopy();

          await advanceLegendListTime(130_000);

          expect(screen.getByText("Cloud copy")).toBeTruthy();
        });

        const fileUploads = () =>
          workspaceRpcTestState.calls
            .filter((call) => call.method === "drafts.putBlob")
            .map((call) => call.hostId);

        function attachPdf(): void {
          attachToBox([
            new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
          ]);
        }

        it("starts the sleeping sandbox for a file added over it, which goes nowhere before Send", async () => {
          attachesFilesOver(null);
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );
          await chat.cloudCopy();
          workspaceRpcTestState.calls.length = 0;

          attachPdf();
          await screen.findByLabelText("Attached file report.pdf");
          await advanceLegendListTime(5_000);

          expect(chat.runSandboxVerb).toHaveBeenCalledOnce();
          expect(chat.runSandboxVerb.mock.calls[0]).toContain("resume");
          expect(fileUploads()).toEqual([]);
          expect(
            screen.getByLabelText("Attached file report.pdf"),
          ).toBeTruthy();
        });

        it.each([
          { when: "a computer serves the task", change: () => undefined },
          {
            when: "Traycer cloud serves the task, with no computer",
            change: () => {
              const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
              if (handle === null) throw new Error("expected live epic handle");
              handleHostIds.set(handle, POOL_HOST_ID);
            },
          },
          {
            when: "the sandbox is a team's",
            change: () => {
              poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
                HOST_ID,
                { id: "team-1", name: "Team" },
              );
            },
          },
        ])(
          "holds a message and its file for the sleeping sandbox with one press, and uploads nothing before it is awake, when $when",
          async ({ change }) => {
            attachesFilesOver(null);
            const chat = await mountOwnSandboxChat(
              boxRow({ state: "suspended" }),
            );
            await chat.cloudCopy();
            act(() => {
              change();
              publishPoolDirectoryChange();
            });
            // The start that typing asks for fails, so Send stays to be pressed.
            chat.runSandboxVerb.mockResolvedValueOnce({
              kind: "network-error",
              detail: "offline",
            });
            // Nothing announces a task's new serving peer by itself here: typing
            // redraws the box with it, as the app's own change would.
            pasteIntoBox("see this");
            await advanceLegendListTime(0);
            workspaceRpcTestState.calls.length = 0;

            attachPdf();
            await screen.findByLabelText("Attached file report.pdf");
            await waitFor(() => expect(sendIsOff()).toBe(false));
            fireEvent.click(sendButton());
            const held = () =>
              Object.values(usePendingSandboxSendStore.getState().sends);
            await waitFor(() => expect(held()).toHaveLength(1));
            await advanceLegendListTime(5_000);

            expect(JSON.stringify(held()[0])).toContain(
              // SHA-256 of the file's bytes, "%PDF".
              "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027",
            );
            expect(
              screen.queryByLabelText("Attached file report.pdf"),
            ).toBeNull();
            expect(fileUploads()).toEqual([]);
          },
        );

        /** A saved tile of the chat that names no owner. */
        function placeOwnerlessTile(): () => string | undefined {
          const tabId = "ownerless-tab";
          const canvas = useEpicCanvasStore.getState();
          canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
          canvas.openTileInTab(tabId, CHAT_ARTIFACT);
          onTestFinished(() => {
            useEpicCanvasStore.getState().discardTabState(tabId);
          });
          return () => {
            const tile =
              useEpicCanvasStore.getState().canvasByTabId[tabId]
                ?.tilesByInstanceId[CHAT_ARTIFACT.instanceId];
            return tile?.type === "chat" ? tile.ownerUserId : "no chat tile";
          };
        }

        /** The task's record of the chat arrives, published or not yet. */
        async function recordArrives(published: boolean): Promise<void> {
          const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
          if (handle === null) throw new Error("expected live epic handle");
          act(() => {
            handle.store.getState().applyChatRecords(
              [
                {
                  ...chatStarterRecord(null),
                  revision: published ? 3 : 2,
                  head: published
                    ? {
                        headSha256: "a".repeat(64),
                        throughRecordSeq: 1,
                        publishedAt: 1,
                      }
                    : null,
                },
              ],
              null,
            );
          });
          await advanceLegendListTime(0);
        }

        it("gives a tile opened without an owner its owner once the chat is published", async () => {
          const taggedOwner = placeOwnerlessTile();
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          mountedPoolWire(CHAT_ARTIFACT, false, null, null);
          await advanceLegendListTime(0);

          await recordArrives(false);
          expect(taggedOwner()).toBeUndefined();
          await recordArrives(true);

          expect(taggedOwner()).toBe("owner-1");
        });

        it("leaves a tile opened without an owner as it is in a build with no pool", async () => {
          const taggedOwner = placeOwnerlessTile();
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          await mountOverSandbox(boxRow({ state: "suspended" }));

          await recordArrives(true);

          expect(taggedOwner()).toBeUndefined();
        });

        it("has the box for its owner while the sandbox sleeps, and asks the sandbox nothing", async () => {
          workspaceRpcTestState.calls.length = 0;
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );

          await chat.cloudCopy();

          expect(box()).toBeTruthy();
          expect(chat.opened.map((open) => open.hostId)).toEqual([
            POOL_HOST_ID,
          ]);
          expect(
            workspaceRpcTestState.calls.filter(
              (call) => call.hostId === HOST_ID,
            ),
          ).toEqual([]);
        });
      });
    });

    it("keeps one box, with its text and caret, from the press until the sandbox is awake", async () => {
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      const editor = screen.getByTestId("composer-editor");
      fireEvent.focus(editor);

      fireEvent.click(sendButton());
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      pasteIntoBox("next words");
      const caret = boxSelection();

      const expectWaitingBox = (): void => {
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(chatDraftPlainText()).toBe("next words");
        expect(boxSelection()).toEqual(caret);
        expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      };
      expectWaitingBox();

      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      expectWaitingBox();
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();

      await listAnswers(
        queryClient,
        boxRow({
          state: "resuming",
          wakeOperationId: "wake-1",
          capacityWaitSupported: true,
          capacityWait: { operationId: "wake-1", since: Date.now() },
        }),
      );
      expectWaitingBox();
      expect(
        screen.getByText(`${SANDBOX_NAME} · ${WAITING_FOR_CAPACITY}`),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: /Cancel/ })).toBeTruthy();

      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      expect(chatDraftPlainText()).toBe("next words");
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        AWAKE_SOON,
      );

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(sendButton().getAttribute("aria-disabled")).not.toBe("true");
    });

    it("keeps the same box from the press over a team sandbox, whose chat is read from the server's copy", async () => {
      const teamRow = (state: SandboxSummary["state"]) =>
        boxRow({ state, environmentId: "team-env" });
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      onTestFinished(() => {
        listSandboxes.mockReset();
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
      });
      // An earlier team case leaves its message waiting.
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
      const { queryClient } = await mountOwnTeamChatOverSandbox(
        teamRow("stopped"),
      );
      const editor = screen.getByTestId("composer-editor");

      fireEvent.click(sendButton());
      pasteIntoBox("next words");
      await listAnswers(queryClient, teamRow("starting"));

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("next words");
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.getByText(`Starting ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("holds a message and its file for a sleeping team sandbox, which gets neither before it is awake", async () => {
      // An earlier team case leaves its message waiting.
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      runSandboxVerb.mockResolvedValueOnce({
        kind: "network-error",
        detail: "offline",
      });
      onTestFinished(() => {
        listSandboxes.mockReset();
      });
      attachesFilesOver({ id: "team-1", name: "Team" });
      await mountOwnTeamChatOverSandbox(
        boxRow({ state: "stopped", environmentId: "team-env" }),
      );
      pasteIntoBox("see the report");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");

      await waitFor(() =>
        expect(sendButton().getAttribute("aria-disabled")).not.toBe("true"),
      );
      fireEvent.click(sendButton());

      // The message leaves the box once this device has said it holds the file.
      const waiting = () =>
        Object.values(usePendingSandboxSendStore.getState().sends);
      await waitFor(() => expect(waiting()).toHaveLength(1));
      expect(JSON.stringify(waiting()[0].content)).toContain("report.pdf");
      expect(screen.getByTestId("composer-editor").textContent).not.toContain(
        "see the report",
      );
      await advanceLegendListTime(1_000);
      expect(workspaceRpcTestState.methods).not.toContain("drafts.putBlob");
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("puts a file picked over an awake sandbox up once, and keeps Send on", async () => {
      poolChatRoutingTestState.sandboxSessionReady = true;
      onTestFinished(() => {
        poolChatRoutingTestState.sandboxSessionReady = false;
      });
      attachesFilesOver(null);
      await mountOverSandbox(boxRow({ state: "awake" }));
      const uploads = () =>
        workspaceRpcTestState.methods.filter(
          (method) => method === "drafts.putBlob",
        );
      const before = uploads().length;

      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");

      await waitFor(() => expect(uploads()).toHaveLength(before + 1));
      await advanceLegendListTime(1_000);
      expect(uploads()).toHaveLength(before + 1);
      expect(sendButton().getAttribute("aria-disabled")).not.toBe("true");
    });

    it("takes typing, a pasted image and an open model picker while the sandbox resumes", async () => {
      // A pasted image is kept in IndexedDB, which jsdom lacks.
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      installResolvedToolbarCatalog();
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      fireEvent.click(sendButton());
      await listAnswers(queryClient, boxRow({ state: "resuming" }));

      pasteIntoBox("typed while it wakes");
      pasteImage();
      await waitFor(() =>
        expect(boxContent()).toContain('"type":"imageAttachment"'),
      );
      expect(boxContent()).toContain("typed while it wakes");
      fireEvent.click(screen.getByRole("button", { name: "gpt-5-codex" }));
      expect(await screen.findByLabelText("Select model")).toBeTruthy();
    });

    it("stops saying typing resumes the sandbox once an edit's start has failed", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      // The start is refused, so the sandbox rests on in the same sleep.
      runSandboxVerb.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      installResolvedToolbarCatalog();
      const asleep = boxRow({ state: "suspended", restingSince: 1_000 });
      const { queryClient } = await mountOverSandbox(asleep);
      expect(document.body.textContent).toContain("resumes when you type");

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      await listAnswers(queryClient, asleep);

      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(document.body.textContent).not.toContain("when you type");
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    });

    it("says the sandbox is resuming once typing has asked, and rests again when the start fails", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      runSandboxVerb.mockImplementation(() => answer.promise);
      installResolvedToolbarCatalog();
      const asleep = boxRow({
        id: "sbx-typed-wake",
        state: "suspended",
        restingSince: 2_000,
      });
      const { queryClient } = await mountOverSandbox(asleep);
      expect(document.body.textContent).toContain("an hour while awake");
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      await listAnswers(queryClient, asleep);

      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("is suspended");
      expect(document.body.textContent).not.toContain("an hour while awake");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();

      await act(async () => {
        answer.resolve({ kind: "network-error", detail: "offline" });
        await answer.promise;
      });

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy(),
      );
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(
        screen.queryByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeNull();
    });

    it("says the sandbox is resuming once Resume is pressed, and gives the button and the failure back when refused", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      runSandboxVerb.mockImplementation(() => answer.promise);
      const asleep = boxRow({
        id: "sbx-pressed-wake",
        state: "suspended",
        restingSince: 3_000,
      });
      await mountOverSandbox(asleep);

      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());

      expect(
        await screen.findByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("is suspended");
      expect(document.body.textContent).not.toContain("an hour while awake");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();

      await act(async () => {
        answer.resolve(refusal(409, "sandbox_busy"));
        await answer.promise;
      });

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(`Couldn't resume ${SANDBOX_NAME}`);
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(
        screen.queryByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeNull();
    });

    /** A sleeping sandbox with a long wake budget, whose start request is lost. */
    function sandboxWithLostStart(id: string) {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      runSandboxVerb.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      installResolvedToolbarCatalog();
      const asleep = boxRow({
        id,
        state: "suspended",
        restingSince: 4_000,
        capacityWaitSupported: true,
        wakeBudgetMs: 2_390_000,
      });
      return { runSandboxVerb, asleep };
    }

    function expectResumingLine(): void {
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    }

    function expectRestingLineBesideAWaitingBox(): void {
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(document.body.textContent).toContain("an hour while awake");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Resume" })
          .disabled,
      ).toBe(false);
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    }

    function sentSeededFrames() {
      return chatHarness.sent.filter((frame) => frame.kind === "send");
    }

    it("brings Resume back 15 seconds after a start by typing is lost, and Resume asks again", async () => {
      const { runSandboxVerb, asleep } = sandboxWithLostStart("sbx-lost-typed");
      const { queryClient } = await mountOverSandbox(asleep);

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalled());
      await listAnswers(queryClient, asleep);
      expectResumingLine();

      await advanceLegendListTime(15_000);
      expectRestingLineBesideAWaitingBox();
      await advanceLegendListTime(5 * 60_000);
      expectRestingLineBesideAWaitingBox();

      const sent = runSandboxVerb.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      await waitFor(() =>
        expect(runSandboxVerb.mock.calls.length).toBeGreaterThan(sent),
      );
      // Ends the wake, which would otherwise be joined by a later case.
      await listAnswers(queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(5_000);
    });

    it("brings Resume back 15 seconds after a held message's start is lost", async () => {
      const { runSandboxVerb, asleep } = sandboxWithLostStart("sbx-lost-held");
      const { queryClient } = await mountOverSandbox(asleep);
      // The app's one driver of held messages, which starts their sandboxes.
      render(
        chatTileProviders(
          queryClient,
          <PendingSandboxSendsDriver />,
          CHAT_ARTIFACT.hostId,
        ),
      );

      fireEvent.click(sendButton());
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalled());
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      await listAnswers(queryClient, asleep);
      expectResumingLine();

      await advanceLegendListTime(15_000);
      expectRestingLineBesideAWaitingBox();

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(5_000);
    });

    async function startSeededSandboxSend(id: string) {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      recordNegotiatedHostMethods(HOST_ID, ["environment.status"]);
      onTestFinished(resetNegotiatedManifests);
      workspaceRpcTestState.answerEnvironmentStatus = () =>
        Promise.resolve(
          environmentStatusResponseSchemaV11.parse({
            principal: { kind: "personal" },
            reachability: "connected",
            bindingGeneration: 1,
            desiredRevision: 1,
            receivedRevision: 1,
            appliedRevision: 1,
            receiptAgeMs: 0,
            remoteAccess: "on",
            pendingUploads: [],
            setup: { stage: "done", state: "done" },
            items: [],
          }),
        );
      runSandboxVerb.mockResolvedValue({
        kind: "ok",
        settled: true,
        state: "awake",
      });
      onTestFinished(() => {
        workspaceRpcTestState.answerEnvironmentStatus = null;
        composerProvidersTestState.providers = null;
      });
      installResolvedToolbarCatalog();
      composerProvidersTestState.providers = [signedInTerminalCodex()];
      const asleep = boxRow({
        id,
        state: "suspended",
        restingSince: 4_000,
        capacityWaitSupported: true,
        wakeBudgetMs: 2_390_000,
      });
      seedTypedDraft();
      const { queryClient } = await mountOverSandbox(asleep);
      render(
        chatTileProviders(
          queryClient,
          <PendingSandboxSendsDriver />,
          CHAT_ARTIFACT.hostId,
        ),
      );
      expect(chatDraftPlainText()).toBe("pending message");
      await waitFor(() =>
        expect(sendButton().getAttribute("aria-disabled")).not.toBe("true"),
      );
      fireEvent.click(sendButton());
      await waitFor(() => {
        expect(
          Object.values(usePendingSandboxSendStore.getState().sends),
        ).toHaveLength(1);
      });
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      taskSandboxTestState.useRealSandboxList = true;
      onTestFinished(() => {
        taskSandboxTestState.useRealSandboxList = false;
      });
      const [pendingBeforeRead] = Object.values(
        usePendingSandboxSendStore.getState().sends,
      );
      expect(pendingBeforeRead).toBeDefined();
      await advanceLegendListTime(1);
      await listAnswers(queryClient, {
        ...asleep,
        state: "awake",
        restingSince: null,
        phase: "ready",
        guestConfigured: true,
        frozen: false,
        lastTransitionAt: asleep.lastTransitionAt + 1,
      });
      await advanceLegendListTime(2_000);
      const sandboxListKey = sandboxQueryKeys.list(
        poolComposerActionsTestState.auth,
        "owner-1",
      );
      await waitFor(() => {
        const [pending] = Object.values(
          usePendingSandboxSendStore.getState().sends,
        );
        const initialMessage = pending.dispatch?.input.initialMessage;
        if (initialMessage === null || initialMessage === undefined)
          throw new Error("expected the prepared sandbox message");
        expect(
          sandboxListReadSentAt(
            queryClient.getQueryData<SandboxListResponse | null>(
              sandboxListKey,
            ),
          ),
        ).toBeGreaterThan(pending.createdAt);
        expect(typeof initialMessage.clientActionId).toBe("string");
        expect(typeof initialMessage.messageId).toBe("string");
      });
      await waitFor(() => {
        const [pending] = Object.values(
          usePendingSandboxSendStore.getState().sends,
        );
        expect(pending.dispatch?.status).toBe("sending");
      });
      const [claimed] = Object.values(
        usePendingSandboxSendStore.getState().sends,
      );
      const claimedMessage = claimed.dispatch?.input.initialMessage;
      if (claimedMessage === null || claimedMessage === undefined)
        throw new Error("expected the claimed message");
      const listedBoundary = claimed.observationRequestedAt;
      if (listedBoundary === undefined)
        throw new Error("expected a fresh sandbox observation request");
      await advanceLegendListTime(1);
      await listAnswers(queryClient, {
        ...asleep,
        state: "awake",
        restingSince: null,
        phase: "ready",
        guestConfigured: true,
        frozen: false,
        lastTransitionAt: asleep.lastTransitionAt + 1,
      });
      await waitFor(() =>
        expect(
          sandboxListReadSentAt(
            queryClient.getQueryData<SandboxListResponse | null>(
              sandboxListKey,
            ),
          ),
        ).toBeGreaterThan(listedBoundary),
      );
      await waitFor(() =>
        expect(
          sentSeededFrames().some(
            (frame) => frame.clientActionId === claimedMessage.clientActionId,
          ),
        ).toBe(true),
      );
      const [earlier] = sentSeededFrames().filter(
        (frame) => frame.clientActionId === claimedMessage.clientActionId,
      );
      expect(extractPlainTextFromComposerJSONContent(earlier.content)).toBe(
        "pending message",
      );
      return earlier;
    }

    it("sends after a sandbox wake send passes 30 seconds without acknowledgement", async () => {
      const earlier = await startSeededSandboxSend("sbx-seeded-expired");
      await advanceLegendListTime(30_000);
      pasteIntoBox("send after the sandbox wakes");
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
        code: "Enter",
      });

      await waitFor(() => expect(sentSeededFrames()).toHaveLength(2));
      const [first, later] = sentSeededFrames();
      expect(first).toBe(earlier);
      expect(extractPlainTextFromComposerJSONContent(later.content)).toBe(
        "send after the sandbox wakes",
      );
      expect(later.messageId).not.toBe(first.messageId);
      expect(
        sentSeededFrames().filter(
          (frame) => frame.messageId === first.messageId,
        ),
      ).toHaveLength(1);
      expect(screen.getByText("send after the sandbox wakes")).toBeTruthy();
      expect(chatDraftPlainText()).toBe("");
    });

    it("shows a chat opened in mid-wake, with nothing held for it, the same box and line", async () => {
      await mountOverSandbox(boxRow({ state: "resuming" }));

      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });

    it.each([
      {
        way: "a next step",
        message: nextStepsAssistantMessage,
        button: () => getButtonContainingText("/implementation-validation all"),
      },
      {
        way: "Implement on a plan",
        message: planAssistantMessage,
        button: () =>
          screen.getByRole<HTMLButtonElement>("button", { name: "Implement" }),
      },
    ])(
      "refuses $way while the sandbox suspends, and takes it once the suspend fails",
      async ({ message, button }) => {
        const { queryClient } = await suspendUnder({
          messages: [hostUserMessage(), message()],
          queueItems: [],
          settings: SESSION_SETTINGS,
        });

        expectPressSays(button(), ANY_MOMENT);

        await listAnswers(queryClient, boxRow({ state: "awake" }));
        expect(button().getAttribute("aria-disabled")).toBeNull();
        fireEvent.click(button());
        expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
      },
    );

    it("moves the chat to no other host until the list says awake, though the sandbox's session is back", async () => {
      const messages = [hostUserMessage()];
      const { queryClient } = await suspendUnder({
        messages,
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      expect(workspaceSelectorTestState.moveToHost).not.toBeNull();

      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      expect(workspaceSelectorTestState.moveToHost).toBeNull();

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(workspaceSelectorTestState.moveToHost).not.toBeNull();
    });

    it.each(["is still down", "is back before the list says awake"] as const)(
      "gives the sandbox's reason, not the agent install's, for a next step while the sandbox resumes and the connection %s",
      async (connection) => {
        const messages = [hostUserMessage(), nextStepsAssistantMessage()];
        const { queryClient } = await suspendUnder({
          messages,
          queueItems: [],
          settings: SESSION_SETTINGS,
        });
        act(() =>
          chatHarness
            .callbacks()
            .onConnectionStatus("reconnecting", null, null, null),
        );
        await listAnswers(queryClient, boxRow({ state: "suspended" }));
        await listAnswers(queryClient, boxRow({ state: "resuming" }));
        publishClaudeInstall({ status: "downloading", percent: 40 });
        if (connection === "is back before the list says awake") {
          act(() => {
            chatHarness
              .callbacks()
              .onConnectionStatus("open", null, null, null);
            emitChatSnapshotWithMessages({
              callbacks: chatHarness.callbacks(),
              access: "owner",
              queueItems: [],
              settings: SESSION_SETTINGS,
              messages,
              activeTurn: null,
            });
          });
          await settleLegendList();
        }
        const button = (): HTMLButtonElement =>
          getButtonContainingText("/implementation-validation all");

        act(() => button().focus());
        expect(document.activeElement).toBe(button());
        expectPressSays(button(), AWAKE_SOON);

        if (connection === "is back before the list says awake") {
          await listAnswers(queryClient, boxRow({ state: "awake" }));
          expectPressSays(button(), "Preparing Claude Code… 40%");
        }
      },
    );

    it("leaves a next step plainly off while the sandbox resumes with an approval open", async () => {
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: approvalState("approval-1", "tool"),
        });
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      const button = getButtonContainingText("/implementation-validation all");

      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });

    it("keeps a send the folder dialog asked about while the sandbox suspends, and sends it once it is awake", async () => {
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "awake" }),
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
      await settleLegendList();
      fireEvent.click(sendButton());
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent).toHaveLength(0);
      expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
    });

    it("keeps an edited message's Save off while the sandbox suspends", async () => {
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");

      expectPressSays(getButtonByAriaLabel("Send edit"), ANY_MOMENT);

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(
        getButtonByAriaLabel("Send edit").getAttribute("aria-disabled"),
      ).toBeNull();
    });

    /** The live chat with a turn running and one message waiting behind it. */
    async function mountRunningTurnWithAWaitingMessage() {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const mounted = await mountOverSandbox(boxRow({ state: "awake" }));
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [
            {
              ...queuedBehindTheTurn,
              settings: SESSION_SETTINGS,
            },
          ],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            ...runningActiveTurn(),
            harnessId: SESSION_SETTINGS.harnessId,
            model: SESSION_SETTINGS.model,
          },
        });
      });
      await settleLegendList();
      return mounted;
    }

    const queuedBehindTheTurn: Extract<ChatQueuedItem, { kind: "prompt" }> = {
      kind: "prompt",
      queueItemId: "queue-behind",
      messageId: "message-queue-behind",
      message: {
        kind: "user",
        content: QUEUED_CONTENT,
        browserAnnotations: [],
      },
      sender: { type: "user", userId: "owner-1" },
      settings: QUEUED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      sentFromHostId: null,
      delivery: "next_turn",
      status: "pending",
      targetTurnId: null,
      steerRequest: null,
      fallbackReason: null,
      createdAt: 1,
      updatedAt: 1,
    };

    function sendWaitingNow(): void {
      fireEvent.click(
        screen.getByRole("button", { name: "Steer queued message now" }),
      );
    }

    it("says why instead of sending a waiting message now while the sandbox suspends", async () => {
      const { queryClient } = await mountRunningTurnWithAWaitingMessage();
      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;

      sendWaitingNow();

      expect(chatHarness.sent).toHaveLength(0);
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);
    });

    it("sends nothing from a restart question left open when the sandbox goes to sleep", async () => {
      const { queryClient } = await mountRunningTurnWithAWaitingMessage();
      sendWaitingNow();
      await screen.findByTestId("steer-settings-conflict-dialog");
      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;

      fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

      expect(chatHarness.sent).toHaveLength(0);
      expect(screen.getByTestId("steer-settings-conflict-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);
    });

    it("keeps the box, with all that is in it, through a wake that fails, and turns Send on when the waiting message is cancelled", async () => {
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      // A pasted image is kept in IndexedDB, which jsdom lacks.
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const editor = screen.getByTestId("composer-editor");
      fireEvent.click(sendButton());
      pasteIntoBox("next words");
      pasteImage();
      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");
      await waitFor(() =>
        expect(boxContent()).toContain('"type":"imageAttachment"'),
      );
      await listAnswers(queryClient, boxRow({ state: "resuming" }));

      const send = Object.values(
        usePendingSandboxSendStore.getState().sends,
      )[0];
      act(() => {
        useStagedSandboxStore
          .getState()
          .report(pendingSendSurfaceKey(send.id), {
            failure: { kind: "unavailable" },
          });
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(chatDraftPlainText()).toContain("next words");
      expect(boxContent()).toContain('"type":"imageAttachment"');
      expect(screen.getByLabelText("Attached file report.pdf")).toBeTruthy();
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        "Your last message is still waiting. See its line in the chat.",
      );
      const content = boxContent();

      fireEvent.click(await screen.findByRole("button", { name: /^Cancel/ }));

      await waitFor(() =>
        expect(sendButton().getAttribute("aria-disabled")).not.toBe("true"),
      );
      expect(boxContent()).toBe(content);
      expect(JSON.stringify(useLandingDraftStore.getState().drafts)).toContain(
        "pending message",
      );
    });
  });
});
