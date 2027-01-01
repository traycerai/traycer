/**
 * `<ChatTile />` computer loss, pool fallback while composing, and
 * returning-computer stream recovery and waiting-write settlement.
 */
import {
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  CHAT_TILE_TAB_ID,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  PENDING_DRAFT_CONTENT,
  SEED,
  SESSION_SETTINGS,
  approvalState,
  chatDraftPlainText,
  chatHarness,
  chatTileProviders,
  closeComputerStream,
  cloudChatListTestState,
  completePoolTask,
  directoryListTestState,
  dockChat,
  emitChatSnapshotWithMessages,
  expectPoolActionsAbsent,
  getButtonContainingText,
  harness,
  hostUserMessage,
  installChatTileSuiteHooks,
  installCompletePoolTaskWorker,
  loseComputerAndMoveTaskToPool,
  nextConversationCreateTestState,
  nextStepsAssistantMessage,
  offerPersonalSandbox,
  openChatBeforeComputerLoss,
  openChatOnComputer,
  openOwnedComputer,
  parkOnComputer,
  pasteComputerDraft,
  planAssistantMessage,
  poolChatRoutingTestState,
  poolComposerActionsTestState,
  poolTaskStateSnapshot,
  poolTaskStatusSnapshot,
  poolWindowedSnapshot,
  prepareShortChat,
  publishPoolDirectoryChange,
  queuedBeforeFirstTurn,
  readAuthorityDirectoryEntry,
  renderChatTile,
  renderChatTileWithNode,
  runningActiveTurn,
  runningShellOnProject,
  stageChatWorktreeDraft,
  startChatTileLossAuthority,
  streamingInterviewAssistantMessage,
  taskSandboxTestState,
  testWorktreeBinding,
  waitForChatTileLoaded,
  taskScopeTestState,
} from "./chat-tile-test-support";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { subscribeTeamMemberRemovedClose } from "@traycer-clients/shared/host-transport/team-member-removed-close";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { appHostDoorObserver } from "@/lib/host/host-door-observer";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  retryClosedChatSessions,
  subscribeChatSessionWakeRetry,
} from "@/lib/chats/chat-session-wake-retry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { QueryClient } from "@tanstack/react-query";
import { useChatAccessDenial } from "@/components/epic-canvas/renderers/use-chat-computer-return";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  hostDispatchIsCurrent,
  hostWithdrawal,
  noteHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useChatTileComposing } from "@/components/chat/composer/composer-composition";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { createReconnectOwner } from "@/hooks/chats/reconnect-send-owner";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import { openMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openMovedChatTab } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import { useTabsStore } from "@/stores/tabs/store";
import { pane as canvasPane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { drawQueueAsRows } from "./queue-rows-test-support";

describe("<ChatTile />", () => {
  installChatTileSuiteHooks();
  beforeEach(drawQueueAsRows);

  it("keeps draft input but blocks sending after the app moves a writable chat to the pool", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await waitForChatTileLoaded();
    const chatTile = screen.getByTestId("chat-tile");
    const chatTileQueries = within(chatTile);
    const chatTileSurfaceSelector = `[data-node-id="${CHAT_ARTIFACT.id}"]`;
    const chatTileSurface = chatTile.parentElement?.closest(
      chatTileSurfaceSelector,
    );
    if (!(chatTileSurface instanceof HTMLElement)) {
      throw new Error("expected the outer chat tile surface");
    }
    const chatTileSurfaceQueries = within(chatTileSurface);
    expect(chatTileSurface.getAttribute("data-node-id")).toBe(CHAT_ARTIFACT.id);
    const sendDisabled = (): boolean => {
      const button = chatTileQueries.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement))
        throw new Error("expected a Send button");
      return button.disabled;
    };
    expect(sendDisabled()).toBe(false);
    expect(chatTileQueries.getByText("Host chat content")).not.toBeNull();
    const ownerChatHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (ownerChatHandle === null) {
      throw new Error("expected the owner-served chat handle");
    }
    expect(
      effectiveChatAccessVerdict(ownerChatHandle.store.getState()),
    ).toEqual({ kind: "allowed" });
    expect(ownerChatHandle.store.getState().access?.canAct).toBe(true);

    const controller = getEpicSessionController();
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        HOST_ID,
      );
    });
    const liveEditor = chatTileQueries.getByTestId("composer-editor");
    const originalTaskHandle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (originalTaskHandle === null) {
      throw new Error("expected the computer-served task handle");
    }
    const poolSessions = installCompletePoolTaskWorker();
    expect(sendDisabled()).toBe(false);
    loseComputerAndMoveTaskToPool(authority);
    await waitFor(() => {
      expect(poolSessions).toHaveLength(1);
      expect(poolSessions[0]?.status).not.toBeNull();
      expect(poolSessions[0]?.state).not.toBeNull();
    });
    const poolSession = poolSessions.at(0);
    if (
      poolSession === undefined ||
      poolSession.status === null ||
      poolSession.state === null
    ) {
      throw new Error("expected the replacement pool task lanes");
    }
    const { status, state } = poolSession;
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(poolTaskStatusSnapshot("pool-chat-epoch"), true);
      state.onSnapshot(poolTaskStateSnapshot("pool-chat-epoch"));
    });
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        POOL_HOST_ID,
      );
      expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBe(
        originalTaskHandle,
      );
    });
    await waitFor(() => {
      const poolChatHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find(
          (handle) =>
            handle.epicId === EPIC_ID &&
            handle.chatId === CHAT_ARTIFACT.id &&
            handle.servingHostId === POOL_HOST_ID,
        );
      expect(poolChatHandle).toBeDefined();
      expect(
        poolChatHandle === undefined
          ? null
          : effectiveChatAccessVerdict(poolChatHandle.store.getState()),
      ).toEqual({ kind: "refused", code: "read-only-pool" });
      expect(poolChatHandle?.store.getState().snapshotLoaded).toBe(true);
    });
    const currentChatTile = chatTileSurfaceQueries.getByTestId("chat-tile");
    expect(chatTileSurface.isConnected).toBe(true);
    expect(
      currentChatTile.parentElement?.closest(chatTileSurfaceSelector),
    ).toBe(chatTileSurface);
    const currentChatTileQueries = within(currentChatTile);
    expect(
      currentChatTileQueries.getByText("Host chat content"),
    ).not.toBeNull();
    expect(sendDisabled()).toBe(true);
    expect(currentChatTileQueries.getByTestId("composer-editor")).toBe(
      liveEditor,
    );
    expect(liveEditor.getAttribute("contenteditable")).toBe("true");
    fireEvent.keyDown(liveEditor, { key: "Enter", ctrlKey: true });
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("does not send from an ownerless chat after the computer moves the task to the pool", async () => {
    taskScopeTestState.scope = { kind: "known", teamId: null };
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    const sandboxHostId = "ownerless-chat-sandbox";
    offerPersonalSandbox(authority, sandboxHostId, "ownerless-chat-sandbox-id");
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });

    renderChatTile();
    await waitForChatTileLoaded();
    const ownerlessChatHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (ownerlessChatHandle === null) {
      throw new Error("expected the ownerless computer chat handle");
    }
    expect(
      effectiveChatAccessVerdict(ownerlessChatHandle.store.getState()),
    ).toEqual({ kind: "allowed" });
    expect(screen.getByText("Host chat content")).not.toBeNull();
    const tileSurface = screen
      .getByTestId("chat-tile")
      .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`);
    const editor = screen.getByTestId("composer-editor");
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "ownerless pending draft" : "",
      },
    });
    expect(editor.textContent).toBe("ownerless pending draft");
    const pendingBeforeLoss =
      ownerlessChatHandle.store.getState().pendingUserMessages;
    const controller = getEpicSessionController();
    const originalTaskHandle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (originalTaskHandle === null) {
      throw new Error("expected the computer-served task handle");
    }
    const poolSessions = installCompletePoolTaskWorker();
    loseComputerAndMoveTaskToPool(authority);
    await waitFor(() => {
      expect(poolSessions).toHaveLength(1);
      expect(poolSessions[0]?.status).not.toBeNull();
      expect(poolSessions[0]?.state).not.toBeNull();
    });
    const poolSession = poolSessions.at(0);
    if (
      poolSession === undefined ||
      poolSession.status === null ||
      poolSession.state === null
    ) {
      throw new Error("expected the replacement pool task lanes");
    }
    const { status, state } = poolSession;
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(poolTaskStatusSnapshot("pool-chat-epoch"), true);
      state.onSnapshot(poolTaskStateSnapshot("pool-chat-epoch"));
    });
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        POOL_HOST_ID,
      );
      expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBe(
        originalTaskHandle,
      );
    });
    expect(ownerlessChatHandle.store.getState().connectionStatus).toBe(
      "closed",
    );
    expect(tileSurface).not.toBeNull();
    expect(
      screen
        .getByTestId("chat-tile")
        .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`),
    ).toBe(tileSurface);
    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(screen.getByTestId("chat-dead-tile-chat-1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.queryByTestId("composer-editor")?.getAttribute("contenteditable"),
    ).not.toBe("true");
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() => {
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce();
      expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    });
    const fallback = fleetHost("fallback-computer", "remote");
    act(() => {
      authority.publishFleet([...authority.fleetComputers(), fallback], null);
      authority.connectComputer(fallback.hostId);
      authority.finishReturnDamping();
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: fallback.hostId,
    });
    expect(
      screen
        .getByTestId("chat-tile")
        .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`),
    ).toBe(tileSurface);
    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    const disabledSend = screen.getByRole("button", { name: "Send" });
    expect(disabledSend.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(disabledSend);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      ),
    ).toBe(ownerlessChatHandle);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        sandboxHostId,
      ),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
    expect(ownerlessChatHandle.store.getState().pendingUserMessages).toEqual(
      pendingBeforeLoss,
    );
  });

  it("keeps a composing word's message box out of an inert record when the hosted session turns read-only, until the word ends", async () => {
    prepareShortChat();
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    const instanceId = CHAT_ARTIFACT.instanceId;
    onTestFinished(() => {
      cleanup();
      resetTileSurfaceMembershipForTesting();
      resetTileSurfaceEnvironmentRegistryForTesting();
      resetTileSurfaceGeometryCoordinatorForTesting();
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    useEpicCanvasStore.setState({
      tabsById: {
        "tab-1": { tabId: "tab-1", epicId: EPIC_ID, name: "Epic" },
      },
      canvasByTabId: {
        "tab-1": {
          root: canvasPane("p1", [instanceId]),
          activePaneId: "p1",
          tilesByInstanceId: { [instanceId]: CHAT_ARTIFACT },
          sizesByGroupId: {},
        },
      },
      openTabOrder: ["tab-1"],
      activeTabId: "tab-1",
    });
    useTabsStore.setState((state) => ({
      ...state,
      items: [
        {
          kind: "tab" as const,
          id: "tab:epic:tab-1",
          ref: { kind: "epic" as const, id: "tab-1" },
        },
      ],
      activeItemId: "tab:epic:tab-1",
      stripOrder: [{ kind: "epic" as const, id: "tab-1" }],
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <StableTileSurfaceHost
          renderRecordBody={() => (
            <ChatTile
              node={CHAT_ARTIFACT}
              viewTabId="tab-1"
              tileId="p1"
              isActive
            />
          )}
        />,
        CHAT_ARTIFACT.hostId,
      ),
    );
    const publish = (readOnly: boolean): void => {
      act(() => {
        publishTileSurfaceEnvironment(
          buildSyntheticTileSurfaceEnvironment(instanceId, {
            identity: {
              instanceId,
              tileKind: "chat",
              contentId: CHAT_ARTIFACT.id,
              epicId: EPIC_ID,
              hostId: CHAT_ARTIFACT.hostId,
            },
            presentation: {
              topLevelVisible: true,
              topLevelFocused: true,
              readOnly,
            },
          }),
        );
      });
    };
    publish(false);
    const editor = await screen.findByTestId("composer-editor");
    await settleLegendList();
    expect(editor.closest("[inert]")).toBeNull();
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));

    publish(true);

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.closest("[inert]")).toBeNull();

    fireEvent.compositionEnd(editor);
    await waitFor(() => {
      expect(editor.closest("[inert]")).not.toBeNull();
    });
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("shows the pool actions at once when the cloud starts serving and no word is being composed", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTile();
    await waitForChatTileLoaded();
    expect(screen.getByTestId("composer-editor")).not.toBeNull();

    loseComputerAndMoveTaskToPool(authority);

    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("keeps the message box until a composing word reaches the draft, then shows the pool actions", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");

    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));
    loseComputerAndMoveTaskToPool(authority);

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    const send = screen.getByRole("button", { name: "Send" });
    expect(
      send instanceof HTMLButtonElement &&
        (send.disabled || send.getAttribute("aria-disabled") === "true"),
    ).toBe(true);

    fireEvent.compositionEnd(editor);
    expect(
      await screen.findByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(
      JSON.stringify(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ),
    ).toContain("composedword");
  });

  it.each(["without a question", "with a pending simple question"] as const)(
    "keeps an owner-tagged chat's message box while a word is composed as its owner dies and the chat moves to a pool session that has not answered, including after composition ends (%s)",
    async (question) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(SEED, "editor");
      chatHarness.install("owner", []);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useComposerDraftStore.setState({ drafts: {} });
      const authority = startChatTileLossAuthority(HOST_ID);
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await waitForChatTileLoaded();
      if (question === "with a pending simple question") {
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
        await screen.findByRole("region", { name: "Question from the agent" });
      }
      const editor = screen.getByTestId("composer-editor");
      const paragraph = editor.querySelector("p");
      if (paragraph === null) throw new Error("expected the editor paragraph");
      // What the tab body reads to hold its swap to the copy, by this tile's id.
      const tabBodyReads = renderHook(() =>
        useChatTileComposing(CHAT_ARTIFACT.instanceId),
      );
      expect(tabBodyReads.result.current).toBe(false);

      fireEvent.compositionStart(editor);
      paragraph.appendChild(document.createTextNode("composedword"));
      chatHarness.installDeferred();
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      act(() => {
        authority.goCold(HOST_ID);
      });
      await completePoolTask(poolTask);

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(tabBodyReads.result.current).toBe(true);

      fireEvent.compositionEnd(editor);
      await waitFor(() => {
        expect(
          __getChatSessionRegistryForTests()
            .listHandles()
            .some((handle) => handle.servingHostId === POOL_HOST_ID),
        ).toBe(true);
      });
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(tabBodyReads.result.current).toBe(false);
      expect(chatHarness.sent).toHaveLength(0);
      expect(chatDraftPlainText()).toBe("composedword");
    },
  );

  it("keeps an offline computer's transcript until the cloud's copy is there, and keeps the box's text", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const editor = screen.getByTestId("composer-editor");
    const connect = () =>
      screen.getByRole("button", { name: "Connect a computer" });

    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);

    expect(screen.getByText("Computer copy")).toBeTruthy();
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(connect()).toBeTruthy();

    await content("Cloud copy", false);

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText("Computer copy")).toBeNull();
    expect(connect()).toBeTruthy();
    expect(
      screen.queryByText("Reconnecting to your computer. Sending is paused."),
    ).toBeNull();
    expect(chatDraftPlainText()).toBe("kept words");
  });

  it.each([
    ["owner-1", "Change host"],
    ["other-person", "Clone"],
  ])(
    "offers %s the %s action and retires the editor on loss of task permission",
    async (owner, button) => {
      const { authority, content } = await openChatOnComputer(
        true,
        "remote",
        true,
        owner,
      );
      const editor = screen.getByTestId("composer-editor");
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      await content("Cloud copy", false);
      const other = fleetHost("other-computer", "remote");
      act(() => {
        authority.publishFleet([...authority.fleetComputers(), other], null);
        authority.connectComputer(other.hostId);
        authority.finishReturnDamping();
      });
      await advanceLegendListTime(0);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.getByRole("button", { name: button })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Start a sandbox" }),
      ).toBeNull();
      const task = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (!task) throw new Error("expected the active task");
      act(() => task.store.setState({ permissionRole: null }));
      await advanceLegendListTime(0);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      act(() => {
        task.store.setState({
          permissionRole: null,
          confirmedPermissionRole: null,
          accessLost: true,
        });
      });
      await advanceLegendListTime(0);
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(chatDraftPlainText()).toBe("kept words");
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it.each(["next step", "plan", "confirmation"])(
    "pauses a %s with the away box before the cloud snapshot",
    async (action) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      if (action === "confirmation") stageChatWorktreeDraft("/wt/a");
      const { authority } = await openChatBeforeComputerLoss(true);
      const show = async () => {
        const frame = poolWindowedSnapshot({
          canAct: true,
          messageText: "Computer copy",
          additionalMessages: [
            openMessageSchema.parse(
              action === "plan"
                ? planAssistantMessage()
                : nextStepsAssistantMessage(),
            ),
          ],
        });
        act(() => {
          chatHarness.callbacks().onWindowedSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              worktreeBinding: testWorktreeBinding(),
              managedCommands:
                action === "confirmation" ? [runningShellOnProject()] : [],
            },
          });
        });
        await settleLegendList();
      };
      await show();
      const button = () =>
        getButtonContainingText(
          action === "plan" ? "Implement" : "/implementation-validation all",
        );
      expect(button().disabled).toBe(false);
      if (action === "confirmation") {
        fireEvent.click(button());
        await advanceLegendListTime(0);
        expect(
          screen
            .getByTestId("teardown-commit-immediate")
            .hasAttribute("disabled"),
        ).toBe(false);
      }
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      expect(screen.getByText("Computer copy")).toBeTruthy();
      const paused =
        action === "confirmation"
          ? screen.getByTestId("teardown-commit-immediate")
          : button();
      expect(paused.hasAttribute("disabled")).toBe(true);
      fireEvent.click(paused);
      expect(chatHarness.sent).toHaveLength(0);
      act(() => {
        authority.connectComputer(HOST_ID);
        authority.finishReturnDamping();
      });
      await advanceLegendListTime(0);
      await show();
      expect(chatHarness.sent).toHaveLength(0);
      const restored =
        action === "confirmation"
          ? screen.getByTestId("teardown-commit-immediate")
          : button();
      expect(restored.hasAttribute("disabled")).toBe(false);
    },
  );

  it("finishes an away clone after the original computer returns", async () => {
    openMovedChatTab({
      tabId: CHAT_TILE_TAB_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: HOST_ID,
    });
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
    });
    const reply = Promise.withResolvers<{
      chatId: string;
      initialTurnStarted: boolean;
    }>();
    nextConversationCreateTestState.useRealMutation = true;
    nextConversationCreateTestState.reply = reply.promise;
    poolChatRoutingTestState.namedHostClientsEnabled = true;
    const { authority, content } = await openChatOnComputer(
      true,
      "remote",
      true,
      "other-person",
    );
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    const other = fleetHost("other-computer", "remote");
    act(() => {
      authority.publishFleet([...authority.fleetComputers(), other], null);
      authority.connectComputer(other.hostId);
      authority.finishReturnDamping();
    });
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    await advanceLegendListTime(0);
    expect(nextConversationCreateTestState.calls).toMatchObject([
      { hostId: other.hostId },
    ]);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Live again", true);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    const original = readComposerDraftSnapshot(CHAT_ADDRESS);
    await act(async () => {
      reply.resolve({ chatId: "actual-clone", initialTurnStarted: false });
      await reply.promise;
    });
    await advanceLegendListTime(0);
    expect(
      readComposerDraftSnapshot({ ...CHAT_ADDRESS, chatId: "actual-clone" })
        .content,
    ).toEqual(original.content);
    const canvas =
      useEpicCanvasStore.getState().canvasByTabId[CHAT_TILE_TAB_ID];
    if (canvas === undefined) throw new Error("The clone has no canvas");
    expect(Object.values(canvas.tilesByInstanceId)).toContainEqual(
      expect.objectContaining({ id: "actual-clone", hostId: other.hostId }),
    );
    expect(chatDraftPlainText()).toBe("kept words");
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps approvals and dock controls active while the chat stream is still open during a restart", async () => {
    dockChat.forced = true;
    const { authority } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        queue: { status: "running", items: [queuedBeforeFirstTurn] },
      });
      callbacks.onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });
    await advanceLegendListTime(0);
    const expectControls = () => {
      for (const name of [
        "Approve",
        "Edit queued message",
        "Delete queued message",
      ]) {
        expect(
          screen.getByRole("button", { name }).hasAttribute("disabled"),
        ).toBe(false);
      }
    };
    expectControls();
    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
    });
    expect(screen.getByText("Reconnecting to your computer.")).toBeTruthy();
    expectControls();
  });

  it.each([
    "local",
    "remote",
    "missing entry",
    "missing lease",
    "closed with missing entry",
  ] as const)(
    "keeps the live owner editor through a short restart with %s",
    async (kind) => {
      const { authority, content } = await openChatOnComputer(
        true,
        kind === "remote" ? "remote" : "local",
        true,
        "owner-1",
      );
      const editor = screen.getByTestId("composer-editor");
      const check = async () => {
        await advanceLegendListTime(0);
        expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Connect a computer" }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Start a sandbox" }),
        ).toBeNull();
        expect(
          screen.queryByText(
            /Read-only viewer|showing the last published copy/i,
          ),
        ).toBeNull();
      };
      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
      // A restart announcement can end before the last socket is lost.
      if (kind === "local") {
        act(() => {
          authority.expectRestart(HOST_ID);
          authority.loseSession(HOST_ID);
        });
        await check();
        act(() => {
          authority.connectComputer(HOST_ID);
        });
        await check();
      }
      act(() => {
        authority.loseSession(HOST_ID);
      });
      await check();
      if (kind === "closed with missing entry") {
        act(() =>
          closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
        );
        await check();
      }
      const directory =
        kind === "missing entry" || kind === "closed with missing entry"
          ? vi
              .spyOn(MOCK_HOST_DIRECTORY, "findById")
              .mockImplementation((id) =>
                id === HOST_ID ? null : readAuthorityDirectoryEntry(id),
              )
          : null;
      act(() => {
        authority.stopComputer(
          HOST_ID,
          kind === "missing lease" ? "selection-first" : "snapshot",
        );
        publishPoolDirectoryChange();
      });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(
        authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
          ?.status,
      ).toBe("dead");
      await check();
      await advanceLegendListTime(16500);
      await check();
      act(() => authority.connectOtherWindowFirst(HOST_ID));
      await check();
      act(() => {
        authority.advance(11_000);
      });
      await advanceLegendListTime(11_000);
      await check();
      directory?.mockRestore();
      act(() => {
        authority.connectComputer(HOST_ID);
        publishPoolDirectoryChange();
      });
      await check();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await check();
      await content("Fresh computer snapshot", true);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("kept words");
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("allows a fresh wait for a second restart after the chat fully recovered", async () => {
    const { authority, content } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    const editor = screen.getByTestId("composer-editor");
    const lose = () => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      authority.loseSession(HOST_ID);
    };
    act(lose);
    await advanceLegendListTime(0);
    act(() => {
      authority.advance(20_000);
      authority.connectComputer(HOST_ID);
    });
    await content("Returned between restarts", true);
    act(() => {
      authority.advance(65_000);
      lose();
      authority.stopComputer(HOST_ID, "snapshot");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.advance(5_000);
    });
    await advanceLegendListTime(0);
    expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
    expect(editor.textContent).toContain("kept words");
    act(() => {
      authority.advance(85_000);
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
  });

  it("releases a closed editor on time when only the other window has reconnected", async () => {
    const { authority, content } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    const directory = vi
      .spyOn(MOCK_HOST_DIRECTORY, "findById")
      .mockImplementation((id) =>
        id === HOST_ID ? null : readAuthorityDirectoryEntry(id),
      );
    act(() => {
      authority.stopComputer(HOST_ID, "snapshot");
      publishPoolDirectoryChange();
    });
    const advance = async (ms: number) => {
      act(() => {
        authority.advance(ms);
      });
      await advanceLegendListTime(ms);
    };
    await advance(16_500);
    act(() => authority.connectOtherWindowFirst(HOST_ID));
    await advance(73_499);
    expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
    await advance(1);
    expect(
      authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
    ).toBe("ready");
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    await content("Published copy after a sibling reconnects", false);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("kept words");
    directory.mockRestore();
    act(() => {
      authority.connectComputer(HOST_ID);
      publishPoolDirectoryChange();
    });
    await advanceLegendListTime(0);
    await content("Back on the computer", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it.each(["returns", "expires", "boots"] as const)(
    "keeps the live editor when a local team computer is briefly listed as remote until it %s",
    async (ending) => {
      const team = { kind: "team", id: "team-1", name: "Team" } as const;
      const listComputer = (kind: "local" | "remote") => {
        const entry =
          kind === "local" ? MOCK_HOST_ENTRY : remoteEntry(HOST_ID, null);
        directoryListTestState.entries = [{ ...entry, owner: team }];
      };
      listComputer("local");
      const { authority, content } = await openChatOnComputer(
        true,
        "local",
        true,
        "owner-1",
      );
      const editor = screen.getByTestId("composer-editor");
      const expectEditor = async () => {
        await advanceLegendListTime(0);
        expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
        expect(
          __getChatSessionRegistryForTests()
            .listHandles()
            .some((handle) => handle.servingHostId === POOL_HOST_ID),
        ).toBe(false);
      };
      const publish = (kind: "local" | "remote") => {
        listComputer(kind);
        authority.publishFleet(
          [{ ...fleetHost(HOST_ID, kind), teamOwned: true }],
          kind === "local" ? HOST_ID : null,
        );
        publishPoolDirectoryChange();
        expect(MOCK_HOST_DIRECTORY.findById(HOST_ID)).toMatchObject({
          hostId: HOST_ID,
          kind,
          owner: team,
        });
      };
      // The desktop recorded a brief expected restart, then a live session
      // and a new loss. Discovery changed 11 ms after that loss.
      act(() => {
        publish("local");
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        authority.expectRestart(HOST_ID);
        authority.loseSession(HOST_ID);
      });
      await expectEditor();
      act(() => {
        authority.connectComputer(HOST_ID);
      });
      await expectEditor();
      act(() => {
        authority.loseSession(HOST_ID);
      });
      await expectEditor();
      act(() => {
        authority.advance(11);
        publish("remote");
      });
      await expectEditor();
      // Three refusals in 252 ms, then 19 more in the next 447 ms.
      for (const delay of [489, 55, 197]) {
        act(() => {
          authority.advance(delay);
          authority.refuseDial(HOST_ID);
        });
        await expectEditor();
      }
      act(() => {
        authority.advance(447);
        for (let i = 0; i < 19; i++) authority.refuseDial(HOST_ID);
      });
      expect(
        authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
      ).toBe("dead");
      await expectEditor();
      act(() => {
        authority.advance(9624);
        if (ending === "boots") {
          directoryListTestState.entries = [
            {
              ...MOCK_HOST_ENTRY,
              owner: team,
              websocketUrl: null,
              transportDialability: "not-dialable",
            },
          ];
          publishPoolDirectoryChange();
          expect(MOCK_HOST_DIRECTORY.findById(HOST_ID)).toMatchObject({
            kind: "local",
            owner: team,
            websocketUrl: null,
            transportDialability: "not-dialable",
          });
        }
        authority.publishFleet(
          [{ ...fleetHost(HOST_ID, "local"), teamOwned: true }],
          HOST_ID,
        );
        authority.connectOtherWindowFirst(HOST_ID);
      });
      await expectEditor();
      // The shared ready lease arrives before this window rediscovers its local row.
      act(() => {
        authority.advance(1);
      });
      if (ending !== "returns") {
        const remaining = 90_000 - (11 + 489 + 55 + 197 + 447 + 9624 + 1);
        act(() => {
          authority.advance(remaining - 1);
        });
        await advanceLegendListTime(89_999);
        await expectEditor();
        act(() => {
          authority.advance(1);
        });
        await advanceLegendListTime(1);
        expect(
          __getChatSessionRegistryForTests()
            .listHandles()
            .some((handle) => handle.servingHostId === POOL_HOST_ID),
        ).toBe(true);
        await content("Published copy after relay timeout", false);
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(chatDraftPlainText()).toBe("kept words");
        expect(chatHarness.sent).toHaveLength(0);
        return;
      }
      await expectEditor();
      act(() => {
        publish("local");
      });
      await expectEditor();
      act(() => {
        authority.connectComputer(HOST_ID);
      });
      await expectEditor();
      await content("New session after restart", true);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("kept words");
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("falls back after three relay absence reports even during an announced restart", async () => {
    const { authority, content } = await openChatOnComputer(
      true,
      "remote",
      true,
      "owner-1",
    );
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    for (let i = 0; i < 3; i++) {
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      act(() => {
        if (i !== 0) authority.advance(15_000);
        authority.reportAbsent(HOST_ID);
      });
      await advanceLegendListTime(0);
    }
    expect(
      authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
    ).toBe("restarting-expected");
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    await content("Copy after confirmed absence", false);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(screen.getByText("Copy after confirmed absence")).toBeTruthy();
    expect(chatDraftPlainText()).toBe("kept words");
  });

  it.each([
    ["offline", HOST_ID],
    ["connectable", HOST_ID],
    ["connectable", ""],
  ] as const)(
    "keeps both draft actions for an unavailable computer (%s, label %s)",
    async (connectivity, label) => {
      const lookup = MOCK_HOST_DIRECTORY.findById;
      const remote = remoteEntry(HOST_ID, null);
      const row = {
        ...remote,
        label,
        remoteStatus: { ...remote.remoteStatus, connectivity },
      };
      const listed = vi
        .spyOn(MOCK_HOST_DIRECTORY, "findById")
        .mockImplementation((id) => (id === HOST_ID ? row : lookup(id)));
      onTestFinished(() => listed.mockRestore());
      directoryListTestState.entries = [row];
      const { authority, content } = await openChatOnComputer(
        true,
        "remote",
        true,
        "owner-1",
      );
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(15_000);
      await content("Cloud after loss", false);
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Start a sandbox" }),
      ).toBeTruthy();
      expect(chatDraftPlainText()).toBe("kept words");
      if (label === "") {
        expect(screen.queryByTestId("chat-composer-offline")).toBeNull();
        return;
      }
      expect(
        screen.getByTestId("chat-composer-offline").textContent,
      ).not.toContain(HOST_ID);
      expect(screen.getByTestId("chat-composer-offline").textContent).toContain(
        connectivity === "offline"
          ? "is offline — sending is paused"
          : "It may be asleep, or this network may be blocking the connection. Sending is paused.",
      );
    },
  );

  it.each(["empty", "filled"])(
    "keeps the %s editor through the computer deadline, pool snapshot and return",
    async (draft) => {
      const { authority, content } = await openChatOnComputer(
        true,
        "local",
        true,
        "owner-1",
      );
      if (draft === "empty")
        useComposerDraftStore
          .getState()
          .replaceDraft(
            { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
            { type: "doc", content: [{ type: "paragraph" }] },
            null,
          );
      await advanceLegendListTime(0);
      const editor = screen.getByTestId("composer-editor");
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        authority.stopComputer(HOST_ID, "snapshot");
        authority.advance(89_999);
      });
      await advanceLegendListTime(0);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      act(() => {
        authority.advance(1);
      });
      await advanceLegendListTime(0);
      expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
      await advanceLegendListTime(15_000);
      expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
      await content("Cloud copy after expiry", false);
      expect(screen.getByText("Cloud copy after expiry")).toBeTruthy();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.getByText(/is offline — sending is paused/)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Start a sandbox" }),
      ).toBeTruthy();
      expect(chatDraftPlainText()).toBe(draft === "empty" ? "" : "kept words");
      pasteComputerDraft("new text");
      fireEvent.keyDown(editor, { key: "Enter" });
      await advanceLegendListTime(0);
      expect(chatDraftPlainText()).toContain("new text");
      act(() => {
        authority.connectComputer(HOST_ID);
        authority.finishReturnDamping();
      });
      await advanceLegendListTime(0);
      act(() => {
        const owner = chatHarness.callbacksAt(0);
        owner.onConnectionStatus("open", null, null, null);
        owner.onWindowedSnapshot(
          poolWindowedSnapshot({
            ownerUserId: "owner-1",
            messageText: "Back online",
            canAct: true,
          }),
        );
      });
      await settleLegendList();
      expect(screen.getByText("Back online")).toBeTruthy();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.queryByText(/is offline — sending is paused/)).toBeNull();
      expect(chatDraftPlainText()).toContain("new text");
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  async function restartChatComputer(drop: "reconnecting" | "closed") {
    const { authority, content } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    const editor = screen.getByTestId("composer-editor");
    const expectEditor = () => {
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("kept words");
      expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
    };

    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(
      authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
        ?.status,
    ).toBe("restarting-expected");
    const line = screen.getByTestId("chat-composer-reconnecting");
    expectEditor();

    act(() => {
      if (drop === "closed")
        closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
      else
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
    });
    expectEditor();
    return { authority, content, editor, expectEditor };
  }

  it("keeps an open live chat editor while its computer returns, until a fresh snapshot", async () => {
    const { authority, content, editor, expectEditor } =
      await restartChatComputer("closed");
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(0);
    expect(
      authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
        ?.status,
    ).toBe("ready");
    expectEditor();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await content("Computer snapshot after return", true);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.textContent).toContain("kept words");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it.each(["directory-removed", "computer-dead", "signed-out"] as const)(
    "ends the open chat's reconnecting state on %s",
    async (ending) => {
      const { authority, content } = await restartChatComputer("reconnecting");
      act(() => {
        if (ending === "directory-removed") {
          authority.publishFleet([], null);
          authority.publishRegistry([]);
        } else if (ending === "computer-dead") authority.goCold(HOST_ID);
        else useAuthStore.getState().setSignedOut();
      });
      await advanceLegendListTime(0);

      if (ending === "signed-out") {
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        return;
      }
      await content("Pool copy after owner ended", false);
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Start a sandbox" }),
      ).toBeTruthy();
      expect(chatDraftPlainText()).toBe("kept words");
    },
  );

  async function holdCopyAcrossComputerRestart(
    code: Parameters<typeof closeComputerStream>[1],
  ) {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(87);
    act(() => closeComputerStream(owner, code));
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    return { before, content, authority };
  }

  it("shows the returning computer's owner a reconnect notice without Clone until the live snapshot", async () => {
    await holdCopyAcrossComputerRestart("UNAUTHORIZED");
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(screen.getByText(/Reconnecting to/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("keeps the returning computer's owner out of viewer mode when the next stream drops just after a snapshot", async () => {
    const { authority, content } = await holdCopyAcrossComputerRestart(
      "TEAM_MEMBER_REMOVED",
    );
    await content("First return", true);
    const live = chatHarness.callbacks();
    await advanceLegendListTime(8);
    act(() => {
      closeComputerStream(live, "TEAM_MEMBER_REMOVED");
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Second cloud copy", false);
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(5000);
    expect(
      screen.getByText("Reconnecting to your computer. Sending is paused."),
    ).toBeTruthy();
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    await advanceLegendListTime(60_000);
    const stalled = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(stalled + 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expectComputerWritePaused();
    await content("Second return", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it.each([
    "UNAUTHORIZED",
    "TEAM_MEMBER_REMOVED",
    "EPIC_ACCESS_DENIED",
  ] as const)(
    "opens a fresh stream for the returning computer after %s and restores the draft",
    async (code) => {
      const { before, content } = await holdCopyAcrossComputerRestart(code);
      expect(chatHarness.streamCreations()).toBe(before + 1);
      await content("After restart", true);
      expect(screen.getByText("After restart")).toBeTruthy();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("recovers a returning computer after Retry was spent before switching to the copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const deny = () =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
    act(deny);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(deny);
    await advanceLegendListTime(0);
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    expectComputerWritePaused();
    await content("Back on owner", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("tries a closed stream only once per returning computer even if refused again", async () => {
    const { before } = await holdCopyAcrossComputerRestart(null);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await settleLegendList();
    expect(chatHarness.streamCreations()).toBe(before + 1);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText(/Reconnecting to your computer/u)).toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("returns from the copy when the returning computer's old stream closes after ready", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    act(() => {
      owner.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    act(() => {
      owner.onConnectionStatus("open", null, null, null);
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => closeComputerStream(owner, "TEAM_MEMBER_REMOVED"));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    await content("New live chat", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  function checkPausedComputerDraft() {
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    const line = screen.getByTestId("chat-composer-reconnecting");
    expect(line.textContent).toContain("Reconnecting. Sending is paused.");
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
    return line;
  }

  async function replaceAfterRefusal() {
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
  }

  const missingReceipt = "Couldn't check whether this was sent.";

  const sentMessages = () =>
    chatHarness.sent.filter((frame) => frame.kind === "send");

  it.each(["live", "waiting"] as const)(
    "keeps a later message behind the unchecked one across the cloud copy (%s first)",
    async (origin) => {
      const { authority, content } =
        origin === "live"
          ? await openOwnedComputer(true)
          : await parkOnComputer(null, true);
      const owner = chatHarness.callbacks();
      if (origin === "live") {
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await advanceLegendListTime(0);
      } else await content("First connection", true);
      expect(sentMessages()).toHaveLength(1);
      act(() => owner.onConnectionStatus("reconnecting", null, null, null));
      await advanceLegendListTime(0);
      pasteComputerDraft("second question");
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await advanceLegendListTime(30_001);
      expect(screen.getByText(missingReceipt)).toBeTruthy();
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      await content("Cloud copy", false);
      expect(screen.getByText("Cloud copy")).toBeTruthy();
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
      act(() => {
        owner.onConnectionStatus("open", null, null, null);
        authority.connectComputer(HOST_ID);
      });
      await advanceLegendListTime(0);
      expect(sentMessages()).toHaveLength(1);
      act(() => closeComputerStream(owner, "TEAM_MEMBER_REMOVED"));
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(3);
      await content("Computer back", true);
      expect(sentMessages()).toHaveLength(1);
      expect(screen.getByText("Sends after the message above.")).toBeTruthy();
      const first = screen.getByText("kept words");
      expect(
        first.compareDocumentPosition(screen.getByText("second question")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const row = first.closest<HTMLElement>("[data-row-key]");
      if (!row) throw new Error("Expected earlier message");
      fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
      await advanceLegendListTime(0);
      expect(
        sentMessages().map((frame) =>
          extractPlainTextFromComposerJSONContent(frame.content),
        ),
      ).toEqual(["kept words", "second question"]);
    },
  );

  it("never asks for another snapshot on continued with only a draft", async () => {
    await openChatBeforeComputerLoss(true);
    const requests = chatHarness.resnapshotRequests();
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, "held"),
    );
    await advanceLegendListTime(3_001);
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("open", null, null, "continued"),
    );
    await advanceLegendListTime(0);
    expect(chatHarness.resnapshotRequests()).toBe(requests);
    expect(chatHarness.streamCreations()).toBe(1);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["grant", "refusal"] as const)(
    "keeps the notice through a bare open until the fresh %s",
    async (answer) => {
      const { snapshot } = await openChatBeforeComputerLoss(false);
      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
      await advanceLegendListTime(3_001);
      const line = screen.getByTestId("chat-composer-reconnecting");
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await advanceLegendListTime(0);
      expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
      if (answer === "grant") {
        snapshot("Current owner", true);
        expect(
          screen
            .getByRole("button", { name: "Send" })
            .getAttribute("aria-disabled"),
        ).toBeNull();
      } else {
        act(() =>
          chatHarness.callbacks().onAccessPublicationChanged({
            kind: "accessPublicationChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            chatRole: { kind: "bot" },
            accessVerdict: { kind: "refused", code: "not-owner" },
            publication: { kind: "published" },
          }),
        );
        expect(screen.getByText("Read-only viewer.")).toBeTruthy();
      }
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    },
  );

  it.each(["before the effect", "during replacement"] as const)(
    "ignores the resumed stream's old snapshot %s and waits for fresh access after continued",
    async (when) => {
      const { snapshot } = await parkOnComputer("held", true);
      await advanceLegendListTime(3_001);
      const line = screen.getByTestId("chat-composer-reconnecting");
      const old = chatHarness.callbacks();
      const stale = poolWindowedSnapshot({
        ownerUserId: "owner-1",
        messageText: "Old answer",
        canAct: true,
      });
      act(() => {
        old.onConnectionStatus("open", null, null, "continued");
        if (when === "before the effect") old.onWindowedSnapshot(stale);
      });
      await advanceLegendListTime(0);
      expect(sentMessages()).toHaveLength(0);
      expect(chatHarness.streamCreations()).toBe(2);
      const fresh = chatHarness.callbacks();
      act(() => {
        old.onWindowedSnapshot(stale);
        closeComputerStream(old, "TEAM_MEMBER_REMOVED");
        fresh.onConnectionStatus("open", null, null, null);
      });
      await advanceLegendListTime(0);
      if (when === "during replacement") {
        act(() => fresh.onConnectionStatus("reconnecting", null, null, "held"));
        await advanceLegendListTime(0);
        act(() => fresh.onConnectionStatus("open", null, null, "continued"));
        await advanceLegendListTime(30_001);
      }
      expect(chatHarness.streamCreations()).toBe(2);
      expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
      expect(sentMessages()).toHaveLength(0);
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
      expect(screen.queryByText(missingReceipt)).toBeNull();
      snapshot("Fresh computer answer", true);
      await advanceLegendListTime(0);
      expect(sentMessages()).toHaveLength(1);
      expect(screen.queryByText(missingReceipt)).toBeNull();
      expect(screen.queryByText("Sends when reconnected")).toBeNull();
    },
  );

  it("offers one direct Retry for a continued chat held without an answer and sends only after fresh access", async () => {
    const { snapshot } = await parkOnComputer("held", false);
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("open", null, null, "continued"),
    );
    await advanceLegendListTime(0);
    const open = () =>
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
    const expectWaiting = () => {
      expect(screen.getByText("Computer copy")).toBeTruthy();
      const row = screen
        .getByText("Sends when reconnected")
        .closest<HTMLElement>("[data-row-key]");
      if (!row) throw new Error("missing waiting message");
      for (const name of ["Edit", "Remove"])
        expect(within(row).getByRole("button", { name })).toHaveProperty(
          "disabled",
          false,
        );
      expect(sentMessages()).toHaveLength(0);
    };
    open();
    await advanceLegendListTime(30_000);
    const line = screen.getByTestId("chat-composer-reconnecting");
    expect(line.textContent).toContain(
      "Still reconnecting. Sending is paused.",
    );
    const retry = () => within(line).queryByRole("button", { name: "Retry" });
    expect(retry()).toBeNull();
    expectWaiting();
    await advanceLegendListTime(30_000);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
    expect(chatHarness.streamCreations()).toBe(2);
    fireEvent.click(within(line).getByRole("button", { name: "Retry" }));
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
    expect(line.textContent).toContain("Reconnecting. Sending is paused.");
    expect(retry()).toBeNull();
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    open();
    await advanceLegendListTime(59_999);
    expect(retry()).toBeNull();
    expectWaiting();
    await advanceLegendListTime(1);
    expect(retry()).toBeTruthy();
    expectWaiting();
    snapshot("Fresh access", true);
    await advanceLegendListTime(0);
    expect(sentMessages()).toHaveLength(1);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("retries a closed unanswered subscription after continued when the computer returns", async () => {
    const { content } = await parkOnComputer("held", true);
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("open", null, null, "continued"),
    );
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(30_001);
    expect(sentMessages()).toHaveLength(0);
    expect(screen.getByText("Sends when reconnected")).toBeTruthy();
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    act(() => appHostDoorObserver(HOST_ID).admitted()());
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    await content("Fresh after retry", true);
    expect(sentMessages()).toHaveLength(1);
  });

  it.each(["closed", "queued", "written", "updating"] as const)(
    "settles the first waiting write after a late refusal (%s)",
    async (stage) => {
      const { content } = await parkOnComputer(null, true);
      const transport = new FakeStreamClient(false);
      const client = new ChatStreamClient({
        wsStreamClient: transport,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        expected: null,
        expectationChecked: false,
        onExpectationChecked: () => undefined,
        callbacks: chatHarness.callbacks(),
      });
      onTestFinished(() => client.close());
      const session = transport.sessions[0];
      if (stage === "closed") client.close();
      const queued = vi
        .spyOn(session, "sendClientFrame")
        .mockImplementation(() => undefined);
      const action = vi
        .spyOn(chatHarness.client(), "sendAction")
        .mockImplementation((frame) => client.sendAction(frame));
      await content("First answer", true);
      expect(queued).toHaveBeenCalledTimes(stage === "closed" ? 0 : 1);
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
      if (stage === "updating") {
        action.mockRestore();
        const callbacks = chatHarness.callbacks();
        const change = {
          kind: "accessPublicationChanged" as const,
          hasBinaryPayload: false as const,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          publication: { kind: "published" as const },
        };
        act(() => {
          callbacks.onAccessPublicationChanged({
            ...change,
            chatRole: { kind: "historical", historical: { state: "updating" } },
            accessVerdict: { kind: "refused", code: "updating" },
          });
          expect(hostDispatchIsCurrent(queued.mock.calls[0][0])).toBe(false);
          callbacks.onAccessPublicationChanged({
            ...change,
            chatRole: { kind: "bot" },
            accessVerdict: { kind: "allowed" },
          });
        });
        await advanceLegendListTime(0);
        expect(sentMessages()).toHaveLength(1);
        expect(screen.queryByText(missingReceipt)).toBeNull();
        return;
      }
      if (stage === "written") {
        const signal = hostWithdrawal(queued.mock.calls[0][0]);
        if (!signal) throw new Error("Expected a withdrawable send");
        act(() => {
          noteHostHandoff(signal);
          chatHarness.sent.push(action.mock.calls[0][0]);
        });
        await advanceLegendListTime(0);
        expect(screen.queryByText("Sends when reconnected")).toBeNull();
      }
      expect(sentMessages()).toHaveLength(stage === "written" ? 1 : 0);
      await replaceAfterRefusal();
      await content("Replacement answer", true);
      if (stage === "written") {
        expect(screen.getByText(missingReceipt)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
      } else {
        expect(screen.queryByText(missingReceipt)).toBeNull();
        if (stage === "queued")
          expect(hostWithdrawal(queued.mock.calls[0][0])?.aborted).toBe(true);
      }
      expect(sentMessages()).toHaveLength(1);
    },
  );

  const waitingEnds = [
    "refusal",
    "access denial",
    "access denial before receipt",
    "second refusal",
    "sign-out",
    "close",
    "unmount",
  ] as const;

  async function prepareWaitingHandback(
    copy: boolean,
    end: (typeof waitingEnds)[number],
  ) {
    const { authority, content, view } = await parkOnComputer(null, true);
    const owner = chatHarness.callbacks();
    const dispatched = end === "access denial before receipt";
    const expectedDraft = dispatched ? "second question" : "kept words";
    const denied = end === "access denial" || dispatched;
    if (denied) {
      const instance = processReleasedHosts.currentInstance(HOST_ID);
      const known = vi
        .spyOn(instance, "observed", "get")
        .mockReturnValue("original");
      onTestFinished(() => known.mockRestore());
    }
    if (dispatched) {
      pasteComputerDraft("second question");
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await advanceLegendListTime(0);
      await content("First connection", true);
      expect(sentMessages()).toHaveLength(1);
      act(() => owner.onConnectionStatus("reconnecting", null, null, null));
      await advanceLegendListTime(0);
    }
    if (copy) {
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      await content("Cloud copy", false);
      expect(screen.getByText("Cloud copy")).toBeTruthy();
    }
    if (end === "second refusal") {
      act(() => closeComputerStream(owner, "TEAM_MEMBER_REMOVED"));
      await advanceLegendListTime(0);
    }
    if (end === "second refusal" || (copy && (end === "refusal" || denied))) {
      const before = chatHarness.streamCreations();
      act(() => {
        if (copy) authority.connectComputer(HOST_ID);
        else appHostDoorObserver(HOST_ID).admitted()();
      });
      await advanceLegendListTime(0);
      if (end === "second refusal")
        expect(chatHarness.streamCreations()).toBe(before + 1);
    }
    return { view, owner, expectedDraft, expectedFrames: dispatched ? 1 : 0 };
  }

  it.each(
    (["owner", "copy"] as const).flatMap((route) =>
      waitingEnds.map((end) => ({ route, end })),
    ),
  )(
    "returns one waiting draft on $end while showing the $route",
    async ({ route, end }) => {
      const copy = route === "copy";
      const { view, owner, expectedDraft, expectedFrames } =
        await prepareWaitingHandback(copy, end);
      const sibling = createReconnectOwner();
      const blocked = () =>
        sibling.blocked({
          userId: "owner-1",
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
        });
      expect(blocked()).toBe(true);
      expect(chatDraftPlainText()).toBe("");
      switch (end) {
        case "access denial before receipt":
        case "access denial":
          act(() => closeComputerStream(owner, "EPIC_ACCESS_DENIED"));
          break;
        case "refusal":
          act(() => closeComputerStream(owner, "TEAM_MEMBERSHIP_REQUIRED"));
          break;
        case "second refusal":
          act(() =>
            closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
          );
          break;
        case "sign-out":
          await act(async () => {
            await useSignOutConfirmStore
              .getState()
              .signOut(new QueryClient(), () => Promise.resolve(true));
          });
          break;
        case "close":
          act(() => {
            window.dispatchEvent(new Event("pagehide"));
          });
          break;
        case "unmount":
          view.unmount();
          break;
      }
      await advanceLegendListTime(0);
      expect(chatDraftPlainText()).toBe(expectedDraft);
      expect(blocked()).toBe(false);
      if (end !== "unmount") {
        view.unmount();
        expect(chatDraftPlainText()).toBe(expectedDraft);
      }
      expect(sentMessages()).toHaveLength(expectedFrames);
    },
  );

  it("keeps a waiting row when an ordinary reconnect becomes a returning computer access check", async () => {
    const { content } = await parkOnComputer(null, true);
    pasteComputerDraft("next message");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await advanceLegendListTime(3_001);
    const line = screen.getByTestId("chat-composer-reconnecting");
    expect(line.textContent).toContain(
      "Your messages go out when the connection is back.",
    );
    expect(screen.getAllByText("Sends when reconnected")).toHaveLength(2);
    act(() => {
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
    expect(line.textContent).toContain("Reconnecting. Sending is paused.");
    expect(screen.getAllByText("Sends when reconnected")).toHaveLength(2);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(line);
    expect(line.textContent).toContain("Reconnecting. Sending is paused.");
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expect(screen.getAllByText("Sends when reconnected")).toHaveLength(2);
    expect(chatHarness.sent).toHaveLength(0);
    await content("Computer back", true);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    const sends = () =>
      chatHarness.sent.filter((frame) => frame.kind === "send");
    const texts = () =>
      sends().map((frame) =>
        extractPlainTextFromComposerJSONContent(frame.content),
      );
    expect(texts()).toEqual(["kept words"]);
    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: sends()[0].clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    await settleLegendList();
    expect(texts()).toEqual(["kept words", "next message"]);
  });

  it("reopens the returning computer's own closed stream without a cloud copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(false);
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    const report = vi.fn();
    const stop = subscribeTeamMemberRemovedClose(report);
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    stop();
    expect(report).not.toHaveBeenCalled();
    const paused = checkPausedComputerDraft();
    await advanceLegendListTime(30_000);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(paused);
    expect(paused.textContent).toContain(
      "Still reconnecting. Sending is paused.",
    );
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(chatHarness.sent).toHaveLength(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    const waiting = screen.getByRole("button", { name: "Send" });
    fireEvent.click(waiting);
    expect(chatHarness.sent).toHaveLength(0);
    expect(waiting.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    await content("Computer back", true);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    const ready = screen.getByRole("button", { name: "Send" });
    expect(ready).toHaveProperty("disabled", false);
    expect(ready.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);

    // A later ordinary reconnect follows the normal transport path.
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    await advanceLegendListTime(0);
    await content("Another connection", true);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("checks the returning computer when reopening a warm closed chat after missing the entire restart", async () => {
    const { authority, view, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    const original = __getChatSessionRegistryForTests()
      .listHandles()
      .find((h) => h.servingHostId === HOST_ID);
    view.unmount();
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(owner, "TEAM_MEMBER_REMOVED");
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(original?.store.getState().fatalClose?.code).toBe(
      "TEAM_MEMBER_REMOVED",
    );
    expect(chatHarness.streamCreations()).toBe(1);
    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "reopened-chat",
      ownerUserId: "owner-1",
    });
    await advanceLegendListTime(0);
    expect(__getChatSessionRegistryForTests().listHandles()).toContain(
      original,
    );
    expect(chatHarness.streamCreations()).toBe(2);
    await content("Back in the same window", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it("respects a viewer verdict newer than the returning computer's owner snapshot", async () => {
    const { authority } = await openChatBeforeComputerLoss(true);
    act(() => {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    expect(screen.getByText("Read-only viewer.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("leaves the returning computer's own stream closed on confirmed membership removal", async () => {
    const { authority } = await openChatBeforeComputerLoss(true);
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBERSHIP_REQUIRED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("observes an admission in the same turn as a returning computer's close", async () => {
    const { content } = await openChatBeforeComputerLoss(false);
    act(() => {
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    await content("Still a member", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["TEAM_MEMBER_REMOVED", "UNAUTHORIZED"] as const)(
    "keeps the returning computer notice instead of Clone when wake wins a late %s close",
    async (code) => {
      const { authority, content } = await openChatBeforeComputerLoss(true);
      const runner = new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      const resume = vi.spyOn(runner, "onSystemResumed");
      const dispose = subscribeChatSessionWakeRetry(runner);
      onTestFinished(dispose);
      const wake = resume.mock.calls.at(0)?.[0];
      if (!wake) throw new Error("missing wake listener");
      const revalidate = vi.spyOn(
        poolComposerActionsTestState.auth,
        "revalidateCurrentContext",
      );
      onTestFinished(() => revalidate.mockRestore());
      const original = chatHarness.callbacks();
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      await content("Cloud copy", false);
      act(() => {
        original.onConnectionStatus("reconnecting", null, null, null);
        wake({ backgroundedForMs: null, screenLocked: false });
        closeComputerStream(original, code);
        expect(chatHarness.streamCreations()).toBe(3);
        expect(revalidate).not.toHaveBeenCalled();
        authority.connectComputer(HOST_ID);
      });
      await advanceLegendListTime(0);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await advanceLegendListTime(0);
      expect(
        screen.getByText("Reconnecting to your computer. Sending is paused."),
      ).toBeTruthy();
      expect(screen.queryByText("Read-only viewer.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
      await content("Actual viewer", false);
      expect(screen.getByText("Read-only viewer.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    },
  );

  it.each(["focus", "admission", "Retry", "lease"] as const)(
    "checks task access once on %s after a returning computer denies the owner",
    async (signal) => {
      const { content, authority } = await openChatBeforeComputerLoss(false);
      const instance = processReleasedHosts.currentInstance(HOST_ID);
      const known = vi
        .spyOn(instance, "observed", "get")
        .mockReturnValue(signal === "focus" ? null : "original");
      onTestFinished(() => {
        known.mockRestore();
      });
      act(() =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
      );
      await advanceLegendListTime(60000);
      expect(
        screen.getByText("Couldn't check your access. Sending is paused."),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(chatHarness.streamCreations()).toBe(1);
      act(() => {
        appHostDoorObserver("different").admitted()();
        appHostDoorObserver(HOST_ID).admitted()();
      });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);
      if (signal === "focus") fireEvent.focus(window);
      if (signal === "Retry")
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      if (signal === "lease") {
        act(() => {
          authority.loseSession(HOST_ID);
        });
        await advanceLegendListTime(0);
        act(() => {
          authority.connectComputer(HOST_ID);
        });
      }
      if (signal === "admission") {
        known.mockReturnValue("replacement");
        act(() => {
          appHostDoorObserver(HOST_ID).admitted()();
        });
      }
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await advanceLegendListTime(0);
      expectComputerWritePaused();
      await content("Allowed again", true);
      expect(
        screen.queryByText("Couldn't check your access. Sending is paused."),
      ).toBeNull();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    },
  );

  it.each(["new process", "new lease"] as const)(
    "keeps a returning computer check for a %s when the stopping process refuses twice",
    async (evidence) => {
      const { content, authority } = await openChatBeforeComputerLoss(false);
      const observed = vi
        .spyOn(processReleasedHosts.currentInstance(HOST_ID), "observed", "get")
        .mockReturnValue("stopping");
      onTestFinished(() => {
        observed.mockRestore();
      });
      const deny = () =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      act(deny);
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);
      expect(
        screen.getByText("Couldn't check your access. Sending is paused."),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      act(deny);
      await advanceLegendListTime(0);
      const admit = () => {
        appHostDoorObserver(HOST_ID).admitted()();
      };
      act(admit);
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      if (evidence === "new process") {
        observed.mockReturnValue("replacement");
        act(admit);
        act(admit);
      } else {
        act(() => {
          authority.loseSession(HOST_ID);
        });
        await advanceLegendListTime(0);
        act(() => {
          authority.connectComputer(HOST_ID);
        });
      }
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(3);
      await content("Owner again", true);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(screen.queryByTestId("chat-composer-access-denied")).toBeNull();
    },
  );

  it.each(["computer first", "task first"] as const)(
    "reopens the denied owner chat when task access returns (%s)",
    async (order) => {
      const { content } = await openChatBeforeComputerLoss(false);
      const task = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (!task) throw new Error("Expected the open task");
      const instance = vi
        .spyOn(processReleasedHosts.currentInstance(HOST_ID), "observed", "get")
        .mockReturnValue("team");
      onTestFinished(() => {
        instance.mockRestore();
        clearHostDoorState(HOST_ID);
      });
      act(() => {
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
        task.store.setState({
          permissionRole: null,
          confirmedPermissionRole: null,
          accessLost: true,
        });
      });
      await advanceLegendListTime(0);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      if (order === "computer first") {
        instance.mockReturnValue("personal");
        act(() => appHostDoorObserver(HOST_ID).admitted()());
      } else {
        act(() =>
          noteHostDoorState({
            hostId: HOST_ID,
            kind: "access-check-delayed",
            detail: null,
          }),
        );
      }
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);
      act(() => {
        task.store.setState({
          permissionRole: "editor",
          confirmedPermissionRole: "editor",
          accessLost: false,
        });
      });
      await advanceLegendListTime(0);
      if (order === "task first") {
        expect(chatHarness.streamCreations()).toBe(1);
        act(() => clearHostDoorState(HOST_ID));
        await advanceLegendListTime(0);
      }
      expect(chatHarness.streamCreations()).toBe(2);
      expectComputerWritePaused();
      await content("Personal reply", true);
      expect(screen.getByText("Personal reply")).toBeTruthy();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(
        screen.queryByText("Couldn't check your access. Sending is paused."),
      ).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("withdraws a returning computer Retry when the task loses its editable role without an accessLost event", async () => {
    await openChatBeforeComputerLoss(false);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
    );
    await advanceLegendListTime(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    const [owner] = __getChatSessionRegistryForTests().listHandles();
    if (!epic) throw new Error("Expected the open task");
    // Read the notice independently so an unrelated tile render cannot mask a missing subscription.
    const notice = renderHook(() => useChatAccessDenial(owner), {
      wrapper: ({ children }) => (
        <EpicSessionContext value={epic}>{children}</EpicSessionContext>
      ),
    });
    expect(notice.result.current).toBe("unconfirmed");
    act(() => {
      __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
        permissionRole: null,
        confirmedPermissionRole: null,
        snapshotLoaded: false,
        accessLost: false,
      });
    });
    await advanceLegendListTime(0);
    expect(notice.result.current).toBe("lost");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen.getByText("You no longer have access to this task."),
    ).toBeTruthy();
  });

  it("lets the returning computer's direct Retry replace a stalled read without granting writes", async () => {
    const { content } = await openChatBeforeComputerLoss(false);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
    );
    await advanceLegendListTime(0);
    fireEvent.focus(window);
    await advanceLegendListTime(0);
    const opened = () =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    act(opened);
    await advanceLegendListTime(0);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await advanceLegendListTime(60000);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    act(opened);
    await advanceLegendListTime(0);
    expectComputerWritePaused();
    await content("Granted", true);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["task loss", "second refusal"] as const)(
    "shows a returning computer's final access denial on %s and stops",
    async (reason) => {
      const { view } = await openChatBeforeComputerLoss(false);
      const deny = () =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      act(deny);
      await advanceLegendListTime(0);
      if (reason === "task loss") {
        act(() => {
          __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
            permissionRole: null,
            confirmedPermissionRole: null,
            accessLost: true,
          });
        });
      } else {
        fireEvent.focus(window);
        await advanceLegendListTime(0);
        expect(chatHarness.streamCreations()).toBe(2);
        act(deny);
      }
      await advanceLegendListTime(0);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      const editor = screen.getByTestId("composer-editor");
      expect(editor.getAttribute("contenteditable")).toBe("false");
      expect(editor.textContent).toContain("kept words");
      const count = chatHarness.streamCreations();
      act(() => {
        retryClosedChatSessions(
          __getChatSessionRegistryForTests().listHandles(),
          "wake-resume",
        );
      });
      if (reason === "second refusal") {
        view.unmount();
        renderChatTileWithNode({
          ...CHAT_ARTIFACT,
          instanceId: "after-task-denial",
          ownerUserId: "owner-1",
        });
        await advanceLegendListTime(0);
      }
      act(() => {
        appHostDoorObserver(HOST_ID).admitted()();
      });
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(count);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("waits for another admission on a continuously ready returning computer and stops on a second refusal", async () => {
    const { view } = await openChatBeforeComputerLoss(true);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      visibility.mockRestore();
    });
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    act(() => {
      appHostDoorObserver("unrelated-host").admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    const paused = checkPausedComputerDraft();
    await advanceLegendListTime(30_000);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBe(paused);
    expect(paused.textContent).toContain(
      "Still reconnecting. Sending is paused.",
    );
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    view.unmount();
    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "after-second-refusal",
      ownerUserId: "owner-1",
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
  });

  it.each(["TEAM_MEMBERSHIP_REQUIRED", "INCOMPATIBLE"] as const)(
    "keeps a returning computer's final %s refusal",
    async (code) => {
      const { before } = await holdCopyAcrossComputerRestart(code);
      expect(chatHarness.streamCreations()).toBe(before);
      expect(screen.queryByText(/Reconnecting to your computer/u)).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("reads the returning computer to settle a pending send without replay to a viewer", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      owner.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
      });
      authority.goCold(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a sent message");
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    await content("Access changed", false);
    expect(owner.store.getState().pendingActions).toEqual({});
    expect(readUnsentMessage(sent.messageId)).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
  });

  function expectComputerWritePaused() {
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      expect(
        owner.store.getState().sendMessage({
          content: sendable(PENDING_DRAFT_CONTENT),
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
        }),
      ).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);
  }

  it("lets Retry replace a returning computer read held after wake started it on the copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    const original = chatHarness.callbacks();
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    act(() => {
      closeComputerStream(original, "TEAM_MEMBER_REMOVED");
      expect(retryClosedChatSessions([owner], "wake-resume")).toEqual([owner]);
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(60_000);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const stalled = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(stalled + 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expectComputerWritePaused();
    await content("Fresh after wake", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["TEAM_MEMBER_REMOVED", "UNAUTHORIZED"] as const)(
    "keeps a returning computer from replaying a send to a viewer when wake retries first after %s",
    async (code) => {
      const { authority, content } = await openChatBeforeComputerLoss(false);
      const owner = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === HOST_ID);
      if (!owner) throw new Error("missing computer");
      act(() => {
        owner.store.getState().sendMessage({
          content: sendable(PENDING_DRAFT_CONTENT),
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
        });
        authority.loseSession(HOST_ID);
        closeComputerStream(chatHarness.callbacks(), code);
      });
      const sent = chatHarness.sent.at(-1);
      if (sent?.kind !== "send") throw new Error("expected a sent message");
      act(() => {
        expect(retryClosedChatSessions([owner], "wake-resume")).toEqual([
          owner,
        ]);
      });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      await content("Access changed", false);
      expect(chatHarness.sent).toHaveLength(1);
      expect(owner.store.getState().pendingActions).toEqual({});
      expect(readUnsentMessage(sent.messageId)).not.toBeNull();
    },
  );

  async function returnWithAcceptedRestore() {
    const { authority, content } = await openChatBeforeComputerLoss(false);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      const clientActionId = owner.store
        .getState()
        .restoreCheckpoint("checkpoint-1", false);
      if (clientActionId === null) throw new Error("expected restore");
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId,
        action: "restoreCheckpoint",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    return { owner, content };
  }

  it("resumes an accepted restore on a returning computer's older person-write grant", async () => {
    const { owner } = await returnWithAcceptedRestore();
    chatHarness.usePersonWriteFrames();
    const first = chatHarness.sent.at(-1);
    const stream = chatHarness.callbacks();
    const frame = poolWindowedSnapshot({ canAct: true });
    const {
      accessVerdict: _verdict,
      chatRole: _role,
      publication: _publication,
      ...snapshot
    } = frame.snapshot;
    act(() =>
      stream.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...snapshot,
          chatKind: "bot",
          personWriteRefusal: {
            code: "CHAT_BEING_UPDATED",
            reason: "Updating",
          },
        },
      }),
    );
    await settleLegendList();
    expect(owner.store.getState().accessVerdict).toEqual({
      kind: "refused",
      code: "updating",
    });
    expect(chatHarness.sent).toEqual([first]);
    const grant = () =>
      stream.onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: "bot",
        personWriteRefusal: null,
      });
    act(() => {
      grant();
      grant();
    });
    expect(chatHarness.sent).toEqual([first, first]);
  });

  it.each(["grant", "viewer", "finished"] as const)(
    "settles a returning computer's accepted restore on a later %s without another snapshot",
    async (answer) => {
      const { owner } = await returnWithAcceptedRestore();
      const first = chatHarness.sent.at(-1);
      if (first?.kind !== "restoreCheckpoint")
        throw new Error("expected restore");
      const stream = chatHarness.callbacks();
      act(() => {
        stream.onWindowedSnapshot(
          poolWindowedSnapshot({
            canAct: true,
            chatRole: { kind: "historical", historical: { state: "updating" } },
            accessVerdict: { kind: "refused", code: "updating" },
          }),
        );
      });
      await settleLegendList();
      expect(chatHarness.sent).toHaveLength(1);
      expect(
        owner.store.getState().acceptedActions[first.clientActionId],
      ).toBeDefined();
      if (answer === "finished") {
        act(() =>
          stream.onRestoreCompleted({
            kind: "restoreCompleted",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            checkpointId: first.checkpointId,
            finishedAt: 3,
            results: [],
          }),
        );
        expect(
          owner.store.getState().acceptedActions[first.clientActionId],
        ).toBeUndefined();
      }
      const publish = () =>
        stream.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "bot" },
          accessVerdict:
            answer === "viewer"
              ? { kind: "refused", code: "not-owner" }
              : { kind: "allowed" },
          publication: { kind: "published" },
        });
      act(() => {
        publish();
        publish();
      });
      expect(chatHarness.sent).toEqual(
        answer === "grant" ? [first, first] : [first],
      );
      if (answer === "grant") {
        const state = owner.store.getState();
        expect(
          state.acceptedActions[first.clientActionId]?.connectionEpoch,
        ).toBe(state.connectionEpoch);
      }
    },
  );

  it("does not replay a checkpoint or a new press when the returning computer answers viewer", async () => {
    const { content } = await returnWithAcceptedRestore();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await content("Now a viewer", false);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("ends the hold on a composing word when the box loses focus, with the word in the draft", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));
    loseComputerAndMoveTaskToPool(authority);
    expect(screen.getByTestId("composer-editor")).toBe(editor);

    // No compositionend ever comes: the keyboard left the box.
    fireEvent.blur(editor);

    expect(
      await screen.findByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("reads a word being composed into the draft when a sandbox's end takes the message box's place", async () => {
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
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));

    // The sandbox ends mid-word; its line does not wait for the word.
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
    act(() => {
      authority.goCold(HOST_ID);
    });

    expect(
      await screen.findByText(
        "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("keeps a real disabled Send inert after the chat stream closes without a pool address", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    poolChatRoutingTestState.authority = authority;
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected the owner chat handle");
    const pendingBeforeLoss = handle.store.getState().pendingUserMessages;
    act(() => {
      authority.loseSession(HOST_ID);
      chatHarness.callbacks().onConnectionStatus("closed", null, null, null);
    });

    const send = screen.getByRole("button", { name: "Send" });
    if (!(send instanceof HTMLButtonElement))
      throw new Error("expected a Send button");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    fireEvent.keyDown(send, { key: "Enter", code: "Enter" });
    expect(chatHarness.sent).toHaveLength(0);
    expect(handle.store.getState().pendingUserMessages).toEqual(
      pendingBeforeLoss,
    );
    expectPoolActionsAbsent();
  });
});
