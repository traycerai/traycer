import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  CHAT_ADDRESS,
  CHAT_ARTIFACT,
  CHAT_TILE_TAB_ID,
  EPIC_ID,
  HOST_ID,
  PENDING_DRAFT_CONTENT,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  SESSION_SETTINGS,
  chatHarness,
  chatTileProviders,
  dockChat,
  emitChatSnapshotWithMessages,
  getButtonByAriaLabel,
  hostUserMessage,
  installChatTileSuiteHooks,
  poolWindowedSnapshot,
  renderChatTile,
  runningActiveTurn,
  streamingInterviewAssistantMessage,
  waitForChatTileLoaded,
  UPDATED_QUEUE_SETTINGS,
  sendToPersonAssistantMessage,
  stoppingActiveTurn,
  viewport,
  SECOND_QUEUED_CONTENT,
} from "./chat-tile-test-support";
import {
  type ChatQueuedItem,
  type ChatActiveTurn,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { QueryClient } from "@tanstack/react-query";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { type Message } from "@traycer/protocol/persistence/epic/schemas";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { pruneAcceptedActions } from "@/stores/chats/chat-queue-reconciler";
import {
  heldActivityCases,
  heldArrivals,
} from "@/components/courier/__tests__/held-activity-cases";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import { drawQueueAsRows } from "./queue-rows-test-support";

describe("<ChatTile />", () => {
  installChatTileSuiteHooks();

  // The rows are what these cases read, so the queue is its full row here.
  // The chip that holds them by default has its own cases below.
  beforeEach(drawQueueAsRows);

  describe("a queued send that took the transcript first", () => {
    it("is drawn once while the host queues it, and once while its dock row is carried", async () => {
      dockChat.forced = true;
      renderChatTile();
      await waitForChatTileLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const drawn = (): number =>
        screen.queryAllByText("pending message").length;
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });

      const queued = {
        kind: "prompt" as const,
        queueItemId: "queue-sent",
        messageId: frame.messageId,
        message: {
          kind: "user" as const,
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
        sender: frame.sender,
        settings: frame.settings,
        accountContext: frame.accountContext,
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
      const emitQueue = (items: ReadonlyArray<typeof queued>): void => {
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

      emitQueue([queued]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);

      emitQueue([]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      const scroll = screen.getByTestId("chat-messages-scroll");
      expect(scroll.textContent).not.toContain("pending message");
    });
  });

  describe("frame orders of a transcript-first send that the host queues", () => {
    interface SentPrompt {
      readonly messageId: string;
      readonly clientActionId: string;
      readonly queued: ChatQueuedItem;
    }

    function drawn(): number {
      return screen.queryAllByText("pending message").length;
    }

    function expectDrawnAtMostOnce(when: string): void {
      expect(drawn(), when).toBeLessThanOrEqual(1);
    }

    async function captureSentPrompt(submit: () => void): Promise<SentPrompt> {
      const before = chatHarness.sent.length;
      submit();
      const frame = chatHarness.sent[before];
      if (frame.kind !== "send") {
        throw new Error("expected a send frame");
      }
      await waitFor(() => {
        expect(drawn()).toBeGreaterThanOrEqual(1);
      });
      return {
        messageId: frame.messageId,
        clientActionId: frame.clientActionId,
        queued: {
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
        },
      };
    }

    function ack(sent: SentPrompt): void {
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: sent.clientActionId,
          action: "send",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });
    }

    function queue(items: ReadonlyArray<ChatQueuedItem>): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status: "running", items: [...items] },
        });
      });
    }

    function saved(sent: SentPrompt, timestamp: number): void {
      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: sent.messageId,
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: PENDING_DRAFT_CONTENT,
              browserAnnotations: [],
            },
            timestamp,
            sessionAnchor: null,
          },
        });
      });
    }

    function snapshot(
      queueItems: ReadonlyArray<ChatQueuedItem>,
      savedPrompts: ReadonlyArray<SentPrompt>,
    ): void {
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems,
          settings: SESSION_SETTINGS,
          messages: [
            hostUserMessage(),
            ...savedPrompts.map((prompt): Message => ({
              role: "user",
              messageId: prompt.messageId,
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: PENDING_DRAFT_CONTENT,
                browserAnnotations: [],
              },
              timestamp: 20,
              sessionAnchor: null,
            })),
          ],
          activeTurn: null,
        });
      });
    }

    async function frames(): Promise<void> {
      await advanceLegendListTime(0);
    }

    async function mounted(): Promise<SentPrompt> {
      renderChatTile();
      await waitForChatTileLoaded();
      return captureSentPrompt(() =>
        fireEvent.click(screen.getByRole("button", { name: "Send" })),
      );
    }

    it("a carried dock row is display-only while the host's own queued row stays actionable", async () => {
      dockChat.forced = true;
      const hostItem: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-host-queued",
        messageId: "message-host-queued",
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
      chatHarness.installWithSettings("owner", [hostItem], SESSION_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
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
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const sent = await captureSentPrompt(() => {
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
      });
      const rowWith = (text: string): HTMLElement => {
        const row = screen
          .getAllByTestId("queued-message-row")
          .find((candidate) => candidate.textContent.includes(text));
        if (row === undefined) throw new Error(`expected a row with ${text}`);
        return row;
      };
      const buttonOrNull = (
        row: HTMLElement,
        label: string,
      ): HTMLButtonElement | null => {
        const found = row.querySelector(`button[aria-label="${label}"]`);
        return found instanceof HTMLButtonElement ? found : null;
      };
      const button = (row: HTMLElement, label: string): HTMLButtonElement => {
        const found = buttonOrNull(row, label);
        if (found === null) throw new Error(`expected a ${label} button`);
        return found;
      };
      /** A display-only row either hides the control or leaves it disabled. */
      const actionable = (row: HTMLElement, label: string): boolean => {
        const found = buttonOrNull(row, label);
        return found !== null && !found.disabled;
      };

      queue([hostItem, sent.queued]);
      await frames();
      const confirmed = rowWith("pending message");
      expect(button(confirmed, "Edit queued message").disabled).toBe(false);
      expect(button(confirmed, "Delete queued message").disabled).toBe(false);

      queue([hostItem]);
      await frames();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
      const carried = rowWith("pending message");
      expect(actionable(carried, "Edit queued message")).toBe(false);
      expect(actionable(carried, "Delete queued message")).toBe(false);
      expect(actionable(carried, "Steer queued message now")).toBe(false);
      const carriedHandle = carried.querySelector(
        '[data-testid="queued-message-drag-handle"]',
      );
      expect(
        carriedHandle === null ||
          carriedHandle.getAttribute("data-disabled") === "true",
      ).toBe(true);
      const own = rowWith("Queued prompt");
      expect(button(own, "Edit queued message").disabled).toBe(false);
      expect(button(own, "Delete queued message").disabled).toBe(false);
      expect(button(own, "Steer queued message now").disabled).toBe(false);
    });

    it("lists the activated front prompt above the prompt still queued behind it", async () => {
      dockChat.forced = true;
      const behind: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-behind",
        messageId: "message-behind",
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
        createdAt: 2,
        updatedAt: 2,
      };
      renderChatTile();
      await waitForChatTileLoaded();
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
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const front = await captureSentPrompt(() => {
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
      });
      const rowTexts = (): string[] =>
        screen
          .getAllByTestId("queued-message-row")
          .map((row) => row.textContent)
          .map((text) =>
            text.includes("pending message") ? "front" : "behind",
          );

      queue([front.queued, behind]);
      await frames();
      expect(rowTexts()).toEqual(["front", "behind"]);

      queue([behind]);
      await frames();

      expect(rowTexts()).toEqual(["front", "behind"]);
    });

    it("ack first, then the queue add, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      await frames();
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expectDrawnAtMostOnce("carried, after frames");
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      expect(drawn()).toBe(1);
    });

    it("queue add first, then the ack, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expect(drawn()).toBe(1);
    });

    it("a reconnect snapshot between the frames never doubles the prompt", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      snapshot([sent.queued], []);
      expectDrawnAtMostOnce("snapshot with the item queued");
      queue([]);
      expectDrawnAtMostOnce("carried after the snapshot");
      snapshot([], []);
      expectDrawnAtMostOnce("snapshot after the removal, row not yet saved");
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      snapshot([], [sent]);
      expectDrawnAtMostOnce("snapshot carrying the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("the saved row landing before the queue item leaves never shows both", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      saved(sent, 10);
      expectDrawnAtMostOnce("saved while still queued");
      queue([]);
      expectDrawnAtMostOnce("removed after the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("two sends with equal text and distinct ids each draw once through the same drain", async () => {
      const first = await mounted();
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const second = await captureSentPrompt(() => {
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
      });
      expect(second.messageId).not.toBe(first.messageId);
      expect(drawn()).toBeLessThanOrEqual(2);

      queue([first.queued, second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(first, 10);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(second, 11);
      await frames();
      expect(drawn()).toBe(2);
    });
  });

  it("on a phone shows Stop while the draft is empty, swaps to Queue when a draft is present, and queues through it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      viewport.mobile = true;
      useComposerDraftStore.setState({ drafts: {} });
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

      expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();

      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
      });

      const queue = await screen.findByRole("button", { name: "Queue" });
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
      fireEvent.click(queue);

      expect(chatHarness.sent).toHaveLength(1);
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      expect(frame.deliveryPolicy).toBe("auto");
    } finally {
      act(() => {
        vi.runOnlyPendingTimers();
      });
      vi.useRealTimers();
    }
  });

  it("renders queued messages with compact row actions", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-same-turn",
        messageId: "message-same-turn",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "same_turn",
        status: "pending",
        targetTurnId: "turn-1",
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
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
        settings: QUEUED_SETTINGS,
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
    ];
    chatHarness.installWithSettings("owner", queueItems, QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByTestId("queue-panel")).toBeNull();
    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByTestId("queued-message-header")).not.toBeNull();
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    expect(screen.queryByText(/After next tool/)).toBeNull();
    expect(screen.queryByText(/After current turn/)).toBeNull();
    expect(screen.queryByText("This turn")).toBeNull();
    expect(screen.queryByText("Up next")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Queued message delivery details",
      }),
    ).toBeNull();
    expect(getButtonByAriaLabel("Steer queued message now").disabled).toBe(
      true,
    );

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
          harnessId: QUEUED_SETTINGS.harnessId,
          model: QUEUED_SETTINGS.model,
          profileId: null,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: QUEUED_SETTINGS.reasoningEffort,
          serviceTier: QUEUED_SETTINGS.serviceTier,
        },
      });
    });
    const nextTurnRow = screen.getAllByTestId("queued-message-row").at(1);
    if (nextTurnRow === undefined) {
      throw new Error("Expected a next-turn queued row");
    }
    const steerButton = nextTurnRow.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent.at(-1)).toMatchObject({
      kind: "queueSteerNow",
      queueItemId: "queue-next-turn",
    });
  });

  describe("a bot's chat, a person's message waiting for its turn", () => {
    const REASON = "This input cannot be safely steered.";

    function waitingPrompt(
      id: string,
      changes: Partial<Extract<ChatQueuedItem, { kind: "prompt" }>>,
    ): ChatQueuedItem {
      return {
        kind: "prompt" as const,
        queueItemId: `queue-${id}`,
        messageId: `message-${id}`,
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "same_turn",
        status: "pending",
        targetTurnId: "turn-1",
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
        ...changes,
      };
    }

    const AGENT_PROMPT = waitingPrompt("agent", {
      message: {
        kind: "agent",
        content: QUEUED_CONTENT,
        fromAgentId: "agent-1",
        senderTitle: "Reviewer",
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Reviewer",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      delivery: "next_turn",
      targetTurnId: null,
      createdAt: 4,
      updatedAt: 4,
    });

    const TWO_WAITING: ChatQueuedItem[] = [
      waitingPrompt("pending", {
        delivery: "next_turn",
        targetTurnId: null,
      }),
      waitingPrompt("fallback", {
        delivery: "next_turn",
        status: "fallback",
        targetTurnId: null,
        fallbackReason: REASON,
        createdAt: 3,
        updatedAt: 3,
      }),
    ];

    /** Her message as a bot's chat waits it: the host's downgrade to run next. */
    const NEXT_TURN_WAITING = waitingPrompt("one", {
      delivery: "next_turn",
      targetTurnId: null,
    });

    async function openWith(items: ChatQueuedItem[]): Promise<void> {
      chatHarness.teardown();
      chatHarness.installWithSettings("owner", items, QUEUED_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
    }

    it.each([
      ["Focused", false],
      ["Detailed", true],
    ] as const)(
      "is a queue row with Edit, Delete and Steer now in the %s view, and no waiting row",
      async (_view, detailed) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
        await openWith([NEXT_TURN_WAITING]);

        expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
        expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
        for (const name of [
          "Edit queued message",
          "Delete queued message",
          "Steer queued message now",
        ]) {
          expect(screen.getAllByRole("button", { name })).toHaveLength(1);
        }
        expect(screen.queryByTestId("pause-queue-button")).toBeNull();
        expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
      },
    );

    it.each([
      ["Focused", false],
      ["Detailed", true],
    ] as const)(
      "lists each of two waiting messages as its own queue row in the %s view",
      async (_view, detailed) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
        await openWith(TWO_WAITING);

        expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
        expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
        expect(screen.queryByText(REASON)).not.toBeNull();
      },
    );

    it("stays one queue row when the view switches to Detailed and back", async () => {
      const text = "Queued prompt";
      await openWith([NEXT_TURN_WAITING]);
      const shown = (): number =>
        Array.from(document.querySelectorAll("p, span")).filter(
          (element) =>
            element.textContent === text && element.children.length === 0,
        ).length;
      // The host's answer to the resnapshot a new view asks for.
      const hostAnswers = async (): Promise<void> => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [NEXT_TURN_WAITING],
            settings: QUEUED_SETTINGS,
            messages: [hostUserMessage()],
            activeTurn: runningActiveTurn(),
          });
        });
        await settleLegendList();
      };

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(shown()).toBe(1);

      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      await hostAnswers();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
      expect(shown()).toBe(1);

      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
      await hostAnswers();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(shown()).toBe(1);
    });

    function expectHeldQueueRow(): void {
      expect(
        screen.getByTestId("queued-message-status-badge").textContent,
      ).toBe("Paused");
      expect(
        screen.queryByRole("button", {
          name: /^(Pause|Resume(?: queue)?|Keep paused)$/,
        }),
      ).toBeNull();
    }

    it("shows the paused message payer inside a chat now paid by Birch", async () => {
      installPayers(HOST_ID, birch);
      const chat = {
        ...QUEUED_SETTINGS,
        harnessId: "traycer" as const,
        profileId: "traycer:team:team-b",
      };
      const paused = waitingPrompt("paused", {
        status: "paused",
        settings: { ...chat, profileId: "traycer:team:team-a" },
        accountContext: atlas,
      });
      chatHarness.teardown();
      chatHarness.installWithSettings("owner", [paused], chat);
      renderChatTile();
      await waitForChatTileLoaded();
      expect(
        within(screen.getByTestId("queued-message-row")).getByText(
          "Paid by Atlas",
        ),
      ).toBeTruthy();
    });

    it("lists a held human message as a paused queue row", async () => {
      await openWith([waitingPrompt("paused", { status: "paused" })]);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expectHeldQueueRow();
      expect(
        screen.queryByRole("button", { name: "Cancel held message" }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Delete queued message" }),
      );
      expect(chatHarness.sent.at(-1)).toMatchObject({
        kind: "queueCancel",
        queueItemId: "queue-paused",
      });
    });

    async function heldServiceMessage() {
      const { DAY_ONE, ENG, outsideRow, priya } =
        await import("@/components/courier/__tests__/courier-outside-folds-support");
      const persisted = outsideRow({
        ...priya("outside-held", DAY_ONE),
        ended: false,
        place: ENG,
      });
      if (persisted.message.kind !== "external") {
        throw new Error("expected an outside-service message");
      }
      const message = {
        ...persisted.message,
        deliveryId: "slack-message-a",
      };
      return waitingPrompt("outside-held", {
        message,
        status: "paused",
        delivery: "next_turn",
        targetTurnId: null,
      });
    }

    async function renderHeldActivity(
      access: "owner" | "viewer",
      mounted: boolean,
      items: ChatQueuedItem[],
      place: string | null,
    ) {
      const { OutsideActivityTile } =
        await import("@/components/courier/outside-activity-tile");
      const { makeOutsideActivityTileRef } =
        await import("@/stores/epics/canvas/tile-schema/outside-activity-tile");

      chatHarness.teardown();
      chatHarness.installWithSettings(access, items, QUEUED_SETTINGS);
      const node = makeOutsideActivityTileRef({
        epicId: EPIC_ID,
        hostId: HOST_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: undefined,
        courier: true,
        lineId: "service",
        memberKey: "message-outside-held",
        day: 0,
        place,
        name: "Slack",
        filter: "all",
      });
      render(
        chatTileProviders(
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          }),
          <>
            {mounted ? (
              <ChatTile
                node={CHAT_ARTIFACT}
                viewTabId="source"
                tileId="chat"
                isActive
              />
            ) : null}
            <div data-testid="place-tab">
              <OutsideActivityTile
                node={node}
                epicId={EPIC_ID}
                viewTabId={CHAT_TILE_TAB_ID}
              />
            </div>
          </>,
          HOST_ID,
        ),
      );
      await settleLegendList();
      const tab = within(screen.getByTestId("place-tab"));
      return tab;
    }

    it.each([
      ["owner", false],
      ["viewer", false],
      ["owner", true],
      ["viewer", true],
    ] as const)(
      "restores held service messages and their permissions in Show all (%s, chat mounted %s)",
      async (access, mounted) => {
        const tab = await renderHeldActivity(
          access,
          mounted,
          [await heldServiceMessage()],
          null,
        );
        const entry = await tab.findByRole("button", { name: /Priya Shah/ });
        fireEvent.click(entry);
        await settleLegendList();
        expect(
          tab.getByText("Held", { selector: '[aria-hidden="true"]' }),
        ).toBeTruthy();
        const cancel = { name: "Cancel held message" };
        if (access === "viewer") {
          expect(tab.queryByRole("button", cancel)).toBeNull();
          return;
        }
        fireEvent.click(tab.getByRole("button", cancel));
        expect(chatHarness.sent.at(-1)).toMatchObject({
          kind: "queueCancel",
          queueItemId: "queue-outside-held",
        });
        expect(tab.queryByRole("button", cancel)).toBeNull();
        emitQueue({ status: "idle", items: [] });
        await settleLegendList();
        expect(tab.queryByRole("button", { name: /Priya Shah/ })).toBeNull();
      },
    );

    for (const mounted of [true, false]) {
      it.each(heldActivityCases)(
        `retains other service messages in $scope ($layout, cancel $cancel, chat mounted ${mounted})`,
        async (scenario) => {
          const { before, place, cancelled, rest } =
            await heldArrivals(scenario);
          const tab = await renderHeldActivity("owner", mounted, before, place);
          const thread = { name: /Sender [0-4]/ };
          expect(await tab.findAllByRole("button", thread)).toHaveLength(4);
          let remaining = before;
          for (const victim of cancelled) {
            fireEvent.click(
              tab.getByRole("button", {
                name: new RegExp(victim.message.sender.displayName),
              }),
            );
            await settleLegendList();
            fireEvent.click(
              tab.getByRole("button", { name: "Cancel held message" }),
            );
            expect(chatHarness.sent.at(-1)).toMatchObject({
              kind: "queueCancel",
              queueItemId: victim.queueItemId,
            });
            remaining = remaining.filter((item) => item !== victim);
            emitQueue(
              remaining.length
                ? {
                    status: "paused",
                    pausedReason: "stopped",
                    items: remaining,
                  }
                : { status: "idle", items: [] },
            );
            await settleLegendList();
          }
          expect(tab.queryAllByRole("button", thread)).toHaveLength(
            rest.length,
          );
          for (const item of rest)
            expect(
              tab.getByRole("button", {
                name: new RegExp(item.message.sender.displayName),
              }),
            ).toBeTruthy();
        },
      );
    }

    it.each(["owner", "viewer"] as const)(
      "offers cancellation of a held outside-service message only with permission (%s)",
      async (access) => {
        const item = await heldServiceMessage();
        chatHarness.teardown();
        chatHarness.installWithSettings(access, [item], QUEUED_SETTINGS);
        renderChatTile();
        await waitForChatTileLoaded();

        expectNoQueueBlock("held outside-service message");
        const line = screen.getByRole("button", { name: /1 held/ });
        if (line.getAttribute("aria-expanded") !== "true")
          fireEvent.click(line);
        await settleLegendList();
        const entry = screen.getByRole("button", { name: /Priya Shah/ });
        if (entry.getAttribute("aria-expanded") !== "true")
          fireEvent.click(entry);
        await settleLegendList();
        expect(
          screen.getByText("Held", { selector: '[aria-hidden="true"]' }),
        ).toBeTruthy();

        if (access === "viewer") {
          expect(
            screen.queryByRole("button", { name: "Cancel held message" }),
          ).toBeNull();
          return;
        }
        fireEvent.click(
          screen.getByRole("button", { name: "Cancel held message" }),
        );
        expect(
          screen.queryByRole("button", { name: "Cancel held message" }),
        ).toBeNull();
        expect(chatHarness.sent.at(-1)).toMatchObject({
          kind: "queueCancel",
          queueItemId: "queue-outside-held",
        });

        emitQueue({ status: "idle", items: [] });
        await settleLegendList();
        expect(
          screen.queryByText("Held", { selector: '[aria-hidden="true"]' }),
        ).toBeNull();
        expect(screen.queryByTestId("outside-fold")).toBeNull();
        expectNoQueueBlock("cancelled outside-service message");
      },
    );

    it.each(["owner", "viewer"] as const)(
      "lists a held send in the panel and leaves its saved row unmarked for the %s",
      async (access) => {
        await openWith([]);
        const saved = hostUserMessage();
        act(() =>
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access,
            queueItems: [
              waitingPrompt("saved", {
                status: "paused",
                messageId: saved.messageId,
              }),
            ],
            settings: QUEUED_SETTINGS,
            messages: [saved],
            activeTurn: null,
          }),
        );
        await settleLegendList();
        expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
        expectHeldQueueRow();
        expect(
          screen.queryByText("Held", { selector: '[aria-hidden="true"]' }),
        ).toBeNull();
        expect(screen.getAllByText("Host chat content").length).toBeGreaterThan(
          0,
        );
        expect(
          screen.queryAllByRole("button", { name: "Delete queued message" }),
        ).toHaveLength(access === "owner" ? 1 : 0);
      },
    );

    it("offers legacy Resume only when the complete transcript index excludes the queued prompt", async () => {
      const messageId = "persisted-legacy-prompt";
      const item = waitingPrompt("legacy", {
        messageId,
        delivery: "next_turn",
        status: "paused",
        targetTurnId: null,
      });
      await openWith([]);
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      const frame = poolWindowedSnapshot({ canAct: true });
      act(() => {
        chatHarness.callbacks().onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            queue: { status: "paused", pausedReason: "user", items: [item] },
          },
        });
      });

      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      expect(handle.store.getState().transcriptDerived).not.toBeNull();
      const resumeButton = () =>
        screen.queryByRole("button", { name: "Resume queue" });

      const existingRow = {
        ...skeletonEntry("pool-window-message"),
        role: "user" as const,
      };
      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            rowCount: 2,
            skeleton: [existingRow, undefined],
            skeletonComplete: false,
            invalidated: false,
          },
        }));
      });
      expect(resumeButton()).toBeNull();

      const otherRow = {
        ...skeletonEntry("other-message"),
        role: "user" as const,
      };
      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            skeleton: [existingRow, otherRow],
            skeletonComplete: true,
            invalidated: true,
          },
        }));
      });
      expect(resumeButton()).toBeNull();

      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, invalidated: false },
        }));
      });
      expect(resumeButton()).not.toBeNull();

      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            skeleton: [
              existingRow,
              { ...skeletonEntry(messageId), role: "user" },
            ],
          },
        }));
      });
      expect(
        handle.store
          .getState()
          .messages.some((message) => message.messageId === messageId),
      ).toBe(false);
      expect(screen.getByTestId("queued-message-row")).not.toBeNull();
      expect(resumeButton()).toBeNull();
    });

    it("draws nothing of an agent's message waiting to run: no queue row, no queue section and no Sending", async () => {
      await openWith([AGENT_PROMPT]);

      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    });

    it("lists an agent's waiting message as one queue row in the Detailed view, with no Sending", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWith([AGENT_PROMPT]);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
    });

    it("hides a paused agent message in the conversation", async () => {
      await openWith([{ ...AGENT_PROMPT, status: "paused" }]);

      expectNoQueueBlock("held agent message");
      expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    });

    it("lists all three queued and paused human sends in the panel and hides the agent row", async () => {
      await openWith([
        ...TWO_WAITING,
        AGENT_PROMPT,
        waitingPrompt("paused", { status: "paused", createdAt: 5 }),
      ]);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(3);
      expect(screen.queryByTestId("queued-message-sender-badge")).toBeNull();
      expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    });

    function shellOutput(
      id: string,
      changes: Partial<Extract<ChatQueuedItem, { kind: "managed-command" }>>,
    ): ChatQueuedItem {
      return {
        kind: "managed-command" as const,
        queueItemId: `queue-${id}`,
        commandId: `command-${id}`,
        hostId: null,
        description: "bun test",
        monitoring: true,
        delivery: "same_turn",
        targetTurnId: "turn-1",
        status: "pending",
        createdAt: 6,
        updatedAt: 6,
        ...changes,
      };
    }

    const TWO_SHELL_OUTPUTS: ChatQueuedItem[] = [
      shellOutput("shell-a", {}),
      shellOutput("shell-b", { createdAt: 7, updatedAt: 7 }),
    ];

    /** The host's snapshot with an open question card over the given queue. */
    async function openWithQuestion(items: ChatQueuedItem[]): Promise<void> {
      chatHarness.teardown();
      chatHarness.installWithSettings("owner", items, SESSION_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: items,
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: null,
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });
    }

    it("draws the question card and no queue block for shell output waiting on it", async () => {
      await openWithQuestion(TWO_SHELL_OUTPUTS);

      expect(screen.getByText("Which path should we take?")).not.toBeNull();
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByText("Message queue")).toBeNull();
    });

    it("lists the same shell output as two queue rows with Steer and a cancel button in the Detailed view", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWithQuestion(TWO_SHELL_OUTPUTS);

      expect(screen.getByText("Which path should we take?")).not.toBeNull();
      expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      const rows = screen.getAllByTestId("queued-message-row");
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(within(row).getByText("Shell output")).toBeTruthy();
        expect(within(row).getByText("Steer")).toBeTruthy();
        expect(
          within(row).getByRole("button", {
            name: "Cancel queued command output",
          }),
        ).toBeTruthy();
      }
    });

    it("shows paused shell output only in Detailed view", async () => {
      await openWith([shellOutput("shell-a", {})]);
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: {
            status: "paused",
            pausedReason: "stopped",
            items: [shellOutput("shell-a", { status: "paused" })],
          },
        });
      });

      await settleLegendList();
      expectNoQueueBlock("paused shell output");
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      await waitFor(() => {
        expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      });
      const rows = screen.getAllByTestId("queued-message-row");
      expect(rows).toHaveLength(1);
      expect(within(rows[0]).getByText("Shell output")).toBeTruthy();
      expectHeldQueueRow();
    });

    function emitQueue(
      queue:
        | {
            readonly status: "idle" | "running";
            readonly items: ChatQueuedItem[];
          }
        | {
            readonly status: "paused";
            readonly pausedReason: string;
            readonly items: ChatQueuedItem[];
          },
    ): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue,
        });
      });
    }

    const expectNoQueueBlock = (step: string): void => {
      expect(screen.queryByTestId("queued-message-rows"), step).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row"), step).toHaveLength(
        0,
      );
    };

    it("draws one copy of a person send, in the queue or the conversation, from the composer to the transcript", async () => {
      await openWith([]);
      const sentMessage = (
        changes: Partial<Extract<ChatQueuedItem, { kind: "prompt" }>>,
      ) => waitingPrompt("one", changes);
      // Each step with the queue rows it draws; the other copy is a
      // transcript row.
      const steps: ReadonlyArray<readonly [string, ChatQueuedItem, number]> = [
        [
          "optimistic",
          sentMessage({
            queueItemId: optimisticQueuedItemId("action-1"),
            delivery: "next_turn",
            targetTurnId: null,
          }),
          1,
        ],
        [
          "pending",
          sentMessage({ delivery: "next_turn", targetTurnId: null }),
          1,
        ],
        ["steer_requested", sentMessage({ status: "steer_requested" }), 0],
        ["steering", sentMessage({ status: "steering" }), 0],
        ["injected", sentMessage({ status: "injected" }), 0],
        [
          "fallback",
          sentMessage({
            status: "fallback",
            delivery: "next_turn",
            targetTurnId: null,
            fallbackReason: REASON,
          }),
          1,
        ],
      ];

      for (const [step, item, queueRows] of steps) {
        emitQueue({ status: "running", items: [item] });
        await settleLegendList();

        expect(
          screen.queryAllByTestId("queued-message-row"),
          step,
        ).toHaveLength(queueRows);
        expect(screen.queryAllByText("Queued prompt"), step).toHaveLength(1);
      }

      emitQueue({ status: "idle", items: [] });
      await settleLegendList();
      expect(screen.queryAllByText("Queued prompt")).toHaveLength(1);

      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: "message-one",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            timestamp: 9,
            sessionAnchor: null,
          },
        });
      });
      await settleLegendList();

      expectNoQueueBlock("saved row");
      expect(screen.queryAllByText("Queued prompt").length).toBeGreaterThan(0);
    });

    it("shows disabled Stopping for a Stop from another window and keeps the draft for a fresh Enter", async () => {
      await openWith([]);
      act(() =>
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          turnInProgress: true,
          runStatus: "stopping",
          activeTurn: stoppingActiveTurn(),
        }),
      );
      act(() => {
        useComposerDraftStore.getState().replaceDraft(
          CHAT_ADDRESS,
          {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "after the others" }],
              },
            ],
          },
          null,
        );
      });
      const editor = screen.getByTestId("composer-editor");
      await waitFor(() =>
        expect(editor.textContent).toContain("after the others"),
      );
      await settleLegendList();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Stopping" })
          .hasAttribute("disabled"),
      ).toBe(true);
      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      act(() =>
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          turnInProgress: false,
          runStatus: "idle",
          activeTurn: null,
        }),
      );
      await settleLegendList();
      expect(chatHarness.sent).toHaveLength(0);
      expect(editor.textContent).toContain("after the others");
      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      await waitFor(() =>
        expect(chatHarness.sent.map((row) => row.kind)).toEqual(["send"]),
      );
    });

    function pruneStopHistory(actionId: string) {
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      const actions = handle.store.getState().acceptedActions;
      expect(actions[actionId]?.action).toBe("stop");
      act(() =>
        handle.store.setState({
          acceptedActions: pruneAcceptedActions(actions, Date.now() + 301_000),
        }),
      );
      expect(handle.store.getState().acceptedActions[actionId]).toBeUndefined();
    }

    const stopCases = (["starting", "running", "replaced"] as const).flatMap(
      (turn) =>
        (["empty", "paused", "runnable"] as const).flatMap((queueStatus) =>
          (["accepted", "rejected", "disconnected"] as const).flatMap(
            (result) =>
              (["Enter", "Send"] as const).map((source) => ({
                turn,
                queueStatus,
                result,
                source,
              })),
          ),
        ),
    );
    it.each([
      ...stopCases,
      ...(["Enter", "Send"] as const).map(
        (source) =>
          ({
            source,
            turn: "running",
            queueStatus: "runnable",
            result: "pruned",
          }) as const,
      ),
    ])(
      "waits for Stop before sending via $source ($turn, $queueStatus, $result)",
      async ({ source, turn, queueStatus, result }) => {
        await openWith([]);
        const status = (
          runStatus: "running" | "stopping" | "idle",
          activeTurn: ChatActiveTurn | null,
        ) =>
          act(() => {
            chatHarness.callbacks().onTurnStateChanged({
              kind: "turnStateChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              turnInProgress: runStatus !== "idle",
              runStatus,
              activeTurn,
            });
          });
        status("running", turn === "starting" ? null : runningActiveTurn());
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        const stop = chatHarness.sent[0];
        if (stop.kind !== "stop") throw new Error("expected stop");
        act(() => {
          useComposerDraftStore.getState().replaceDraft(
            CHAT_ADDRESS,
            {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "after the others" }],
                },
              ],
            },
            null,
          );
        });
        const editor = screen.getByTestId("composer-editor");
        await waitFor(() =>
          expect(editor.textContent).toContain("after the others"),
        );
        if (source === "Enter")
          fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
        else
          fireEvent.click(await screen.findByRole("button", { name: "Send" }));
        await settleLegendList();
        expect(chatHarness.sent.map((row) => row.kind)).toEqual(["stop"]);
        if (turn === "replaced")
          status("running", { ...runningActiveTurn(), turnId: "provider-id" });
        if (queueStatus === "runnable")
          emitQueue({
            status: "running",
            items: [
              waitingPrompt("first", {
                status: "pending",
                delivery: "next_turn",
                targetTurnId: null,
              }),
            ],
          });
        if (queueStatus === "paused")
          emitQueue({
            status: "paused",
            pausedReason: "stopped",
            items: [waitingPrompt("first", { status: "paused" })],
          });
        const accepted = result === "accepted" || result === "pruned";
        if (result === "disconnected") {
          act(() =>
            chatHarness
              .callbacks()
              .onConnectionStatus("closed", null, null, null),
          );
        } else {
          if (accepted)
            status(
              "stopping",
              turn === "starting" ? null : stoppingActiveTurn(),
            );
          act(() =>
            chatHarness.callbacks().onActionAck({
              kind: "actionAck",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              clientActionId: stop.clientActionId,
              action: "stop",
              ...(accepted
                ? { status: "accepted" as const, reason: null, code: null }
                : {
                    status: "rejected" as const,
                    reason: "Stop target does not match the active turn.",
                    code: "TURN_MISMATCH" as const,
                  }),
              backgroundStopTaskIds: [],
              token: null,
            }),
          );
        }
        await settleLegendList();
        expect(chatHarness.sent.map((row) => row.kind)).toEqual(["stop"]);
        if (result === "pruned") pruneStopHistory(stop.clientActionId);
        if (!accepted) {
          expect(editor.textContent).toContain("after the others");
          return;
        }
        if (queueStatus === "runnable" && turn === "running")
          status("running", {
            ...runningActiveTurn(),
            turnId: "next-turn",
            userMessageId: "first",
          });
        else status("idle", null);
        await waitFor(() => expect(chatHarness.sent).toHaveLength(2));
        const next = chatHarness.sent[1];
        if (next.kind !== "send") throw new Error("expected send");
        expect(next.deliveryPolicy).toBe("auto");
        expect(extractPlainTextFromComposerJSONContent(next.content)).toBe(
          "after the others",
        );
      },
    );

    it("disables Steer now in the queue while a steer drawn in the conversation is ending the turn", async () => {
      const textMessage = (text: string) => ({
        kind: "user" as const,
        content: {
          type: "doc" as const,
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        browserAnnotations: [],
      });
      const restarting = waitingPrompt("restarting", {
        message: textMessage("Restart with this"),
        delivery: "next_turn",
        status: "steer_requested",
        steerRequest: {
          mode: "interrupt_restart",
          targetTurnId: "turn-1",
          requestedAt: 1,
        },
      });
      const behind = waitingPrompt("behind", {
        message: textMessage("Then this"),
        delivery: "next_turn",
        targetTurnId: null,
        createdAt: 3,
        updatedAt: 3,
      });
      await openWith([]);
      act(() =>
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [restarting, behind],
          settings: QUEUED_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: runningActiveTurn(),
        }),
      );
      await settleLegendList();

      const steerNow = (): HTMLButtonElement =>
        screen.getByRole("button", { name: "Steer queued message now" });
      const row = screen.getByTestId("queued-message-row");
      expect(within(row).getByText("Then this")).toBeTruthy();
      expect(screen.getByText("Restart with this")).toBeTruthy();
      expect(steerNow().disabled).toBe(true);

      emitQueue({ status: "running", items: [behind] });
      await settleLegendList();

      expect(steerNow().disabled).toBe(false);
    });

    it("keeps a held person send in the panel through queue handoff", async () => {
      await openWith([]);
      emitQueue({
        status: "paused",
        pausedReason: "stopped",
        items: [waitingPrompt("one", { status: "paused" })],
      });
      await settleLegendList();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expectHeldQueueRow();

      emitQueue({ status: "idle", items: [] });

      await settleLegendList();
      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(screen.queryByText("Paused")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Delete queued message" }),
      ).toBeNull();
    });

    it("lists the person's waiting message and not the shell output waiting beside it", async () => {
      await openWith([NEXT_TURN_WAITING, shellOutput("shell-a", {})]);

      const rows = screen.getAllByTestId("queued-message-row");
      expect(rows).toHaveLength(1);
      expect(within(rows[0]).getByText("Queued prompt")).toBeTruthy();
      expect(screen.queryByText("Shell output")).toBeNull();
    });

    it("draws the bot's reply and no queue block once the host takes the waiting shell output", async () => {
      await openWith([shellOutput("shell-a", {})]);

      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: QUEUED_SETTINGS,
          messages: [hostUserMessage(), sendToPersonAssistantMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();

      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryByText("Message queue")).toBeNull();
      expect(screen.queryByText("All done.")).not.toBeNull();
    });
  });

  it("caps queued message list height and scrolls internally", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install(
      "owner",
      Array.from({ length: 8 }, (_, index) => ({
        kind: "prompt" as const,
        queueItemId: `queue-${index}`,
        messageId: `scroll-message-${index}`,
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: index,
        updatedAt: index,
      })),
    );

    renderChatTile();

    await waitForChatTileLoaded();

    const list = screen.getByTestId("queued-message-list");
    expect(list.className).toContain("max-h-[min(40dvh,24rem)]");
    expect(list.className).toContain("overflow-y-auto");
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(8);
  });

  it("shows read-only queue chrome for viewers", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "TEAM" as const, teamId: "team-test" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    chatHarness.install("viewer", queueItems);

    renderChatTile();

    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems,
        settings: null,
        messages: [hostUserMessage()],
        activeTurn: null,
      });
    });

    expect(screen.getByText("Owner manages queue")).not.toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Steer queued message now" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("updates queued item settings from composer toolbar while editing", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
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
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByText("1 message")).not.toBeNull();
    expect(screen.queryByText("After current turn")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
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
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
      "queueEdit",
      "queueSettingsUpdate",
    ]);
    const settingsFrame = chatHarness.sent.find(
      (
        frame,
      ): frame is Extract<
        ChatSubscribeClientFrame,
        { readonly kind: "queueSettingsUpdate" }
      > => frame.kind === "queueSettingsUpdate",
    );
    expect(settingsFrame?.queueItemId).toBe("queue-1");
    expect(settingsFrame?.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  // The save-and-steer routing (mod-enter → after_safe_point →
  // queueEdit + queueSteerNow) lives in chat-tile-queue-edit-steer.test.tsx,
  // which drives the real useChatComposerSubmit + the tile's edit-arm logic
  // without depending on TipTap DOM key events under jsdom. Plain Enter edit
  // → queueSettingsUpdate remains covered by the settings-update test above.

  it("cancels queued edit mode from the composer and clears the queued content when there was no previous draft", async () => {
    dockChat.forced = true;
    useComposerDraftStore.setState({ drafts: {} });
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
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
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe("");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(true);
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("cancels queued edit mode from the composer and restores the previous draft", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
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
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual(PENDING_DRAFT_CONTENT);
  });

  it("keeps the original draft snapshot when switching queued items before cancelling edit", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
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
      {
        kind: "prompt" as const,
        queueItemId: "queue-2",
        messageId: "message-queue-2",
        message: {
          kind: "user",
          content: SECOND_QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 3,
        updatedAt: 3,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    const editButtons = screen.getAllByRole("button", {
      name: "Edit queued message",
    });
    const firstEditButton = editButtons[0];
    const secondEditButton = editButtons[1];
    if (
      !(firstEditButton instanceof HTMLButtonElement) ||
      !(secondEditButton instanceof HTMLButtonElement)
    ) {
      throw new Error("expected queued edit buttons");
    }

    fireEvent.click(firstEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(secondEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Second queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );
  });
});
