import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  keepUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  CHAT_TILE_TAB_ID,
  type ChatTileTestNode,
  DELIVERED_A2A_MESSAGE_ID,
  EPIC_ID,
  HOST_ID,
  INITIAL_HANDOFF_CONTENT,
  INITIAL_HANDOFF_SETTINGS,
  MOCK_HOST_DIRECTORY,
  NEXT_CONVERSATION_TAB_ID,
  PENDING_DRAFT_CONTENT,
  PERSONAL_SANDBOX_ENVIRONMENT,
  queuedBeforeFirstTurn,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  READ_ON_ITS_HOST,
  RESTING_COPY_SANDBOX,
  SEED,
  SESSION_SETTINGS,
  SETUP_BUILD_LOG,
  SETUP_BUILD_LOG_BYTES,
  SUBAGENT_BLOCK_ID,
  advanceElapsedTimeWithListClock,
  chatDraftPlainText,
  chatHarness,
  chatLocateTestState,
  chatStarterRecord,
  chatTileLocatePairTree,
  chatTileProviders,
  chatTileTestTree,
  claimWaitingMessageInAnotherTab,
  closeComputerStream,
  cloudChatListTestState,
  collaboratorResponse,
  collaboratorResponseFor,
  completePoolTask,
  composerProvidersTestState,
  deliverBlockEvent,
  deliveredA2aUserMessage,
  directoryListTestState,
  dockChat,
  emitChatSnapshot,
  emitChatSnapshotWithMessages,
  expandDockSandboxes,
  expandSandboxLine,
  expectMountedChatTileHandle,
  expectNoticeUntilRelease,
  expectPoolActionsAbsent,
  foldedTurnRecord,
  getButtonByAriaLabel,
  getButtonContainingText,
  harness,
  hostBindingsTestState,
  hostUserMessage,
  incompatibleChatSubscribeClose,
  installChatTileSuiteHooks,
  installHostDirectory,
  installPoolChatWire,
  installSignedOutCodexAccounts,
  loadingSurfaceTestState,
  mountColdNamedChatOwner,
  mountColdPoolTask,
  mountConnectingChatOwner,
  mountOwnTeamChatOverSandbox,
  mountPoolWire,
  mountReadyNamedChatOwnerWithPool,
  mountTeamChatOverSandbox,
  mountedPoolWire,
  nextConversationCreateTestState,
  nextStepsAssistantMessage,
  offerPersonalSandbox,
  openChatBeforeComputerLoss,
  otherTabWaiting,
  parkOnComputer,
  pasteComputerDraft,
  pasteInlineEditText,
  placeFreshPoolTile,
  placePoolTile,
  planAssistantMessage,
  poolChatRoutingTestState,
  poolComposerActionsTestState,
  poolDirectoryListeners,
  poolIndexClose,
  poolLocatedAssistantMessage,
  poolLocatedSentMessageAssistant,
  poolSkeletonChunk,
  poolWindowedSnapshot,
  prepareShortChat,
  openHydratedChat,
  harnessCatalogRow,
  harnessCatalogTestState,
  modelCatalogRow,
  publishChatStarter,
  publishCollaboratorQueryError,
  publishPoolDirectoryChange,
  queryButtonByAriaLabel,
  renderChatTile,
  renderChatTileWithAccountACollaborator,
  renderChatTileWithNode,
  renderChatTileWithOptions,
  renderMountedPoolCanvasTile,
  renderRestingCopy,
  renderServedAtRest,
  renderSwitchableChatTile,
  restingCopyTestTree,
  runningActiveTurn,
  sandboxCatalogueTestState,
  sandboxCreateAssistantMessage,
  sentOpenMessage,
  setTeamHost,
  setupAsk,
  setupProposalAssistantMessage,
  signedOutTerminalProvider,
  stageChatWorktreeDraft,
  startChatTileLossAuthority,
  streamingAssistantMessage,
  streamingInterviewAssistantMessage,
  subagentAssistantMessage,
  taskSandboxTestState,
  teamDirectoryPeople,
  teamListTestState,
  toastTexts,
  userSenderMessage,
  waitForChatTileLoaded,
  workspaceRpcTestState,
  workspaceSelectorTestState,
  writePressTestState,
  THREAD_FORK_SURFACE,
  assistant,
  forkCreateTestState,
  renderCloudOnlyThreadTile,
  taskScopeTestState,
  installResolvedToolbarCatalog,
  BLANK_CHAT,
  sendDraft,
} from "./chat-tile-test-support";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { type TileFindAdapter } from "@/stores/tile-find";
import {
  FirstChatPane,
  FirstChatScope,
  FirstChatSurface,
} from "../first-chat-wait";
import { useFirstChatPending } from "../first-chat-pending";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { HIDDEN_FLUSH_INTERVAL_MS } from "@/stores/chats/stream-flush-coordinator";
import { REVEAL_PAINT_HOLD_CAP_MS } from "@/components/epic-canvas/renderers/chat-tile-reveal-paint-hold";
import { CHAT_LOAD_DEADLINE_MS } from "@/components/epic-canvas/renderers/chat-pre-content";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import * as courierChatModule from "@/components/courier/use-courier-chat";
import * as backgroundTranscriptModule from "@/hooks/chats/use-background-transcript";
import * as chatCloneModule from "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch";
import * as chatMessagesModule from "@/components/chat/chat-messages";
import { toast } from "sonner";
import userEvent from "@testing-library/user-event";
import { createReferenceHostClient } from "@/components/chat/__tests__/agent-reference-chip-support";
import { AgentFocusRequestEffects } from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { type ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import { type OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import {
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { AgentReferenceChip } from "@/components/chat/agent-reference-chip";
import { SwitcherLastTileRow } from "@/components/epic-canvas/mobile/switcher-last-tile-row";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import {
  markOwnerlessReferenceTile,
  readChatOpenExpectation,
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  reissueCheckedChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { type WireOpen } from "@/lib/registries/__tests__/negotiating-chat-wire";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type BackgroundItem,
  type ChatAccessVerdict,
  type ChatPendingInterviewState,
  type ChatQueuedItem,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  clearLandedInitialChats,
  markInitialChatLanded,
  useInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import {
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import {
  setAppSuspended,
  holdChatNotificationPresence,
} from "@/lib/notifications/notification-presence";
import { useLayoutEffect, useState } from "react";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { sandboxQueryKeys } from "@/lib/query-keys/sandbox-query-keys";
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
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { shallow } from "zustand/shallow";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { appLogger } from "@/lib/logger";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  forgetChatGreeting,
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  type HostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import * as hostConnectionRegistry from "@traycer-clients/shared/host-client/host-connection-registry";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { QueryClient } from "@tanstack/react-query";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { isAppFullscreenBlocked } from "@/lib/sandbox/overlay-owner";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import {
  hostRefusesEpicStore,
  recordHostOlderThanDataRefusal,
  clearHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetQueuedPromptBlobRepairForTests } from "@/hooks/chats/use-queued-prompt-blob-repair";
import { type JsonContent } from "@traycer/protocol/common/registry";
import { type OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { epicCollaboratorsQueryKey } from "@/hooks/epics/epic-collaborators-query-key";
import { createAppQueryClient } from "@/lib/query-client";
import {
  ChatTile,
  ChatTileSessionView,
} from "@/components/epic-canvas/renderers/chat-tile";
import { parseTileRef } from "@/stores/epics/canvas/tile-schema";
import { PoolChatHandshakeChanged } from "@traycer-clients/shared/host-transport/chat-stream-client";
import * as sessionConnectivity from "@/lib/host/session-connectivity";
import * as chatPrewarmHandoff from "@/components/epic-canvas/chat-prewarm-handoff";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import {
  chatTranscriptEventRowId,
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpRequest,
} from "@/stores/chats/chat-transcript-jump-store";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { useSubagentOpenStore } from "@/stores/chats/subagent-open-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { scopedChatOpenId } from "@/stores/chats/open-store-scope";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { ChatTileCompositionContext } from "@/components/chat/composer/composer-composition";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  beginChatLiveMove,
  clearChatLiveMove,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  getChatLiveMove,
  recordNumberedChatAnswer,
  readNumberedChatMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  type ChatSessionStoreHandle,
  type ChatStreamClientHandle,
  unconfirmedSendActionIdsOf,
} from "@/stores/chats/chat-session-store";
import {
  type ChatEvent,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";
import {
  installPayers,
  atlas,
  birch,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  userSubscription,
  teamSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { type SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  computer,
  offline,
  openMovedChatTab,
  personalBinding,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { useSandboxPageRequestStore } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  closeChangeHost,
  useChangeHostDialogStore,
} from "@/stores/chats/change-host-dialog-store";
import { useChatTileCopySurface } from "@/lib/chats/chat-tile-surface-owner";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { __chainCountForTests } from "@/lib/chats/chat-run-settings-write-queue";
import {
  convertReplicaChat,
  createPublishedChatSessionHandle,
} from "@/lib/chats/published-chat-session";
import {
  isTileSurfacePaintHeld,
  subscribeTileSurfacePaintHold,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  group as canvasGroup,
  pane as canvasPane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { messageFiles, readDeviceFile } from "@/lib/composer/message-files";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import * as servingWitness from "@/lib/chats/chat-serving-witness";
import { drawQueueAsRows } from "./queue-rows-test-support";

describe("<ChatTile />", () => {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);

  describe("the account shown for sends outside the message box", () => {
    it.each(["loading", "missing"] as const)(
      "checks the shown payer before Send now when accounts are %s",
      async (account) => {
        const { askBeforeEndingTurn } = useSettingsStore.getState();
        onTestFinished(() => {
          useSettingsStore.setState({ askBeforeEndingTurn });
        });
        useSettingsStore.setState({ askBeforeEndingTurn: false });
        const settings = traycerSettings(account);
        const waiting = {
          ...queuedBeforeFirstTurn,
          settings,
          accountContext: birch,
        };
        await openHydratedChat({
          settings,
          queueItems: [waiting],
          messages: [hostUserMessage()],
        });
        await waitForChatTileLoaded();
        act(() =>
          chatHarness.callbacks().onTurnStateChanged({
            kind: "turnStateChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            runStatus: "running",
            activeTurn: { ...runningActiveTurn(), ...settings },
          }),
        );
        const edits = () =>
          chatHarness.sent.filter(
            (frame) =>
              frame.kind === "queueSteerNow" ||
              frame.kind === "queueSettingsUpdate",
          );
        const press = () =>
          fireEvent.click(getButtonByAriaLabel("Steer queued message now"));
        const before = toastTexts().length;
        press();
        expect(edits()).toEqual([]);
        expect(toastTexts().slice(before)).toEqual([
          account === "loading"
            ? "Loading accounts"
            : "Choose another account to continue.",
        ]);
        if (account === "missing") return;
        act(() => composerProvidersTestState.publish([]));
        fireEvent.click(screen.getByRole("button", { name: /^traycer-live/ }));
        const payer = await screen.findByRole("button", {
          name: "Paid by: Atlas",
        });
        fireEvent.keyDown(payer, { key: "Escape" });
        press();
        expect(edits()).toMatchObject([
          {
            kind: "queueSteerNow",
            queueItemId: waiting.queueItemId,
            newSettings: { profileId: "traycer:team:team-a" },
          },
        ]);
      },
    );

    it.each(["Next step", "Implement", "Send edit"])(
      "%s waits for the account and sends its name and stamp",
      async (action) => {
        const press = await openAction(action, "loading");
        await refused(press, "Loading accounts");
        act(() => composerProvidersTestState.publish([]));
        await press();
        expect(messages()).toMatchObject([
          {
            kind: action === "Send edit" ? "editUserMessage" : "send",
            settings: {
              harnessId: "traycer",
              profileId: "traycer:team:team-a",
            },
            accountContext: atlas,
          },
        ]);
      },
    );
    it.each(["Next step", "Implement", "Send edit"])(
      "%s refuses an unavailable payer",
      async (action) => {
        const press = await openAction(action, "missing");
        await refused(press, "Choose another account to continue.");
      },
    );
    it.each(["Next step", "Implement", "Send edit"])(
      "%s uses the Settings stamp alone on 10.25",
      async (action) => {
        const press = await openAction(action, "older");
        await press();
        expect(messages()).toMatchObject([
          {
            kind: action === "Send edit" ? "editUserMessage" : "send",
            settings: { harnessId: "traycer", profileId: null },
            accountContext: birch,
          },
        ]);
      },
    );

    function messages() {
      return chatHarness.sent.filter(
        (f) => f.kind === "send" || f.kind === "editUserMessage",
      );
    }
    async function refused(press: () => Promise<void>, reason: string) {
      const before = toastTexts().length;
      await press();
      expect(messages()).toEqual([]);
      expect(toastTexts().slice(before)).toEqual([reason]);
    }

    it.each(["words", "model", "refusal", "Claude", "switching rows"])(
      "saves the settings shown in the paused editor (%s)",
      async (scenario) => {
        dockChat.forced = true;
        const chat = {
          ...traycerSettings("ready"),
          profileId: "traycer:team:team-b",
        };
        const claude = scenario === "Claude";
        const own: ChatRunSettings = {
          ...chat,
          harnessId: claude ? "claude" : "traycer",
          model: claude ? "claude-live" : "row-model",
          profileId: claude ? "work" : "traycer:team:team-a",
        };
        composerProvidersTestState.providers = [
          signedOutTerminalProvider("claude-code", ["work"]),
        ];
        harnessCatalogTestState.harnesses =
          harnessCatalogTestState.harnesses.map((row) =>
            row.id === "traycer"
              ? {
                  ...row,
                  models: [
                    ...row.models,
                    modelCatalogRow("traycer", "row-model"),
                    modelCatalogRow("traycer", "chosen-model"),
                  ],
                }
              : row,
          );
        const row = {
          ...queuedBeforeFirstTurn,
          status: "paused" as const,
          settings: own,
          accountContext: atlas,
        };
        const switching = scenario === "switching rows";
        const first = {
          ...row,
          queueItemId: "other-row",
          messageId: "other-message",
          settings: chat,
          accountContext: birch,
        };
        const queueItems = switching ? [first, row] : [row];
        const rowIndex = queueItems.indexOf(row);
        await openHydratedChat({
          settings: chat,
          queueItems,
          messages: [hostUserMessage()],
        });
        await waitForChatTileLoaded();
        const edits = () =>
          chatHarness.sent.filter((frame) => frame.kind.startsWith("queue"));
        const rows = () => screen.getAllByTestId("queued-message-row");
        const label = () => within(rows()[rowIndex]).getByText("Paid by Atlas");
        const editRow = (index: number) =>
          fireEvent.click(
            within(rows()[index]).getByRole("button", {
              name: "Edit queued message",
            }),
          );
        if (!claude) expect(label()).toBeTruthy();
        async function pickModel() {
          const focused = getFocusedComposerControls();
          if (!focused) throw new Error("no composer");
          act(() => focused.controls.selectModel("traycer", "chosen-model"));
          await inspect("chosen-model", "Birch", false);
        }
        if (switching) {
          editRow(0);
          await pickModel();
          fireEvent.click(
            screen.getByRole("button", {
              name: "Cancel queued message editing",
            }),
          );
        }
        editRow(rowIndex);
        async function inspect(model: string, payer: string, choose: boolean) {
          fireEvent.click(
            screen.getByRole("button", { name: new RegExp("^" + model) }),
          );
          const button = await screen.findByRole("button", {
            name: claude ? /profile: work/i : "Paid by: " + payer,
          });
          if (choose) fireEvent.keyDown(button, { key: "Enter" });
          else fireEvent.keyDown(button, { key: "Escape" });
        }
        await inspect(own.model, "Birch", scenario === "refusal");
        expect(edits()).toEqual([]);
        if (scenario === "model") {
          await pickModel();
          act(() =>
            emitChatSnapshotWithMessages({
              callbacks: chatHarness.callbacks(),
              access: "owner",
              queueItems: [row],
              messages: [hostUserMessage()],
              settings: { ...chat, profileId: "traycer:personal" },
              activeTurn: null,
            }),
          );
          await inspect("chosen-model", "Personal", false);
        }
        if (scenario === "refusal") {
          const answer = Promise.withResolvers<{ updated: boolean }>();
          const requested = Promise.withResolvers<void>();
          workspaceRpcTestState.answerProfileWrite = () => {
            requested.resolve();
            return answer.promise;
          };
          onTestFinished(() => {
            workspaceRpcTestState.answerProfileWrite = null;
          });

          fireEvent.click(
            await screen.findByRole("menuitem", { name: "Personal" }),
          );
          await requested.promise;
          await act(async () => {
            answer.resolve({ updated: false });
            await answer.promise;
          });
          expect(toastTexts()).toContain("Couldn't change the account.");
          expect(
            screen.getByRole("button", { name: /^row-model.*Birch/ }),
          ).toBeTruthy();
          fireEvent.keyDown(
            screen.getByRole("button", { name: "Paid by: Birch" }),
            { key: "Escape" },
          );
        }
        pasteComputerDraft(" revised");
        if (!claude) expect(label()).toBeTruthy();
        expect(edits()).toEqual([]);
        fireEvent.click(screen.getByRole("button", { name: /^(Send|Save)$/ }));
        const changed = scenario === "model";
        const payer = changed ? "traycer:personal" : chat.profileId;
        expect(edits()).toMatchObject([
          { kind: "queueEdit", queueItemId: row.queueItemId },
          {
            kind: "queueSettingsUpdate",
            queueItemId: row.queueItemId,
            settings: {
              model: changed ? "chosen-model" : own.model,
              profileId: claude ? own.profileId : payer,
            },
            ...(!claude
              ? { accountContext: changed ? { type: "PERSONAL" } : birch }
              : {}),
          },
        ]);
        const [edit] = edits();
        if (edit.kind !== "queueEdit") throw new Error("missing edit");
        expect(extractPlainTextFromComposerJSONContent(edit.content)).toContain(
          "revised",
        );
      },
    );

    it.each(["answered", "pending"])(
      "continues held speech with the tile payer when accounts are %s",
      async (state) => {
        const settings = traycerSettings("ready");
        await openHydratedChat({
          settings,
          queueItems: [],
          messages: [hostUserMessage()],
        });
        await waitForChatTileLoaded();
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          CHAT_ARTIFACT.id,
          HOST_ID,
        );
        if (!handle) throw new Error("no chat");
        onTestFinished(() => {
          useUnsentMessageStore.setState(
            useUnsentMessageStore.getInitialState(),
          );
        });
        fireEvent.click(screen.getByRole("button", { name: /^traycer-live/ }));
        fireEvent.keyDown(
          await screen.findByRole("button", { name: "Paid by: Atlas" }),
          { key: "Escape" },
        );
        act(() => {
          chatHarness
            .callbacks()
            .onConnectionStatus("reconnecting", null, null, "held");
          handle.store.getState().keepSpokenMessage(
            {
              content: sendable(QUEUED_CONTENT),
              sender: { type: "user", userId: "owner-1" },
              settings: { ...settings, profileId: "traycer:team:team-a" },
              attachments: [],
              deliveryPolicy: "auto",
              restore: null,
              spoken: true,
            },
            "resume",
          );
        });
        expect(messages()).toEqual([]);
        act(() => {
          useComposerHarnessMemoryStore
            .getState()
            .recordExplicitProfilePick("traycer", "traycer:team:team-b");
          if (state === "pending") {
            composerProvidersTestState.traycerProfileScope = undefined;
            composerProvidersTestState.publish([]);
          }
        });
        act(() =>
          chatHarness
            .callbacks()
            .onConnectionStatus("open", null, null, "continued"),
        );
        if (state === "pending") {
          expect(messages()).toEqual([]);
          expect(
            screen.getByRole("button", { name: "Retry unsent message" }),
          ).toBeTruthy();
        } else
          expect(messages()).toMatchObject([
            {
              kind: "send",
              settings: { profileId: "traycer:team:team-b" },
              accountContext: birch,
            },
          ]);
      },
    );

    async function pickBirchAndHoldWrite() {
      const requested = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<{ updated: boolean }>();
      workspaceRpcTestState.answerProfileWrite = () => {
        requested.resolve();
        return answer.promise;
      };
      onTestFinished(() => {
        workspaceRpcTestState.answerProfileWrite = null;
      });
      fireEvent.click(screen.getByRole("button", { name: /^traycer-live/ }));
      fireEvent.keyDown(
        await screen.findByRole("button", { name: "Paid by: Atlas" }),
        { key: "Enter" },
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: "Birch" }));
      await requested.promise;
      return async () => {
        await act(async () => {
          answer.resolve({ updated: true });
          await answer.promise;
        });
        expect(__chainCountForTests()).toBe(0);
      };
    }

    it.each(["Next step", "Implement"])(
      "%s waits for the picker to finish changing the account before sending",
      async (action) => {
        const press = await openAction(action, "named");
        const accept = await pickBirchAndHoldWrite();
        try {
          await refused(
            press,
            "The account is changing. Try again in a moment.",
          );
        } finally {
          await accept();
        }
        await press();
        expect(messages()).toMatchObject([
          {
            kind: "send",
            settings: {
              harnessId: "traycer",
              profileId: "traycer:team:team-b",
            },
            accountContext: birch,
          },
        ]);
      },
    );

    it("holds Send again while an account pick is on its way to the computer", async () => {
      const settings = {
        ...traycerSettings("ready"),
        profileId: "traycer:team:team-a",
      };
      onTestFinished(() => {
        useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
      });
      keepUnsentMessage({
        messageId: "unsent",
        userId: "owner-1",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        content: QUEUED_CONTENT,
        restoreContent: QUEUED_CONTENT,
        browserAnnotations: [],
        sender: { type: "user", userId: "owner-1" },
        settings,
        accountContext: atlas,
        sentFromHostId: null,
        deliveryPolicy: "auto",
        worktreeIntent: null,
        sentAt: 1,
        reason: null,
      });
      await openHydratedChat({
        settings,
        queueItems: [],
        messages: [hostUserMessage()],
      });
      await waitForChatTileLoaded();
      const accept = await pickBirchAndHoldWrite();
      try {
        const before = toastTexts().length;
        fireEvent.click(screen.getByRole("button", { name: "Send again" }));
        expect(toastTexts().slice(before)).toEqual([
          "The account is changing. Try again in a moment.",
        ]);
        expect(messages()).toEqual([]);
      } finally {
        await accept();
      }
    });

    function traycerSettings(
      account: "loading" | "missing" | "older" | "ready",
    ) {
      prepareShortChat();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      installPayers(HOST_ID, birch);
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", "traycer:team:team-a");
      if (account === "older")
        recordNegotiatedHostManifest(HOST_ID, {
          "providers.list": { major: 10, minor: 25 },
        });
      else
        composerProvidersTestState.traycerProfileScope = "personal-and-seats";
      if (account === "loading" || account === "older")
        composerProvidersTestState.providers = null;
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        {
          ...harnessCatalogRow({
            id: "traycer",
            supportedPermissionModes: ["supervised"],
          }),
          models: [modelCatalogRow("traycer", "traycer-live")],
        },
      ];
      const settings: ChatRunSettings = {
        ...SESSION_SETTINGS,
        harnessId: "traycer",
        model: "traycer-live",
        permissionMode: "supervised",
        profileId: account === "missing" ? "traycer:team:missing" : null,
      };
      return settings;
    }
    async function openAction(
      action: string,
      account: "loading" | "missing" | "older" | "named",
    ) {
      const settings =
        account === "named"
          ? { ...traycerSettings("ready"), profileId: "traycer:team:team-a" }
          : traycerSettings(account);
      const messages = [hostUserMessage()];
      if (action !== "Send edit")
        messages.push(
          action === "Implement"
            ? planAssistantMessage()
            : nextStepsAssistantMessage(),
        );
      await openHydratedChat({ settings, queueItems: [], messages });
      await waitForChatTileLoaded();
      if (action === "Send edit") {
        fireEvent.click(getButtonByAriaLabel("Edit message"));
        pasteInlineEditText(" updated");
      }
      function button() {
        if (action === "Send edit") return getButtonByAriaLabel(action);
        if (action === "Implement")
          return screen.getByRole("button", { name: action });
        return getButtonContainingText("/implementation-validation all");
      }
      const user = userEvent.setup({
        advanceTimers: (delay) => {
          vi.advanceTimersByTime(delay);
        },
      });
      return () => user.click(button());
    }
  });

  let pendingTabShellMounts = 0;

  function PendingMoveTabShell() {
    const [mountId] = useState(() => {
      pendingTabShellMounts += 1;
      return pendingTabShellMounts;
    });
    return (
      <div data-testid="pending-move-tab-shell" data-mount-id={mountId}>
        <ChatTile
          node={CHAT_ARTIFACT}
          viewTabId="tab-test"
          tileId="pane-test"
          isActive
        />
      </div>
    );
  }

  describe("switch receipts", () => {
    const first = CHAT_ARTIFACT;
    const second = { ...first, id: "chat-2", instanceId: "inst-chat-2" };
    const chats = [first, second];

    beforeEach(() => {
      prepareShortChat();
      const reads = useThreadReadStore.getState();
      const canvas = useEpicCanvasStore.getState();
      onTestFinished(() => {
        useThreadReadStore.setState(reads, true);
        useEpicCanvasStore.setState(canvas, true);
      });
      useThreadReadStore.setState({
        byChatId: {},
        byViewer: {},
        viewerId: "owner-1",
      });
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      for (const node of chats) {
        const tabId = node.id;
        canvas.openEpicTabWithId(tabId, EPIC_ID, node.name);
        useEpicCanvasStore.setState((s) => ({
          canvasByTabId: {
            ...s.canvasByTabId,
            [tabId]: {
              root: canvasPane("pane", [node.instanceId]),
              activePaneId: "pane",
              tilesByInstanceId: { [node.instanceId]: node },
              sizesByGroupId: {},
            },
          },
        }));
      }
      canvas.setActiveTab(first.id);
    });

    function stampFor(
      at: number | { readonly first: number; readonly second: number },
      id: string,
    ): number {
      if (typeof at === "number") return at;
      return id === first.id ? at.first : at.second;
    }

    function publishRole(
      at: number | { readonly first: number; readonly second: number },
      role: {
        readonly chatKind: "bot" | "thread" | "agent";
        readonly threadOf: string | undefined;
      },
    ): void {
      const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (!epic) throw new Error("missing task session");
      const rows = chats.map(({ id }) =>
        chatProjection(id, {
          hostId: HOST_ID,
          userId: "owner-1",
          chatKind: role.chatKind,
          threadOf: role.threadOf,
          oldHistory: { version: 1, state: "new" },
          updatedAt: stampFor(at, id),
        }),
      );
      epic.store.setState({
        chats: {
          allIds: rows.map((row) => row.id),
          byId: Object.fromEntries(rows.map((row) => [row.id, row])),
        },
      });
    }

    function publish(
      at: number | { readonly first: number; readonly second: number },
    ): void {
      publishRole(at, { chatKind: "bot", threadOf: undefined });
    }

    it("reads only the visible, focused tail before, during and after a switch, preserving the New divider", async () => {
      for (const { id } of chats) {
        noteChatCreatedHere(id);
        onTestFinished(() => forgetChatCreatedHere(id));
      }
      chatHarness.installDeferred();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => client.clear());
      const tree = (visible: string) =>
        chatTileProviders(
          client,
          chats.map((node) => (
            <PaneVisibilityContext key={node.id} value={visible === node.id}>
              <ChatTile
                node={node}
                viewTabId={node.id}
                tileId="pane"
                isActive={visible === node.id}
              />
            </PaneVisibilityContext>
          )),
          HOST_ID,
        );
      const mounted = render(tree(first.id));
      await advanceLegendListTime(0);
      act(() => publish(5));
      await waitFor(() => expect(chatHarness.streamCreations()).toBe(2));
      const reads = () => useThreadReadStore.getState().byChatId;
      // Unloaded sessions never advance the read store.
      expect(reads()).toEqual({});
      const messagesByChat: Record<string, Message[]> = {
        [first.id]: [],
        [second.id]: [],
      };
      function deliverAssistant(chatIndex: number, id: string, at: number) {
        const reply = nextStepsAssistantMessage();
        if (reply.role !== "assistant") throw new Error("expected assistant");
        messagesByChat[id].push({
          ...reply,
          messageId: `${id}-msg-${String(at)}`,
          turnId: `${id}-turn-${String(at)}`,
          startedAt: at,
          timestamp: at,
          blocks: [
            toolCallBlockSchema.parse({
              type: "tool_call",
              blockId: `${id}-block-${String(at)}`,
              status: "completed",
              timestamp: at,
              startedAt: at,
              toolName: "mcp__traycer_a2a__traycer_send_message",
              error: null,
              agentMessageSend: {
                receiverAgentId: "person",
                message: `Reply ${id} at ${String(at)}`,
                responseId: null,
                expectReply: false,
              },
              agentMessageReceipt: null,
            }),
          ],
        });
        const callbacks = chatHarness.callbacksAt(chatIndex);
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks,
          chatId: id,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: messagesByChat[id],
          activeTurn: null,
        });
      }
      function arrive(
        at: number | { readonly first: number; readonly second: number },
      ) {
        chats.forEach(({ id }, index) => {
          deliverAssistant(index, id, stampFor(at, id));
        });
        publish(at);
      }
      act(() => arrive(10));
      expect(reads()).toEqual({});
      await settleLegendList();
      expect(reads()).toEqual({ [first.id]: { lastSeenAt: 10 } });
      // The tab store moves before the hosted surfaces exchange visibility.
      // This hook runs once per session body, including discarded attempts.
      const body = vi.spyOn(courierChatModule, "useDrawnOldHistory");
      act(() => useEpicCanvasStore.getState().setActiveTab(second.id));
      expect(body).not.toHaveBeenCalled();
      act(() => arrive({ first: 25, second: 20 }));
      expect(body).toHaveBeenCalledWith(first.id, true);
      expect(reads()).toEqual({ [first.id]: { lastSeenAt: 10 } });
      const firstHandle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        first.id,
        HOST_ID,
      );
      const secondHandle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        second.id,
        HOST_ID,
      );
      if (!firstHandle || !secondHandle) throw new Error("missing sessions");
      const firstVisibility = vi.spyOn(firstHandle, "setSurfaceVisibility");
      const firstAttention = vi.spyOn(firstHandle, "setSurfaceAttending");
      const visibility = vi.spyOn(secondHandle, "setSurfaceVisibility");
      const attention = vi.spyOn(secondHandle, "setSurfaceAttending");
      body.mockClear();
      mounted.rerender(tree(second.id));
      expect(body).toHaveBeenCalledWith(first.id, true);
      expect(body).toHaveBeenCalledWith(second.id, true);
      // Window blur/focus updates attention without re-rendering the tile body.
      body.mockClear();
      const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(attention).toHaveBeenLastCalledWith(second.id, false);
      expect(body).not.toHaveBeenCalled();
      hasFocusSpy.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(attention).toHaveBeenLastCalledWith(second.id, true);
      expect(body).not.toHaveBeenCalled();
      hasFocusSpy.mockRestore();
      body.mockRestore();
      await settleLegendList();
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 10 },
        [second.id]: { lastSeenAt: 20 },
      });
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      expect(firstVisibility).toHaveBeenCalledWith(first.id, false);
      expect(firstAttention).toHaveBeenCalledWith(first.id, false);
      expect(visibility).toHaveBeenCalledWith(second.id, true);
      expect(attention).toHaveBeenCalledWith(second.id, true);
      // A live receipt uses projection updatedAt with no per-message cap.
      act(() => publish({ first: 25, second: 30 }));
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 10 },
        [second.id]: { lastSeenAt: 30 },
      });
      // Returning to first draws the New divider above the bubble sent at 25,
      // then marks first seen at 25; the next show clears the divider.
      act(() => useEpicCanvasStore.getState().setActiveTab(first.id));
      mounted.rerender(tree(first.id));
      await settleLegendList();
      const dividers = document.querySelectorAll<HTMLElement>(
        "[data-unread-divider]",
      );
      expect(Array.from(dividers, (node) => node.textContent)).toEqual(["New"]);
      const divider = dividers[0];
      const seenReply = screen.getByText(`Reply ${first.id} at 10`);
      const unseenReply = screen.getByText(`Reply ${first.id} at 25`);
      expect(unseenReply.closest("[data-row-key]")?.contains(divider)).toBe(
        true,
      );
      expect(
        seenReply.compareDocumentPosition(divider) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(
        divider.compareDocumentPosition(unseenReply) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 25 },
        [second.id]: { lastSeenAt: 30 },
      });
      act(() => useEpicCanvasStore.getState().setActiveTab(second.id));
      mounted.rerender(tree(second.id));
      act(() => useEpicCanvasStore.getState().setActiveTab(first.id));
      mounted.rerender(tree(first.id));
      await settleLegendList();
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      // Blur, hide tile while restoring focus, hide document, and suspend app.
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      act(() => {
        window.dispatchEvent(new Event("blur"));
        publish({ first: 40, second: 30 });
      });
      const beforeGates = {
        [first.id]: { lastSeenAt: 25 },
        [second.id]: { lastSeenAt: 30 },
      };
      expect(reads()).toEqual(beforeGates);
      mounted.rerender(tree("none"));
      act(() => {
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        window.dispatchEvent(new Event("focus"));
        publish({ first: 45, second: 30 });
      });
      expect(reads()).toEqual(beforeGates);
      onTestFinished(() => {
        setAppSuspended(false);
        __setBrowserDocumentHiddenForTests(false);
      });
      act(() => __setBrowserDocumentHiddenForTests(true));
      mounted.rerender(tree(first.id));
      act(() => publish({ first: 50, second: 30 }));
      expect(reads()).toEqual(beforeGates);
      act(() => {
        setAppSuspended(true);
        __setBrowserDocumentHiddenForTests(false);
        publish({ first: 60, second: 30 });
      });
      expect(reads()).toEqual(beforeGates);
      act(() => setAppSuspended(false));
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 60 },
        [second.id]: { lastSeenAt: 30 },
      });
    });

    it.each([false, true])(
      "waits for a successful, hydrated tail (Detailed view %s)",
      async (detailed) => {
        setCourierDetailedView(first.id, detailed);
        renderChatTile();
        await waitForChatTileLoaded();
        await settleLegendList();
        act(() =>
          chatHarness
            .callbacks()
            .onWindowedSnapshot(poolWindowedSnapshot({ canAct: true })),
        );
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          first.id,
          HOST_ID,
        );
        if (!handle) throw new Error("missing session");
        const { transcriptWindow } = handle.store.getState();
        const before = useThreadReadStore.getState().byChatId;
        act(() => {
          handle.store.setState({
            transcriptWindow: {
              ...transcriptWindow,
              rowCount: transcriptWindow.rowCount + 1,
            },
          });
          publish(10);
        });
        expect(useThreadReadStore.getState().byChatId).toBe(before);
        act(() => {
          handle.store.setState({
            transcriptWindow,
            fatalClose: {
              code: "CHAT_CLOSED",
              reason: "gone",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
          publish(20);
        });
        expect(useThreadReadStore.getState().byChatId).toBe(before);
        act(() => handle.store.setState({ fatalClose: null }));
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 20 },
        });
        // A thread advances on its updatedAt; a worker/agent chat never marks.
        act(() => {
          publishRole(30, { chatKind: "thread", threadOf: "bot-root" });
        });
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 30 },
        });
        act(() => {
          publishRole(40, { chatKind: "agent", threadOf: undefined });
        });
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 30 },
        });
      },
    );

    it.each(["history", "switch", "blur"] as const)(
      "rechecks live presence after layout invalidation (%s) before passive setup",
      async (invalidation) => {
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        onTestFinished(() => client.clear());
        function InvalidateInLayout() {
          useLayoutEffect(() => {
            if (invalidation === "history") {
              return holdChatNotificationPresence(first.instanceId);
            }
            if (invalidation === "switch") {
              useEpicCanvasStore.getState().setActiveTab(second.id);
              return () => useEpicCanvasStore.getState().setActiveTab(first.id);
            }
            vi.spyOn(document, "hasFocus").mockReturnValue(false);
            return () => {
              vi.spyOn(document, "hasFocus").mockReturnValue(true);
              window.dispatchEvent(new Event("focus"));
            };
          }, []);
          return null;
        }
        const tile = chatTileTestTree(client, true, first);
        const tree = (visible: boolean, blocked: boolean) => (
          <PaneVisibilityContext value={visible}>
            {tile}
            {blocked ? <InvalidateInLayout /> : null}
          </PaneVisibilityContext>
        );
        const mounted = render(tree(true, false));
        await waitForChatTileLoaded();
        await settleLegendList();
        const prior = useThreadReadStore.getState().byChatId;
        mounted.rerender(tree(false, false));
        act(() => publish(12));
        mounted.rerender(tree(true, true));
        expect(useThreadReadStore.getState().byChatId).toBe(prior);
        mounted.rerender(tree(true, false));
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 12 },
        });
      },
    );

    it("preserves per-instance history holds, monotone timestamps, handle swaps and clean unmount across duplicate occurrences", async () => {
      const twin = { ...first, instanceId: "inst-chat-1-twin" };
      const splitCanvas = {
        root: canvasGroup("split", "horizontal", [
          canvasPane("pane-1", [first.instanceId]),
          canvasPane("pane-2", [twin.instanceId]),
        ]),
        activePaneId: "pane-1",
        tilesByInstanceId: {
          [first.instanceId]: first,
          [twin.instanceId]: twin,
        },
        sizesByGroupId: {},
      };
      useEpicCanvasStore.setState((s) => ({
        canvasByTabId: {
          ...s.canvasByTabId,
          [first.id]: splitCanvas,
        },
      }));
      const makeLiveHandle = (stamp: number) => {
        const handle = createPublishedChatSessionHandle({
          epicId: EPIC_ID,
          chatId: first.id,
          ownerUserId: "owner-1",
          title: first.name,
          createdAt: 0,
          updatedAt: stamp,
          conversion: convertReplicaChat(
            [{ ...hostUserMessage(), timestamp: stamp }],
            [],
          ),
        });
        handle.store.setState({
          access: { role: "owner", ownerUserId: "owner-1", canAct: true },
          worktreeBinding: null,
          missingWorktreePaths: [],
        });
        return handle;
      };
      const handleA = makeLiveHandle(1);
      const handleB = makeLiveHandle(2);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => client.clear());
      const splitTree = (
        primaryHandle: ChatSessionStoreHandle,
        mountTwin: boolean,
      ) =>
        chatTileProviders(
          client,
          <>
            <ChatTileSessionView
              handle={primaryHandle}
              node={first}
              viewTabId={first.id}
              tileId="pane-1"
              isActive
              currentEpicId={EPIC_ID}
              ownerHostId={undefined}
              restingSandbox={RESTING_COPY_SANDBOX}
              sandboxLine={null}
              readOnlyNotice={null}
              isLiveSession
              preContent={null}
            />
            {mountTwin ? (
              <ChatTileSessionView
                handle={primaryHandle}
                node={twin}
                viewTabId={first.id}
                tileId="pane-2"
                isActive={false}
                currentEpicId={EPIC_ID}
                ownerHostId={undefined}
                restingSandbox={RESTING_COPY_SANDBOX}
                sandboxLine={null}
                readOnlyNotice={null}
                isLiveSession
                preContent={null}
              />
            ) : null}
          </>,
          HOST_ID,
        );
      const releaseHold = holdChatNotificationPresence(first.instanceId);
      let holdActive = true;
      onTestFinished(() => {
        if (holdActive) releaseHold();
      });
      const mounted = render(splitTree(handleA, true));
      await settleLegendList();
      act(() => publish(15));
      // Active pane-1 holds inst-chat-1, which is reading history.
      expect(useThreadReadStore.getState().byChatId).toEqual({});
      // Selecting pane-2 switches active instance to twin (same chatId, no hold).
      act(() => {
        useEpicCanvasStore.setState((s) => ({
          canvasByTabId: {
            ...s.canvasByTabId,
            [first.id]: {
              ...splitCanvas,
              activePaneId: "pane-2",
            },
          },
        }));
      });
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 15 },
      });
      holdActive = false;
      act(() => releaseHold());
      // Unmount twin and swap the remaining tile's session handle.
      mounted.rerender(splitTree(handleB, false));
      act(() => publish(25));
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      // Older timestamps never write backwards.
      const seenWrites = vi.fn();
      onTestFinished(useThreadReadStore.subscribe(seenWrites));
      act(() => publish(12));
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      expect(seenWrites).not.toHaveBeenCalled();
      // Unmount the last occurrence: no write on unmount and no stale listener.
      mounted.unmount();
      act(() => {
        publish(99);
        window.dispatchEvent(new Event("focus"));
      });
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      expect(seenWrites).not.toHaveBeenCalled();
    });

    it.each([
      [0, 50, null],
      [7, 10, 7],
      [17, 10, 10],
    ] as const)(
      "caps a copy at the held tail (%s) and projection (%s)",
      async (tail, updatedAt, seenAt) => {
        const handle = createPublishedChatSessionHandle({
          epicId: EPIC_ID,
          chatId: first.id,
          ownerUserId: "owner-1",
          title: first.name,
          createdAt: 0,
          updatedAt: 1,
          conversion: convertReplicaChat(
            tail ? [{ ...hostUserMessage(), timestamp: tail }] : [],
            [],
          ),
        });
        renderRestingCopy(handle, READ_ON_ITS_HOST);
        await settleLegendList();
        act(() => publish(updatedAt));
        expect(useThreadReadStore.getState().byChatId).toEqual(
          seenAt === null ? {} : { [first.id]: { lastSeenAt: seenAt } },
        );
      },
    );
  });

  it("does not render a thread header for a non-thread live chat tile", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });

  it("renders a direct thread header through a live chat tile", async () => {
    const threadId = CHAT_ARTIFACT.id;
    renderChatTile();
    await waitFor(() => expect(chatHarness.streamCreations()).toBe(1));
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (epic === null) throw new Error("expected the task session");
    const thread = chatProjection(threadId, {
      hostId: HOST_ID,
      userId: "owner-1",
      chatKind: "thread",
      threadOf: "bot-of-thread",
    });
    act(() => {
      epic.store.setState({
        chats: { allIds: [threadId], byId: { [threadId]: thread } },
      });
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        chatId: threadId,
        chatParentId: "bot-of-thread",
        chatRole: { kind: "thread" },
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    await screen.findByTestId("courier-thread-header");

    expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
    expect(
      screen.queryByRole("navigation", { name: "Thread path" }),
    ).toBeNull();
  });

  it("does not open chat.subscribe until the chat record is in the projection", async () => {
    // Re-install the epic session with NO chat seeded so the tile's gate
    // stays closed. This is the local-first subscribe-first race regression:
    // the renderer must not open the epic via `chat.subscribe` before the
    // create has landed. `cloudChatListTestState` is empty here, which is
    // what a create in flight looks like - the owning host publishes long
    // after `epic.createChat` returns, so no cloud row can vouch for it
    // yet.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open before the chat projects");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    // Flush the epic snapshot (fired via setTimeout(0)) + effects.
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("opens a restored chat of this computer as soon as the first record list arrives", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    renderChatTile();
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(0);

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.getState()
        .applyChatRecords([chatStarterRecord(null)], null);
    });
    await advanceLegendListTime(0);

    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("opens a chat it is creating on another computer once that computer answers the create", async () => {
    const PEER_HOST_ID = "peer-computer";
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryEntryHostId = PEER_HOST_ID;
    const scope = { hostId: PEER_HOST_ID, userId: "owner-1", epicId: EPIC_ID };
    registerInitialChatHandoff({
      ...scope,
      chatId: CHAT_ARTIFACT.id,
      content: INITIAL_HANDOFF_CONTENT,
      settings: INITIAL_HANDOFF_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-side",
      clientActionId: "cai-side",
      createdAt: Date.now(),
    });
    onTestFinished(() => useInitialChatHandoffStore.getState().resetForTests());
    renderChatTileWithOptions(
      { ...CHAT_ARTIFACT, hostId: PEER_HOST_ID },
      PEER_HOST_ID,
      false,
    );
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(0);

    act(() => {
      useInitialChatHandoffStore
        .getState()
        .markInitialTurnStarted(scope, CHAT_ARTIFACT.id);
    });
    await advanceLegendListTime(0);

    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("holds a pending tile without a session or fork surfaces, then becomes live in the same tab", async () => {
    pendingTabShellMounts = 0;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store
      .getState()
      .applyChatRecords(
        [{ ...chatStarterRecord(null), pendingMove: true }],
        null,
      );
    expect(
      epicSession.store.getState().chats.byId[CHAT_ARTIFACT.id]?.pendingMove,
    ).toBe(true);
    render(chatTileProviders(queryClient, <PendingMoveTabShell />, HOST_ID));
    await advanceLegendListTime(0);

    const shell = screen.getByTestId("pending-move-tab-shell");
    const mountId = shell.getAttribute("data-mount-id");
    expect(screen.getByTestId("chat-tile-pending-move-chat-1")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(0);
    expect(
      screen.queryByRole("button", { name: /fork|clone|continue/i }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // The lane's result naming this chat and its owner unchecked ends the
    // wait: Report instead of the spinner, still no session or normal actions.
    useDesktopDialogStore.getState().setReportIssueAvailable(true);
    const spinnerId = "chat-tile-pending-move-chat-1-spinner";
    const setUnchecked = (ownerUserId: string | null) => {
      act(() => {
        epicSession.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: {
              runId: 1,
              quiet: false,
              outcome: "updating",
              reason: null,
              kindlessAreUpdating: true,
              chatCreateReadiness: "ready",
              uncheckedChatIds:
                ownerUserId === null
                  ? []
                  : [
                      {
                        chatId: CHAT_ARTIFACT.id,
                        ownerUserId,
                        reason: "no-evidence",
                      },
                    ],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
            },
            lastFinished: null,
          },
        });
      });
    };
    expect(screen.getByTestId(spinnerId)).toBeTruthy();

    setUnchecked("another-owner");
    await advanceLegendListTime(0);
    expect(screen.getByTestId(spinnerId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    setUnchecked("owner-1");
    await advanceLegendListTime(0);
    expect(screen.queryByTestId(spinnerId)).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /fork|clone|continue/i }),
    ).toBeNull();
    expect(chatHarness.streamCreations()).toBe(0);

    setUnchecked(null);
    await advanceLegendListTime(0);
    expect(screen.getByTestId(spinnerId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      epicSession.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: {
            ...chatStarterRecord(null),
            revision: 2,
            pendingMove: false,
          },
        },
      ]);
    });
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    expect(screen.getByTestId("pending-move-tab-shell")).toBe(shell);
    expect(
      screen
        .getByTestId("pending-move-tab-shell")
        .getAttribute("data-mount-id"),
    ).toBe(mountId);
    expect(pendingTabShellMounts).toBe(1);
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("holds a pending tile without a session too where only the chats ahead of the list say so", async () => {
    harness.holdRecordList();
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    const rows = [chatRowAhead(chatStarterRecord(null), { pendingMove: true })];
    const ahead = chatsAheadOf(rows, true, "owner-1");
    if (ahead === null) throw new Error("the row is the viewer's own");
    epicSession.store.getState().showChatsAhead(ahead, {
      word: () => "open",
      subscribe: () => () => undefined,
    });
    render(
      chatTileProviders(new QueryClient(), <PendingMoveTabShell />, HOST_ID),
    );
    await advanceLegendListTime(0);

    expect(screen.getByTestId("chat-tile-pending-move-chat-1")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(0);

    act(() => {
      epicSession.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: { ...chatStarterRecord(null), revision: 2 },
        },
      ]);
    });
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("mounts the live tile, with its subscription, when the same chat is pending its move only on another host", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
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
          originHostId: "host-elsewhere",
          pendingMove: true,
        },
      ],
      null,
    );
    expect(
      epicSession.store.getState().chats.byId[CHAT_ARTIFACT.id],
    ).toMatchObject({ hostId: "host-elsewhere", pendingMove: true });

    render(chatTileProviders(queryClient, <PendingMoveTabShell />, HOST_ID));
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("opens chat.subscribe for a record-less chat that is still cloud-known (ticket 49)", async () => {
    // After publication, ChatDocEntrySweep can remove the document entry
    // while the chat remains known to the cloud.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    await waitForChatTileLoaded();
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });

  it("signals the hosted tile's instance ID, not the view tab ID, after acquiring its chat handle", async () => {
    const handoffSpy = vi.spyOn(
      chatPrewarmHandoff,
      "notifyChatTileSessionAcquired",
    );

    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "actual-tile-instance",
    });

    await waitFor(() => {
      expect(handoffSpy).toHaveBeenCalledWith(
        EPIC_ID,
        HOST_ID,
        CHAT_ARTIFACT.id,
        "actual-tile-instance",
      );
    });
    expect(handoffSpy).not.toHaveBeenCalledWith(
      EPIC_ID,
      HOST_ID,
      CHAT_ARTIFACT.id,
      "tab-test",
    );
  });

  it("opens chat.subscribe for a record-less chat whose only row is a collaborator's on the tab's host", async () => {
    // The tab's host minted this chat id, so a collaborator's row owned by
    // that host is this chat: a collaborator's chat a landing opened live on
    // the host serving the task.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = HOST_ID;

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
  });

  it("stays gated for a record-less chat when the only row is a collaborator's on another host", async () => {
    // `chatId` is host-minted, so the same id on ANOTHER host is a different
    // chat: opening it here would show a collaborator's transcript under
    // this tab.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = "host-elsewhere";
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open for another host's row");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("opens chat.subscribe for a record-less chat whose create landed on the tab's host", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    clearLandedInitialChats();
    markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    clearLandedInitialChats();
  });

  it.each([
    ["another host", "host-elsewhere", EPIC_ID],
    ["another epic", HOST_ID, "epic-elsewhere"],
  ])(
    "stays gated for a record-less chat whose create landed under %s",
    async (_scope, markedHostId, markedEpicId) => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      clearLandedInitialChats();
      // The same chat id under another host or epic is a different chat.
      markInitialChatLanded(markedHostId, markedEpicId, CHAT_ARTIFACT.id);
      const chatStreamSpy = vi.fn(() => {
        throw new Error("chat.subscribe must not open without a landed create");
      });
      __setChatStreamClientFactoryForTests(chatStreamSpy);

      renderChatTile();
      await advanceLegendListTime(0);

      expect(chatStreamSpy).not.toHaveBeenCalled();
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("false");
      clearLandedInitialChats();
    },
  );

  it("retires the landed marker once the chat's own record is in the projection", async () => {
    clearLandedInitialChats();
    markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);
    const marker = renderHook(() =>
      useInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id),
    );
    expect(marker.result.current).toBe(true);

    renderChatTile();

    await waitFor(() => {
      expect(marker.result.current).toBe(false);
    });
  });

  it("retires a landed marker that arrives after the chat's own record", async () => {
    clearLandedInitialChats();
    renderChatTile();
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    const marker = renderHook(() =>
      useInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id),
    );

    act(() => {
      markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);
    });

    expect(marker.result.current).toBe(false);
  });

  it("keeps the wait's start when the session handle arrives mid-wait (G2)", async () => {
    // The body renders in two subtrees - before the handle, and inside the
    // session view - so the wait is recorded above both, in `ChatTile`. A body
    // that kept its own would start over here, and a handle that took 40 s
    // would push the buttons out to 100 s.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const rendered = renderSwitchableChatTile();
    await advanceLegendListTime(0);

    const before = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(before.getAttribute("data-has-handle")).toBe("false");
    const began = before.getAttribute("data-wait-began-at");
    expect(began).not.toBeNull();

    await advanceLegendListTime(5_000);
    // The record-less chat becomes cloud-known, which opens the session gate.
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    rendered.setChatVisible(true);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });

    const after = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(after.getAttribute("data-has-handle")).toBe("true");
    expect(after.getAttribute("data-wait-began-at")).toBe(began);
  });

  it("retains the wait on remount of a canvas occurrence and gives another occurrence a fresh wait", async () => {
    const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => {
      elapsed.mockRestore();
    });
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const tabId = "deadline-occurrence-tab";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(tabId);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null)
      throw new Error("missing pane");
    const placement = canvas.placeTileInPaneFromSource(
      tabId,
      paneId,
      CHAT_ARTIFACT,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (placement.kind !== "created") throw new Error("missing tile");
    const node = { ...CHAT_ARTIFACT, instanceId: placement.instanceId };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = (visible: boolean, tile: typeof node) =>
      chatTileProviders(
        queryClient,
        visible ? (
          <ChatTile node={tile} viewTabId={tabId} tileId={paneId} isActive />
        ) : null,
        HOST_ID,
      );
    const rendered = render(tree(true, node));
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const began = Number(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    );
    await advanceLegendListTime(50_000);
    elapsed.mockReturnValue(50_000);
    rendered.rerender(tree(false, node));
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    vi.setSystemTime(Date.now() - 120_000);
    rendered.rerender(tree(true, node));
    await advanceLegendListTime(0);
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began);
    await advanceLegendListTime(9_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    rendered.rerender(tree(false, node));
    const otherTab = "deadline-other-occurrence-tab";
    canvas.openEpicTabWithId(otherTab, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(otherTab);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(otherTab);
    });
    const otherPane =
      useEpicCanvasStore.getState().canvasByTabId[otherTab]?.activePaneId;
    if (otherPane === undefined || otherPane === null)
      throw new Error("missing other pane");
    const otherPlacement = canvas.placeTileInPaneFromSource(
      otherTab,
      otherPane,
      CHAT_ARTIFACT,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (otherPlacement.kind !== "created")
      throw new Error("missing other tile");
    rendered.rerender(
      chatTileProviders(
        queryClient,
        <ChatTile
          node={{ ...CHAT_ARTIFACT, instanceId: otherPlacement.instanceId }}
          viewTabId={otherTab}
          tileId={otherPane}
          isActive
        />,
        HOST_ID,
      ),
    );
    await advanceLegendListTime(0);
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began + 60_000 - 120_000);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("refetches legacy chat evidence before acquiring a missing handle", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    let resolveRefetch: (() => void) | null = null;
    cloudChatListTestState.refetch.mockImplementation(
      (_options: unknown) =>
        new Promise((resolve) => {
          resolveRefetch = () => {
            cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
            cloudChatListTestState.revision += 1;
            for (const listener of cloudChatListTestState.listeners) listener();
            resolve({
              data: {
                chats: [
                  {
                    identity: {
                      taskId: EPIC_ID,
                      chatId: CHAT_ARTIFACT.id,
                      ownerUserId: "owner-1",
                    },
                    ownerHostId: HOST_ID,
                    createdAt: 1,
                    visibility: "task",
                    title: null,
                    isTitleEditedByUser: false,
                    parentChatId: null,
                    isArchived: false,
                    runSettingsSummary: null,
                    metadataUpdatedAt: 1,
                    headSha256: null,
                    publishedAt: null,
                    throughRecordSeq: null,
                    isOwnedByViewer: true,
                  },
                ],
              },
              isError: false,
            });
          };
        }),
    );
    renderChatTile();
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(0);
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
    await advanceLegendListTime(60_000);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(cloudChatListTestState.refetch).toHaveBeenCalledTimes(1);
    });
    expect(cloudChatListTestState.refetch).toHaveBeenCalledWith({
      cancelRefetch: false,
    });
    expect(chatHarness.streamCreations()).toBe(0);
    expect(resolveRefetch).not.toBeNull();
    act(() => {
      resolveRefetch?.();
    });
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("true");
    });
  });

  it("reacquires a missing handle on Try again with unchanged admission", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    let attempts = 0;
    __setChatStreamClientFactoryForTests(() => {
      attempts += 1;
      if (attempts === 1) throw new PoolChatHandshakeChanged();
      const client: ChatStreamClientHandle = {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
      return client;
    });

    renderChatTile();
    await advanceLegendListTime(0);
    expect(attempts).toBe(1);
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
    act(() => {
      expect(() =>
        stageChatWorktreeDraft("/Users/test/worktree"),
      ).not.toThrow();
    });
    await advanceLegendListTime(60_000);
    expect(attempts).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(attempts).toBe(2);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("true");
    });
  });

  it("restores a chat with ownerUserId onto its owner stream without opening a pool chat handle", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    poolChatRoutingTestState.authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });

    const restoredRef = parseTileRef({
      ...CHAT_ARTIFACT,
      ownerUserId: "owner-1",
    });
    if (restoredRef?.type !== "chat") {
      throw new Error("expected the serialized chat ref to restore");
    }
    renderChatTileWithNode({ ...restoredRef, type: "chat" });
    await advanceLegendListTime(0);

    const ownerHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    expect(ownerHandle).not.toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(poolDirectoryListeners.size).toBe(0);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        POOL_HOST_ID,
      ),
    ).toBeNull();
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
    await waitFor(() => {
      expect(screen.getByText("Host chat content")).not.toBeNull();
    });
    expect(ownerHandle?.store.getState().connectionStatus).toBe("open");
  });

  it.each([19_000, 50_000, 59_000])(
    "keeps the first-load deadline when the owner hands off to the pool at %i ms",
    async (handoffAt) => {
      const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
      onTestFinished(() => {
        elapsed.mockRestore();
      });
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      const authority = startChatTileLossAuthority(HOST_ID);

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      const startedAt = screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at");
      expect(startedAt).not.toBeNull();

      await advanceLegendListTime(handoffAt);
      elapsed.mockReturnValue(handoffAt);
      if (handoffAt === 50_000) vi.setSystemTime(Date.now() - 120_000);
      if (handoffAt === 19_000) vi.setSystemTime(Date.now() + 120_000);
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      act(() => {
        const snapshot = authority.goCold(HOST_ID);
        expect(snapshot.servingPeer).toEqual({ kind: "pool" });
      });
      await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      const poolHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID);
      expect(poolHandle).toBeDefined();
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ).toBe(startedAt);

      await advanceLegendListTime(60_000 - handoffAt - 1);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(1);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(poolHandle?.store.getState().connectionStatus).toBe("open");
      const servingRedial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
      const routeBeforeServingRetry = authority.snapshot();
      const streamsBeforeRetry = chatHarness.streamCreations();
      elapsed.mockReturnValue(60_000);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(servingRedial).toHaveBeenCalledWith(POOL_HOST_ID);
      expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry + 1);
      expect(authority.snapshot().servingPeer).toEqual(
        routeBeforeServingRetry.servingPeer,
      );
      expect(authority.snapshot().targetHostId).toBe(
        routeBeforeServingRetry.targetHostId,
      );
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(59_999);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(1);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    },
  );

  it("starts a fresh budget when the user retries a refused owner at 55 seconds", async () => {
    advanceElapsedTimeWithListClock();
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    startChatTileLossAuthority(HOST_ID);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const callbacks = chatHarness.callbacks();
    act(() => callbacks.onConnectionStatus("open", null, null, null));
    await advanceLegendListTime(55_000);
    act(() => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        callbacks.onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "CHAT_OPEN_FAILED",
            reason: "host refused to open this chat",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
          null,
        );
      }
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const streamsBeforeRetry = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry + 1);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(5_000);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(54_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("does not count owner refusals against the pool reader after handoff", async () => {
    advanceElapsedTimeWithListClock();
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = startChatTileLossAuthority(HOST_ID);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await advanceLegendListTime(19_000);
    const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    act(() => {
      authority.goCold(HOST_ID);
    });
    await completePoolTask(poolTask);
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(pool?.store.getState().preSnapshotRetries?.count).toBe(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(41_000);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("retries the eligible original computer without rebuilding the pool reader, even after a clock correction", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(60_000);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const originalRetry = screen.getByRole("button", {
      name: "Retry",
    });
    const streamsBeforeRetry = chatHarness.streamCreations();
    const retryWallTime = Date.now();
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(1);
    expect(redial).toHaveBeenCalledWith(HOST_ID);
    expect(redial).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(reopen).toHaveBeenCalledWith(HOST_ID);
    expect(reopen).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();

    vi.setSystemTime(retryWallTime - 120_000);
    await advanceLegendListTime(60_001);
    expect(originalRetry).toHaveProperty("disabled", false);
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(2);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
  });

  it("allows retrying an eligible original computer even when the pool reader has no handle", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    let poolAttempts = 0;
    __setChatStreamClientFactoryForTests(() => {
      poolAttempts += 1;
      throw new PoolChatHandshakeChanged();
    });
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    expect(poolAttempts).toBe(1);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
    await advanceLegendListTime(60_000);
    expect(
      screen.getByRole("button", { name: "Retry original computer" }),
    ).toBeTruthy();
    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const originalRetry = screen.getByRole("button", {
      name: "Retry original computer",
    });
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(1);
    expect(redial).toHaveBeenCalledWith(HOST_ID);
    expect(redial).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(reopen).toHaveBeenCalledWith(HOST_ID);
    expect(reopen).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const poolAttemptsBeforeServingRetry = poolAttempts;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(poolAttempts).toBe(poolAttemptsBeforeServingRetry + 1);
    });
    expect(redial).toHaveBeenLastCalledWith(POOL_HOST_ID);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
  });

  it("withdraws original-computer retry when its directory membership is revoked", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const authority = mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(60_000);
    expect(
      screen.queryByRole("button", { name: "Retry original computer" }),
    ).not.toBeNull();

    act(() => {
      authority.publishFleet(
        [fleetHost("app-serving-computer", "remote")],
        null,
      );
      poolChatRoutingTestState.directoryEntryHostId = null;
      publishPoolDirectoryChange();
    });
    expect(
      screen.queryByRole("button", { name: "Retry original computer" }),
    ).toBeNull();
  });

  it.each(["dialable", "removed"] as const)(
    "rechecks cold owner eligibility after directory refresh (%s)",
    async (refreshResult) => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
      const offlineHostEntry = {
        ...remoteEntry(HOST_ID, null),
        transportDialability: "not-dialable" as const,
        relayFuseGrace: false,
        remoteStatus: {
          ...remoteEntry(HOST_ID, null).remoteStatus,
          connectivity: "offline" as const,
        },
      };
      directoryListTestState.entries = [offlineHostEntry];
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      const authority = mountColdNamedChatOwner(HOST_ID, true);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(60_000);

      const refreshWork = Promise.withResolvers<void>();
      const refresh = vi
        .spyOn(MOCK_HOST_DIRECTORY, "refresh")
        .mockReturnValue(refreshWork.promise);
      const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
      const reopened = vi.spyOn(
        hostConnectionRegistry,
        "reopenHostConnectionNow",
      );
      const retry = screen.getByRole("button", {
        name: "Retry original computer",
      });
      fireEvent.click(retry);
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(redial).toHaveBeenCalledTimes(1);
      expect(redial).toHaveBeenCalledWith(HOST_ID);
      expect(reopened).toHaveBeenCalledTimes(1);
      expect(reopened).toHaveBeenCalledWith(HOST_ID);
      expect(
        workspaceRpcTestState.calls.filter(
          (call) => call.method === "host.status",
        ),
      ).toHaveLength(0);
      act(() => {
        if (refreshResult === "dialable") {
          const refreshedDialableHostEntry = {
            ...remoteEntry(HOST_ID, null),
            relayFuseGrace: true,
          };
          directoryListTestState.entries = [refreshedDialableHostEntry];
        } else {
          directoryListTestState.entries = [];
          poolChatRoutingTestState.directoryEntryHostId = null;
          authority.publishFleet(
            [fleetHost("app-serving-computer", "remote")],
            null,
          );
        }
        publishPoolDirectoryChange();
        refreshWork.resolve();
      });

      if (refreshResult === "dialable") {
        await waitFor(() => {
          expect(
            workspaceRpcTestState.calls.filter(
              (call) => call.method === "host.status",
            ),
          ).toEqual([{ hostId: HOST_ID, method: "host.status", params: {} }]);
        });
        expect(
          authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
            ?.status,
        ).toBe("dead");
        expect(redial).toHaveBeenCalledTimes(1);
      } else {
        await advanceLegendListTime(60_001);
        expect(
          workspaceRpcTestState.calls.filter(
            (call) => call.method === "host.status",
          ),
        ).toHaveLength(0);
        expect(redial).toHaveBeenCalledTimes(1);
      }
    },
  );

  it("restores an owner retry guard on the same canvas occurrence and clears it after proof", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    setLegendListScrollContainerScrollHeightOverride(700);
    const authority = mountReadyNamedChatOwnerWithPool();
    const tabId = "owner-retry-remount-tab";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(tabId);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null)
      throw new Error("missing canvas pane");
    const ownerChatRef = { ...CHAT_ARTIFACT, ownerUserId: "owner-1" };
    const placement = canvas.placeTileInPaneFromSource(
      tabId,
      paneId,
      ownerChatRef,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (placement.kind !== "created")
      throw new Error("missing tile occurrence");
    const node = {
      ...ownerChatRef,
      instanceId: placement.instanceId,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = (visible: boolean) =>
      chatTileProviders(
        queryClient,
        visible ? (
          <ChatTile node={node} viewTabId={tabId} tileId={paneId} isActive />
        ) : null,
        HOST_ID,
      );
    const rendered = render(tree(true));
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const ownerHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "remount-owner-initial",
          messageText: "Host chat content",
          canAct: true,
        }),
      );
    });
    await waitForChatTileLoaded();

    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send")
      throw new Error("expected one unconfirmed message");

    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const firstPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(firstPoolHandle).toBeDefined();
    if (firstPoolHandle === undefined) throw new Error("expected pool handle");
    const firstPoolCallbacks = chatHarness.callbacks();
    act(() => {
      firstPoolCallbacks.onConnectionStatus("open", null, null, null);
      firstPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-before-retry-remount",
          messageText: "Pool copy before remount retry",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy before remount retry")).toBeTruthy();
    });
    await advanceLegendListTime(60_000);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(1);

    const streamsBeforeRemount = chatHarness.streamCreations();
    await advanceLegendListTime(10_000);
    vi.setSystemTime(Date.now() - 120_000);
    rendered.rerender(tree(false));
    expect(registry.listHandles()).not.toContain(firstPoolHandle);
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeRemount + 1);
    });
    const remountedPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(remountedPoolHandle).toBeDefined();
    if (remountedPoolHandle === undefined)
      throw new Error("expected remounted pool handle");
    expect(remountedPoolHandle).not.toBe(firstPoolHandle);
    const remountedPoolCallbacks =
      chatHarness.callbacksAt(streamsBeforeRemount);
    act(() => {
      remountedPoolCallbacks.onConnectionStatus("open", null, null, null);
      remountedPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-after-remount-retry",
          messageText: "Pool copy after remount retry",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy after remount retry")).toBeTruthy();
    });
    expectMountedChatTileHandle(node.instanceId, remountedPoolHandle);
    expect(screen.queryByText("Pool copy before remount retry")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(1);

    await advanceLegendListTime(50_001);
    const retryAfterCorrection = screen.getByRole("button", {
      name: "Retry",
    });
    expect(retryAfterCorrection).toHaveProperty("disabled", false);
    fireEvent.click(retryAfterCorrection);
    expect(retryAfterCorrection).toHaveProperty("disabled", true);

    act(() => {
      authority.connectComputer(HOST_ID);
      ownerCallbacks.onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(60_001);
    expect(retryAfterCorrection).toHaveProperty("disabled", false);
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    rendered.rerender(tree(false));
    expect(registry.listHandles()).not.toContain(remountedPoolHandle);
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);
    const afterExpiry = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    if (afterExpiry === undefined)
      throw new Error("expected the pool reader until proof");
    expectMountedChatTileHandle(node.instanceId, afterExpiry);
    const copy = chatHarness.callbacks();
    act(() => {
      copy.onConnectionStatus("open", null, null, null);
      copy.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "copy-after-cooldown",
          messageText: "Copy after retry cooldown",
        }),
      );
    });
    await settleLegendList();
    expect(screen.getByText("Copy after retry cooldown")).toBeTruthy();
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(1);
    act(() => {
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "remount-owner-return-proof",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expectMountedChatTileHandle(node.instanceId, ownerHandle);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      registry
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);

    const streamsBeforeSecondLoss = chatHarness.streamCreations();
    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeSecondLoss + 1);
    });
    const secondPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(secondPoolHandle).toBeDefined();
    expect(secondPoolHandle).not.toBe(remountedPoolHandle);
    if (secondPoolHandle === undefined)
      throw new Error("expected new pool handle");
    const secondPoolCallbacks = chatHarness.callbacks();
    act(() => {
      secondPoolCallbacks.onConnectionStatus("open", null, null, null);
      secondPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-after-second-remount-loss",
          messageText: "Pool copy after second remount loss",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(
        screen.getByText("Pool copy after second remount loss"),
      ).toBeTruthy();
    });
    const secondRetry = screen.getByRole("button", {
      name: "Retry",
    });
    expect(secondRetry).toHaveProperty("disabled", false);
    fireEvent.click(secondRetry);
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(3);
  });

  it.each([
    "returns",
    "is missing",
    "INCOMPATIBLE",
    "EPIC_ACCESS_DENIED",
    "TEAM_MEMBER_REMOVED",
    "UNAUTHORIZED",
    "stays silent",
    "only the pool refuses",
  ] as const)(
    "waits for the owner's answer over a pool copy when the thread %s",
    async (result) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      setLegendListScrollContainerScrollHeightOverride(700);
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
      const authority = mountTestSelectionAuthority({
        hosts: [fleetHost(HOST_ID, "local")],
        localHostId: HOST_ID,
        authenticatedSessions: true,
        pool: "ready",
      });
      poolChatRoutingTestState.authority = authority;
      authority.goCold(HOST_ID);
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const pool = chatHarness.callbacks();
      act(() => {
        pool.onConnectionStatus("open", null, null, null);
        chatHarness
          .callbacks()
          .onWindowedSnapshot(poolWindowedSnapshot(undefined));
      });
      expect(screen.getByText("Windowed pool message")).toBeTruthy();

      // Desktop selects the computer before its chat stream answers.
      act(() => {
        authority.succeedDial(HOST_ID);
        authority.connectComputer(HOST_ID);
        authority.finishReturnDamping();
      });
      expect(authority.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: HOST_ID,
      });
      await advanceLegendListTime(0);
      const owner = chatHarness.callbacks();
      act(() => owner.onConnectionStatus("open", null, null, null));
      expect(screen.queryByText(/no longer on this host/)).toBeNull();
      expect(screen.getByText(/Reconnecting to your computer/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();

      if (result === "only the pool refuses") {
        expect(pool).not.toBe(owner);
        act(() => closeComputerStream(pool, "CHAT_NOT_VISIBLE"));
        expect(screen.queryByText(/no longer on this host/)).toBeNull();
      } else if (result === "is missing") {
        act(() => closeComputerStream(owner, "CHAT_NOT_VISIBLE"));
        expect(screen.getByText(/no longer on this host/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
      } else if (result !== "returns") {
        if (result === "stays silent") {
          await advanceLegendListTime(59_999);
          expect(
            screen.getByText(/Reconnecting to your computer/),
          ).toBeTruthy();
          await advanceLegendListTime(101);
        } else {
          act(() => closeComputerStream(owner, result));
        }
        expect(
          screen.getByText(/Showing the last published copy of this/),
        ).toBeTruthy();
        expect(
          screen.queryByText(
            /Reconnecting to your computer|no longer on this host/,
          ),
        ).toBeNull();
        expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
        if (result !== "stays silent") await advanceLegendListTime(60_100);
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
      } else {
        act(() =>
          owner.onWindowedSnapshot(
            poolWindowedSnapshot({
              messageText: "Live after restart",
              messageId: "live-after-restart",
              epoch: 2,
              hostId: HOST_ID,
              canAct: true,
            }),
          ),
        );
        await settleLegendList();
        expect(screen.getByText("Live after restart")).toBeTruthy();
        expect(screen.queryByText(/no longer on this host/)).toBeNull();
      }
    },
  );

  it("holds the pool transcript through a proven owner return while composing", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    setLegendListScrollContainerScrollHeightOverride(700);
    const authority = mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const compositionReport = vi.fn<(composing: boolean) => void>();
    const tree = (composing: boolean) =>
      chatTileProviders(
        queryClient,
        <ChatTileCompositionContext
          value={{ composing, report: compositionReport }}
        >
          <ChatTile
            node={{ ...CHAT_ARTIFACT, ownerUserId: "owner-1" }}
            viewTabId="tab-owner-return-composition"
            tileId="pane-owner-return-composition"
            isActive
          />
        </ChatTileCompositionContext>,
        HOST_ID,
      );
    const rendered = render(tree(true));
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(25_000);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    const routeBeforeOwnerReturn = authority.snapshot();

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle.store.getState().connectionStatus).toBe("open");
    expect(screen.getByText("Windowed pool message")).toBeTruthy();

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "different-owner",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "mismatched-owner-window",
          messageText: "Mismatched owner window",
        }),
      );
    });
    expect(ownerHandle.store.getState().access?.ownerUserId).toBe(
      "different-owner",
    );
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    rendered.rerender(tree(false));
    await advanceLegendListTime(0);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 3,
          messageId: "owner-return-current-window",
          messageText: "Host chat content",
        }),
      );
    });
    const ownerState = ownerHandle.store.getState();
    expect(ownerState.access?.ownerUserId).toBe("owner-1");
    expect(ownerState.snapshotLoaded).toBe(true);
    expect(ownerState.transcriptBaselineEpoch).toBe(ownerState.connectionEpoch);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);
    expect(authority.snapshot().servingPeer).toEqual(
      routeBeforeOwnerReturn.servingPeer,
    );
    expect(authority.snapshot().targetHostId).toBe(
      routeBeforeOwnerReturn.targetHostId,
    );

    rendered.rerender(tree(false));
    await waitForChatTileLoaded();
    expect(screen.queryByText("Windowed pool message")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-testid="chat-turn-minimap-tick"][data-message-id="owner-return-current-window"]',
        ),
      ).not.toBeNull();
    });
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);
    expect(authority.snapshot().servingPeer).toEqual(
      routeBeforeOwnerReturn.servingPeer,
    );
    expect(authority.snapshot().targetHostId).toBe(
      routeBeforeOwnerReturn.targetHostId,
    );
  });

  it("retries a stale cached owner and clears the pending guard after its return", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    setLegendListScrollContainerScrollHeightOverride(700);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = mountReadyNamedChatOwnerWithPool();

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const ownerHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const initialOwnerCallbacks = chatHarness.callbacks();
    act(() => {
      initialOwnerCallbacks.onConnectionStatus("open", null, null, null);
      initialOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "owner-cached-window",
          messageText: "Cached owner window",
          canAct: true,
        }),
      );
    });
    expect(ownerHandle.store.getState().snapshotLoaded).toBe(true);
    expect(ownerHandle.store.getState().transcriptWindow.rowCount).toBe(1);
    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a user send frame");
    const sentConnectionEpoch = ownerHandle.store.getState().connectionEpoch;
    await advanceLegendListTime(60_000);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(1);

    act(() => {
      initialOwnerCallbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const poolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const poolCallbacks = chatHarness.callbacks();
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          epoch: 1,
          messageId: "pool-copy-before-owner-retry",
          messageText: "Pool copy before owner retry",
        }),
      );
    });
    expect(screen.getByText("Pool copy before owner retry")).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
      initialOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);
    await advanceLegendListTime(60_000);
    const ownerRetry = screen.getByRole("button", {
      name: "Retry",
    });
    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const ownerRetryStreamIndex = chatHarness.streamCreations();
    fireEvent.click(ownerRetry);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(reopen).toHaveBeenLastCalledWith(HOST_ID);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(ownerRetryStreamIndex + 1);
    });
    const retriedOwnerCallbacks = chatHarness.callbacksAt(
      ownerRetryStreamIndex,
    );
    act(() => {
      retriedOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    const uncertainOwnerState = ownerHandle.store.getState();
    expect(
      uncertainOwnerState.pendingActions[sent.clientActionId],
    ).toMatchObject({
      action: "send",
      connectionEpoch: sentConnectionEpoch,
    });
    expect(uncertainOwnerState.pendingUserMessages).toHaveLength(1);
    expect(
      unconfirmedSendActionIdsOf(uncertainOwnerState).has(sent.clientActionId),
    ).toBe(true);
    expect(uncertainOwnerState.connectionEpoch).toBeGreaterThan(
      sentConnectionEpoch,
    );
    expect(chatHarness.sent).toHaveLength(1);
    expect(ownerHandle.store.getState().snapshotLoaded).toBe(true);
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    expect(ownerHandle.store.getState().transcriptWindow.rowCount).toBe(1);
    expect(screen.getByText("Pool copy before owner retry")).toBeTruthy();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);

    act(() => {
      retriedOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "owner-current-window",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toBeUndefined();
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(false);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(chatHarness.sent).toHaveLength(1);
    expect(screen.queryByText("Pool copy before owner retry")).toBeNull();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);

    const streamsBeforeSecondLoss = chatHarness.streamCreations();
    act(() => {
      retriedOwnerCallbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(
        registry
          .listHandles()
          .some((handle) => handle.servingHostId === POOL_HOST_ID),
      ).toBe(true);
    });
    const secondPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(secondPoolHandle).toBeDefined();
    expect(secondPoolHandle).not.toBe(poolHandle);
    // The computer's screen stays until the cloud's copy is there.
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);
    expect(screen.getByText("Host chat content")).toBeTruthy();
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeSecondLoss + 1);
    });
    const secondPoolCallbacks = chatHarness.callbacks();
    act(() => {
      secondPoolCallbacks.onConnectionStatus("open", null, null, null);
      secondPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          epoch: 1,
          messageId: "pool-copy-after-second-loss",
          messageText: "Pool copy after second loss",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy after second loss")).toBeTruthy();
    });
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, secondPoolHandle);
    const secondOwnerRetry = screen.getByRole("button", {
      name: "Retry",
    });
    expect(secondOwnerRetry).toHaveProperty("disabled", false);
    const secondRetryStreamIndex = chatHarness.streamCreations();
    fireEvent.click(secondOwnerRetry);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(reopen).toHaveBeenLastCalledWith(HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(chatHarness.streamCreations()).toBe(secondRetryStreamIndex);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(secondRetryStreamIndex);
    expect(registry.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)).toBe(ownerHandle);
  });

  it("keeps the published copy after an older-host refusal and retries a newer owner build", async () => {
    resetHostOlderThanDataRefusalsForTests();
    onTestFinished(resetHostOlderThanDataRefusalsForTests);
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    setLegendListScrollContainerScrollHeightOverride(700);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = mountReadyNamedChatOwnerWithPool();

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "owner-before-old-host-refusal",
          messageText: "Host chat content",
          canAct: true,
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    const sentConnectionEpoch = ownerHandle.store.getState().connectionEpoch;
    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a user send frame");
    await advanceLegendListTime(60_000);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);

    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const poolCallbacks = chatHarness.callbacks();
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "published-copy-before-refusal",
          messageText: "Published copy before refusal",
        }),
      );
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
      ownerCallbacks.onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(0);
    await advanceLegendListTime(60_000);

    const firstOwnerStreamIndex = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(firstOwnerStreamIndex + 1);
    });
    const refusedOwnerCallbacks = chatHarness.callbacksAt(
      firstOwnerStreamIndex,
    );
    act(() => {
      refusedOwnerCallbacks.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: HOST_OLDER_THAN_DATA_FATAL_CODE,
            reason: "The host is older than the data",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });
    await waitFor(() => {
      expect(
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: "2.0.0",
        }),
      ).toBe(true);
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    await advanceLegendListTime(60_001);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toMatchObject({
      action: "send",
      connectionEpoch: sentConnectionEpoch,
    });
    expect(ownerHandle.store.getState().connectionEpoch).toBeGreaterThan(
      sentConnectionEpoch,
    );
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(1);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID)
        ?.store.getState().snapshotLoaded,
    ).toBe(true);

    const upgradedOwnerStreamIndex = chatHarness.streamCreations();
    const upgradedHostEntry = {
      ...remoteEntry(HOST_ID, null),
      version: "2.1.0",
      remoteStatus: {
        ...remoteEntry(HOST_ID, null).remoteStatus,
        appVersion: "2.1.0",
      },
    };
    act(() => {
      directoryListTestState.entries = [upgradedHostEntry];
      publishPoolDirectoryChange();
    });
    expect(
      hostRefusesEpicStore({
        hostId: HOST_ID,
        epicId: EPIC_ID,
        hostVersion: "2.1.0",
      }),
    ).toBe(false);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(upgradedOwnerStreamIndex + 1);
    });
    const unavailableOwner = chatHarness.callbacksAt(upgradedOwnerStreamIndex);
    act(() => {
      unavailableOwner.onConnectionStatus(
        "closed",
        poolIndexClose("CHAT_INDEX_UNAVAILABLE"),
        null,
        null,
      );
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    const retryIndex = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(chatHarness.streamCreations()).toBe(retryIndex + 1),
    );
    const upgradedOwnerCallbacks = chatHarness.callbacksAt(retryIndex);
    act(() => {
      upgradedOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    act(() => {
      upgradedOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "owner-after-upgrade",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(screen.queryByText("Published copy before refusal")).toBeNull();
    expect(chatHarness.streamCreations()).toBe(retryIndex + 1);
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toBeUndefined();
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(false);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it.each(["fetching", "paused"] as const)(
    "escalates the chat load deadline while the legacy list is %s",
    async (fetchStatus) => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.fetchStatus = fetchStatus;

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(0);
      await advanceLegendListTime(60_000);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(cloudChatListTestState.fetchStatus).toBe(fetchStatus);
      cloudChatListTestState.refetch.mockResolvedValue(undefined);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => {
        expect(cloudChatListTestState.refetch).toHaveBeenCalledTimes(1);
      });
      expect(cloudChatListTestState.refetch).toHaveBeenCalledWith({
        cancelRefetch: false,
      });
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    },
  );

  it("keeps the cold pool chat draft through one sandbox start and its owner's return", async () => {
    taskScopeTestState.scope = { kind: "known", teamId: null };
    const sandboxHostId = "pool-started-computer";
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    offerPersonalSandbox(authority, sandboxHostId, "pool-started-sandbox");
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-test", EPIC_ID, "Task");
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState("tab-test");
    });
    const draftBefore =
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content;

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    const picker = screen.getByRole("button", {
      name: "Host: none selected",
    });
    fireEvent.pointerDown(picker, { button: 0 });
    expect(
      await screen.findByRole("menuitem", { name: /New Personal sandbox/i }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
    ).toBeNull();
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);

    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() =>
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce(),
    );
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(EPIC_ID)
        ],
      ).toBe(sandboxHostId),
    );
    expect(
      poolComposerActionsTestState.auth.createSandbox.mock.calls[0]?.[0],
    ).toMatchObject({
      createdByTaskId: null,
      environmentId: null,
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle === poolHandle)?.servingHostId,
    ).toBe(POOL_HOST_ID);
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    expect(authority.snapshot()).toMatchObject({
      targetHostId: null,
      servingPeer: { kind: "pool" },
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "pending message",
      ),
    );
    expectPoolActionsAbsent();
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).toHaveBeenCalledOnce();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("says nothing of typing under a team chat whose team the viewer is not in, which shows no message box", async () => {
    teamListTestState.teamIds = [];
    await mountTeamChatOverSandbox(
      sandboxSummaryFixture({
        hostId: HOST_ID,
        state: "suspended",
        displayName: "Acme sandbox",
        environmentId: "team-env",
      }),
      "teammate-1",
    );

    expect(await screen.findByText(/Acme sandbox is suspended/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(document.body.textContent).not.toContain("when you type");
  });

  it("stages a creator send locally for a sleeping team sandbox while its owner-qualified pool session serves", async () => {
    const teamHostId = HOST_ID;
    const teamSandboxId = "sleeping-team-sandbox";
    const { poolHandle } = await mountOwnTeamChatOverSandbox(
      sandboxSummaryFixture({
        id: teamSandboxId,
        hostId: teamHostId,
        state: "stopped",
        displayName: "Acme sandbox",
        environmentId: "team-env",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: teamHostId,
    });
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface)[0]?.target,
    ).toMatchObject({
      kind: "existing",
      hostId: teamHostId,
      sandboxId: teamSandboxId,
      verb: "start",
    });
    expect(chatHarness.sent).toHaveLength(0);
    expect(poolHandle?.store.getState().pendingUserMessages).toHaveLength(0);
  });

  it("routes the read-only chat's Team start pin through its task's next conversation Send", async () => {
    taskScopeTestState.scope = { kind: "known", teamId: "team-1" };
    nextConversationCreateTestState.useRealMutation = true;
    composerProvidersTestState.providers = [
      signedOutTerminalProvider("claude-code", ["team-start-profile"]),
    ];
    const teamHostId = "team-chat-started-computer";
    const teamSandboxId = "team-chat-started-sandbox";
    const nextConversationDraft: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "send this on Acme's computer" }],
        },
      ],
    };
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    poolChatRoutingTestState.namedHostClientsEnabled = true;
    sandboxCatalogueTestState.catalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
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
    poolComposerActionsTestState.auth.createSandbox.mockImplementationOnce(
      () => {
        poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
          teamHostId,
          { id: "team-1", name: "Acme" },
        );
        authority.publishFleet(
          [
            ...authority.fleetComputers(),
            {
              hostId: teamHostId,
              kind: "sandbox",
              teamOwned: true,
              route: "relay" as const,
            },
          ],
          null,
        );
        publishPoolDirectoryChange();
        return Promise.resolve({
          kind: "ok",
          accepted: {
            sandboxId: teamSandboxId,
            hostId: teamHostId,
            sandbox: sandboxSummaryFixture({
              id: teamSandboxId,
              hostId: teamHostId,
              state: "creating",
              wakeBudgetMs: 60_000,
              environmentId: "team-env",
            }),
          },
        });
      },
    );
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(NEXT_CONVERSATION_TAB_ID, EPIC_ID, "Task");
    useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, nextConversationDraft);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <>
          <ChatTile
            node={{ ...CHAT_ARTIFACT, ownerUserId: "owner-1" }}
            viewTabId={NEXT_CONVERSATION_TAB_ID}
            tileId="pane-test"
            isActive
          />
          <EpicSurfaceActiveContext value>
            <NewConversationModalHost
              epicId={EPIC_ID}
              tabId={NEXT_CONVERSATION_TAB_ID}
            />
          </EpicSurfaceActiveContext>
        </>,
        CHAT_ARTIFACT.hostId,
      ),
    );
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /New Acme sandbox/i }),
    );
    await waitFor(() =>
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce(),
    );
    expect(
      poolComposerActionsTestState.auth.createSandbox.mock.calls[0]?.[0],
    ).toMatchObject({ createdByTaskId: null, environmentId: "team-env" });
    expect(poolComposerActionsTestState.teamAttachCalls).toEqual([
      { epicId: EPIC_ID, teamId: "team-1" },
    ]);
    await waitFor(() =>
      expect(poolComposerActionsTestState.openTransport).toHaveBeenCalledWith(
        teamHostId,
      ),
    );
    expect(
      poolComposerActionsTestState.openTransport.mock.calls.filter(
        ([hostId]) => hostId === teamHostId,
      ),
    ).toHaveLength(1);

    act(() => {
      authority.connectComputer(teamHostId);
    });
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(EPIC_ID)
        ],
      ).toBe(teamHostId),
    );
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      useEpicCanvasStore.getState().tabsById[NEXT_CONVERSATION_TAB_ID]?.epicId,
    ).toBe(EPIC_ID);

    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: EPIC_ID,
        tabId: NEXT_CONVERSATION_TAB_ID,
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    const sendButton = await screen.findByRole("button", { name: "Send" });
    await waitFor(() => {
      expect(sendButton.matches(":disabled")).toBe(false);
      expect(sendButton.getAttribute("aria-disabled")).not.toBe("true");
    });
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "send this on Acme's computer",
    );
    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(nextConversationCreateTestState.calls).toHaveLength(1);
      expect(queryClient.isMutating()).toBe(0);
    });
    expect(nextConversationCreateTestState.calls[0]).toMatchObject({
      hostId: teamHostId,
      input: {
        epicId: EPIC_ID,
        hostId: teamHostId,
        parentId: null,
        initialMessage: { content: nextConversationDraft },
      },
    });
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).toHaveBeenCalledOnce();
  });

  it("restores the owner's chat and draft while the pool still serves the task", async () => {
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    offerPersonalSandbox(authority, "unused-sandbox", "unused-sandbox-id");
    const draftBefore =
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content;

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "pending message",
      ),
    );
    expectPoolActionsAbsent();
    expect(
      getEpicSessionController().readTabSnapshot(EPIC_ID, EPIC_ID)
        .sessionHostId,
    ).toBe(POOL_HOST_ID);
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).not.toHaveBeenCalled();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("says whose bot it is while neither the task's chat list nor the environment list has answered", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { taskTransport } = mountColdPoolTask();
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-2" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot({ ownerUserId: "owner-2" }));
    });

    expect(screen.getByTestId("chat-tile").textContent).toContain(
      "This bot belongs to",
    );
  });

  it("keeps the foreign-owner line when a computer takes over from Traycer cloud, and offers Clone", async () => {
    const servingHostId = "other-serving-computer";
    const servingEntry = remoteEntry(servingHostId, null);
    poolComposerActionsTestState.directoryEntry = servingEntry;
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
      identity: {
        taskId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: "owner-2",
      },
      isOwnedByViewer: false,
      chatKind: "bot",
      headSha256: "a".repeat(64),
      publishedAt: new Date(2026, 11, 25, 16, 30).getTime(),
    });
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();

    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    render(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        ownerUserId: "owner-2",
      }),
    );
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot({ ownerUserId: "owner-2" }));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    // Nothing but Traycer cloud serves the app yet.
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.getByTestId("chat-tile").textContent).toMatch(
      /This bot belongs to .+ — showing the last published copy\. Published Dec 25, 4:30 PM\./,
    );

    act(() => {
      authority.publishFleet(
        [fleetHost(HOST_ID, "remote"), fleetHost(servingHostId, "remote")],
        null,
      );
      authority.connectComputer(servingHostId);
      authority.finishReturnDamping();
      const collaboratorKey = epicCollaboratorsQueryKey(
        POOL_HOST_ID,
        EPIC_ID,
        "owner-1",
      );
      queryClient.setQueryData(
        collaboratorKey,
        collaboratorResponseFor("owner-2", "Ada Lovelace", ""),
      );
    });
    await advanceLegendListTime(0);
    const retainedPoolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle === poolHandle);
    expect(retainedPoolHandle?.servingHostId).toBe(POOL_HOST_ID);
    expect(retainedPoolHandle?.store.getState().connectionStatus).toBe("open");
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expectPoolActionsAbsent();
    expect(screen.getByTestId("chat-tile").textContent).toContain(
      "This bot belongs to Ada Lovelace — showing the last published copy. Published Dec 25, 4:30 PM.",
    );
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("holds an open pool view when owner discovery becomes inconclusive", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const poolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    poolChatRoutingTestState.directoryConcluded = false;
    publishPoolDirectoryChange();
    await advanceLegendListTime(0);

    expect(
      registry
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(registry.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)).toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
    expect(screen.getByTestId("chat-tile-pre-content-chat-1")).toBeTruthy();
  });

  it.each([
    [
      "never-proven owner from another computer",
      "owner-remote",
      "never-proven-pool",
      { kind: "pool" },
    ],
    [
      "owner inside a short refusal streak from this computer",
      HOST_ID,
      "short-refusal-computer",
      { kind: "computer", hostId: HOST_ID },
    ],
  ] as const)(
    "opens on the pool at once for a %s lease",
    async (_scenario, ownerHostId, evidencePath, expectedServingPeer) => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = ownerHostId;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountConnectingChatOwner(ownerHostId, evidencePath);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual(
        expectedServingPeer,
      );
      expect(
        useSelectionAuthorityStore
          .getState()
          .leases.find((lease) => lease.hostId === ownerHostId)?.status,
      ).toBe("connecting");

      const poolTask =
        expectedServingPeer.kind === "pool"
          ? installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST)
          : null;
      renderChatTileWithOptions(
        {
          ...CHAT_ARTIFACT,
          hostId: ownerHostId,
          ownerUserId: "owner-1",
        },
        ownerHostId,
        true,
      );
      if (poolTask !== null) await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      expect(screen.getByTestId("bound-tab-host-id").textContent).toBe(
        ownerHostId,
      );

      const poolHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID);
      expect(poolHandle).toBeDefined();
      expect(poolHandle?.store.getState().connectionStatus).toBe("connecting");
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(poolHandle?.store.getState().connectionStatus).toBe("open");
      expect(
        __getChatSessionRegistryForTests()
          .listHandles()
          .some((handle) => handle.servingHostId === ownerHostId),
      ).toBe(false);
    },
  );

  it("routes a conclusive directory miss to the pool without an owner lease", async () => {
    const ownerHostId = "owner-deregistered";
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(ownerHostId, false);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTileWithOptions(
      {
        ...CHAT_ARTIFACT,
        hostId: ownerHostId,
        ownerUserId: "owner-1",
      },
      ownerHostId,
      false,
    );
    await advanceLegendListTime(0);

    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
  });

  it("keeps a held pool stream when its connecting owner opens briefly and drops before a snapshot", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const authority = mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const poolWait = screen
      .getByTestId("chat-tile-pre-content-chat-1")
      .getAttribute("data-wait-began-at");

    act(() => {
      authority.succeedDial(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    ).toBe(poolWait);

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle?.store.getState().snapshotLoaded).toBe(false);

    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
  });

  it("keeps the same pool wait across a same-peer resubscribe and replaces the 60-second card when its first window arrives", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const startedAt = screen
      .getByTestId("chat-tile-pre-content-chat-1")
      .getAttribute("data-wait-began-at");

    await advanceLegendListTime(25_000);
    expect(screen.getByText(/Taking longer than usual/)).toBeTruthy();
    act(() => poolHandle?.store.getState().retry());
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    ).toBe(startedAt);

    await advanceLegendListTime(35_000);
    expect(screen.getByText("This agent hasn't loaded yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    act(() => {
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(
      screen.queryByText(/^This (agent|bot|thread) hasn't loaded yet\.$/),
    ).toBeNull();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByText(
        "This bot lives on Test host, which is offline — showing the last published copy. Sending resumes when that host is back.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("starts a fresh wait for a real reload after the pool transcript was shown", async () => {
    advanceElapsedTimeWithListClock();
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(61_000);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();

    act(() => handle?.store.getState().retry());
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-arm"),
    ).toBe("loading");
    await advanceLegendListTime(59_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it.each(["transient", "persistent", "after loading"] as const)(
    "retries a failed pool read only once and only on opening (%s)",
    async (scenario) => {
      const loaded = scenario === "after loading";
      const ownerHostId = HOST_ID;
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      mountColdNamedChatOwner(ownerHostId, true);

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      if (loaded) {
        act(() => {
          chatHarness
            .callbacks()
            .onWindowedSnapshot(
              poolWindowedSnapshot({ messageText: "Loaded pool copy" }),
            );
        });
        expect(screen.getByText("Loaded pool copy")).toBeTruthy();
      }

      const notificationIdsBefore = Object.keys(
        useAppLocalNotificationsStore.getState().byId,
      );
      const failRead = () =>
        act(() => {
          chatHarness
            .callbacks()
            .onConnectionStatus(
              "closed",
              poolIndexClose("CHAT_INDEX_BUILD_FAILED"),
              null,
              null,
            );
        });

      failRead();
      if (!loaded) {
        expect(chatHarness.streamCreations()).toBe(2);
        expect(handle?.store.getState().fatalClose).toBeNull();
        expect(
          screen.queryByText("This agent could not be opened."),
        ).toBeNull();
        if (scenario === "persistent") {
          act(() =>
            chatHarness
              .callbacks()
              .onConnectionStatus("open", null, null, null),
          );
          failRead();
        }
      }

      if (scenario !== "transient") {
        const card = screen.getByTestId("chat-tile-pre-content-chat-1");
        expect(card.textContent).toContain("This agent could not be opened.");
        expect(card.textContent).toContain(
          "This chat could not be read right now.",
        );
        expect(card.textContent).not.toContain("CHAT_INDEX_BUILD_FAILED");
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Report issue" }),
        ).toBeTruthy();
        expect(screen.queryByTestId("chat-dead-tile-chat-1")).toBeNull();
        expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
        if (loaded) expect(screen.queryByText("Loaded pool copy")).toBeNull();
        expect(
          Object.keys(useAppLocalNotificationsStore.getState().byId),
        ).toEqual(notificationIdsBefore);

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(chatHarness.streamCreations()).toBe(loaded ? 2 : 3);
      }
      expect(handle?.store.getState().fatalClose).toBeNull();
      expect(handle?.store.getState().connectionStatus).toBe("connecting");
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).toEqual(notificationIdsBefore);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      act(() => {
        chatHarness
          .callbacks()
          .onWindowedSnapshot(
            poolWindowedSnapshot({ messageText: "Rebuilt pool copy" }),
          );
      });
      expect(screen.getByText("Rebuilt pool copy")).toBeTruthy();
    },
  );

  describe("a chat refused with no access", () => {
    function refuseChat(): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "EPIC_ACCESS_DENIED",
              reason: "The caller does not have access to this epic",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    function reportWorking(agentIds: string[]): void {
      act(() => {
        __setAgentActivityStateForTests(
          { [EPIC_ID]: { working: agentIds, turn: agentIds } },
          "cloud",
          "connected",
        );
      });
    }

    const body = () => screen.getByTestId("chat-tile-pre-content-chat-1");

    beforeEach(() => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(SEED, "editor");
      chatHarness.installDeferred();
      __resetAgentActivityStoreForTests();
      __resetAppLocalNotificationsStoreForTests();
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
    });

    afterEach(() => {
      __resetAgentActivityStoreForTests();
      __resetAppLocalNotificationsStoreForTests();
    });

    it("waits while the task grants access, and shows the chat once its computer has it open", async () => {
      const filed: string[] = [];
      onTestFinished(
        useAppLocalNotificationsStore.subscribe((state) => {
          filed.push(...state.orderedIds);
        }),
      );
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();

      expect(body().dataset.arm).not.toBe("failed");
      expect(
        screen.queryByText("You don't have access to this task."),
      ).toBeNull();
      // Not even for a moment: a filed one is shown at once.
      expect(filed).toEqual([]);
      expect(chatHarness.streamCreations()).toBe(1);

      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(2);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(callbacks, "owner", [], null);
      });
      expect(screen.getByText("Host chat content")).toBeTruthy();
    });

    it("asks once each time the chat starts to work, however often it is refused", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(2);

      reportWorking([]);
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(3);
    });

    it("keeps a loaded chat's transcript and its notification", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(callbacks, "owner", [], null);
      });
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);

      expect(screen.getByText("Host chat content")).toBeTruthy();
      expect(chatHarness.streamCreations()).toBe(1);
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
    });

    it("goes on waiting when opening it again fails", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();
      const retry = vi.fn(() => {
        throw new Error("no stream");
      });
      act(() => {
        for (const handle of __getChatSessionRegistryForTests().listHandles())
          handle.store.setState({ retry });
      });
      reportWorking([CHAT_ARTIFACT.id]);

      expect(retry).toHaveBeenCalledTimes(1);
      expect(body().dataset.arm).not.toBe("failed");
    });

    it("keeps a new task's first message on screen while it waits", async () => {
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
      renderChatTile();
      await screen.findByTestId("chat-stop-button");
      refuseChat();

      expect(screen.getByTestId("chat-stop-button")).toBeTruthy();
    });

    it("says so at once, and does not ask again, when the task refuses too", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      act(() => {
        __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
          permissionRole: null,
          confirmedPermissionRole: null,
          accessLost: true,
        });
      });
      refuseChat();

      expect(body().textContent).toContain(
        "You don't have access to this task.",
      );
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(1);
    });
  });

  it("notifies when an ordinary tagged pool read is denied before its first snapshot", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    __resetAppLocalNotificationsStoreForTests();
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool?.store.getState().snapshotLoaded).toBe(false);
    act(() => {
      chatHarness.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "CHAT_NOT_VISIBLE",
            reason: "Chat is not visible",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });

    expect(chatHarness.streamCreations()).toBe(1);
    expect(pool?.store.getState().fatalClose?.code).toBe("CHAT_NOT_VISIBLE");
    expect(
      Object.values(useAppLocalNotificationsStore.getState().byId),
    ).toEqual([
      expect.objectContaining({
        kind: "stream.transport.error",
        sourceRef: CHAT_ARTIFACT.id,
        detail: "Chat is not visible",
      }),
    ]);
  });

  it("withholds a pool content notice on the attempt that answers for a different owner", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    __resetAppLocalNotificationsStoreForTests();
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onErrorNotice({
        kind: "errorNotice",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        notice: {
          code: "WRONG_CHAT_NOTICE",
          message: "Private notice from the other chat",
          severity: "warning",
          clientActionId: null,
        },
      });
    });
    expect(pool?.store.getState().errorNotices).toEqual([]);
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "other-owner",
          messageText: "Private transcript from the other chat",
        }),
      );
      callbacks.onConnectionStatus(
        "closed",
        incompatibleChatSubscribeClose(),
        null,
        null,
      );
    });
    expect(screen.getByText("This agent could not be identified")).toBeTruthy();
    expect(
      screen.queryByText("Private transcript from the other chat"),
    ).toBeNull();
    expect(screen.queryByText("Private notice from the other chat")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
  });

  it("shows the generic fatal and baseline notification for an incompatible pool stream with no published copy", async () => {
    resetNegotiatedStreamVersions();
    __resetAppLocalNotificationsStoreForTests();
    try {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      mountColdNamedChatOwner(HOST_ID, true);
      recordNegotiatedStreamMethodVersions(POOL_HOST_ID, new Map());
      expect(cloudChatListTestState.knownChatIds.has(CHAT_ARTIFACT.id)).toBe(
        false,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus(
            "closed",
            incompatibleChatSubscribeClose(),
            null,
            null,
          ),
      );

      const card = screen.getByTestId("chat-tile-pre-content-chat-1");
      expect(card.textContent).toContain("This agent could not be opened.");
      expect(card.textContent).toContain(
        "Incompatible methods: chat.subscribe",
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(screen.queryByTestId("chat-dead-tile-chat-1")).toBeNull();
      expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
      const notifications = useAppLocalNotificationsStore.getState();
      expect(notifications.orderedIds).toHaveLength(
        notificationIdsBefore.length + 1,
      );
      const newNotificationId = notifications.orderedIds
        .filter((id) => !notificationIdsBefore.includes(id))
        .at(0);
      if (newNotificationId === undefined) {
        throw new Error("expected the incompatible close notification");
      }
      expect(notifications.byId[newNotificationId]).toMatchObject({
        kind: "stream.transport.error",
        sourceRef: CHAT_ARTIFACT.id,
        message: "Agent stream closed unexpectedly.",
        detail: "Incompatible methods: chat.subscribe",
      });
    } finally {
      resetNegotiatedStreamVersions();
      __resetAppLocalNotificationsStoreForTests();
    }
  });

  it("keeps the loaded pool row through reindex and reconnect before replacing it", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);
    // One row plus its spacers inside the 700px viewport. The suite default
    // gives even this single-row list a 36,000px scroll extent.
    setLegendListScrollContainerScrollHeightOverride(700);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    const savedSnapshot = poolWindowedSnapshot({
      epoch: 1,
      indexRevision: null,
      messageText: "Saved pool message",
    });
    const savedSkeleton = poolSkeletonChunk(savedSnapshot, 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(savedSnapshot);
      chatHarness.callbacks().onSkeletonChunk(savedSkeleton);
    });
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    await settleLegendList();
    expect(screen.getByText("Saved pool message")).toBeTruthy();

    const checkedWindow = () =>
      handle?.store.getState().poolSnapshotSubscriptionId;
    const initial = checkedWindow();
    expect(initial).not.toBeNull();
    // A repeat at the same head does not discard a Find walk.
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(savedSnapshot);
      chatHarness.callbacks().onSkeletonChunk(savedSkeleton);
    });
    await settleLegendList();
    expect(checkedWindow()).toBe(initial);
    // A hidden-only edit has no listed rows, but advances the serving index.
    act(() =>
      chatHarness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: 1,
        rowCount: 1,
        indexRevision: 1,
        changes: [],
      }),
    );
    const edited = checkedWindow();
    expect(edited).not.toBe(initial);

    const resnapshotRequests = chatHarness.resnapshotRequests();
    act(() => {
      chatHarness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: 2,
        rowCount: 1,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
    });
    const invalidated = checkedWindow();
    expect(invalidated).not.toBe(edited);
    expect(chatHarness.resnapshotRequests()).toBe(resnapshotRequests + 1);
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    expect(screen.getByText("Saved pool message")).toBeTruthy();
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((candidate) => candidate.servingHostId === POOL_HOST_ID),
    ).toBe(true);

    const reset = poolWindowedSnapshot({
      epoch: 2,
      indexRevision: null,
      messageText: "Saved pool message",
    });
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(reset);
      chatHarness.callbacks().onSkeletonChunk(poolSkeletonChunk(reset, 2));
    });
    await settleLegendList();
    expect(checkedWindow()).not.toBe(invalidated);

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(screen.getByText("Saved pool message")).toBeTruthy();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(screen.getByText("Saved pool message")).toBeTruthy();

    const rebuiltSnapshot = poolWindowedSnapshot({
      epoch: 3,
      indexRevision: null,
      messageText: "Rebuilt pool message",
    });
    const rebuiltSkeleton = poolSkeletonChunk(rebuiltSnapshot, 3);
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(rebuiltSnapshot);
      chatHarness.callbacks().onSkeletonChunk(rebuiltSkeleton);
    });
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    expect(handle?.store.getState().transcriptWindow).toMatchObject({
      epoch: 3,
      rowCount: 1,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(handle?.store.getState().transcriptWindow.skeleton).toEqual(
      rebuiltSkeleton.chunk.entries,
    );
    expect(
      handle?.store
        .getState()
        .transcriptWindow.spans.flatMap((span) => span.rowIds),
    ).toContain(rebuiltSkeleton.chunk.entries[0]?.rowId);
    expect(
      handle?.store.getState().messages.map((message) => message.messageId),
    ).toContain("Rebuilt pool message");
    await settleLegendList();
    expect(screen.queryByText("Saved pool message")).toBeNull();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    expect(
      screen.queryByText("Rebuilt pool message"),
      JSON.stringify({
        scrollTop: scrollNode.scrollTop,
        clientHeight: scrollNode.clientHeight,
        scrollHeight: scrollNode.scrollHeight,
      }),
    ).not.toBeNull();
  });

  const noopCanvasCommand = () => undefined;

  const sharedChatTabMenu = {
    onClose: noopCanvasCommand,
    onCloseOthers: noopCanvasCommand,
    onCloseRight: noopCanvasCommand,
    onCloseAll: noopCanvasCommand,
    onSplit: noopCanvasCommand,
    onRevealInSidebar: noopCanvasCommand,
    onRename: noopCanvasCommand,
  };

  function SharedChatReferenceCanvas(props: {
    readonly tabId: string;
    readonly publicId: string;
  }) {
    const tiles = useEpicCanvasStore(
      (state) => state.canvasByTabId[props.tabId]?.tilesByInstanceId,
    );
    const tile = Object.values(tiles ?? {}).find((ref) => ref?.type === "chat");
    return (
      <>
        <div role="group" aria-label="Shared chat reference">
          <AgentReferenceChip agentId={props.publicId} display="text" />
        </div>
        {tile?.type === "chat" ? (
          <section aria-label="Opened shared chat">
            <TabStrip
              epicId={EPIC_ID}
              tabId={props.tabId}
              groupId="shared-chat-pane"
              tabs={[tile]}
              activeTabId={tile.instanceId}
              onSelectTab={noopCanvasCommand}
              onCloseTab={noopCanvasCommand}
              onPromotePreview={noopCanvasCommand}
              onSplit={noopCanvasCommand}
              onCloseGroup={noopCanvasCommand}
              onOpenBlankTab={noopCanvasCommand}
              menuHandlers={sharedChatTabMenu}
              canRenameTabs={false}
            />
            <SwitcherLastTileRow
              epicId={EPIC_ID}
              tabId={props.tabId}
              onClose={noopCanvasCommand}
            />
            <MobileCurrentTileBar
              epicId={EPIC_ID}
              tabId={props.tabId}
              tile={tile}
              onSwitch={null}
              trailing={null}
              inHeader={false}
            />
            <ChatTile
              node={tile}
              viewTabId={props.tabId}
              tileId="shared-chat-pane"
              isActive
            />
          </section>
        ) : null}
      </>
    );
  }

  function answerSharedChatOpen(
    first: WireOpen,
    reply: {
      readonly minor: number;
      readonly owner: string;
      readonly publicId: string | null;
      readonly title: string;
      readonly message: string;
    },
  ): void {
    const { minor, owner, publicId, title, message } = reply;
    const frame = poolWindowedSnapshot({
      ownerUserId: owner,
      messageText: message,
    });
    const params = first.params;
    const expected =
      typeof params === "object" && params !== null && "expected" in params
        ? params.expected
        : null;
    if (
      minor === 49 &&
      (typeof expected !== "object" ||
        expected === null ||
        !("ownerUserId" in expected) ||
        expected.ownerUserId !== owner ||
        !("publicId" in expected) ||
        expected.publicId !== publicId)
    ) {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "The pool could not confirm the shared chat address",
      );
      return;
    }
    first.session.emit(
      {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          chat: { ...frame.snapshot.chat, title },
          access: { role: "viewer", ownerUserId: owner, canAct: false },
        },
      },
      null,
    );
  }

  function readSharedChatCanvas(tabId: string) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("missing shared chat canvas");
    return canvas;
  }

  it.each([
    [48, "with a drawn public ID", false],
    [49, "with a drawn public ID", false],
    [49, "before the list supplies a public ID", true],
  ] as const)(
    "opens and renders another owner's readable shared chat from its listed chip on pool 1.%i %s",
    async (minor, _case, startsWithNoPublicId) => {
      const viewer = "user-test";
      const owner = "shared-chat-owner";
      const publicId = "agt-shared-chat";
      const label = "Previously listed title";
      const title = "Shared owner's architecture notes";
      const message = "Shared owner's transcript sentinel";
      const tabId = "shared-chat-reference-tab";
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: viewer,
          userName: "Viewer",
          email: "viewer@example.test",
        },
        contextMetadata: { userId: viewer, username: "Viewer" },
      });
      poolChatRoutingTestState.enabled = true;
      mountColdNamedChatOwner(HOST_ID, true);
      harness.teardown();
      const epic = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, viewer).handle;
      const listed = {
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: owner,
        originHostId: HOST_ID,
        ownerEpoch: 0,
        title: label,
        publicId: startsWithNoPublicId ? null : publicId,
        pendingMove: false,
        runSettingsSummary: null,
      };
      epic.store.getState().applyChatRecordRefs([listed], null, true, viewer);
      const canvas = useEpicCanvasStore.getState();
      canvas.openEpicTabWithId(tabId, EPIC_ID, "Shared task");
      canvas.setActiveTab(tabId);
      const queryClient = createAppQueryClient();
      onTestFinished(() => {
        queryClient.clear();
        useEpicCanvasStore.getState().discardTabState(tabId);
        __resetChatOpenExpectationsForTests();
      });
      const opened = installPoolChatWire(minor);
      const sharedCanvas = (referenceId: string) =>
        chatTileProviders(
          queryClient,
          <SharedChatReferenceCanvas tabId={tabId} publicId={referenceId} />,
          HOST_ID,
        );
      const view = render(sharedCanvas(listed.publicId ?? listed.chatId));
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(0);
      const reference = within(
        screen.getByRole("group", { name: "Shared chat reference" }),
      );
      fireEvent.click(reference.getByRole("button", { name: label }));
      await advanceLegendListTime(0);
      const openedChat = within(
        screen.getByRole("region", { name: "Opened shared chat" }),
      );
      act(() =>
        epic.store.getState().applyChatRecords(
          [
            {
              ...chatStarterRecord(null),
              ownerUserId: owner,
              title,
              visibility: "task",
            },
          ],
          null,
        ),
      );
      await advanceLegendListTime(0);
      expect(epic.store.getState().chats.byId[CHAT_ARTIFACT.id]?.title).toBe(
        title,
      );
      expect(
        openedChat.getByTestId("mobile-current-tile-title").textContent,
      ).toBe(label);

      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        version: { major: 1, minor },
        params: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
      });
      const tile = Object.values(
        readSharedChatCanvas(tabId).tilesByInstanceId,
      ).find((ref) => ref?.type === "chat");
      expect(tile).toMatchObject({ id: CHAT_ARTIFACT.id, hostId: HOST_ID });
      if (tile === undefined)
        throw new Error("Expected the chip to place a tile");
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: tile.instanceId },
        HOST_ID,
      );
      expect(handle).toMatchObject({ poolOwnerUserId: owner, userId: viewer });

      act(() =>
        answerSharedChatOpen(first, {
          minor,
          owner,
          publicId: listed.publicId,
          title,
          message,
        }),
      );
      if (minor === 49) {
        expect(first.params).toMatchObject({
          expected: { ownerUserId: owner, publicId: listed.publicId },
        });
      } else {
        expect(first.params).not.toHaveProperty("expected");
      }
      await settleLegendList();

      expect(openedChat.getByText(message)).toBeTruthy();
      expect(
        openedChat.getByTestId("mobile-current-tile-title").textContent,
      ).toBe(title);
      expect(openedChat.queryByText(label)).toBeNull();
      expect(
        openedChat.getByTestId(`tab-title-${tile.instanceId}`).textContent,
      ).toBe(title);
      expect(
        readSharedChatCanvas(tabId).tilesByInstanceId[tile.instanceId]?.name,
      ).toBe(title);
      expect(handle?.store.getState().chat).toMatchObject({
        userId: owner,
        title,
      });

      const paneId = readSharedChatCanvas(tabId).activePaneId;
      if (paneId === null) throw new Error("Expected the shared chat pane");
      act(() =>
        useEpicCanvasStore.getState().openBlankTabInPane(tabId, paneId),
      );
      const blankSelection = readSharedChatCanvas(tabId).root;
      expect(
        blankSelection?.kind === "pane" && blankSelection.activeTabId,
      ).not.toBe(tile.instanceId);
      const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
      const held = readChatOpenExpectation(address);
      expect(held?.expected).toEqual({
        ownerUserId: owner,
        publicId: listed.publicId,
      });
      if (startsWithNoPublicId) {
        act(() =>
          epic.store
            .getState()
            .applyChatRecordRefs([{ ...listed, publicId }], null, true, viewer),
        );
        view.rerender(sharedCanvas(publicId));
      }
      fireEvent.click(reference.getByRole("button"));
      await advanceLegendListTime(0);
      const focused = readSharedChatCanvas(tabId);
      expect(focused.root).toMatchObject({ activeTabId: tile.instanceId });
      expect(
        Object.values(focused.tilesByInstanceId).filter(
          (ref) => ref?.type === "chat",
        ),
      ).toHaveLength(1);
      expect(opened).toHaveLength(1);
      expect(openedChat.getByText(message)).toBeTruthy();
      expect(readChatOpenExpectation(address)).toBe(held);

      assertNamesakeTitleSequence({
        epic,
        listed,
        tabId,
        paneId,
        instanceId: tile.instanceId,
        title,
        viewer,
      });
    },
  );

  function assertNamesakeTitleSequence(input: {
    readonly epic: OpenedStoreForTest;
    readonly listed: ChatRecordRefRow;
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
    readonly title: string;
    readonly viewer: string;
  }): void {
    const { epic, listed, tabId, paneId, instanceId, title, viewer } = input;
    const openedChat = within(
      screen.getByRole("region", { name: "Opened shared chat" }),
    );
    const otherTitle = "The namesake's title";
    const projected = epic.store.getState().chats.byId[CHAT_ARTIFACT.id];
    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openBlankTabInPane(tabId, paneId);
      store.setMobileSecondaryTile(tabId, {
        instanceId: instanceId,
        transient: false,
      });
      epic.store
        .getState()
        .applyChatRecordRefs(
          [
            listed,
            { ...listed, ownerUserId: "namesake-owner", title: otherTitle },
          ],
          null,
          true,
          viewer,
        );
      epic.store.setState({
        chats: {
          allIds: [projected.id],
          byId: {
            [projected.id]: {
              ...projected,
              userId: "namesake-owner",
              title: otherTitle,
            },
          },
        },
      });
    });
    const lastTile = openedChat.getByTestId("switcher-last-tile-select");
    expect(lastTile.textContent).toContain(title);
    expect(openedChat.getByTestId("tab-title-" + instanceId).textContent).toBe(
      title,
    );
    expect(
      openedChat.getByTestId("mobile-current-tile-title").textContent,
    ).toBe(title);
    expect(openedChat.queryByText(otherTitle)).toBeNull();
    act(() =>
      epic.store.getState().applyChatRecordRefs([listed], null, true, viewer),
    );
    expect(
      readSharedChatCanvas(tabId).tilesByInstanceId[instanceId]?.name,
    ).toBe(title);
    act(() => epic.store.setState({ chats: { allIds: [], byId: {} } }));
    expect(lastTile.textContent).toContain(title);
  }

  function FollowAgentFocusRequest(props: {
    readonly tabId: string;
    readonly publicId: string;
  }) {
    useEpicRouteSynchronization({
      epicId: EPIC_ID,
      tabId: props.tabId,
      focusedAt: 123,
      focusAgentPublicId: props.publicId,
      focusArtifactId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
    return (
      <>
        <AgentFocusRequestEffects
          epicId={EPIC_ID}
          tabId={props.tabId}
          publicId={props.publicId}
          focusedAt={123}
        />
        {renderMountedPoolCanvasTile(props.tabId)}
      </>
    );
  }

  it("places a cross-task focus request from a connected computer onto a sleeping chat's 1.48 pool", async () => {
    const viewer = "user-test";
    const ownerUserId = "owner-1";
    const publicId = "agt-public-1";
    const tabId = "cross-task-chat-focus";
    const requestingHost = "app-serving-computer";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: viewer,
        userName: "Viewer",
        email: "viewer@example.test",
      },
      contextMetadata: { userId: viewer, username: "Viewer" },
    });
    poolChatRoutingTestState.enabled = true;
    mountColdNamedChatOwner(HOST_ID, true);
    recordNegotiatedHostMethods(requestingHost, ["agent.resolveReference"]);
    recordNegotiatedStreamMethodVersions(
      POOL_HOST_ID,
      new Map([["chat.subscribe", { major: 1, minor: 48 }]]),
    );
    harness.teardown();
    const epic = newEmptyEpicSessionForUser(
      EPIC_ID,
      requestingHost,
      viewer,
    ).handle;
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Requested task");
    canvas.setActiveTab(tabId);
    const lookup = vi.fn<(method: string, params: unknown) => Promise<unknown>>(
      () =>
        Promise.resolve({
          result: {
            match: "agent",
            agent: {
              identity: {
                taskId: EPIC_ID,
                chatId: CHAT_ARTIFACT.id,
                ownerUserId,
              },
              ownerHostId: HOST_ID,
              title: "An agent in another task",
              publicId,
            },
          },
        }),
    );
    const client = createReferenceHostClient(lookup, requestingHost);
    const queryClient = createAppQueryClient();
    onTestFinished(() => {
      queryClient.clear();
      __resetChatOpenExpectationsForTests();
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const opened = installPoolChatWire(48);
    render(
      chatTileProviders(
        queryClient,
        <EpicSessionContext value={epic}>
          <EpicSessionHostClientContext value={client}>
            <FollowAgentFocusRequest tabId={tabId} publicId={publicId} />
          </EpicSessionHostClientContext>
        </EpicSessionContext>,
        HOST_ID,
      ),
    );
    await settleLegendList();

    expect(lookup).toHaveBeenCalledWith("agent.resolveReference", {
      taskId: EPIC_ID,
      text: publicId,
    });
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      version: { major: 1, minor: 48 },
      params: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
    });
    expect(first.params).not.toHaveProperty("expected");
    act(() =>
      first.session.emit(
        poolWindowedSnapshot({
          ownerUserId,
          messageText: "Cross-task transcript sentinel",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Cross-task transcript sentinel")).toBeTruthy();
    const tile = Object.values(
      readSharedChatCanvas(tabId).tilesByInstanceId,
    ).find((candidate) => candidate?.type === "chat");
    expect(tile).toMatchObject({
      id: CHAT_ARTIFACT.id,
      hostId: HOST_ID,
      ownerUserId,
    });
  });

  it.each([
    ["away", "running"],
    ["running", "away"],
  ] as const)(
    "opens an ownerless reference on its own host at once and never on the pool, its host %s and then %s",
    async (first, then) => {
      markOwnerlessReferenceTile(CHAT_ARTIFACT.instanceId);
      onTestFinished(__resetChatOpenExpectationsForTests);
      const { opened } = mountPoolWire(CHAT_ARTIFACT, true, null, {
        minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
        teamHost: first,
        extra: null,
        siblingTabId: null,
      });
      await advanceLegendListTime(0);

      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({ hostId: HOST_ID, pinned: false });

      act(() => setTeamHost(then));
      await advanceLegendListTime(0);

      expect(opened.map((open) => open.hostId)).toEqual([HOST_ID]);
      expect(screen.getByTestId("chat-tile")).toBeTruthy();
    },
  );

  it("keeps a restored tagged tile when its first qualified pool OPEN meets a namesake", async () => {
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    const before = [...useAppLocalNotificationsStore.getState().orderedIds];
    const { opened } = mountedPoolWire(
      { ...CHAT_ARTIFACT, ownerUserId: "owner-1" },
      false,
      null,
      null,
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      version: { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
      params: { expected: { ownerUserId: "owner-1", publicId: null } },
    });
    act(() => {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Another owner",
      );
    });
    expect(screen.getByText("This bot could not be identified")).toBeTruthy();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(before);
  });

  it("keeps a pending filing ahead of a viable unqualified pool prewarm", async () => {
    const tabId = "pending-pool-prewarm";
    const { node, expected } = placeFreshPoolTile(tabId, "env_team");
    const { opened } = mountedPoolWire(node, true, tabId, null);

    await advanceLegendListTime(0);

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        { chatId: node.id, tileInstanceId: node.instanceId },
        HOST_ID,
      ),
    ).toMatchObject({ poolOwnerUserId: expected.ownerUserId });
  });

  it.each([
    null,
    CHAT_EXPECTATION_MISMATCH_CODE,
    CHAT_EXPECTATION_UNCONFIRMED_CODE,
  ])(
    "retires the last fresh canvas tile after its first pool OPEN refuses with %s",
    async (fatalCode) => {
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      onTestFinished(__resetAppLocalNotificationsStoreForTests);
      const tabId = "fresh-pool-refusal";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened } = mountedPoolWire(node, false, tabId, null);
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      const notifications = useAppLocalNotificationsStore.getState().orderedIds;
      const namesake = "Wrong owner's private notes";
      act(() => {
        if (fatalCode === null) {
          first.session.emit(
            poolWindowedSnapshot({
              ownerUserId: "namesake-owner",
              messageText: namesake,
            }),
            null,
          );
        } else {
          first.session.emitFatalWithCode(
            fatalCode,
            "Pool refused the opening identity",
          );
        }
      });
      await settleLegendList();

      expect(screen.queryByText(namesake)).toBeNull();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toBeUndefined();
      expect(readChatOpenExpectation(address)).toBeNull();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        notifications,
      );
    },
  );

  it.each([
    [48, null],
    [49, CHAT_EXPECTATION_MISMATCH_CODE],
  ] as const)(
    "retires only a fresh pool 1.%i refusal and renders its pending sibling's own snapshot",
    async (minor, code) => {
      const tabId = "first-pending-refusal";
      const siblingTabId = "second-pending-refusal";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const entry = readChatOpenExpectation(address);
      if (entry === null) throw new Error("missing first filing");
      const sibling = placePoolTile(
        siblingTabId,
        expected.ownerUserId,
        entry.token,
      ).node;
      const notifications = useAppLocalNotificationsStore.getState();
      notifications.activateIdentity("owner-1");
      onTestFinished(__resetAppLocalNotificationsStoreForTests);
      const priorNotifications =
        useAppLocalNotificationsStore.getState().orderedIds;
      const { opened } = mountPoolWire(node, false, tabId, {
        siblingTabId,
        teamHost: "away",
        minor,
        extra: null,
      });
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(2);
      expect(opened[0]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        version: { major: 1, minor },
      });
      expect(opened[0].session).not.toBe(opened[1].session);
      const namesake = "Pending refusal namesake sentinel";
      const painted: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const added of Array.from(record.addedNodes))
            painted.push(added.textContent ?? "");
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      onTestFinished(() => observer.disconnect());
      act(() => {
        if (code === null) {
          opened[0].session.emit(
            poolWindowedSnapshot({
              ownerUserId: "different-owner",
              messageText: namesake,
            }),
            null,
          );
        } else {
          opened[0].session.emitFatalWithCode(
            code,
            "Pool refused the opening owner",
          );
        }
      });
      await settleLegendList();
      expect(painted.join(" ")).not.toContain(namesake);
      expect(screen.queryByText(namesake)).toBeNull();
      expect(
        readSharedChatCanvas(tabId).tilesByInstanceId[node.instanceId],
      ).toBeUndefined();
      expect(
        readSharedChatCanvas(siblingTabId).tilesByInstanceId[
          sibling.instanceId
        ],
      ).toEqual(sibling);
      expect(readChatOpenExpectation(address)?.token).toBe(entry.token);
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        priorNotifications,
      );
      act(() =>
        opened[1].session.emit(
          poolWindowedSnapshot({
            messageText: "Sibling accepted its own snapshot",
          }),
          null,
        ),
      );
      await settleLegendList();
      expect(
        screen.getByText("Sibling accepted its own snapshot"),
      ).toBeTruthy();
    },
  );

  it.each([false, true])(
    "keeps the computer OPEN pinned after a pool handoff, with a prior pool match: %s",
    async (matchFirst) => {
      const tabId = "pool-to-computer";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened, authority } = mountedPoolWire(node, false, tabId, null);
      if (authority === null) throw new Error("missing selection authority");
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      if (matchFirst) {
        act(() =>
          first.session.emit(
            poolWindowedSnapshot({
              messageText: "Accepted window before handoff",
            }),
            null,
          ),
        );
        await settleLegendList();
        expect(screen.getByText("Accepted window before handoff")).toBeTruthy();
      }

      act(() => {
        authority.connectComputer(HOST_ID);
      });
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(2);
      const computer = opened[1];
      expect(computer).toMatchObject({
        hostId: HOST_ID,
        pinned: true,
        params: { expected },
      });
      act(() => {
        first.session.emit(
          poolWindowedSnapshot({ messageText: "Late pool window" }),
          null,
        );
        first.session.emitFatalWithCode(
          CHAT_EXPECTATION_MISMATCH_CODE,
          "Late pool refusal",
        );
      });
      await advanceLegendListTime(0);
      expect(screen.queryByText("Late pool window")).toBeNull();
      expect(readChatOpenExpectation(address)?.checked).toBe(false);

      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toBeDefined();
    },
  );

  it("moves the same pending team tile between peers and ignores the old computer refusal", async () => {
    const tabId = "team-chat-handoffs";
    const { address, expected, node } = placeFreshPoolTile(tabId, "env_team");
    const { opened } = mountedPoolWire(node, true, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });

    act(() => setTeamHost("running"));
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({
      hostId: HOST_ID,
      pinned: true,
      params: { expected },
    });

    // The pool session stays under the computer's until that one is proven.
    act(() => setTeamHost("away"));
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    act(() => {
      opened[1].session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Disposed computer refusal",
      );
      opened[1].session.emit(
        poolWindowedSnapshot({
          ownerUserId: expected.ownerUserId,
          messageText: "Disposed computer window",
        }),
        null,
      );
    });
    expect(screen.queryByText("Disposed computer window")).toBeNull();
    expect(readChatOpenExpectation(address)).toMatchObject({
      expected,
      checked: false,
    });
    act(() =>
      opened[0].session.emit(
        poolWindowedSnapshot({
          ownerUserId: expected.ownerUserId,
          messageText: "Current team pool window",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Current team pool window")).toBeTruthy();
    expect(
      readSharedChatCanvas(tabId).tilesByInstanceId[node.instanceId],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
  });

  it.each([
    ["a computer's tile", false],
    ["a team sandbox's tile", true],
  ] as const)(
    "reopens %s from the saved canvas after closing the task header",
    async (_case, team) => {
      const savedOwner = "owner-1";
      const tabId = "pool-header-reopen";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened } = mountedPoolWire(node, team, tabId, null);
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      act(() =>
        opened[0].session.emit(
          poolWindowedSnapshot({ messageText: "Before the header closed" }),
          null,
        ),
      );
      await settleLegendList();
      expect(screen.getByText("Before the header closed")).toBeTruthy();

      act(() => useEpicCanvasStore.getState().closeTab(tabId));
      expect(readChatOpenExpectation(address)).toBeNull();
      expect(screen.queryByText("Before the header closed")).toBeNull();
      act(() => {
        useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
      });
      await advanceLegendListTime(0);

      expect(opened).toHaveLength(2);
      expect(opened[1]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: {
          expected: { ownerUserId: savedOwner, publicId: null },
        },
      });
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toMatchObject({ type: "chat", name: node.name });
      const reopenedNode =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ];
      expect(
        reopenedNode?.type === "chat" ? reopenedNode.ownerUserId : null,
      ).toBe(savedOwner);
      act(() =>
        opened[1].session.emit(
          poolWindowedSnapshot({
            ownerUserId: savedOwner,
            messageText: "After the header reopened",
          }),
          null,
        ),
      );
      await settleLegendList();
      expect(screen.getByText("After the header reopened")).toBeTruthy();
    },
  );

  it("keeps a pre-existing matching pool occupant untagged, and opens it on its own host after the next header open", async () => {
    const tabId = "existing-pool-occupant";
    const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
    const ownerUserId = "env_team";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.openTileInTab(tabId, CHAT_ARTIFACT);
    onTestFinished(() => {
      __resetChatOpenExpectationsForTests();
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const saved = () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        CHAT_ARTIFACT.instanceId
      ];
    expect(saved()).toEqual(CHAT_ARTIFACT);
    function ExistingCopyProof() {
      useChatTileCopySurface({
        ...address,
        instanceId: CHAT_ARTIFACT.instanceId,
        ownerTag: undefined,
        enabled: true,
        hidden: false,
        ref: makePublishedChatTileRef({
          taskId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          ownerUserId,
          ownerHostId: HOST_ID,
          hostId: HOST_ID,
          name: CHAT_ARTIFACT.name,
        }),
      });
      return null;
    }
    const copy = render(<ExistingCopyProof />);
    const expected = { ownerUserId, publicId: "public-agent-id" };
    const filing = installChatOpenExpectation(
      address,
      expected,
      expected.publicId,
    );
    expect(filing.kind).toBe("filed");
    copy.unmount();

    const { opened } = mountedPoolWire(CHAT_ARTIFACT, true, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() =>
      opened[0].session.emit(
        poolWindowedSnapshot({
          ownerUserId,
          messageText: "Qualified occupant window",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Qualified occupant window")).toBeTruthy();
    expect(saved()).toEqual(CHAT_ARTIFACT);

    act(() => useEpicCanvasStore.getState().closeTab(tabId));
    expect(readChatOpenExpectation(address)).toBeNull();
    act(() => {
      useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
    });
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({ hostId: HOST_ID, pinned: false });
    expect(saved()).toEqual(CHAT_ARTIFACT);
  });

  it("ignores late pool frames from a disposed scope after the viewer changes away and back", async () => {
    const firstViewer = useAuthStore.getState().profile;
    if (firstViewer === null) throw new Error("expected a signed-in viewer");
    const context = useAuthStore.getState().contextMetadata;
    const tabId = "pool-viewer-return";
    const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
    const { opened } = mountedPoolWire(node, false, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);

    act(() =>
      useAuthStore.setState({
        profile: { ...firstViewer, userId: "another-viewer" },
        contextMetadata: { userId: "another-viewer", username: "Other viewer" },
      }),
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);

    act(() =>
      useAuthStore.setState({ profile: firstViewer, contextMetadata: context }),
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(3);
    expect(opened[2]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() => {
      opened[0].session.emit(
        poolWindowedSnapshot({ messageText: "Disposed viewer window" }),
        null,
      );
      opened[1].session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Disposed viewer refusal",
      );
    });
    await settleLegendList();

    expect(screen.queryByText("Disposed viewer window")).toBeNull();
    expect(readChatOpenExpectation(address)?.expected).toEqual(expected);
    const slot = () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ];
    expect(slot()).toEqual(node);
    act(() =>
      opened[2].session.emit(
        poolWindowedSnapshot({ messageText: "Returned viewer window" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Returned viewer window")).toBeTruthy();
    expect(slot()).toMatchObject({ ownerUserId: expected.ownerUserId });
  });

  it("keeps an accepted pool tile after UNCONFIRMED on reconnect", async () => {
    const tabId = "pool-reconnect-tab";
    const siblingTabId = "pending-pool-sibling";
    const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
    const { opened } = mountedPoolWire(node, false, tabId, siblingTabId);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() =>
      first.session.emit(
        poolWindowedSnapshot({ messageText: "Accepted pool chat" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Accepted pool chat")).toBeTruthy();
    expect(opened).toHaveLength(1);
    expect(readChatOpenExpectation(address)?.checked).toBe(false);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
    act(() => {
      placeFreshPoolTile(siblingTabId, expected.ownerUserId);
    });
    await advanceLegendListTime(0);
    const sibling = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
        ?.tilesByInstanceId ?? {},
    ).find((tile) => tile?.type === "chat");
    if (sibling === undefined) throw new Error("missing sibling tile");
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    expect(opened[1].session).not.toBe(first.session);
    act(() => {
      if (first.reopen === null) throw new Error("the first open was refused");
      first.reopen();
    });
    expect(opened).toHaveLength(3);
    expect(opened[2].session).toBe(first.session);
    expect(opened[2].params).toMatchObject({ expected });
    act(() => {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_UNCONFIRMED_CODE,
        "Could not confirm",
      );
    });
    expect(screen.getByText("This bot could not be identified")).toBeTruthy();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
    expect(
      useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
        ?.tilesByInstanceId[sibling.instanceId],
    ).toEqual(sibling);
    act(() =>
      opened[1].session.emit(
        poolWindowedSnapshot({ messageText: "Independently accepted sibling" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Independently accepted sibling")).toBeTruthy();
  });

  it.each([
    ["at first open", false],
    ["after a resubscribe from a matching window", true],
  ] as const)(
    "rejects a pool snapshot from another owner %s without rendering it or opening the whole copy",
    async (_stage, afterMatchingWindow) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountColdNamedChatOwner(HOST_ID, true);
      workspaceRpcTestState.methods.length = 0;

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      if (afterMatchingWindow) {
        act(() => {
          chatHarness
            .callbacks()
            .onWindowedSnapshot(
              poolWindowedSnapshot({ messageText: "Clicked owner's row" }),
            );
        });
        expect(screen.getByText("Clicked owner's row")).toBeTruthy();
        act(() => handle?.store.getState().retry());
        expect(chatHarness.streamCreations()).toBe(2);
        act(() =>
          chatHarness.callbacks().onConnectionStatus("open", null, null, null),
        );
      }

      act(() => {
        chatHarness.callbacks().onWindowedSnapshot(
          poolWindowedSnapshot({
            ownerUserId: "other-owner",
            messageText: "Other owner's row must stay hidden",
          }),
        );
      });
      expect(
        screen.getByText("This agent could not be identified"),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "Another agent in this task shares this one's id, so it could not be opened safely. Try opening it from the list again.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText("Other owner's row must stay hidden"),
      ).toBeNull();
      expect(handle?.store.getState()).toMatchObject({
        connectionStatus: "closed",
        snapshotLoaded: false,
        poolChatIdentityMismatch: true,
      });
      expect(workspaceRpcTestState.methods).not.toContain(
        "epic.resolveCloudChatHead",
      );
    },
  );

  it.each([
    ["another access owner", "other-owner", "owner-1", CHAT_ARTIFACT.id],
    ["another head owner", "owner-1", "other-owner", CHAT_ARTIFACT.id],
    ["another head chat", "owner-1", "owner-1", "other-chat"],
  ] as const)(
    "keeps an admitted untagged sibling in place when an older pool answers for %s",
    async (_case, accessOwner, headOwner, headId) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountColdNamedChatOwner(HOST_ID, true);
      const ownerUserId = "owner-1";
      const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
      const tabId = "confirmed-chat-siblings";
      const sibling = {
        ...CHAT_ARTIFACT,
        instanceId: "tagged-confirmed-sibling",
        ownerUserId,
      };
      const canvas = useEpicCanvasStore.getState();
      canvas.openEpicTabWithId(tabId, EPIC_ID, "Chat task");
      canvas.ensureEmptyPaneInTab(tabId);
      const paneId =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
      if (paneId === undefined || paneId === null)
        throw new Error("missing pane");
      const place = (node: typeof CHAT_ARTIFACT) =>
        useEpicCanvasStore
          .getState()
          .placeTileInPaneFromSource(tabId, paneId, node, {
            mode: "permanent",
            index: null,
            source: "direct_ui",
            authority: undefined,
          }).placement;
      const ordinaryPlacement = place(CHAT_ARTIFACT);
      if (ordinaryPlacement.kind !== "created")
        throw new Error("missing ordinary tile");
      const ordinary = {
        ...CHAT_ARTIFACT,
        instanceId: ordinaryPlacement.instanceId,
      };
      const siblingTabId = "confirmed-chat-tagged-sibling";
      canvas.openEpicTabWithId(siblingTabId, EPIC_ID, "Other header");
      canvas.ensureEmptyPaneInTab(siblingTabId);
      const siblingPane =
        useEpicCanvasStore.getState().canvasByTabId[siblingTabId]?.activePaneId;
      if (siblingPane === undefined || siblingPane === null)
        throw new Error("missing sibling pane");
      const siblingPlacement = useEpicCanvasStore
        .getState()
        .placeTileInPaneFromSource(siblingTabId, siblingPane, sibling, {
          mode: "background",
          index: null,
          source: "direct_ui",
          authority: undefined,
        }).placement;
      if (siblingPlacement.kind !== "created")
        throw new Error("missing tagged tile");
      const tagged = { ...sibling, instanceId: siblingPlacement.instanceId };
      function AdmittedCopy({
        node,
        ownerTag,
      }: {
        readonly node: typeof CHAT_ARTIFACT;
        readonly ownerTag: string | undefined;
      }) {
        useChatTileCopySurface({
          ...address,
          instanceId: node.instanceId,
          ownerTag,
          enabled: true,
          hidden: false,
          ref: makePublishedChatTileRef({
            taskId: EPIC_ID,
            chatId: node.id,
            ownerUserId,
            ownerHostId: HOST_ID,
            hostId: HOST_ID,
            name: node.name,
          }),
        });
        return null;
      }
      onTestFinished(() => {
        __resetChatOpenExpectationsForTests();
        useEpicCanvasStore.getState().discardTabState(tabId);
        useEpicCanvasStore.getState().discardTabState(siblingTabId);
      });
      const proof = render(
        <>
          <AdmittedCopy node={ordinary} ownerTag={undefined} />
          <AdmittedCopy node={tagged} ownerTag={ownerUserId} />
        </>,
      );
      const filed = installChatOpenExpectation(
        address,
        { ownerUserId, publicId: null },
        "Agent",
      );
      if (filed.kind !== "filed")
        throw new Error("the members were not admitted");
      markChatOpenExpectationChecked(address, filed.token);
      reissueCheckedChatOpenExpectation(address, filed.token);
      proof.unmount();

      const queryClient = createAppQueryClient();
      onTestFinished(() => queryClient.clear());
      const prewarm = render(
        chatTileProviders(
          queryClient,
          <PaneVisibilityContext.Provider value>
            <ChatStreamPrewarm
              epicId={EPIC_ID}
              tabId={tabId}
              snapshotLoaded={false}
            />
          </PaneVisibilityContext.Provider>,
          HOST_ID,
        ),
      );
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(0);
      prewarm.unmount();
      render(chatTileTestTree(queryClient, true, ordinary));
      await advanceLegendListTime(0);
      expect(
        __getChatSessionRegistryForTests()
          .listHandles()
          .map((handle) => handle.servingHostId),
      ).toEqual([POOL_HOST_ID]);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onPoolStreamHandshake?.(
          new Map([["chat.subscribe", { major: 1, minor: 48 }]]),
        );
        callbacks.onConnectionStatus("open", null, null, null);
        const frame = poolWindowedSnapshot({
          ownerUserId: headOwner,
          messageText: "Other owner's checked-member message",
        });
        callbacks.onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, id: headId },
            access: { ...frame.snapshot.access, ownerUserId: accessOwner },
          },
        });
      });

      expect(
        screen.queryByText("Other owner's checked-member message"),
      ).toBeNull();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(screen.queryByTestId("queued-message-list")).toBeNull();
      expect(
        screen.getByText("This agent could not be identified"),
      ).toBeTruthy();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          ordinary.instanceId
        ],
      ).toEqual(ordinary);
      expect(
        useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
          ?.tilesByInstanceId[tagged.instanceId],
      ).toEqual(tagged);
    },
  );

  it("reads the same pool head after the current owner host transfers", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    // The transfer moves the chat to HOST_ID without rewriting its captured
    // head. The pool builds chat.hostId from that old head, even on this bind.
    const headBeforeTransfer = poolWindowedSnapshot({
      hostId: "captured-on-source-host",
      messageText: "Transcript from before transfer",
    });
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool?.poolOwnerUserId).toBe("owner-1");
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(headBeforeTransfer);
    });
    expect(screen.getByText("Transcript from before transfer")).toBeTruthy();
  });

  it("starts a new wait when the tile is handed another chat (G2)", async () => {
    // `ChatTile` is keyed by the chat, so the wait - like everything else it
    // decides once per mount - belongs to one chat.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await advanceLegendListTime(0);
    const began = Number(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    );

    await advanceLegendListTime(5_000);
    rendered.rerender(
      chatTileTestTree(queryClient, true, { ...CHAT_ARTIFACT, id: "chat-2" }),
    );
    await advanceLegendListTime(0);

    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-2")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began + 5_000);
  });

  function renderWaitingChat(
    node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
  ) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    onTestFinished(() => client.clear());
    function Panel() {
      return (
        <span>
          {useFirstChatPending(EPIC_ID, "tab-test")
            ? "waiting panel"
            : "released panel"}
        </span>
      );
    }
    render(
      <>
        <Panel />
        <FirstChatScope epicId={EPIC_ID} tabId="tab-test" enabled>
          <FirstChatPane tile={node} paneId="p" engaged />
        </FirstChatScope>
        {chatTileProviders(
          client,
          <FirstChatSurface instanceId={CHAT_ARTIFACT.instanceId}>
            <ChatTile
              node={node}
              viewTabId={CHAT_TILE_TAB_ID}
              tileId="pane-test"
              isActive
            />
          </FirstChatSurface>,
          HOST_ID,
        )}
      </>,
    );
  }

  it("uncovers a measuring pool snapshot only when the original computer Retry is visible", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const address = { hostId: HOST_ID, epicId: EPIC_ID };
    onTestFinished(resetHostOlderThanDataRefusalsForTests);
    renderWaitingChat({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const snapshot = poolWindowedSnapshot(undefined);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    act(() => {
      recordHostOlderThanDataRefusal({
        ...address,
        hostVersion: coldHostEntry.version ?? null,
        now: Date.now(),
      });
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness.callbacks().onWindowedSnapshot(snapshot);
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("waiting panel")).toBeTruthy();
    act(() => {
      clearHostOlderThanDataRefusal(address);
    });
    await advanceLegendListTime(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByText("released panel")).toBeTruthy();
  });

  it("uncovers the offline banner when the host stops after the snapshot but before the controls", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "Office Mac",
        kind: "remote",
        websocketUrl: "wss://office.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    poolChatRoutingTestState.authority = authority;
    renderWaitingChat(CHAT_ARTIFACT);
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile-preparing");
    expect(screen.getByText("waiting panel")).toBeTruthy();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("closed", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("chat-dead-tile-chat-1").textContent).toContain(
      "Office Mac",
    );
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
    expect(screen.getByText("released panel")).toBeTruthy();
    expect(screen.getByTestId("chat-tile").hasAttribute("inert")).toBe(true);
  });

  it("names the offline host in the Clone banner over a transcript that has already loaded", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "Office Mac",
        kind: "remote",
        websocketUrl: "wss://office.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    mountColdNamedChatOwner(HOST_ID, true);
    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    });

    // The snapshot has landed, so the pre-content body is gone and the banner
    // is the only sentence left that says why the host cannot be reached.
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    const banner = screen.getByTestId("chat-dead-tile-chat-1");
    expect(banner.textContent).toContain('while "Office Mac" is offline');
  });

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", SEED],
  ] as const)(
    "says a stopping sandbox's own line, never the dead-host body, %s",
    async (_case, seed) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      mountColdNamedChatOwner(HOST_ID, true);
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "stopping",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Stopping e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(document.body.textContent).not.toContain("offline");
    },
  );

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", SEED],
  ] as const)(
    "says a starting sandbox's own line alone, never the host-starting banner, %s",
    async (_case, seed) => {
      // An answered, empty directory: the host reads as starting.
      directoryListTestState.entries = [];
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "starting",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Starting e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(screen.queryByTestId("chat-host-starting-chat-1")).toBeNull();
      expect(document.body.textContent).not.toContain("Waiting for the host");
    },
  );

  it.each(["owner", "viewer"] as const)(
    "says a destroyed sandbox's end in one line, with its actions and no composer, to the %s",
    async (access) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      mountColdNamedChatOwner(HOST_ID, true);
      taskSandboxTestState.task = {
        kind: "ended",
        ended: {
          name: "e2e-sbx-p1",
          end: {
            state: "destroyed",
            destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      };
      chatHarness.teardown();
      chatHarness.install(access, []);
      const cloneOffer = vi.spyOn(chatCloneModule, "useChatCloneOnHostSwitch");
      onTestFinished(() => cloneOffer.mockRestore());
      const openedOwner = "opened-sandbox-owner";
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: openedOwner });
      await advanceLegendListTime(0);
      await waitFor(() => {
        expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
      });

      expect(
        screen.getAllByText(
          "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.",
        ),
      ).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Clone" })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Details" })).toHaveLength(
        1,
      );
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(screen.queryByText(/Read-only viewer/)).toBeNull();
      expect(cloneOffer).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: HOST_ID,
          sourceOwnerUserId: openedOwner,
        }),
      );
    },
  );

  it("escalates at once when Try again's redial cannot start, because nothing retries a closed store (G2)", async () => {
    poolChatRoutingTestState.authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    // Three refusals from a host that is up bring the buttons early.
    act(() => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        chatHarness.callbacks().onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "SESSION_CLOSED",
            reason: "SESSION_CLOSED: chat session is closing",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
          null,
        );
      }
    });
    const body = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(body.getAttribute("data-arm")).toBe("taking-too-long");
    expect(body.getAttribute("data-error-code")).toBe("SESSION_CLOSED");

    // `retry()` restores `closed` when its stream factory throws, and rethrows.
    __setChatStreamClientFactoryForTests(() => {
      throw new Error("durable wiring failed");
    });
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    act(() => {
      expect(() => handle.store.getState().retryFromUser()).toThrow(
        "durable wiring failed",
      );
    });

    const stalled = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(stalled.getAttribute("data-arm")).toBe("taking-too-long");
    expect(
      within(stalled).getByText(/^The connection to .+ was lost\.$/),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("chat-tile-pre-content-chat-1-spinner"),
    ).toBeNull();
    expect(
      within(stalled).getByRole("button", { name: "Try again" }),
    ).not.toBeNull();
  });

  it("keeps a cold sidebar-opened chat in one loading state until its first snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installDeferred();

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    await waitForChatTileLoaded();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  it("renders host chat content and sends through chat.subscribe", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByText("Host chat content")).not.toBeNull();

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(false);

    fireEvent.click(sendButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("shows team member and former-member names and pictures on chat rows", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    teamDirectoryPeople.set("team-member", {
      displayName: "Team Directory Member",
      avatarUrl: "https://images.example.test/chat-team-member.png",
    });
    teamDirectoryPeople.set("former-member", {
      displayName: "Former Directory Member",
      avatarUrl: "https://images.example.test/chat-former-member.png",
    });

    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "team-member-row",
            { type: "user", userId: "team-member" },
            "Team member chat row",
          ),
          userSenderMessage(
            "former-member-row",
            { type: "user", userId: "former-member" },
            "Former member chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("Team Directory Member")).not.toBeNull();
    expect(await screen.findByText("Former Directory Member")).not.toBeNull();
    await waitFor(() => {
      const pictures = screen
        .getAllByTestId("person-avatar")
        .map((avatar) => avatar.querySelector("img")?.getAttribute("src"));
      expect(pictures).toContain(
        "https://images.example.test/chat-team-member.png",
      );
      expect(pictures).toContain(
        "https://images.example.test/chat-former-member.png",
      );
    });
    expect(screen.queryByText("team-member", { exact: true })).toBeNull();
    expect(screen.queryByText("former-member", { exact: true })).toBeNull();
  });

  it("retains same-viewer sender names on transient failure and hides them on refusal", async () => {
    const queryClient = await renderChatTileWithAccountACollaborator();
    const accountAKey = epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, "owner-1");

    act(() => {
      publishCollaboratorQueryError(
        queryClient,
        "owner-1",
        "E_CLOUD_REQUEST_REFUSED",
      );
    });
    await waitFor(() => {
      expect(queryClient.getQueryState(accountAKey)?.error).toMatchObject({
        code: "E_CLOUD_REQUEST_REFUSED",
      });
      expect(screen.getByText("Grace account A")).not.toBeNull();
    });

    act(() => {
      publishCollaboratorQueryError(queryClient, "owner-1", "FORBIDDEN");
    });
    expect(queryClient.getQueryState(accountAKey)?.error).toMatchObject({
      code: "FORBIDDEN",
    });
    await waitFor(() => {
      expect(screen.queryByText("Grace account A")).toBeNull();
      expect(screen.getByText("sender-collaborator")).not.toBeNull();
    });
  });

  it("switches chat sender names to the new viewer's cached collaborators", async () => {
    const queryClient = await renderChatTileWithAccountACollaborator();
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "owner-2",
          userName: "Second viewer",
          email: "owner-2@example.com",
        },
        contextMetadata: { userId: "owner-2", username: "owner-2" },
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("Grace account A")).toBeNull();
      expect(screen.getByText("sender-collaborator")).not.toBeNull();
    });
    act(() => {
      queryClient.setQueryData(
        epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, "owner-2"),
        collaboratorResponse(
          "Grace account B",
          "https://images.example.test/grace-account-b.png",
        ),
      );
    });
    await screen.findByText("Grace account B");
  });

  it("keeps the viewer at You without a picture and keeps an agent sender's label", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "agent-row",
            {
              type: "agent",
              harnessId: "codex",
              agentId: "codex",
              displayName: "Codex",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            "Agent chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("You")).not.toBeNull();
    expect(screen.getByText("Codex")).not.toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
  });

  it("shows only the timestamp on a system sender row", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "system-row",
            { type: "user", userId: "system" },
            "System status row",
          ),
        ],
        activeTurn: null,
      });
    });

    const systemText = await screen.findByText("System status row");
    const systemRow = systemText.closest('[class~="group/message"]');
    if (!(systemRow instanceof HTMLElement)) {
      throw new Error("expected the system sender row");
    }
    expect(within(systemRow).queryByText("system", { exact: true })).toBeNull();
    expect(within(systemRow).queryByTestId("person-avatar")).toBeNull();
    const stamp = within(systemRow).getByTestId("chat-message-timestamp");
    expect(stamp.closest("span.text-overline")?.textContent).not.toContain(
      " · ",
    );
  });

  it.each([
    ["a personal computer's", { kind: "user", id: "owner-1" } as const],
    [
      "a team computer's",
      { kind: "team", id: "team-1", name: "Team" } as const,
    ],
  ])(
    "draws no Started by strip on %s chat, whoever started it",
    async (_computer, owner) => {
      installHostDirectory([{ ...remoteEntry(HOST_ID, null), owner }]);
      onTestFinished(resetHostConnectionRegistryForTest);
      teamDirectoryPeople.set("u-priya", {
        displayName: "Priya",
        avatarUrl: "https://images.example.test/priya.png",
      });
      renderChatTile();
      await waitForChatTileLoaded();

      for (const starter of ["u-priya", "u-gone", "system", null]) {
        publishChatStarter(starter);

        expect(
          screen.queryByTestId(`chat-started-by-${CHAT_ARTIFACT.id}`),
        ).toBeNull();
        expect(screen.queryByText(/Started by/u)).toBeNull();
      }
    },
  );

  it("keeps a resting copy sendable without serving-host workspace access", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    expect(workspaceSelectorTestState.hostIds).toContain(HOST_ID);
    expect(workspaceSelectorTestState.ownerIds).toContain(CHAT_ARTIFACT.id);
    await waitFor(() => {
      expect(workspaceRpcTestState.methods).toContain(
        "worktree.listBindingsForEpic",
      );
      expect(workspaceRpcTestState.methods).toContain("worktree.getBinding");
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();

    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };
    renderRestingCopy(handle, READ_ON_ITS_HOST);

    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
    });
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(workspaceSelectorTestState.hostIds).toEqual([]);
    expect(workspaceSelectorTestState.ownerIds).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    expect(workspaceRpcTestState.methods).not.toContain("worktree.getBinding");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    fireEvent.click(sendButton);

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it("closes a resting copy's composer, read from the pool, while its chat is being updated on its own host", async () => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null || epic === null) {
      throw new Error("expected the live chat and task sessions");
    }
    liveTile.unmount();
    sandboxCatalogueTestState.catalogue = {
      providers: [],
      offeredAgents: ["codex"],
    };
    publishChatStarter(null);
    act(() => {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "historical", historical: { state: "updating" } },
        accessVerdict: { kind: "refused", code: "updating" },
        publication: {
          kind: "owed",
          reason: "unlabelled-in-cloud",
          disposition: "retryable",
        },
      });
    });

    renderRestingCopy(handle, {
      tabHostId: POOL_HOST_ID,
      ownerHostId: HOST_ID,
    });

    expect(
      await screen.findByText(
        "This bot is read-only until its update finishes.",
      ),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  /** A chat that changed `src/a.ts`, its live tile gone, with a tab to open into. */
  async function chatWithChangedFile(tabId: string) {
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage()],
        accumulatedFileChanges: [
          {
            filePath: "src/a.ts",
            operation: "edit",
            diffSource: "snapshot",
            beforeContent: "const a = 1;\n",
            afterContent: "const a = 2;\n",
            reason: "snapshot",
            undoable: true,
            artifact: null,
          },
        ],
        activeTurn: null,
      });
    });
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();
    useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    return handle;
  }

  function openedSnapshotDiffs(tabId: string) {
    return Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    ).filter((node) => node?.type === "snapshot-diff");
  }

  it("opens a resting copy's diff, read from the pool, keeping the host its chat lives on", async () => {
    const tabId = "tab-resting-copy-test";
    const handle = await chatWithChangedFile(tabId);

    renderRestingCopy(handle, {
      tabHostId: POOL_HOST_ID,
      ownerHostId: HOST_ID,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Review all changes" }),
    );

    expect(openedSnapshotDiffs(tabId)).toMatchObject([
      { hostId: POOL_HOST_ID, chatHostId: HOST_ID },
    ]);
  });

  it.each([
    { control: "changed file", name: "src/a.ts" },
    { control: "Review all", name: "Review all changes" },
  ])(
    "drags a resting copy's $control as the tile a click on it opens",
    async ({ name }) => {
      const tabId = "tab-resting-copy-test";
      const handle = await chatWithChangedFile(tabId);
      const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
      render(
        <DragSurface onDrag={onDrag}>
          {restingCopyTestTree(handle, {
            tabHostId: POOL_HOST_ID,
            ownerHostId: HOST_ID,
          })}
        </DragSurface>,
      );
      fireEvent.click(await screen.findByTestId("accumulated-changes-summary"));
      const control = screen.getByRole("button", { name });

      dragWithMouse(control, document.body);
      fireEvent.click(control);

      const opened = openedSnapshotDiffs(tabId);
      expect(opened).toMatchObject([
        { hostId: POOL_HOST_ID, chatHostId: HOST_ID },
      ]);
      // Opening mints the tab's own instance id, so only that may differ.
      const anyInstanceId: unknown = expect.any(String);
      expect(onDrag.mock.calls).toEqual([
        [
          {
            kind: DIFF_TILE_DND_TYPE,
            epicId: EPIC_ID,
            viewTabId: tabId,
            tile: { ...opened[0], instanceId: anyInstanceId },
          },
        ],
      ]);
    },
  );

  it.each([
    { role: "owner", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "stopped" },
    { role: "viewer", ownsChat: false, rest: "suspended" },
  ] as const)(
    "keeps the resting tile sendable only for the owner and limits sandbox actions for viewers ($role, owns chat: $ownsChat, $rest)",
    async ({ role, ownsChat, rest }) => {
      // The cards are rows of the transcript, which a task's top-level chat
      // draws in Detailed view (the shared cleanup switches it off).
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      if (!ownsChat) {
        useAuthStore.setState({
          profile: {
            userId: "guest",
            userName: "Guest",
            email: "guest@example.com",
          },
          contextMetadata: { userId: "guest", username: "Guest" },
        });
      }
      chatHarness.teardown();
      chatHarness.install(role, []);
      // The card and the dock row offer a sandbox's actions only once the
      // viewer's own list read has answered.
      poolChatRoutingTestState.directoryEnabled = true;
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [] },
      });
      onTestFinished(() => {
        listSandboxes.mockReset();
      });
      const madeByAgent = sandboxSummaryFixture({
        id: "box-made",
        hostId: "box-made-host",
        displayName: "box-made",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      });
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        }),
        madeByAgent,
      ];
      sandboxCatalogueTestState.catalogue = {
        providers: [],
      };
      renderChatTile();
      await waitForChatTileLoaded();

      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state: rest,
        }),
        madeByAgent,
      ];
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: role,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(["box-made"]),
          ],
          activeTurn: null,
        });
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });

      await waitFor(() => {
        expect(
          screen.getAllByText(/resting-box is (suspended|stopped)/),
        ).toHaveLength(1);
      });
      // Only a tile with a message box says what typing does.
      expect(document.body.textContent.includes("when you type")).toBe(
        ownsChat,
      );
      if (ownsChat) {
        expect(document.body.textContent).toContain(
          rest === "suspended"
            ? "resting-box is suspended · resumes when you type"
            : "resting-box is stopped · starts from a cold boot when you type",
        );
      }
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(document.body.textContent).not.toContain(
        "No sandbox is running this agent",
      );
      expect(document.body.textContent).not.toContain("is offline");
      const offered =
        role === "owner"
          ? ["View usage for box-made", "Actions for box-made"]
          : ["View usage for box-made"];
      await expandDockSandboxes();
      await expandSandboxLine();
      await waitFor(() => {
        for (const surface of ["sandbox-tile", "chat-sandboxes-row"]) {
          expect(
            within(screen.getByTestId(surface))
              .getAllByRole("button")
              .map((button) => button.getAttribute("aria-label")),
          ).toEqual(offered);
        }
      });
      if (ownsChat) {
        expect(document.body.textContent).not.toContain("Read-only viewer");
        const send = screen.getByRole("button", { name: "Send" });
        if (!(send instanceof HTMLButtonElement)) {
          throw new Error("expected send button");
        }
        expect(send.disabled).toBe(false);
        onTestFinished(() => {
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
        });
        fireEvent.click(send);
        const pending = Object.values(
          usePendingSandboxSendStore.getState().sends,
        );
        expect(pending).toHaveLength(1);
        expect(pending[0]?.request).toMatchObject({
          kind: "message",
          chatId: CHAT_ARTIFACT.id,
          hostId: HOST_ID,
        });
        expect(chatHarness.sent).toHaveLength(0);
      } else {
        expect(screen.getByText("Read-only viewer.")).not.toBeNull();
        expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      }
    },
  );

  describe("over a sleeping sandbox the chat's creator sends from", () => {
    const CHAT_SENDS = () =>
      Object.values(usePendingSandboxSendStore.getState().sends);

    afterEach(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
    });

    /** The live tile with `messages`, awake; `fallAsleep` puts its sandbox to sleep. */
    async function liveTile(
      messages: ReadonlyArray<Message>,
      ownsChat: boolean,
    ) {
      if (!ownsChat) {
        useAuthStore.setState({
          profile: {
            userId: "guest",
            userName: "Guest",
            email: "guest@example.com",
          },
          contextMetadata: { userId: "guest", username: "Guest" },
        });
        chatHarness.teardown();
        chatHarness.install("viewer", []);
      }
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      const box = (state: "awake" | "suspended") => [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state,
        }),
      ];
      taskSandboxTestState.sandboxes = box("awake");
      renderChatTile();
      await waitForChatTileLoaded();
      const show = () => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: ownsChat ? "owner" : "viewer",
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages,
            activeTurn: null,
          });
        });
      };
      show();
      await settleLegendList();
      return {
        /** The sandbox is up again and the chat's own stream is back. */
        wake: async () => {
          taskSandboxTestState.sandboxes = box("awake");
          act(() => {
            chatHarness
              .callbacks()
              .onConnectionStatus("open", null, null, null);
            show();
          });
          await settleLegendList();
        },
        fallAsleep: async () => {
          taskSandboxTestState.sandboxes = box("suspended");
          act(() => {
            show();
            chatHarness
              .callbacks()
              .onConnectionStatus("reconnecting", null, null, null);
          });
          await waitFor(() =>
            expect(document.body.textContent).toContain(
              "resting-box is suspended",
            ),
          );
        },
      };
    }

    function offer(label: string): HTMLButtonElement {
      const button =
        label === "Implement"
          ? screen.getByRole("button", { name: "Implement" })
          : getButtonContainingText(label);
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected a button");
      }
      return button;
    }

    it("moves the chat by a pick in its message box, or by Change host under it", async () => {
      openMovedChatTab({
        tabId: CHAT_TILE_TAB_ID,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
      const tile = await liveTile([hostUserMessage()], true);
      await tile.fallAsleep();
      onTestFinished(() => {
        closeChangeHost(CHAT_TILE_TAB_ID);
        useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
      });

      await waitFor(() =>
        expect(workspaceSelectorTestState.moveToHost).not.toBeNull(),
      );
      act(() => workspaceSelectorTestState.moveToHost?.("host-next"));
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID],
      ).toMatchObject({
        chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
        pickedHostId: "host-next",
      });
      act(() => closeChangeHost(CHAT_TILE_TAB_ID));

      fireEvent.click(screen.getByRole("button", { name: "Change host" }));
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID],
      ).toMatchObject({
        chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
        pickedHostId: null,
      });
    });

    it("offers neither to someone who can't move the chat", async () => {
      const tile = await liveTile([hostUserMessage()], false);
      const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (epic === null) throw new Error("expected the task session");
      act(() => {
        epic.store.setState(({ chats }) => ({
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [CHAT_ARTIFACT.id]: {
                ...chats.byId[CHAT_ARTIFACT.id],
                ownedByViewer: false,
              },
            },
          },
        }));
      });
      workspaceSelectorTestState.moveToHost = null;
      await tile.fallAsleep();

      expect(workspaceSelectorTestState.moveToHost).toBeNull();
      expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
    });

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])("holds $offered as a sent message, once", async ({ label, plan }) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [
          hostUserMessage(),
          plan ? planAssistantMessage() : nextStepsAssistantMessage(),
        ],
        true,
      );
      await tile.fallAsleep();

      await waitFor(() => expect(offer(label).disabled).toBe(false));
      const button = offer(label);
      fireEvent.click(button);
      fireEvent.click(button);

      expect(CHAT_SENDS()).toHaveLength(1);
      expect(CHAT_SENDS()[0]?.request).toMatchObject({
        kind: "message",
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
      expect(chatHarness.sent).toHaveLength(0);
    });

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])(
      "starts the sandbox for $offered with a folder change staged, and holds nothing",
      async ({ label, plan }) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const tile = await liveTile(
          [
            hostUserMessage(),
            plan ? planAssistantMessage() : nextStepsAssistantMessage(),
          ],
          true,
        );
        stageChatWorktreeDraft("/wt/a");
        await tile.fallAsleep();
        await waitFor(() => expect(offer(label).disabled).toBe(false));
        vi.mocked(startSandboxWake).mockClear();
        vi.mocked(startSandboxWake).mockResolvedValueOnce(null);

        fireEvent.click(offer(label));

        expect(
          vi
            .mocked(startSandboxWake)
            .mock.calls.map((call) => [call[2], call[3]]),
        ).toEqual([[HOST_ID, "send"]]);
        expect(CHAT_SENDS()).toHaveLength(0);
        expect(chatHarness.sent).toHaveLength(0);
      },
    );

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])(
      "offers $offered to nobody who may not send there",
      async ({ label, plan }) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const tile = await liveTile(
          [
            hostUserMessage(),
            plan ? planAssistantMessage() : nextStepsAssistantMessage(),
          ],
          false,
        );
        await tile.fallAsleep();

        const button = offer(label);
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
        expect(CHAT_SENDS()).toHaveLength(0);
      },
    );

    it("offers no reaction while it sleeps", async () => {
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR },
          ],
        ]),
      );
      onTestFinished(resetNegotiatedStreamVersions);
      const tile = await liveTile([opening(), botSend()], true);
      // Tab draws the bubbles' actions.
      fireEvent.keyDown(window, { key: "Tab" });
      expect(screen.getByRole("button", { name: "React" })).toBeTruthy();

      await tile.fallAsleep();
      fireEvent.keyDown(window, { key: "Tab" });

      expect(screen.getAllByRole("button", { name: "Reply" })).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "React" })).toBeNull();
    });

    it("holds a setup card's ask with its log on this device, and asks no computer for it", async () => {
      installFreshIndexedDb();
      const askForFiles = vi.fn(() =>
        Promise.resolve({ missing: [], unread: [] }),
      );
      workspaceRpcTestState.answerFindFiles = askForFiles;
      onTestFinished(() => {
        workspaceRpcTestState.answerFindFiles = null;
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();

      fireEvent.click(getButtonContainingText("Ask with a file"));

      await expect(setupAsk.answer).resolves.toBe(true);
      expect(CHAT_SENDS()).toHaveLength(1);
      expect(
        messageFiles(CHAT_SENDS()[0].content).map(({ hash }) => hash),
      ).toEqual([SETUP_BUILD_LOG.hash]);
      expect(await readDeviceFile(SETUP_BUILD_LOG.hash)).toEqual(
        SETUP_BUILD_LOG_BYTES,
      );
      expect(askForFiles).not.toHaveBeenCalled();
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("checks another tab's waiting messages after a sleeping sandbox file is ready", async () => {
      installFreshIndexedDb();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();
      vi.mocked(startSandboxWake).mockClear();
      const before = toastTexts().length;

      fireEvent.click(getButtonContainingText("Ask with a file"));
      const release = await claimWaitingMessageInAnotherTab();

      await act(async () => {
        await expect(setupAsk.answer).resolves.toBe(false);
      });
      expect(CHAT_SENDS()).toHaveLength(0);
      expect(startSandboxWake).not.toHaveBeenCalled();
      expect(toastTexts().slice(before)).toEqual([]);
      expectNoticeUntilRelease(release);
    });

    it("says so when it does not hold a setup card's ask, as the chat holds a message already", async () => {
      installFreshIndexedDb();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();
      const ask = getButtonContainingText("Ask with a file");
      fireEvent.click(ask);
      const first = setupAsk.answer;
      fireEvent.click(ask);
      const toastsBefore = toastTexts().length;

      await expect(first).resolves.toBe(true);
      await expect(setupAsk.answer).resolves.toBe(false);
      expect(CHAT_SENDS()).toHaveLength(1);
      expect(toastTexts().slice(toastsBefore)).toEqual([
        "Message not sent. Try again.",
      ]);
    });

    it("holds no setup card's ask once the sign-in it was pressed under ended", async () => {
      installFreshIndexedDb();
      writePressTestState.takesSignIn = true;
      const { signInCurrent } = poolComposerActionsTestState.auth;
      signInCurrent.mockReturnValue(true);
      onTestFinished(() => {
        writePressTestState.takesSignIn = false;
        signInCurrent.mockReset();
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();
      fireEvent.click(getButtonContainingText("Ask with a file"));
      signInCurrent.mockReturnValue(false);

      await expect(setupAsk.answer).resolves.toBe(false);
      expect(CHAT_SENDS()).toHaveLength(0);
    });

    it("keeps a new draft behind this tab's own waiting message when its sandbox sleeps", async () => {
      const { authority, content } = await parkOnComputer(null, true);
      pasteComputerDraft("later draft");
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state: "suspended",
        }),
      ];
      await content("Cloud copy", false);
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      vi.mocked(startSandboxWake).mockClear();

      const notice = vi.spyOn(toast, "info");
      try {
        fireEvent.keyDown(screen.getByTestId("composer-editor"), {
          key: "Enter",
        });
        expect(await screen.findByText("Not sent. Try again.")).toBeTruthy();
        expect(notice).not.toHaveBeenCalled();
      } finally {
        notice.mockRestore();
      }
      expect(screen.queryByText(otherTabWaiting)).toBeNull();
      expect(chatDraftPlainText()).toBe("later draft");
      expect(CHAT_SENDS()).toHaveLength(0);
      expect(startSandboxWake).not.toHaveBeenCalled();
    });

    it("starts the sandbox for a Send with a folder change staged, and sends the text once from the next press", async () => {
      const text: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "move to the other folder" }],
          },
        ],
      };
      useComposerDraftStore.getState().setSnapshot(CHAT_ADDRESS, text, null);
      const tile = await liveTile([hostUserMessage()], true);
      stageChatWorktreeDraft("/wt/a");
      await tile.fallAsleep();
      vi.mocked(startSandboxWake).mockClear();
      vi.mocked(startSandboxWake).mockResolvedValueOnce(null);
      const send = await screen.findByRole("button", { name: "Send" });
      await waitFor(() => expect(send).toHaveProperty("disabled", false));

      fireEvent.click(send);

      expect(
        vi
          .mocked(startSandboxWake)
          .mock.calls.map((call) => [call[2], call[3]]),
      ).toEqual([[HOST_ID, "send"]]);
      expect(CHAT_SENDS()).toHaveLength(0);
      expect(chatHarness.sent).toHaveLength(0);
      expect(
        JSON.stringify(readComposerDraftSnapshot(CHAT_ADDRESS).content),
      ).toContain("move to the other folder");

      await tile.wake();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await settleLegendList();

      expect(chatHarness.sent).toHaveLength(1);
      expect(chatHarness.sent[0]).toMatchObject({
        kind: "send",
        worktreeIntent: { entries: [{ worktreePath: "/wt/a" }] },
      });
      expect(JSON.stringify(chatHarness.sent)).toContain(
        "move to the other folder",
      );
      expect(CHAT_SENDS()).toHaveLength(0);
    });

    it.each([
      { asks: "/btw", fileNames: [] },
      { asks: "/btw with a file", fileNames: ["a.csv"] },
    ])(
      "starts it for $asks and keeps the question in the box",
      async ({ fileNames }) => {
        const files = await Promise.all(fileNames.map(deviceFile));
        const askForFiles = vi.fn(() =>
          Promise.resolve({ missing: [], unread: [] }),
        );
        workspaceRpcTestState.answerFindFiles = askForFiles;
        onTestFinished(() => {
          workspaceRpcTestState.answerFindFiles = null;
        });
        const question: JsonContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "/btw why is it slow?" }],
            },
            ...(docOfDeviceFiles(files).content ?? []),
          ],
        };
        useComposerDraftStore
          .getState()
          .setSnapshot(CHAT_ADDRESS, question, null);
        const tile = await liveTile([hostUserMessage()], true);
        await tile.fallAsleep();
        vi.mocked(startSandboxWake).mockClear();
        vi.mocked(startSandboxWake).mockResolvedValueOnce(null);
        const send = await screen.findByRole("button", { name: "Send" });
        await waitFor(() => expect(send).toHaveProperty("disabled", false));
        const release = await claimWaitingMessageInAnotherTab();
        const draft = readComposerDraftSnapshot(CHAT_ADDRESS).content;
        fireEvent.keyDown(screen.getByTestId("composer-editor"), {
          key: "Enter",
        });
        await screen.findByText(otherTabWaiting);
        expect(startSandboxWake).not.toHaveBeenCalled();
        expect(readComposerDraftSnapshot(CHAT_ADDRESS).content).toEqual(draft);
        expectNoticeUntilRelease(release);

        fireEvent.click(send);
        await waitFor(() =>
          expect(
            vi
              .mocked(startSandboxWake)
              .mock.calls.map((call) => [call[2], call[3]]),
          ).toEqual([[HOST_ID, "send"]]),
        );
        expect(CHAT_SENDS()).toHaveLength(0);
        expect(chatHarness.sent).toHaveLength(0);
        expect(
          JSON.stringify(readComposerDraftSnapshot(CHAT_ADDRESS).content),
        ).toContain("/btw why is it slow?");
        expect(askForFiles).not.toHaveBeenCalled();
      },
    );
  });

  it("offers usage on created sandboxes to owners and viewers, with lifecycle menus only for owners", async () => {
    // The cards are rows of the transcript, which a task's top-level chat
    // draws in Detailed view (the shared cleanup switches it off).
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // The binding carries the sandbox verbs a Suspend is sent through. Its list
    // read has to answer, or a row reads as kept from before a failed one.
    poolChatRoutingTestState.directoryEnabled = true;
    const { listSandboxes, runSandboxVerb } = poolComposerActionsTestState.auth;
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    runSandboxVerb.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    // A failure's Details is drawn only while Settings can open.
    setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
    onTestFinished(() => {
      setSystemTabModalApi(null);
      listSandboxes.mockReset();
      runSandboxVerb.mockReset();
    });
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    const states = ["awake", "suspended", "stopped", "failed"] as const;
    taskSandboxTestState.sandboxes = states.map((state) =>
      sandboxSummaryFixture({
        id: `box-${state}`,
        displayName: `box-${state}`,
        state,
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      }),
    );
    const snapshotFor = (access: "owner" | "viewer"): void => {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(states.map((s) => `box-${s}`)),
          ],
          activeTurn: null,
        });
      });
    };
    const actionsOn = (testId: string): string[][] =>
      screen.getAllByTestId(testId).map((surface) =>
        within(surface)
          .queryAllByRole("button")
          .map(
            (button) => button.getAttribute("aria-label") ?? button.textContent,
          ),
      );
    type Offered = Record<(typeof states)[number], string[]>;
    const ownerActions: Offered = {
      awake: ["View usage for box-awake", "Actions for box-awake"],
      suspended: ["View usage for box-suspended", "Actions for box-suspended"],
      stopped: ["View usage for box-stopped", "Actions for box-stopped"],
      failed: ["View usage for box-failed", "Actions for box-failed"],
    };
    /** The cards come in call order; the dock's rows, made together, by id. */
    const expectOffered = (offered: Offered): void => {
      expect(actionsOn("sandbox-tile")).toEqual(
        states.map((state) => offered[state]),
      );
      expect(actionsOn("chat-sandboxes-row")).toEqual(
        states.toSorted().map((state) => offered[state]),
      );
    };
    const pressSuspend = async (): Promise<void> => {
      const [awakeCard] = screen.getAllByTestId("sandbox-tile");
      fireEvent.pointerDown(
        within(awakeCard).getByRole("button", {
          name: "Actions for box-awake",
        }),
        { button: 0 },
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
      await screen.findByTestId("sandbox-confirm-suspend");
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitForChatTileLoaded();
    snapshotFor("owner");
    await expandDockSandboxes();
    await expandSandboxLine();
    await waitFor(() => expectOffered(ownerActions));

    // A Suspend that fails leaves the owner its Retry and Details.
    await pressSuspend();
    fireEvent.click(
      within(screen.getByTestId("sandbox-confirm-suspend")).getByRole(
        "button",
        { name: "Suspend" },
      ),
    );
    const suspendFailed: Offered = {
      ...ownerActions,
      awake: [...ownerActions.awake, "Retry", "Details"],
    };
    await waitFor(() => expectOffered(suspendFailed));

    // The failure stays once the row is no longer awake, as in Settings.
    const listed = taskSandboxTestState.sandboxes;
    const listAnswers = async (rows: SandboxSummary[]): Promise<void> => {
      taskSandboxTestState.sandboxes = rows;
      await act(() =>
        queryClient.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
      );
    };
    await listAnswers(
      listed.map((row) =>
        row.id === "box-awake" ? { ...row, state: "suspended" } : row,
      ),
    );
    await waitFor(() =>
      expectOffered({
        ...ownerActions,
        awake: [
          "View usage for box-awake",
          "Actions for box-awake",
          "Retry",
          "Details",
        ],
      }),
    );
    const [suspendedCard] = screen.getAllByTestId("sandbox-tile");
    fireEvent.pointerDown(
      within(suspendedCard).getByRole("button", {
        name: "Actions for box-awake",
      }),
      { button: 0 },
    );
    expect(
      await screen.findByRole("menuitem", { name: "Resume" }),
    ).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" });
    await listAnswers(listed);
    await waitFor(() => expectOffered(suspendFailed));

    // An acting owner on a refused(agent) chat keeps sandbox lifecycle menus.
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
    await waitFor(() => expectOffered(suspendFailed));

    // The confirmation open and the failure showing, the access turns viewer.
    await pressSuspend();
    snapshotFor("viewer");
    await waitFor(() => {
      expect(screen.queryByTestId("sandbox-confirm-suspend")).toBeNull();
      expectOffered({
        awake: ["View usage for box-awake"],
        suspended: ["View usage for box-suspended"],
        stopped: ["View usage for box-stopped"],
        failed: ["View usage for box-failed"],
      });
    });
  });

  it("keeps created sandbox surfaces read-only until the host answers, retains lifecycle menus through reconnect and mid-stream unavailable verdicts, and removes them on ownership refusal", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    poolChatRoutingTestState.directoryEnabled = true;
    const { listSandboxes } = poolComposerActionsTestState.auth;
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    onTestFinished(() => {
      listSandboxes.mockReset();
    });
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        id: "box-1",
        displayName: "box-1",
        state: "awake",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      }),
    ];
    chatHarness.teardown();
    chatHarness.installDeferred();

    const emitSandboxSnapshot = (
      access: "owner" | "viewer",
      canAct: boolean,
      accessVerdict: ChatAccessVerdict,
    ): void => {
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access,
          canAct,
          accessVerdict,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(["box-1"]),
          ],
          activeTurn: null,
        });
      });
    };
    const changeAccess = (accessVerdict: ChatAccessVerdict): void => {
      act(() => {
        chatHarness.callbacks().onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "bot" },
          accessVerdict,
          publication: { kind: "published" },
        });
      });
    };
    const buttonsOn = (testId: string): string[] =>
      within(screen.getByTestId(testId))
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        );
    const expectSurfaces = (actions: ReadonlyArray<string>): void => {
      expect(buttonsOn("sandbox-tile")).toEqual(actions);
      expect(buttonsOn("chat-sandboxes-row")).toEqual(actions);
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });

    emitSandboxSnapshot("owner", false, { kind: "pending" });
    await waitForChatTileLoaded();
    await expandDockSandboxes();
    await expandSandboxLine();
    await waitFor(() => expectSurfaces(["View usage for box-1"]));

    changeAccess({ kind: "allowed" });
    await waitFor(() =>
      expectSurfaces(["View usage for box-1", "Actions for box-1"]),
    );

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    emitSandboxSnapshot("owner", false, { kind: "pending" });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    changeAccess({ kind: "unavailable", reason: "task-role-unconfirmed" });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    changeAccess({ kind: "refused", code: "not-owner" });
    await waitFor(() => expectSurfaces(["View usage for box-1"]));
  });

  it("keeps an unconfirmed send and its delivery check beside a resting sandbox footer", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };
    renderChatTile();
    await waitForChatTileLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected the live chat handle");
    // The deadline's local fact belongs to a real dispatched, unanswered send.
    act(() =>
      handle.store.setState({
        unconfirmedSendActionIds: new Set([frame.clientActionId]),
      }),
    );

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );

    await waitFor(() =>
      expect(
        screen.getAllByText(/resting-box is suspended · resumes when you type/),
      ).toHaveLength(1),
    );
    expect(
      screen.getByTestId("chat-composer-delivery-unconfirmed").textContent,
    ).toContain("Delivery not confirmed");
    expect(screen.getByRole("button", { name: "Check delivery" })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_001);
    });
    vi.useRealTimers();
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("lets a sandbox state explain a dead lease before the first snapshot, even while the directory says reachable", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "stopping-box",
        kind: "remote",
        websocketUrl: "wss://sbx.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    mountColdNamedChatOwner(HOST_ID, true);
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await advanceLegendListTime(0);

    expect(
      screen.getAllByText("stopping-box is running, but Traycer can’t connect"),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "stopped",
      }),
    ];
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    await waitFor(() => {
      expect(screen.getAllByText(/stopping-box is stopped/)).toHaveLength(1);
    });
    expect(document.body.textContent).not.toContain("when you type");
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByText(/isn't available/)).toBeNull();
  });

  it("offers Change host and Details, and no wake, over a resting sandbox while the person's own environment is not known", async () => {
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });

    await waitFor(() => {
      expect(document.body.textContent).toContain("resting-box is suspended");
    });
    expect(document.body.textContent).not.toContain("when you type");
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request?.sandboxId).toBe(
      taskSandboxTestState.sandboxes[0].id,
    );
  });

  it("keeps an ordinary host's composer sendable during the reconnect delay", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    renderChatTile();
    await waitForChatTileLoaded();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    const send = screen.getByRole("button", { name: "Send" });
    if (!(send instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(send.disabled).toBe(false);
    expect(send.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_001);
    });
    vi.useRealTimers();
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain(
      "Reconnecting. Your messages go out when the connection is back.",
    );
  });

  it("sends from a resting chat's live tile whose host can't answer for its workspace folders", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();
    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };

    renderServedAtRest(handle);

    // A hint leaves the button focusable and marks it `aria-disabled` instead.
    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it("never says a published copy is reconnecting: its stream is closed for good, not down", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderRestingCopy(
      createPublishedChatSessionHandle({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: "owner-1",
        title: CHAT_ARTIFACT.name,
        createdAt: 1,
        updatedAt: 1,
        conversion: convertReplicaChat([], []),
      }),
      READ_ON_ITS_HOST,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_001);
    });
    vi.useRealTimers();
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("heads another person's published copy with no thread header when a thread of the task has its chat id", async () => {
    const handle = createPublishedChatSessionHandle({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "someone-else",
      title: CHAT_ARTIFACT.name,
      createdAt: 1,
      updatedAt: 1,
      conversion: convertReplicaChat([], []),
    });
    act(() => {
      handle.store.setState({
        access: { role: "owner", ownerUserId: "someone-else", canAct: false },
        worktreeBinding: null,
        missingWorktreePaths: ["/Users/test/project"],
      });
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <ChatTileSessionView
          handle={handle}
          node={CHAT_ARTIFACT}
          viewTabId="tab-copy-thread-test"
          tileId="pane-copy-thread-test"
          isActive
          currentEpicId={EPIC_ID}
          ownerHostId={HOST_ID}
          ownerUserId="someone-else"
          restingSandbox={RESTING_COPY_SANDBOX}
          sandboxLine={null}
          readOnlyNotice={null}
          isLiveSession={false}
          preContent={null}
        />,
        HOST_ID,
      ),
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    });
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (epic === null) throw new Error("expected the task session");
    // The task's own thread, by the same chat id and on the same computer.
    const thread = chatProjection(CHAT_ARTIFACT.id, {
      hostId: HOST_ID,
      userId: "owner-1",
      chatKind: "thread",
      threadOf: "bot-of-the-thread",
    });
    act(() => {
      epic.store.setState({
        chats: { allIds: [thread.id], byId: { [thread.id]: thread } },
      });
    });

    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });

  it("sends no pick made over a resting copy while live settings persist", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    const liveComposer = getFocusedComposerControls();
    if (liveComposer === null) {
      throw new Error("expected live composer controls");
    }
    act(() => liveComposer.controls.setPermission("supervised"));
    await waitFor(() => {
      expect(workspaceRpcTestState.settingsWrites).toContainEqual({
        hostId: HOST_ID,
        chatId: CHAT_ARTIFACT.id,
      });
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "supervised",
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    liveTile.unmount();

    renderRestingCopy(handle, READ_ON_ITS_HOST);

    await waitFor(() => expect(getFocusedComposerControls()).not.toBeNull());

    const copyComposer = getFocusedComposerControls();
    if (copyComposer === null) {
      throw new Error("expected resting-copy composer controls");
    }
    act(() => copyComposer.controls.setPermission("auto_accept_edits"));
    expect(queryButtonByAriaLabel("Auto-accept edits")).not.toBeNull();
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "supervised",
    });
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toMatchObject({ permissionMode: "auto_accept_edits" });
    expect(__chainCountForTests()).toBe(0);
    expect(workspaceRpcTestState.settingsWrites).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "epic.updateChatRunSettings",
    );
  });

  /**
   * Cross-tile transcript jumps (the communication-graph timeline parks one,
   * this tile performs it).
   *
   * The load-bearing case is a WARM tile: the graph stream and the chat stream
   * are independent, so the timeline routinely exposes a row before this tile's
   * own transcript has it. Consuming the request then would burn it - the
   * transcript marks the request handled and only afterwards finds it has no
   * index entry - and the row would arrive with nothing left parked.
   */
  it("holds a parked transcript jump until its target message streams in", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "message",
          // A2A rows anchor on the DELIVERED message, which reaches the receiving
          // chat as a user row - and user rows are the ones keyed by `messageId`.
          messageId: DELIVERED_A2A_MESSAGE_ID,
        },
      });
    });

    // Warm tile, target absent: the request must SURVIVE, not be swallowed.
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        CHAT_ARTIFACT.instanceId
      ],
    ).not.toBeUndefined();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
  });

  it("drops a pending jump when the same tile starts drawing another public chat", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (epic === null) throw new Error("expected the tile's task");
    const original = chatStarterRecord(null);
    const requests = useChatTranscriptJumpStore;
    act(() => {
      epic.store.getState().applyChatRecordRefs(
        [
          { ...original, publicId: "agt-original" },
          {
            ...original,
            ownerUserId: "another-owner",
            publicId: "agt-namesake",
          },
        ],
        null,
        true,
        "owner-1",
      );
      requests.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: "agt-original",
        target: { kind: "message", messageId: DELIVERED_A2A_MESSAGE_ID },
      });
    });
    expect(
      requests.getState().requestsByTileId[CHAT_ARTIFACT.instanceId]?.publicId,
    ).toBe("agt-original");

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        chatRecordOwnerUserId: "another-owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();
    expect(
      requests.getState().requestsByTileId[CHAT_ARTIFACT.instanceId],
    ).toBeUndefined();
    expect(
      document.querySelector(
        `[data-message-id="${DELIVERED_A2A_MESSAGE_ID}"][data-navigation-highlighted="true"]`,
      ),
    ).toBeNull();
  });

  it("lets a newer minimap jump retire a cold request before its row arrives", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const requests = useChatTranscriptJumpStore;
    act(() => {
      requests.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: { kind: "message", messageId: DELIVERED_A2A_MESSAGE_ID },
      });
    });
    expect(
      requests.getState().requestsByTileId[CHAT_ARTIFACT.instanceId],
    ).toBeDefined();
    fireEvent.keyDown(screen.getByTestId("chat-turn-minimap-hit-strip"), {
      key: "Enter",
    });
    expect(
      requests.getState().requestsByTileId[CHAT_ARTIFACT.instanceId],
    ).toBeUndefined();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();
    expect(
      document.querySelector(
        `[data-message-id="${DELIVERED_A2A_MESSAGE_ID}"][data-navigation-highlighted="true"]`,
      ),
    ).toBeNull();
  });

  it("consumes an end jump without waiting for a transcript row", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: { kind: "end" },
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
  });

  /**
   * Find in one tile navigates THAT tile to an older hit through this same
   * jump. The chat can be open in a second tile (`duplicateTab`), which must
   * neither move nor swallow a jump addressed to the other.
   */
  it("leaves a jump addressed to another tile of the same chat to that tile", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: "inst-chat-2",
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: { kind: "end" },
      });
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId["inst-chat-2"],
    ).toBeDefined();

    // The same wait is enough for this tile to act on its own jump.
    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "end",
        },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        CHAT_ARTIFACT.instanceId
      ],
    ).toBeUndefined();
  });

  it("resolves a durable assistant message id to its projected transcript row", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "message",
          // Notification rows persist the protocol message id. Assistant
          // transcript rows are keyed by turn (`assistant:<turnId>`), so the
          // jump must resolve through ChatMessageModel.persistentMessageId.
          messageId: "next-steps-msg",
        },
      });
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

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-next-steps"]'),
    ).not.toBeNull();
  });

  /**
   * History's own case: a hit names the record it matched, and a turn folded
   * from several records renders under the LAST one's id. A hit on an earlier
   * record named no row, so the jump stayed parked until its TTL dropped it.
   */
  it("resolves an earlier record of a turn folded from several records", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "message",
          messageId: "folded-first",
        },
      });
    });

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [
          hostUserMessage(),
          foldedTurnRecord("folded-first", 2),
          foldedTurnRecord("folded-last", 3),
        ],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-folded"]'),
    ).not.toBeNull();
  });

  it("lands an event jump on the exact inline queued-preparation failure", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "event",
          eventId: "queued-preparation-failure",
        },
      });
    });

    const failure = {
      eventId: "queued-preparation-failure",
      type: "send.failed",
      timestamp: 2_000,
      clientActionId: null,
      actor: null,
      message: "The queued prompt could not be prepared.",
      turnId: null,
      messageId: null,
      queueItemId: "queue-item-1",
      approvalId: null,
      blockId: null,
      severity: "warning",
      metadata: {
        code: "QUEUED_PROMPT_PREPARATION_FAILED",
        notificationAnchor: true,
      },
    } satisfies ChatEvent;
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        events: [failure],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
    // A bot's conversation folds the failure's own words under Details.
    const failureRow = document.querySelector<HTMLElement>(
      `[data-message-id="${chatTranscriptEventRowId(failure.eventId)}"]`,
    );
    if (failureRow === null) {
      throw new Error("expected the failure's own row");
    }
    fireEvent.click(
      within(failureRow).getByRole("button", { name: "Details" }),
    );
    expect(
      within(failureRow).getByText("The queued prompt could not be prepared."),
    ).not.toBeNull();
  });

  it("expands the target card once a parked block jump resolves", async () => {
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "block",
          blockId: "next-steps-block",
        },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    // Nothing opened yet - the block's message has not arrived.
    expect(
      useToolOpenStore
        .getState()
        .openIds.has(
          scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
        ),
    ).toBe(false);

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

    // The scroll path ran: landing on a card expands it.
    await waitFor(() => {
      expect(
        useToolOpenStore
          .getState()
          .openIds.has(
            scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
          ),
      ).toBe(true);
    });
  });

  it("lands a request jump on the card of the open request it names", async () => {
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "request",
          requestId: "request-1",
        },
      });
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
    await act(async () => {
      await Promise.resolve();
    });
    // The card's row is here, but nothing says yet that it is the request's.
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        CHAT_ARTIFACT.instanceId
      ],
    ).not.toBeUndefined();

    act(() => {
      chatHarness.callbacks().onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        request: {
          kind: "secret",
          id: "request-1",
          blockId: "next-steps-block",
          responders: "owner",
          settlement: null,
          payload: { name: "API_TOKEN" },
        },
      });
    });

    await waitFor(() => {
      expect(
        useToolOpenStore
          .getState()
          .openIds.has(
            scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
          ),
      ).toBe(true);
    });
  });

  it("opens the closed subagents around a request it lands on", async () => {
    useSubagentOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const base = subagentAssistantMessage();
    if (base.role !== "assistant") throw new Error("expected an assistant row");
    const card = base.blocks[0];
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [
          hostUserMessage(),
          {
            ...base,
            blocks: [
              card,
              {
                ...card,
                blockId: "nested-subagent",
                parentBlockId: SUBAGENT_BLOCK_ID,
              },
              toolCallBlockSchema.parse({
                type: "tool_call",
                blockId: "nested-request-block",
                parentBlockId: "nested-subagent",
                status: "completed",
                timestamp: 3,
                startedAt: 3,
                toolName: "Bash",
                error: null,
                agentMessageSend: null,
                agentMessageReceipt: null,
              }),
            ],
          },
        ],
        activeTurn: null,
      });
    });
    await settleLegendList();
    const requestCard = () =>
      document.querySelector('[data-block-id="nested-request-block"]');
    expect(
      document.querySelector("[data-subagent-open-as-chat]"),
    ).not.toBeNull();
    expect(requestCard()).toBeNull();

    act(() => {
      chatHarness.callbacks().onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        request: {
          kind: "secret",
          id: "request-1",
          blockId: "nested-request-block",
          responders: "owner",
          settlement: null,
          payload: { name: "API_TOKEN" },
        },
      });
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "request",
          requestId: "request-1",
        },
      });
    });

    await waitFor(() => {
      expect(requestCard()).not.toBeNull();
    });
  });

  it.each([
    { result: "lands when its row arrives", find: false },
    {
      result: "releases the held row when a newer loaded Find hit takes over",
      find: true,
    },
  ])("a cold block jump through the pool $result", async ({ find }) => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    let activeAdapter: TileFindAdapter | null = null;
    const findContext: TileFindContextValue = {
      tileInstanceId: CHAT_ARTIFACT.instanceId,
      registerAdapter: (adapter) => {
        activeAdapter = adapter;
        return () => {
          if (activeAdapter === adapter) activeAdapter = null;
        };
      },
    };
    render(
      <TileFindContext value={findContext}>
        {chatTileTestTree(queryClient, true, {
          ...CHAT_ARTIFACT,
          ownerUserId: "owner-1",
        })}
      </TileFindContext>,
    );
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    await waitFor(() =>
      expect(screen.getByText("Windowed pool message")).toBeTruthy(),
    );

    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: {
          kind: "block",
          blockId: "pool-located-block",
        },
      });
    });
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(1));
    expect(chatLocateTestState.requests[0]?.hostId).toBe(POOL_HOST_ID);

    await act(async () => {
      await chatLocateTestState.requests[0].respond(1);
    });
    await waitFor(() => {
      expect(handle?.store.getState().heldJumpOrdinals).toEqual([1]);
    });

    if (find) {
      await act(async () => {
        if (activeAdapter === null)
          throw new Error("Find adapter was not registered");
        await activeAdapter.search({
          requestId: 1,
          query: "Windowed pool message",
          matchCase: false,
        });
      });
      expect(handle?.store.getState().heldJumpOrdinals).toEqual([]);
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    }

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          messageText: "Earlier pool row",
          additionalMessages: [poolLocatedAssistantMessage()],
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool located assistant text")).toBeTruthy();
    });
    if (find) {
      expect(
        document.querySelector(
          '[data-block-id="pool-located-block"][data-navigation-highlighted="true"]',
        ),
      ).toBeNull();
      return;
    }
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-block-id="pool-located-block"][data-navigation-highlighted="true"]',
        ),
      ).not.toBeNull();
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });
    expect(screen.getByText("Pool located assistant text")).toBeTruthy();
  });

  it("drops a late direct locate from the prior pool subscription before it can move the tile", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const directNode = { ...CHAT_ARTIFACT, ownerUserId: "owner-1" };
    render(chatTileTestTree(queryClient, true, directNode));
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    await waitFor(() =>
      expect(screen.getByText("Windowed pool message")).toBeTruthy(),
    );
    const oldSubscriptionId =
      handle?.store.getState().poolSnapshotSubscriptionId;
    expect(oldSubscriptionId).not.toBeNull();

    const target = { kind: "block", blockId: "pool-located-block" } as const;
    act(() => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: directNode.instanceId,
        chatId: CHAT_ARTIFACT.id,
        publicId: null,
        target: target,
      });
    });
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(1));

    act(() => handle?.store.getState().retry());
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    const currentSubscriptionId =
      handle?.store.getState().poolSnapshotSubscriptionId;
    expect(currentSubscriptionId).not.toBe(oldSubscriptionId);
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(2));
    expect(
      chatLocateTestState.requests.map((request) => request.hostId),
    ).toEqual([POOL_HOST_ID, POOL_HOST_ID]);

    await act(async () => {
      await chatLocateTestState.requests[0].respond(1);
    });
    await waitFor(() =>
      expect(handle?.store.getState().heldJumpOrdinals).toEqual([]),
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        CHAT_ARTIFACT.instanceId
      ],
    ).toMatchObject({
      target,
      tileInstanceId: directNode.instanceId,
    });
    expect(
      document.querySelector('[data-navigation-highlighted="true"]'),
    ).toBeNull();

    await act(async () => {
      await chatLocateTestState.requests[1].respond(1);
    });
    await waitFor(() => {
      expect(handle?.store.getState().heldJumpOrdinals).toEqual([1]);
    });
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          messageText: "Earlier pool row",
          additionalMessages: [poolLocatedAssistantMessage()],
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-block-id="pool-located-block"][data-navigation-highlighted="true"]',
        ),
      ).not.toBeNull();
    });
    expect(screen.getByText("Pool located assistant text")).toBeTruthy();
  });

  it.each([
    [
      "assistant block",
      { kind: "block", blockId: "pool-located-block" },
      poolLocatedAssistantMessage(),
      "pool-located-block",
    ],
    [
      "sent-message body fallback",
      {
        kind: "sent-message",
        receiverAgentId: "agent-recipient-test",
        messageText: "Made-up sent body for locate coverage",
        timestamp: 2,
      },
      poolLocatedSentMessageAssistant(),
      "pool-located-send",
    ],
  ] as const)(
    "keeps same-epoch %s locate answers isolated between two real pool tiles",
    async (_path, target, locatedMessage, locatedBlockId) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      const authority = startChatTileLossAuthority(HOST_ID);
      expect(authority.goCold(HOST_ID).servingPeer).toEqual({ kind: "pool" });
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setLegendListScrollContainerScrollHeightOverride(900);

      const olderNode: ChatTileTestNode = {
        ...CHAT_ARTIFACT,
        instanceId: "inst-chat-locate-older",
        name: "Older chat view",
        ownerUserId: "owner-1",
      };
      const newerNode: ChatTileTestNode = {
        ...CHAT_ARTIFACT,
        instanceId: "inst-chat-locate-newer",
        name: "Newer chat view",
        ownerUserId: "owner-2",
      };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const rendered = render(chatTileLocatePairTree(queryClient, [olderNode]));
      await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);

      const registry = __getChatSessionRegistryForTests();
      const olderHandle = registry.peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: olderNode.instanceId },
        HOST_ID,
      );
      if (olderHandle === null) {
        throw new Error("expected the older tile's pool chat session");
      }
      expect(olderHandle.servingHostId).toBe(POOL_HOST_ID);
      const initialSnapshot = poolWindowedSnapshot({ indexRevision: null });
      act(() => {
        const callbacks = chatHarness.callbacksAt(0);
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(initialSnapshot);
        callbacks.onSkeletonChunk(poolSkeletonChunk(initialSnapshot, 1));
      });

      const olderTile = within(
        screen.getByTestId(`chat-tile-${olderNode.instanceId}`),
      );
      await waitFor(() => {
        expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      });
      const oldSubscriptionId =
        olderHandle.store.getState().poolSnapshotSubscriptionId;
      expect(oldSubscriptionId).not.toBeNull();
      expect(olderHandle.store.getState().transcriptWindow.epoch).toBe(1);
      await settleLegendList();

      const olderScroll = olderTile.getByTestId("chat-messages-scroll");
      fireEvent.wheel(olderScroll, { deltaY: -80 });
      act(() => {
        olderScroll.scrollTop = 0;
        fireEvent.scroll(olderScroll);
      });
      await waitFor(() => {
        expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      });

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: olderNode.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: target,
        });
      });
      await waitFor(() => {
        expect(chatLocateTestState.requests).toHaveLength(1);
      });
      const lateOlderAnswer = chatLocateTestState.requests[0];
      expect(lateOlderAnswer.hostId).toBe(POOL_HOST_ID);
      expect(lateOlderAnswer.target).toEqual(target);

      act(() => {
        chatHarness.callbacksAt(0).onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "STREAM_REAUTHORIZED",
            reason: "The chat stream is reauthorizing.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
          null,
        );
      });
      expect(olderHandle.store.getState()).toMatchObject({
        connectionStatus: "reconnecting",
        snapshotLoaded: true,
        poolSnapshotSubscriptionId: null,
      });
      expect(olderHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        oldSubscriptionId,
      );
      expect(olderHandle.store.getState().transcriptWindow.epoch).toBe(1);
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      await settleLegendList();
      await waitFor(() => {
        expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      });
      const olderScrollBeforeAnswers = olderScroll.scrollTop;

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: newerNode.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: target,
        });
      });

      rendered.rerender(
        chatTileLocatePairTree(queryClient, [olderNode, newerNode]),
      );
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      const newerHandle = registry.peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: newerNode.instanceId },
        HOST_ID,
      );
      if (newerHandle === null) {
        throw new Error("expected the newer tile's pool chat session");
      }
      expect(newerHandle.store).not.toBe(olderHandle.store);
      expect(newerHandle.servingHostId).toBe(POOL_HOST_ID);
      const newerSnapshot = poolWindowedSnapshot({
        ownerUserId: newerNode.ownerUserId,
        indexRevision: null,
      });
      act(() => {
        const callbacks = chatHarness.callbacksAt(1);
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(newerSnapshot);
        callbacks.onSkeletonChunk(poolSkeletonChunk(newerSnapshot, 1));
      });
      expect(newerHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        oldSubscriptionId,
      );
      const newerTile = within(
        screen.getByTestId(`chat-tile-${newerNode.instanceId}`),
      );
      await waitFor(() => {
        expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
        expect(newerTile.getByText("Windowed pool message")).toBeTruthy();
        expect(chatLocateTestState.requests).toHaveLength(2);
      });
      expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);
      const newerAnswer = chatLocateTestState.requests[1];
      expect(
        chatLocateTestState.requests.map((request) => request.hostId),
      ).toEqual([POOL_HOST_ID, POOL_HOST_ID]);
      expect(
        chatLocateTestState.requests.map((request) => request.target),
      ).toEqual([target, target]);

      await act(async () => {
        await lateOlderAnswer.respond(1);
      });
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      expect(
        olderTile
          .queryByTestId("chat-messages-scroll")
          ?.querySelector(
            `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
          ),
      ).toBeNull();
      expect(olderHandle.store.getState().heldJumpOrdinals).toEqual([]);

      await act(async () => {
        await newerAnswer.respond(1);
      });
      await waitFor(() => {
        expect(newerHandle.store.getState().heldJumpOrdinals).toEqual([1]);
      });
      expect(olderHandle.store.getState().heldJumpOrdinals).toEqual([]);
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);

      const beforeAppend =
        newerHandle.store.getState().poolSnapshotSubscriptionId;
      const locatedSnapshot = poolWindowedSnapshot({
        ownerUserId: newerNode.ownerUserId,
        indexRevision: 1,
        additionalMessages: [locatedMessage],
      });
      const locatedSkeleton = poolSkeletonChunk(locatedSnapshot, 1);
      const appendedEntry = locatedSkeleton.chunk.entries.at(1);
      if (appendedEntry === undefined) {
        throw new Error("expected the located row in the projected skeleton");
      }
      act(() => {
        const callbacks = chatHarness.callbacksAt(1);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [appendedEntry] }],
        });
        callbacks.onWindowedSnapshot(locatedSnapshot);
      });
      expect(newerHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        beforeAppend,
      );
      await settleLegendList();
      await waitFor(() => {
        expect(
          screen
            .getByTestId(`chat-tile-${newerNode.instanceId}`)
            .querySelector(
              `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
            ),
        ).not.toBeNull();
      });
      expect(olderHandle.store.getState().heldJumpOrdinals).toEqual([]);
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      expect(
        olderTile
          .queryByTestId("chat-messages-scroll")
          ?.querySelector(
            `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
          ),
      ).toBeNull();
    },
  );

  it("drops a parked jump quietly when its target never arrives", async () => {
    // `shouldAdvanceTime` keeps every other timer in the tile running on the
    // real clock; only the jump's TTL is fast-forwarded.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: CHAT_ARTIFACT.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: {
            kind: "message",
            messageId: "message-that-never-arrives",
          },
        });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).not.toBeUndefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });

      // Cleared, with no error surfaced: the tile is open on the right agent,
      // which is the degrade this feature already accepts for anchor-less rows.
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the pane's Try again reaches retryFromUser", async () => {
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile")).toBeTruthy();
    });
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    const retryFromUser = vi.fn();
    const original = handle.store.getState().retryFromUser;
    handle.store.setState({
      retryFromUser: () => {
        retryFromUser();
        original();
      },
    });

    act(() => {
      chatHarness.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason: "CHAT_INVALID: gone",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(retryFromUser).toHaveBeenCalledTimes(1);
  });

  it("opens a subagent's conversation over the transcript with a notice naming it, and Back to chat returns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), subagentAssistantMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();

    const openControl = Array.from(
      document.querySelectorAll<HTMLElement>("[data-subagent-open-as-chat]"),
    ).find(
      (element) => element.dataset.subagentOpenAsChat === SUBAGENT_BLOCK_ID,
    );
    if (openControl === undefined) {
      throw new Error("expected the subagent card's open-as-chat control");
    }
    fireEvent.click(openControl);

    expect(screen.getByTestId("subagent-chat-view")).not.toBeNull();
    expect(screen.getByTestId("subagent-view-notice").textContent).toContain(
      "You're viewing Mendel's conversation.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Back to agent" }));

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
  });

  describe("a hidden chat tile whose turn is streaming still acts on the live session", () => {
    interface HiddenStreamingTile {
      readonly setPaneVisible: (paneVisible: boolean) => void;
    }

    function renderHiddenStreamingTile(): HiddenStreamingTile {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // One element for good: a task switch does not draw what holds the tile.
      const tile = chatTileTestTree(queryClient, true, CHAT_ARTIFACT);
      const tree = (paneVisible: boolean) => (
        <KeptSurface visible={paneVisible} focused={paneVisible}>
          {tile}
        </KeptSurface>
      );
      const rendered = render(tree(true));
      return {
        setPaneVisible: (paneVisible: boolean): void => {
          rendered.rerender(tree(paneVisible));
        },
      };
    }

    function emitStreamingSnapshot(input: {
      readonly messages: ReadonlyArray<Message>;
      readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
    }): void {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: input.queueItems,
          settings: SESSION_SETTINGS,
          messages: input.messages,
          activeTurn: runningActiveTurn(),
          pendingInterviews: input.pendingInterviews,
        });
      });
    }

    async function mountHiddenStreamingTile() {
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      // Composer focus also blocks fullscreen; only the approval or interview
      // may be what holds it here.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      emitStreamingSnapshot({
        messages: [hostUserMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      return tile;
    }

    it("is not drawn for what its host sends while the turn runs", async () => {
      prepareShortChat();
      advanceElapsedTimeWithListClock();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      registerInitialChatHandoff({
        hostId: HOST_ID,
        userId: "owner-1",
        epicId: EPIC_ID,
        chatId: "another-chat",
        content: INITIAL_HANDOFF_CONTENT,
        settings: INITIAL_HANDOFF_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: false,
        messageId: "msg-another",
        clientActionId: "cai-another",
        createdAt: 1,
      });
      const tile = await mountHiddenStreamingTile();
      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingAssistantMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      await screen.findByText("Weighing the options.", { exact: false });
      await settleLegendList();
      const list = vi.spyOn(chatMessagesModule, "ChatMessages");
      onTestFinished(() => list.mockRestore());
      tile.setPaneVisible(false);
      await settleLegendList();
      const hidden = list.mock.lastCall?.[0];
      const body = vi.spyOn(
        backgroundTranscriptModule,
        "useBackgroundTranscript",
      );
      onTestFinished(() => body.mockRestore());

      // A piece of the reply, while another chat of the task waits to start.
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Comparing costs.",
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(body).not.toHaveBeenCalled();
      // The turn again, with a command that now runs beside it.
      const command: BackgroundItem = {
        taskId: "task-1",
        title: "bun run dev",
        blockId: "command-1",
        parentTaskId: null,
        kind: "command",
        scheduledFor: null,
        individualStopUnavailable: null,
      };
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
          backgroundItems: [command],
        });
      });
      await settleLegendList();
      // The tile acts on that command while hidden. The app, which is compiled,
      // draws its list again only for a prop that changed.
      expect(shallow(list.mock.lastCall?.[0], hidden)).toBe(true);

      tile.setPaneVisible(true);
      await screen.findByText("Comparing costs.", { exact: false });
      expect(list.mock.lastCall?.[0].backgroundItems).toEqual([command]);
    });

    it("catches up a frozen streaming transcript on reveal, holds paint through layout, and skips the hold when current", async () => {
      prepareShortChat();
      advanceElapsedTimeWithListClock();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await mountHiddenStreamingTile();
      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingAssistantMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      await screen.findByText("Weighing the options.", { exact: false });
      await settleLegendList();
      const instanceId = CHAT_ARTIFACT.instanceId;
      const holds: boolean[] = [];
      onTestFinished(
        subscribeTileSurfacePaintHold(instanceId, () => {
          holds.push(isTileSurfacePaintHeld(instanceId));
        }),
      );
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (!handle) throw new Error("missing streaming session");
      const visibility = vi.spyOn(handle, "setSurfaceVisibility");
      // The body asks for it once each time it is drawn, and nothing else does.
      const body = vi.spyOn(
        backgroundTranscriptModule,
        "useBackgroundTranscript",
      );
      const debug = vi.spyOn(appLogger, "debug");
      tile.setPaneVisible(false);
      expect(visibility).toHaveBeenCalledWith("tab-test", false);
      expect(body).not.toHaveBeenCalled();
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Comparing costs.",
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        screen.queryByText("Comparing costs.", { exact: false }),
      ).toBeNull();
      expect(
        screen.getByText("Weighing the options.", { exact: false }),
      ).toBeTruthy();
      visibility.mockClear();
      body.mockClear();
      // It missed something: it is drawn once, in the render that shows it.
      tile.setPaneVisible(true);
      expect(
        body.mock.invocationCallOrder.filter(
          (call) => call < visibility.mock.invocationCallOrder[0],
        ),
      ).toHaveLength(1);
      expect(holds).toEqual([true]);
      await screen.findByText("Comparing costs.", { exact: false });
      let heldMs = 0;
      while (isTileSurfacePaintHeld(instanceId)) {
        if (heldMs >= REVEAL_PAINT_HOLD_CAP_MS) {
          throw new Error("the hold was never released by the transcript");
        }
        await advanceLegendListFrames(1);
        heldMs += 16;
      }
      expect(heldMs).toBeLessThan(REVEAL_PAINT_HOLD_CAP_MS / 2);
      // The wait above can outlast the cap before `heldMs` starts counting.
      expect(debug).not.toHaveBeenCalledWith(
        "[chat-tile] revealed transcript painted before laid out",
        expect.anything(),
      );
      expect(holds).toEqual([true, false]);
      // Unchanged hide + reveal takes no paint hold.
      tile.setPaneVisible(false);
      tile.setPaneVisible(true);
      expect(holds).toEqual([true, false]);
      // Streaming delta followed by turn end catches up at idle, so a later
      // reveal is already current and takes no paint hold.
      tile.setPaneVisible(false);
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 5,
        delta: " Settled at rest.",
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        screen.queryByText("Settled at rest.", { exact: false }),
      ).toBeNull();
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
        expect(
          screen.getByText("Settled at rest.", { exact: false }),
        ).toBeTruthy();
      });
      await settleLegendList();
      tile.setPaneVisible(true);
      expect(holds).toEqual([true, false]);
    });

    it("keeps a visible unfocused split partner following live rows while a hidden tab on the same handle stays frozen", async () => {
      advanceElapsedTimeWithListClock();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const twin = { ...CHAT_ARTIFACT, instanceId: "inst-split-partner" };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => queryClient.clear());
      const splitTree = (secondSelected: boolean) =>
        chatTileProviders(
          queryClient,
          <>
            <div data-testid="visible-unfocused-partner">
              <PaneSurfaceActivityContext
                value={{ visible: true, focused: false }}
              >
                <TabBodySelectedContext value>
                  <ChatTile
                    node={CHAT_ARTIFACT}
                    viewTabId="tab-split-visible"
                    tileId="pane-visible"
                    isActive={false}
                  />
                </TabBodySelectedContext>
              </PaneSurfaceActivityContext>
            </div>
            <div data-testid="hidden-background-partner">
              <PaneSurfaceActivityContext
                value={{ visible: true, focused: false }}
              >
                <TabBodySelectedContext value={secondSelected}>
                  <ChatTile
                    node={twin}
                    viewTabId="tab-split-hidden"
                    tileId="pane-hidden"
                    isActive={false}
                  />
                </TabBodySelectedContext>
              </PaneSurfaceActivityContext>
            </div>
          </>,
          HOST_ID,
        );
      const mounted = render(splitTree(true));
      onTestFinished(() => mounted.unmount());
      await waitFor(() => {
        expect(
          screen.queryAllByTestId("chat-tile-pre-content-chat-1"),
        ).toHaveLength(0);
      });
      await settleLegendList();
      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingAssistantMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      const visiblePartner = screen.getByTestId("visible-unfocused-partner");
      const hiddenPartner = screen.getByTestId("hidden-background-partner");
      await within(visiblePartner).findByText("Weighing the options.", {
        exact: false,
      });
      await within(hiddenPartner).findByText("Weighing the options.", {
        exact: false,
      });
      // Hide only the second view on the shared handle, then stream.
      mounted.rerender(splitTree(false));
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Unfocused split keeps up.",
      });
      await within(visiblePartner).findByText("Unfocused split keeps up.", {
        exact: false,
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        within(hiddenPartner).getByText("Weighing the options.", {
          exact: false,
        }),
      ).toBeTruthy();
      expect(
        within(hiddenPartner).queryByText("Unfocused split keeps up.", {
          exact: false,
        }),
      ).toBeNull();
    });

    it("B1 - an approval answered elsewhere releases the fullscreen blocker while hidden", async () => {
      const tile = await mountHiddenStreamingTile();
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
      expect(isAppFullscreenBlocked()).toBe(true);

      tile.setPaneVisible(false);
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

      await waitFor(() => {
        expect(isAppFullscreenBlocked()).toBe(false);
      });
    });

    it("B1 - an interview that arrives while hidden blocks MCP app fullscreen", async () => {
      const tile = await mountHiddenStreamingTile();
      tile.setPaneVisible(false);
      expect(isAppFullscreenBlocked()).toBe(false);

      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        queueItems: [],
      });

      await waitFor(() => {
        // The blocker, not composer focus (which also blocks fullscreen).
        expect(
          document.activeElement?.closest("[data-composer-editor]") ?? null,
        ).toBeNull();
        expect(isAppFullscreenBlocked()).toBe(true);
      });
    });

    const D_QUEUE_ITEM: ChatQueuedItem = {
      kind: "prompt",
      queueItemId: "queue-hidden-item",
      messageId: "message-hidden-item",
      message: {
        kind: "user",
        content: QUEUED_CONTENT,
        browserAnnotations: [],
      },
      sender: { type: "user", userId: "owner-1" },
      settings: SESSION_SETTINGS,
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

    function emitQueue(
      status: "running" | "paused",
      items: ReadonlyArray<ChatQueuedItem>,
    ): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status, items: [...items] },
        });
      });
    }

    it("B2 - a missing-attachment send failure for a paused queued item is repaired while hidden", async () => {
      installFreshIndexedDb();
      resetQueuedPromptBlobRepairForTests();
      const toastError = vi.spyOn(toast, "error").mockReturnValue("toast-id");
      const tile = await mountHiddenStreamingTile();
      emitQueue("paused", [D_QUEUE_ITEM]);
      tile.setPaneVisible(false);

      act(() => {
        chatHarness.callbacks().onEventAppended({
          kind: "eventAppended",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          event: {
            eventId: "event-missing-bytes",
            type: "send.failed",
            timestamp: 4,
            clientActionId: null,
            actor: null,
            message: "Couldn't attach an image.",
            turnId: null,
            messageId: null,
            queueItemId: D_QUEUE_ITEM.queueItemId,
            approvalId: null,
            blockId: null,
            severity: "error",
            metadata: {
              code: "MISSING_ATTACHMENT_BYTES",
              queueItemId: D_QUEUE_ITEM.queueItemId,
              messageId: D_QUEUE_ITEM.messageId,
              missingHashes: ["a".repeat(64)],
            },
          },
        });
      });

      // No local bytes for the hash: the pass ran and told the person.
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Couldn't attach an image");
      });
    });

    it("B5 - a HOST_OLDER_THAN_DATA close is recorded while hidden, before the transcript catches up", async () => {
      resetHostOlderThanDataRefusalsForTests();
      const tile = await mountHiddenStreamingTile();
      tile.setPaneVisible(false);

      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: HOST_OLDER_THAN_DATA_FATAL_CODE,
              reason: "The host is older than the data",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });

      // Read in the same act: a close also ends the turn, so the frozen
      // transcript would catch up at idle shortly after.
      expect(
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: null,
        }),
      ).toBe(true);
    });

    it("keeps a refused build blocked during a transcript-preserving retry until a new baseline lands", async () => {
      resetHostOlderThanDataRefusalsForTests();
      await mountHiddenStreamingTile();
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected live chat");
      const refused = () =>
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: null,
        });
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: HOST_OLDER_THAN_DATA_FATAL_CODE,
              reason: "The host is older than the data",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
      expect(refused()).toBe(true);
      chatHarness.installDeferred();
      act(() => {
        handle.store.getState().retryKeepingTranscript();
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(handle.store.getState().snapshotLoaded).toBe(true);
      expect(handle.store.getState().fatalClose).toBeNull();
      expect(refused()).toBe(true);
      act(() => {
        emitChatSnapshot(
          chatHarness.callbacks(),
          "owner",
          [],
          SESSION_SETTINGS,
        );
      });
      expect(refused()).toBe(false);
    });

    it("B6 - an accepted inline edit ends while hidden, releasing the epic's park veto", async () => {
      // The message's Edit is in the transcript's Detailed view.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      fireEvent.click(getButtonByAriaLabel("Edit message"));
      pasteInlineEditText(" updated");
      fireEvent.click(getButtonByAriaLabel("Send edit"));
      await waitFor(() => {
        expect(chatHarness.sent.at(-1)?.kind).toBe("editUserMessage");
      });
      const frame = chatHarness.sent.at(-1);
      if (frame === undefined || frame.kind !== "editUserMessage") {
        throw new Error("expected editUserMessage frame");
      }
      expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      tile.setPaneVisible(false);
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

      expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
    });

    it("B7 - a queue edit whose prompt persisted while hidden is closed", async () => {
      dockChat.forced = true;
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      emitStreamingSnapshot({
        messages: [hostUserMessage()],
        pendingInterviews: [],
        queueItems: [D_QUEUE_ITEM],
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit queued message" }),
      );
      expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();

      tile.setPaneVisible(false);
      emitStreamingSnapshot({
        messages: [
          hostUserMessage(),
          { ...hostUserMessage(), messageId: D_QUEUE_ITEM.messageId },
        ],
        pendingInterviews: [],
        queueItems: [D_QUEUE_ITEM],
      });

      await waitFor(() => {
        expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
      });
    });

    it("B4 - a deferred first settings edit is dropped once rows arrive while hidden", async () => {
      installSignedOutCodexAccounts();
      const accounts = composerProvidersTestState.providers ?? [];
      // The real query, which this suite's host never answers.
      composerProvidersTestState.providers = null;
      recordNegotiatedHostMethods(HOST_ID, [
        "chat.prestartRuntime",
        "epic.updateChatRunSettings",
      ]);
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC_ID,
          HOST_ID,
          { ...QUEUED_SETTINGS, profileId: "profile-work" },
          1,
        );
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("codex", "profile-home");
      useComposerDraftStore.setState({ drafts: {} });
      chatHarness.teardown();
      chatHarness.installDeferred();
      const tile = renderHiddenStreamingTile();
      await advanceLegendListTime(0);
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [],
          activeTurn: null,
        });
      });
      await settleLegendList();
      await waitFor(() =>
        expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
          "profile-work",
        ),
      );
      const composer = getFocusedComposerControls();
      if (composer === null) {
        throw new Error("expected focused composer controls");
      }
      // Before the account list answers, the first edit of a blank chat waits.
      act(() => composer.controls.setReasoning("medium"));
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);

      // The first turn starts while the tile is behind another, and its rows
      // arrive there.
      tile.setPaneVisible(false);
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage()],
          activeTurn: runningActiveTurn(),
        });
      });
      act(() => composerProvidersTestState.publish([...accounts]));
      await advanceLegendListTime(500);

      // The chat has rows, so the deferred edit is no longer the first one.
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    /** A streaming hidden tile with a row the hidden transcript has not drawn, then an approval. */
    async function hiddenTileAsksApproval(
      reviewing: "checking" | null,
    ): Promise<void> {
      const tile = await mountHiddenStreamingTile();
      await settleLegendList();
      tile.setPaneVisible(false);
      emitStreamingSnapshot({
        messages: [
          hostUserMessage(),
          { ...hostUserMessage(), messageId: "message-while-hidden" },
        ],
        pendingInterviews: [],
        queueItems: [],
      });
      await settleLegendList();
      expect(screen.getAllByText("Host chat content")).toHaveLength(1);

      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: {
            kind: "tool",
            approvalId: "approval-hidden",
            toolName: "edit",
            description: "Apply change",
            input: null,
            planId: null,
            actions: [],
            requestedAt: 2,
            reason: null,
            reviewing,
          },
        });
      });
      await settleLegendList();
    }

    it("catches the hidden transcript up when the streaming turn stops for an approval", async () => {
      await hiddenTileAsksApproval(null);

      await waitFor(() => {
        expect(screen.getAllByText("Host chat content")).toHaveLength(2);
      });
    });

    it("keeps the hidden transcript frozen while a judge checks the approval and the stream goes on", async () => {
      await hiddenTileAsksApproval("checking");

      await advanceLegendListTime(500);
      expect(screen.getAllByText("Host chat content")).toHaveLength(1);
    });
  });

  describe("the fixed greeting recorded for an added bot", () => {
    const GREETED_AT = Date.now();

    function recordFixed(taskId: string): void {
      recordChatGreeting({
        chatId: CHAT_ARTIFACT.id,
        taskId,
        script: "bot",
        mode: "fixed",
        at: GREETED_AT,
      });
    }

    function recordedMode(): string | null {
      return readChatGreeting(CHAT_ARTIFACT.id)?.mode ?? null;
    }

    /** A user message as the host's snapshot stores it. */
    function storedRow(
      messageId: string,
      text: string,
      sender: OpenMessage["sender"],
    ): OpenMessage {
      return {
        role: "user",
        messageId,
        sender,
        message: {
          kind: "user",
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
          browserAnnotations: [],
        },
        timestamp: 5,
        sessionAnchor: null,
      };
    }

    function liveHandle(): ChatSessionStoreHandle {
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      return handle;
    }

    /** The session as a loaded chat with no row in it. */
    function loadEmpty(handle: ChatSessionStoreHandle): void {
      act(() => {
        handle.store.setState((session) => ({
          snapshotLoaded: true,
          messages: [],
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
        }));
      });
    }

    afterEach(() => {
      forgetChatGreeting(CHAT_ARTIFACT.id);
    });

    it("draws the greeting above the first message of a chat that opens with an ordinary row", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      expect(screen.getByTestId("chat-greeting-intro")).not.toBeNull();
    });

    it("draws no fixed greeting over a chat that opens with a greeting row of its own", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
          messages: [
            storedRow(
              botGreetingMessageId(CHAT_ARTIFACT.id),
              "Greet the person.",
              {
                type: "agent",
                harnessId: "claude",
                agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
                displayName: null,
                reply: { expectsReply: false },
                inReplyTo: null,
              },
            ),
            storedRow("person-row", "Historical hello", {
              type: "user",
              userId: "owner-1",
            }),
          ],
        }));
      });
      await settleLegendList();

      expect(
        document.querySelector('[data-message-id="person-row"]'),
      ).not.toBeNull();
      expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
      expect(recordedMode()).toBe("fixed");
    });

    it("draws no fixed greeting while rows exist and the first one is not delivered yet", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();
      expect(screen.getByTestId("chat-greeting-intro")).not.toBeNull();

      act(() => {
        liveHandle().store.setState((session) => ({
          messages: [
            storedRow("later-row", "A later row", {
              type: "user",
              userId: "owner-1",
            }),
          ],
          transcriptDerived: {
            latestAssistantUsage: null,
            pinnedTodo: null,
            pinnedTaskTodoItems: [],
            latestForkableAssistantMessageId: null,
            restorableSetupInterruption: null,
            interviewAnswerability: [],
            latestAssistantAuthFailureTurnKey: null,
            setupCardWindows: [],
          },
          transcriptWindow: {
            ...session.transcriptWindow,
            rowCount: 3,
            skeleton: [
              undefined,
              skeletonEntry("row-1"),
              skeletonEntry("row-2"),
            ],
          },
        }));
      });
      await settleLegendList();

      expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
    });

    it("stays fixed while the first snapshot arrives with rows, as a delayed populated one does", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      expect(recordedMode()).toBe("fixed");
    });

    it("turns to none when the tile's own live session loads empty", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());

      await waitFor(() => {
        expect(recordedMode()).toBe("none");
      });
    });

    it("stays fixed while the only row so far is a settled setup card the Focused index does not list", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState((session) => ({
          snapshotLoaded: true,
          messages: [],
          transcriptDerived: {
            latestAssistantUsage: null,
            pinnedTodo: null,
            pinnedTaskTodoItems: [],
            latestForkableAssistantMessageId: null,
            restorableSetupInterruption: null,
            interviewAnswerability: [],
            latestAssistantAuthFailureTurnKey: null,
            setupCardWindows: [
              {
                createdAt: 4,
                windowIndex: 0,
                isActive: false,
                hasCreatingEvent: true,
              },
            ],
          },
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
        }));
      });
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
    });

    it("turns to none in the Detailed view too, where no greeting is drawn", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());

      await waitFor(() => {
        expect(recordedMode()).toBe("none");
      });
    });

    it("stays fixed for a record of another task under the same chat id", async () => {
      recordFixed("another-task");
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
      expect(readChatGreeting(CHAT_ARTIFACT.id)?.taskId).toBe("another-task");
    });

    it("stays fixed in a published copy that loaded empty", async () => {
      recordFixed(EPIC_ID);
      const liveTile = renderChatTile();
      await waitForChatTileLoaded();
      const handle = liveHandle();
      liveTile.unmount();
      loadEmpty(handle);

      renderRestingCopy(handle, READ_ON_ITS_HOST);
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
    });
  });

  describe("reply quote glide jump", () => {
    function liveHandle(): ChatSessionStoreHandle {
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      return handle;
    }

    function loadReplyRows(): void {
      act(() => {
        liveHandle().store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
          messages: [
            {
              role: "user",
              messageId: "msg-early",
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Early question" }],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: 5,
              sessionAnchor: null,
            },
            {
              role: "user",
              messageId: "msg-reply",
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: {
                  type: "doc",
                  content: [
                    courierReplyQuoteNode({
                      author: "You",
                      text: "Early question",
                      quoted: { kind: "message", messageId: "msg-early" },
                    }),
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Follow-up reply" }],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: 10,
              sessionAnchor: null,
            },
          ],
        }));
      });
    }

    it("pressing a reply quote parks a tile-scoped glide jump request", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      loadReplyRows();
      await settleLegendList();

      const parked: ChatTranscriptJumpRequest[] = [];
      const unsubscribe = useChatTranscriptJumpStore.subscribe((state) => {
        const request = state.requestsByTileId[CHAT_ARTIFACT.instanceId];
        if (request !== undefined) parked.push(request);
      });
      onTestFinished(unsubscribe);

      fireEvent.click(
        screen.getByRole("button", {
          name: /Early question.*go to message/i,
        }),
      );

      expect(parked).toHaveLength(1);
      expect(parked[0]).toMatchObject({
        target: { kind: "message", messageId: "msg-early" },
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        glide: "conversation",
      });
    });

    it("pressing a reply quote in Detailed view lands the detailed glide", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const surface = vi.spyOn(chatMessagesModule, "ChatMessages");
      onTestFinished(() => surface.mockRestore());
      renderChatTile();
      await waitForChatTileLoaded();
      loadReplyRows();
      await settleLegendList();

      fireEvent.click(
        screen.getByRole("button", {
          name: /Early question.*go to message/i,
        }),
      );
      await waitFor(() => {
        const request = surface.mock.calls
          .map(([props]) => props.scrollRequest)
          .find(
            (candidate) =>
              candidate?.kind === "message" &&
              candidate.messageId === "msg-early",
          );
        expect(request).toBeDefined();
        if (request?.kind !== "message")
          throw new Error("expected a message scroll request");
        expect(request.glide).toBe("detailed");
      });
    });

    it("keeps an unloaded Detailed glide parked until the tile switches to the conversation", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: CHAT_ARTIFACT.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: { kind: "message", messageId: "msg-not-loaded-yet" },
          glide: "detailed",
        });
      });
      await settleLegendList();
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toMatchObject({
        target: { kind: "message", messageId: "msg-not-loaded-yet" },
        glide: "detailed",
      });

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      await settleLegendList();
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });

    it("an open-request jump from the same tile parks a request without glide", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState({
          pendingRequests: [
            inputRequest(
              "req-currency",
              questionInput("Currency", [choiceField("c", {})]),
              {},
            ),
          ],
        });
      });
      await settleLegendList();

      const parked: ChatTranscriptJumpRequest[] = [];
      const unsubscribe = useChatTranscriptJumpStore.subscribe((state) => {
        const request = state.requestsByTileId[CHAT_ARTIFACT.instanceId];
        if (request !== undefined) parked.push(request);
      });
      onTestFinished(unsubscribe);

      fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
      fireEvent.click(screen.getByRole("button", { name: "Go to request" }));

      expect(parked).toHaveLength(1);
      expect(parked[0]?.glide).toBeUndefined();
      expect("glide" in (parked[0] ?? {})).toBe(false);
    });

    it("consumes a parked unloaded glide request when the tile switches to the Detailed view", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: CHAT_ARTIFACT.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: { kind: "message", messageId: "msg-not-loaded-yet" },
          glide: "conversation",
        });
      });
      await settleLegendList();

      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toMatchObject({
        target: { kind: "message", messageId: "msg-not-loaded-yet" },
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        glide: "conversation",
      });

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
      });
      await settleLegendList();

      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          CHAT_ARTIFACT.instanceId
        ],
      ).toBeUndefined();
    });

    it("lands a parked reply quote without glide after its row arrives", async () => {
      const surface = vi.spyOn(chatMessagesModule, "ChatMessages");
      onTestFinished(() => surface.mockRestore());
      renderChatTile();
      await waitForChatTileLoaded();

      const targetMessageId = "msg-arrives-after-quote";
      act(() => {
        useChatTranscriptJumpStore.getState().requestJump({
          tileInstanceId: CHAT_ARTIFACT.instanceId,
          chatId: CHAT_ARTIFACT.id,
          publicId: null,
          target: { kind: "message", messageId: targetMessageId },
          glide: "conversation",
        });
      });
      await waitFor(() => {
        expect(
          useChatTranscriptJumpStore.getState().requestsByTileId[
            CHAT_ARTIFACT.instanceId
          ],
        ).toMatchObject({
          target: { kind: "message", messageId: targetMessageId },
          glide: "conversation",
        });
      });

      const arrivingMessage = {
        role: "user" as const,
        messageId: targetMessageId,
        sender: { type: "user" as const, userId: "owner-1" },
        message: {
          kind: "user" as const,
          content: {
            type: "doc" as const,
            content: [
              {
                type: "paragraph" as const,
                content: [{ type: "text" as const, text: "Arrived question" }],
              },
            ],
          },
          browserAnnotations: [],
        },
        timestamp: 5,
        sessionAnchor: null,
      };
      act(() => {
        liveHandle().store.setState((session) => ({
          messages: [...session.messages, arrivingMessage],
        }));
      });

      await waitFor(() => {
        const request = surface.mock.calls
          .map(([props]) => props.scrollRequest)
          .find(
            (candidate) =>
              candidate?.kind === "message" &&
              candidate.messageId === targetMessageId,
          );
        expect(request).toBeDefined();
        if (request?.kind !== "message")
          throw new Error("expected a message scroll request");
        expect(request.glide).toBeUndefined();
        expect("glide" in request).toBe(false);
      });
    });
  });

  describe("a chat moving live to another computer", () => {
    const CARRIED_MESSAGE: OpenMessage = {
      role: "user",
      messageId: "message-carried",
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Carried across the move" }],
            },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: 1,
      sessionAnchor: null,
    };

    afterEach(() => {
      resetChatLiveMovesForTests();
      __resetAppLocalNotificationsStoreForTests();
      closeChangeHost(CHAT_TILE_TAB_ID);
      useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
    });

    /** The dialog draws only while the chat has a tab on the task's canvas. */
    function openThisChatTab(): void {
      openMovedChatTab({
        tabId: CHAT_TILE_TAB_ID,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
    }

    function move(sourceHostId: string, targetHostId: string) {
      return {
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        sourceHostId,
        targetHostId,
        targetLabel: "Studio",
      };
    }

    /** A move onto this tile's host, whose session has no snapshot yet. */
    function renderDestinationMidMove(carriedSettings: ChatRunSettings | null) {
      chatHarness.installDeferred();
      beginChatLiveMove({
        ...move("host-source", HOST_ID),
        carriedMessages: [CARRIED_MESSAGE],
        carriedSettings,
        carriedTranscriptWindow: null,
        retry: null,
      });
      return renderChatTile();
    }

    /** Send refused: `aria-disabled` when it carries a hint, `disabled` without. */
    function sendRefused(): boolean {
      const button = screen.getByRole("button", { name: "Send" });
      return (
        button.getAttribute("aria-disabled") === "true" ||
        button.hasAttribute("disabled")
      );
    }

    function installCodexDefault(): void {
      installResolvedToolbarCatalog();
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);
    }

    async function arriveWith(settings: ChatRunSettings): Promise<void> {
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshot(chatHarness.callbacks(), "owner", [], settings);
      });
      await settleLegendList();
    }

    it("keeps picker edits and Send off the wire while the destination snapshot is missing", async () => {
      installCodexDefault();
      renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");
      await settleLegendList();
      const composer = getFocusedComposerControls();
      if (!composer) throw new Error("expected composer controls");
      expect(composer.catalogSelection.harnessId).toBe("codex");
      const before = useComposerHarnessMemoryStore.getState().byHost;
      act(() => {
        composer.controls.setPermission("full_access");
        composer.controls.setReasoning("high");
      });
      expect(sendRefused()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await settleLegendList();
      expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
        [],
      );
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
      expect(useComposerHarnessMemoryStore.getState().byHost).toEqual(before);
      await arriveWith(SESSION_SETTINGS);
      expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
        "claude",
      );
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    it("restores the same snapshot settings even after a picker edit in the locked box", async () => {
      installCodexDefault();
      renderDestinationMidMove(SESSION_SETTINGS);
      await screen.findByTestId("chat-live-move-status");
      await settleLegendList();
      const composer = getFocusedComposerControls();
      if (!composer) throw new Error("expected composer controls");
      const before = useComposerHarnessMemoryStore.getState().byHost;
      act(() => composer.controls.selectModel("codex", "queued-model"));
      expect(useComposerHarnessMemoryStore.getState().byHost).toEqual(before);
      expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
        "codex",
      );
      await arriveWith(SESSION_SETTINGS);
      expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
        "claude",
      );
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    it("uses the blank destination's default account after a profile pick during preview", async () => {
      installCodexDefault();
      installSignedOutCodexAccounts();
      renderDestinationMidMove(QUEUED_SETTINGS);
      await screen.findByTestId("chat-live-move-status");
      await settleLegendList();
      fireEvent.click(screen.getByRole("button", { name: /^queued-model/ }));
      fireEvent.keyDown(
        await screen.findByRole("button", { name: / profile: / }),
        {
          key: "Enter",
        },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: /^profile-home/ }),
      );
      await waitFor(() =>
        expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
          "profile-home",
        ),
      );
      fireEvent.keyDown(document, { key: "Escape" });
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          ...BLANK_CHAT,
          activeTurn: null,
        });
      });
      await settleLegendList();
      expect((await sendDraft()).profileId).toBe("profile-work");
    });

    it("defers warming the draft and remembering picks until the destination settings arrive", async () => {
      installCodexDefault();
      recordNegotiatedHostMethods(HOST_ID, ["chat.prestartRuntime"]);
      useComposerDraftStore.setState({ drafts: {} });
      renderDestinationMidMove(SESSION_SETTINGS);
      await screen.findByTestId("chat-live-move-status");
      await settleLegendList();
      const before = useComposerHarnessMemoryStore.getState().byHost;
      const editor = screen.getByTestId("composer-editor");
      fireEvent.focus(editor);
      fireEvent.paste(editor, {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? "my draft" : ""),
        },
      });
      await settleLegendList();
      expect(workspaceRpcTestState.prestartSettings).toEqual([]);
      const composer = getFocusedComposerControls();
      if (!composer) throw new Error("expected composer controls");
      act(() => {
        composer.controls.setPermission("supervised");
        composer.controls.setReasoning("high");
      });
      expect(useComposerHarnessMemoryStore.getState().byHost).toEqual(before);
      expect(workspaceRpcTestState.prestartSettings).toEqual([]);
      await arriveWith(QUEUED_SETTINGS);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "my draft",
      );
      await waitFor(() =>
        expect(workspaceRpcTestState.prestartSettings).toEqual([
          expect.objectContaining({
            harnessId: "codex",
            model: "queued-model",
          }),
        ]),
      );
      const arrived = getFocusedComposerControls();
      if (!arrived) throw new Error("expected composer controls");
      act(() => arrived.controls.setReasoning("high"));
      expect(
        useComposerHarnessMemoryStore
          .getState()
          .resolveModelSelection(HOST_ID, "codex", "queued-model")
          .reasoningEffort,
      ).toBe("high");
    });

    it("shows the source picker until the destination gives different settings", async () => {
      installCodexDefault();
      composerProvidersTestState.providers = [
        signedOutTerminalProvider("codex", []),
      ];

      renderDestinationMidMove(SESSION_SETTINGS);
      await screen.findByTestId("chat-live-move-status");
      await settleLegendList();
      expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
        "claude",
      );
      expect(screen.queryByText(/Sign in to Codex/)).toBeNull();
      await arriveWith(QUEUED_SETTINGS);
      expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
        "codex",
      );
      expect(screen.getByText(/Sign in to Codex/)).toBeTruthy();
    });

    it.each(["here", "elsewhere"])(
      "waits for the chat's own provider when a move starts %s without settings",
      async (where) => {
        installCodexDefault();
        composerProvidersTestState.providers = [
          signedOutTerminalProvider("codex", []),
          signedOutTerminalProvider("claude-code", []),
        ];

        const errors = vi.spyOn(toast, "error").mockReturnValue("toast-id");
        onTestFinished(() => errors.mockRestore());
        if (where === "elsewhere") {
          const transfer = vi
            .spyOn(servingWitness, "useChatLiveTransferTargetHostId")
            .mockReturnValue(HOST_ID);
          onTestFinished(() => transfer.mockRestore());
          chatHarness.installDeferred();
          renderChatTile();
        } else {
          renderDestinationMidMove(null);
        }
        await screen.findByTestId("chat-live-move-status");
        await settleLegendList();
        expect(screen.queryByText(/Sign in to Codex to run it/)).toBeNull();
        expect(errors.mock.calls.map((c) => c[0])).not.toContain(
          "Codex is signed out",
        );
        await arriveWith(SESSION_SETTINGS);
        expect(errors.mock.calls.map((c) => c[0])).not.toContain(
          "Codex is signed out",
        );
        expect(screen.getByText(/Sign in to Claude/)).toBeTruthy();
      },
    );

    it("keeps the conversation up and locks only the composer until the destination session is live", async () => {
      renderDestinationMidMove(null);

      const status = await screen.findByTestId("chat-live-move-status");
      expect(status.textContent).toContain("Moving to Studio…");
      await settleLegendList();
      expect(await screen.findByText("Carried across the move")).toBeTruthy();
      expect(sendRefused()).toBe(true);

      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshot(chatHarness.callbacks(), "owner", [], null);
      });

      await waitFor(() => {
        expect(screen.queryByTestId("chat-live-move-status")).toBeNull();
      });
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
      expect(sendRefused()).toBe(false);
    });

    it("withdraws the old host's stream failure raised mid-move once the destination is live", async () => {
      renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      act(() => {
        emitChatStreamErrorNotification({
          hostId: "host-source",
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          details: {
            code: "CHAT_NOT_VISIBLE",
            reason: "The chat is not on this computer.",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        });
      });

      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshot(chatHarness.callbacks(), "owner", [], null);
      });

      await waitFor(() => {
        expect(useAppLocalNotificationsStore.getState().byId).toEqual({});
      });
    });

    it("keeps the numbered stays through a reconnecting stream and drops only pending on a terminal close", async () => {
      chatHarness.installDeferred();
      const sourceHostId = "host-source";
      const address = move(sourceHostId, HOST_ID);
      const firstOperationId = "first-move";
      const firstPress = beginChatLiveMove({
        ...address,
        operationId: firstOperationId,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
      const sourceStay = {
        ownerHostId: sourceHostId,
        ownerUserId: "owner-1",
        ownerEpoch: 3,
      };
      recordNumberedChatAnswer({
        ...address,
        operationId: firstOperationId,
        press: firstPress,
        stay: sourceStay,
        confirmed: true,
      });
      const operationId = "second-move";
      const press = beginChatLiveMove({
        ...address,
        operationId,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
      const pending = { ...sourceStay, ownerHostId: HOST_ID, ownerEpoch: 4 };
      recordNumberedChatAnswer({
        ...address,
        operationId,
        press,
        stay: pending,
        confirmed: false,
      });
      completeChatLiveMoveRequest({
        ...address,
        operationId,
        ownerHostId: HOST_ID,
      });
      renderChatTile();
      await screen.findByTestId("chat-live-move-status");

      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
      expect(readNumberedChatMove(EPIC_ID, CHAT_ARTIFACT.id)).toMatchObject({
        confirmed: sourceStay,
        pending,
      });

      act(() =>
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "CHAT_MOVE_FAILED",
              reason: "The move did not finish.",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        ),
      );
      expect(readNumberedChatMove(EPIC_ID, CHAT_ARTIFACT.id)).toMatchObject({
        confirmed: sourceStay,
        pending: null,
      });
    });

    it("releases the move when the destination's lease goes dead, rather than staying on Moving", async () => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
      const authority = startChatTileLossAuthority(HOST_ID);
      renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");

      act(() => {
        authority.loseSession(HOST_ID);
        authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      });

      await waitFor(() => {
        expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
      });
      expect(screen.queryByTestId("chat-live-move-status")).toBeNull();
    });

    it.each([
      { code: "CHAT_NOT_VISIBLE", phase: null },
      { code: "CHAT_STORE_UNUSABLE", phase: "failed" },
    ])(
      "ends the wait when the destination closes $code, leaving phase $phase",
      async ({ code, phase }) => {
        renderDestinationMidMove(null);
        await screen.findByTestId("chat-live-move-status");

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

        await waitFor(() => {
          expect(
            getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase ?? null,
          ).toBe(phase);
        });
      },
    );

    /** The destination closes this tile's chat: a move there ended without it. */
    function closeForFailedMove(): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "CHAT_MOVE_FAILED",
              reason: "The move did not finish.",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    it("moves the chat again from a failed move's Try again, waiting until the host takes it", async () => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.accepted).toBe(false);
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });
      const streams = chatHarness.streamCreations();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(chatHarness.streamCreations()).toBe(streams);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase).toBe("moving");

      // Once the host has taken the move, that close is this move's failure.
      act(() => {
        completeChatLiveMoveRequest({
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
          ownerHostId: HOST_ID,
          targetLabel: null,
        });
      });

      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase).toBe("failed");
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.retry).toBe(retry);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it("keeps the carried conversation up while a second try waits, until that try fails", async () => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: [CARRIED_MESSAGE],
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await settleLegendList();

      expect(await screen.findByText("Carried across the move")).toBeTruthy();

      act(() => {
        completeChatLiveMoveRequest({
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
          ownerHostId: HOST_ID,
          targetLabel: null,
        });
      });

      expect(screen.queryByText("Carried across the move")).toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it.each([
      { tracked: "no tracked move", targetHostId: null },
      { tracked: "a move to another host", targetHostId: "host-other" },
    ])(
      "opens the chat again from a failed move's Try again with $tracked",
      async ({ targetHostId }) => {
        chatHarness.installDeferred();
        renderChatTile();
        await advanceLegendListTime(0);
        closeForFailedMove();
        const retry = vi.fn();
        if (targetHostId !== null) {
          act(() => {
            failChatLiveMove({
              ...move("host-source", targetHostId),
              errorMessage: null,
              retry,
            });
          });
        }
        expect(
          screen.getByText("This bot couldn’t move to the host."),
        ).toBeTruthy();
        expect(screen.getByText("The move did not finish.")).toBeTruthy();
        const streams = chatHarness.streamCreations();

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));

        expect(retry).not.toHaveBeenCalled();
        expect(chatHarness.streamCreations()).toBe(streams + 1);
      },
    );

    it("keeps Send draft-only through a failed move while the pool copy is late", async () => {
      const { authority } = await openChatBeforeComputerLoss(true);
      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry: vi.fn(),
        });
      });
      expect(sendRefused()).toBe(false);
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      expect(screen.getByText("Couldn't move to Studio.")).toBeTruthy();
      expect(screen.getByText("Computer copy")).toBeTruthy();
      expect(sendRefused()).toBe(true);
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await advanceLegendListTime(0);
      expect(chatDraftPlainText()).toBe("kept words");
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("shows a failed move with Retry and Change host, leaving the composer usable", async () => {
      directoryListTestState.entries = [
        remoteEntry(HOST_ID, null),
        remoteEntry("host-target", null),
      ];
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();
      const retry = vi.fn();

      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry,
        });
      });

      expect(screen.getByText("Couldn't move to Studio.")).toBeTruthy();
      expect(sendRefused()).toBe(false);
      fireEvent.click(screen.getByTestId("chat-live-move-retry"));
      expect(retry).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId("chat-live-move-change-host"));
      expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("Couldn't move to Studio.")).toBeTruthy();
    });

    function nonAnsweringHostRows(hostId: string): ReadonlyArray<{
      readonly target: string;
      readonly listed: ReadonlyArray<HostDirectoryEntry>;
    }> {
      return [
        {
          target: "sleeps",
          listed: [
            remoteEntry(hostId, {
              ...sandboxFacts(null),
              state: "suspended",
            }),
          ],
        },
        {
          target: "is offline",
          listed: [offline(remoteEntry(hostId, null))],
        },
        { target: "is not listed", listed: [] },
      ];
    }

    it.each(nonAnsweringHostRows("host-target"))(
      "opens the list from a failed move's Retry, sending nothing, while its host $target",
      async ({ listed }) => {
        directoryListTestState.entries = [
          remoteEntry(HOST_ID, null),
          ...listed,
        ];
        openThisChatTab();
        renderChatTile();
        await waitForChatTileLoaded();
        const retry = vi.fn();
        act(() => {
          failChatLiveMove({
            ...move(HOST_ID, "host-target"),
            errorMessage: null,
            retry,
          });
        });

        fireEvent.click(screen.getByTestId("chat-live-move-retry"));

        expect(retry).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();
      },
    );

    it.each(nonAnsweringHostRows(HOST_ID))(
      "opens the list from a failed move's Try again, sending nothing, while its host $target",
      async ({ listed }) => {
        directoryListTestState.entries = listed;
        openThisChatTab();
        renderDestinationMidMove(null);
        await screen.findByTestId("chat-live-move-status");
        closeForFailedMove();
        const retry = vi.fn();
        act(() => {
          failChatLiveMove({
            ...move("host-source", HOST_ID),
            errorMessage: null,
            retry,
          });
        });

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));

        expect(retry).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();
        expect(
          useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
        ).toMatchObject({
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
        });
      },
    );

    it("opens the list when a second try waits past the deadline while its host goes offline", async () => {
      advanceElapsedTimeWithListClock();
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      openThisChatTab();
      const rendered = renderDestinationMidMove(null);
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

      directoryListTestState.entries = [offline(remoteEntry(HOST_ID, null))];
      rendered.rerender(
        chatTileTestTree(rendered.queryClient, true, CHAT_ARTIFACT),
      );
      await advanceLegendListTime(CHAT_LOAD_DEADLINE_MS + 1);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
      ).toMatchObject({
        chatId: CHAT_ARTIFACT.id,
        sourceHostId: "host-source",
      });
    });

    it("asks to move to the computer picked in the message box's own computer control", async () => {
      taskScopeTestState.scope = { kind: "known", teamId: null };
      const target = computer("host-target", "Studio");
      directoryListTestState.entries = [remoteEntry(HOST_ID, null), target];
      const binding = personalBinding(target.hostId);
      hostBindingsTestState.byHostId = new Map([
        [
          target.hostId,
          {
            ...binding,
            environment: { ...binding.environment, ownerId: "owner-1" },
          },
        ],
      ]);
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => workspaceSelectorTestState.moveToHost?.(target.hostId));

      const dialog = screen.getByRole("dialog", { name: "Move bot" });
      expect(
        within(dialog).getByRole("button", { name: "Move to" }).textContent,
      ).toContain("Studio");
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
      ).toMatchObject({ chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID });
    });

    it("keeps the move dialog open while a new move starts and is refused", async () => {
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry: null,
        });
      });
      fireEvent.click(screen.getByTestId("chat-live-move-change-host"));

      act(() => {
        beginChatLiveMove({
          ...move(HOST_ID, "host-target"),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry: null,
        });
      });
      expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();

      // A refused move leaves no move behind.
      act(() => {
        clearChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id);
      });
      expect(screen.getByRole("dialog", { name: "Move bot" })).toBeTruthy();
    });

    it("drops a failed move's banner on Dismiss", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry: null,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      expect(screen.queryByTestId("chat-live-move-failed")).toBeNull();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
    });
  });

  it("keeps completed assistant fork actions visible during a newer active turn", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    await screen.findByText("Implementation is complete.");
    const forkButton = screen.getByTestId("assistant-fork-chat");

    if (!(forkButton instanceof HTMLButtonElement)) {
      throw new Error("expected fork button");
    }
    expect(forkButton.disabled).toBe(false);
  });

  it("seeds fork title from the latest projected chat title", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) {
      throw new Error("expected live epic handle");
    }

    act(() => {
      listChatRecords(
        handle,
        SEED.chats.map((row) => ({ ...row, title: "Latest title" })),
      );
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    await screen.findByText("Implementation is complete.");
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));

    const titleInput = await screen.findByLabelText("Fork bot title");
    if (!(titleInput instanceof HTMLInputElement)) {
      throw new Error("expected fork title input");
    }
    expect(titleInput.value).toBe("Fork - Latest title");
  });

  it.each([
    { chatId: "thread-Y", parentChatId: "thread-X", threadOf: "bot-B" },
    { chatId: "worker-Y", parentChatId: "thread-Y", threadOf: undefined },
  ])(
    "forks $chatId under its projected operational parent and keeps itself as the source",
    async ({ chatId, parentChatId, threadOf }) => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      setCourierDetailedView(chatId, true);
      harness.teardown();
      harness.install(
        {
          ...SEED,
          chats: [
            ...SEED.chats,
            {
              ...listedChatRecord({
                chatId,
                title: chatId,
                parentChatId,
                ownerUserId: "owner-1",
                originHostId: HOST_ID,
                docResident: true,
              }),
              threadOf,
              chatKind: threadOf === undefined ? "agent" : "thread",
            },
          ],
        },
        "editor",
      );
      renderChatTileWithNode({
        ...CHAT_ARTIFACT,
        id: chatId,
        name: chatId,
      });

      await waitFor(() =>
        expect(chatHarness.streamCreations()).toBeGreaterThan(0),
      );

      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          chatId,
          chatParentId: parentChatId,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
        });
      });

      await screen.findByText("Implementation is complete.");
      fireEvent.click(screen.getByTestId("assistant-fork-chat"));
      const forkButton = await screen.findByRole("button", { name: "Fork" });
      fireEvent.click(forkButton);

      await waitFor(() => {
        expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1);
      });
      expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
        parentId: threadOf ?? parentChatId,
        forkSource: {
          sourceChatId: chatId,
          interviewBlockId: null,
          carriedInterviews: "settled",
        },
      });
    },
  );

  it("routes a cloud-only thread fork under its bot while keeping thread-Y as source", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: true,
    });

    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));

    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    const requests = forkCreateTestState.mutate.mock.calls.map(
      ([request]) => request,
    );
    expect(requests[0]).toMatchObject({
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
    expect(requests.map((request) => request.parentId)).not.toContain(
      "thread-X",
    );
  });

  it("hands a staged cloud-only thread fork off with the bot as parent", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: true,
    });
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    await screen.findByRole("button", { name: "Fork" });
    const stagedSandbox: Extract<StagedSandboxTarget, { kind: "new" }> = {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
      name: "",
      wakeString: null,
    };
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(THREAD_FORK_SURFACE, stagedSandbox);
    });
    fireEvent.click(screen.getByRole("button", { name: "Fork" }));

    await waitFor(() => {
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });
    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends[0]?.request).toMatchObject({
      kind: "fork",
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
    expect(forkCreateTestState.mutate).not.toHaveBeenCalled();
  });

  it("waits for a cloud thread row before enabling fork, then routes to its bot", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: false,
      openByAddress: true,
    });
    const forkAction = screen.getByTestId("assistant-fork-chat");
    expect(forkAction).toMatchObject({ disabled: true });
    fireEvent.click(forkAction);
    expect(forkCreateTestState.mutate).not.toHaveBeenCalled();

    act(() => {
      cloudChatListTestState.knownChatIds.add("thread-Y");
      cloudChatListTestState.rowOverrides.set("thread-Y", {
        parentChatId: "thread-X",
        threadOf: "bot-B",
      });
      cloudChatListTestState.revision += 1;
      for (const listener of cloudChatListTestState.listeners) listener();
    });
    await waitFor(() =>
      expect(screen.getByTestId("assistant-fork-chat")).toMatchObject({
        disabled: false,
      }),
    );
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));
    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
  });

  it("forks a thread whose session states no parent with none, even when its cloud row names a bot", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: null,
      cloudThreadRow: true,
    });

    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));
    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
      parentId: null,
      forkSource: { sourceChatId: "thread-Y" },
    });
  });

  const TASKS = [
    { task: "an ordinary task", assistantTask: false },
    { task: "the assistant task", assistantTask: true },
  ];

  it.each(
    (["bot", "thread", "agent"] as const).flatMap((kind) =>
      TASKS.map((row) => ({ ...row, kind })),
    ),
  )(
    "offers Fork conversation on a $kind's reply outside the assistant task alone: $task",
    async ({ kind, assistantTask }) => {
      assistant.task = assistantTask;
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");

      act(() => {
        listChatRecords(
          handle,
          SEED.chats.map((row) => ({ ...row, chatKind: kind })),
        );
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          chatRole: { kind },
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
        });
      });
      await screen.findByText("Implementation is complete.");

      expect(screen.queryByTestId("assistant-fork-chat") !== null).toBe(
        !assistantTask,
      );
    },
  );

  it("lets a read-only environment viewer clone through the existing fork dialog", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("viewer", []);
    taskSandboxTestState.task = {
      kind: "sandbox",
      name: "Shared environment",
    };
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "Shared environment",
        environmentId: "env-team-shared",
      }),
    ];
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-2",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-2", username: "Viewer" },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(await screen.findByLabelText("Fork bot title")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });
});
