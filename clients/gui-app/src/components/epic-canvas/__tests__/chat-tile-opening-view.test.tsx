/**
 * A new task's opening chat draws in Focused from its first frame with no
 * note of its bot, and keeps its list when the task's record for it lands.
 */
import "./chat-tile-queue-edit-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  onTestFinished,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  clearLandedInitialChats,
  markInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "@/components/chat/__tests__/animation-double";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  registerInitialChatHandoff,
  retireNewTaskOpening,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  QUEUED_CONTENT,
  QUEUED_SETTINGS,
  renderChatTileOpening,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { personMessage, skeletonOf } from "./chat-tile-focused-jump-scene";
import { publishBot } from "./chat-tile-old-history-harness";
import { emitTextAhead } from "./chat-tile-paged-scene";

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostClient: { getRequestContextUserId: () => "owner-1" },
  }),
}));

let animations: AnimationDoubles | null = null;

beforeEach(() => {
  animations = installAnimationDouble();
  resetQueueEditTileTest();
});
afterEach(() => {
  vi.restoreAllMocks();
  animations?.restore();
  animations = null;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  useInitialChatHandoffStore.getState().consume({
    hostId: CHAT_ARTIFACT.hostId,
    userId: "owner-1",
    epicId: EPIC_ID,
  });
  retireNewTaskOpening(EPIC_ID);
  clearLandedInitialChats();
  cleanUpQueueEditTileTest();
});

const SCOPE = {
  hostId: CHAT_ARTIFACT.hostId,
  userId: "owner-1",
  epicId: EPIC_ID,
};

function installControlledOpeningStream(sent: ChatSubscribeClientFrame[]): {
  readonly callbacks: () => ChatStreamCallbacks;
} {
  let latest: ChatStreamCallbacks | null = null;
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    latest = callbacks;
    return {
      sendAction: (frame) => {
        sent.push(frame);
      },
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
  });
  return {
    callbacks: () => {
      if (latest === null) throw new Error("expected opening chat stream");
      return latest;
    },
  };
}

function emitOpeningSnapshot(
  callbacks: ChatStreamCallbacks,
  delivery: ChatMessageDeliveryV142 | null,
  turnRunning: boolean,
): void {
  hostState.turnRunning = turnRunning;
  callbacks.onConnectionStatus("open", null, null, null);
  emitChatSnapshot(
    {
      ...callbacks,
      onSnapshot: (frame) => {
        callbacks.onSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: {
              ...frame.snapshot.chat,
              messages:
                delivery?.state.phase === "started"
                  ? [
                      {
                        role: "user",
                        messageId: "opening-message",
                        sender: { type: "user", userId: "owner-1" },
                        message: {
                          kind: "user",
                          content: QUEUED_CONTENT,
                          browserAnnotations: [],
                        },
                        timestamp: 1,
                        sessionAnchor: null,
                      },
                    ]
                  : [],
            },
            messageDelivery: delivery,
          },
        });
      },
    },
    "owner",
    [],
  );
}

function registerNewTaskOpening(): void {
  markInitialChatLanded(CHAT_ARTIFACT.hostId, EPIC_ID, CHAT_ARTIFACT.id);
  registerInitialChatHandoff({
    ...SCOPE,
    chatId: CHAT_ARTIFACT.id,
    content: QUEUED_CONTENT,
    settings: QUEUED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "opening-message",
    clientActionId: "opening-action",
    createdAt: 1,
  });
}

function writeComposerDraft(text: string): void {
  useComposerDraftStore.getState().replaceDraft(
    { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
    {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
    null,
  );
}

describe("a new task's opening chat with no note of its bot", () => {
  it("draws the conversation from the first frame and keeps its list when the bot's record lands", async () => {
    // No snapshot arrives, so the opening handoff stays live and drawn.
    __setChatStreamClientFactoryForTests(() => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }));
    // The task has opened and its chat list has not answered: no record yet.
    const releaseRecordList = holdChatRecordList();
    onTestFinished(releaseRecordList);
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    registerNewTaskOpening();
    renderChatTileOpening(
      {
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
      },
      null,
    );
    await settleLegendList();
    const transcript = document.querySelector("[data-chat-transcript]");
    expect(transcript).not.toBeNull();
    expect(document.querySelector("[data-courier-bubble-box]")).not.toBeNull();

    publishBot({ version: 1, state: "new" }, 1);
    await settleLegendList();

    expect(document.querySelector("[data-chat-transcript]")).toBe(transcript);
    expect(document.querySelector("[data-courier-bubble-box]")).not.toBeNull();
  });

  /** The opening chat, whose host then sends its text ahead of the snapshot. */
  async function openWithTextAhead(): Promise<void> {
    const stream = installControlledOpeningStream([]);
    registerNewTaskOpening();
    writeComposerDraft("And the tests");
    renderChatTileOpening(
      { chatId: CHAT_ARTIFACT.id, hostId: CHAT_ARTIFACT.hostId },
      null,
    );
    await settleLegendList();
    // Its first message already runs, so its box offers Stop.
    const drawn = () => ({
      bubbles: document.querySelectorAll("[data-courier-bubble-box]").length,
      text: screen.getByTestId("composer-editor").textContent,
      stop: screen.getByRole("button", { name: "Stop" }).outerHTML,
    });
    const editor = screen.getByTestId("composer-editor");
    const before = drawn();
    expect(before.bubbles).toBe(1);

    const messages = [personMessage("opening-message", 1)];
    emitTextAhead(
      { callbacks: stream.callbacks(), rangeRequests: [] },
      { messages, skeleton: skeletonOf(messages), epoch: 1, focused: false },
      0,
      [],
    );
    await settleLegendList();

    expect(drawn()).toEqual(before);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
  }

  it("draws its message once when its host sends the chat's text ahead of the snapshot", async () => {
    // Without them the text would wait for the box's names in any case.
    watchHostCalls(BOX_LISTS, Promise.resolve());
    await openWithTextAhead();
  });

  it("takes the next message behind its first one after that text", async () => {
    await openWithTextAhead();

    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });

    await waitFor(() =>
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
          ?.followUps,
      ).toHaveLength(1),
    );
  });

  it("steers directly once the opening turn has started even while an unready task snapshot still holds the opening record", async () => {
    const sent: ChatSubscribeClientFrame[] = [];
    const stream = installControlledOpeningStream(sent);
    const epic = openStoreForTestAtHost(
      {
        epicId: EPIC_ID,
        userId: "owner-1",
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      CHAT_ARTIFACT.hostId,
    );
    onTestFinished(() => epic.dispose());
    registerNewTaskOpening();
    writeComposerDraft("Steer immediately");

    renderChatTileOpening(
      { chatId: CHAT_ARTIFACT.id, hostId: CHAT_ARTIFACT.hostId },
      epic,
    );
    await waitFor(() => expect(stream.callbacks()).toBeDefined());

    act(() => {
      emitOpeningSnapshot(
        stream.callbacks(),
        {
          messageId: "opening-message",
          revision: 2,
          worktreeIntent: null,
          state: {
            phase: "started",
            turnId: "turn-opening",
            assistantMessageId: "assistant-opening",
          },
        },
        true,
      );
    });
    await settleLegendList();
    // Unready task snapshot keeps the opening handoff in the store.
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE),
    ).not.toBeNull();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "send",
      deliveryPolicy: "after_safe_point",
    });
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.followUps,
    ).toBeUndefined();
  });

  it.each([
    ["Focused view", "after_safe_point", false],
    ["Detailed view", "after_turn", true],
  ] as const)(
    "queues an opening follow-up while pending in %s and dispatches it as %s once the opening starts",
    async (_label, expectedPolicy, detailed) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      const sent: ChatSubscribeClientFrame[] = [];
      const stream = installControlledOpeningStream(sent);
      const epic = openStoreForTestAtHost(
        {
          epicId: EPIC_ID,
          userId: "owner-1",
          factories: silentLaneFactories(),
          writeCommand: null,
        },
        CHAT_ARTIFACT.hostId,
      );
      onTestFinished(() => epic.dispose());
      registerNewTaskOpening();
      writeComposerDraft("Follow up before start");

      renderChatTileOpening(
        { chatId: CHAT_ARTIFACT.id, hostId: CHAT_ARTIFACT.hostId },
        epic,
      );
      await waitFor(() => expect(stream.callbacks()).toBeDefined());

      act(() => {
        emitOpeningSnapshot(
          stream.callbacks(),
          {
            messageId: "opening-message",
            revision: 1,
            worktreeIntent: null,
            state: { phase: "pending" },
          },
          false,
        );
      });
      await settleLegendList();

      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

      await waitFor(() =>
        expect(
          selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
            ?.followUps,
        ).toHaveLength(1),
      );
      expect(sent).toEqual([]);
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
          ?.followUps?.[0]?.deliveryPolicy,
      ).toBe(expectedPolicy);

      act(() => {
        stream.callbacks().onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          delivery: {
            messageId: "opening-message",
            revision: 2,
            worktreeIntent: null,
            state: {
              phase: "started",
              turnId: "turn-opening",
              assistantMessageId: "assistant-opening",
            },
          },
        });
      });

      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({
        kind: "send",
        deliveryPolicy: expectedPolicy,
      });
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
          ?.followUps,
      ).toEqual([]);
    },
  );

  it("preserves Focused-view steering when Enter is pressed during reconnect before the capable host reopens", async () => {
    const sent: ChatSubscribeClientFrame[] = [];
    const stream = installControlledOpeningStream(sent);
    const epic = openStoreForTestAtHost(
      {
        epicId: EPIC_ID,
        userId: "owner-1",
        factories: silentLaneFactories(),
        writeCommand: null,
      },
      CHAT_ARTIFACT.hostId,
    );
    onTestFinished(() => epic.dispose());
    registerNewTaskOpening();
    writeComposerDraft("Steer after reconnect");

    renderChatTileOpening(
      { chatId: CHAT_ARTIFACT.id, hostId: CHAT_ARTIFACT.hostId },
      epic,
    );
    await waitFor(() => expect(stream.callbacks()).toBeDefined());

    act(() => {
      emitOpeningSnapshot(stream.callbacks(), null, false);
    });
    await settleLegendList();

    // Reconnect retains snapshotLoaded and accessVerdict while dropping
    // steerProtocolSupported back to false until the stream reopens.
    act(() => {
      stream.callbacks().onConnectionStatus("reconnecting", null, null, null);
    });
    await settleLegendList();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    await waitFor(() =>
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
          ?.followUps,
      ).toHaveLength(1),
    );
    expect(sent).toEqual([]);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.followUps?.[0]?.deliveryPolicy,
    ).toBe("after_safe_point");

    act(() => {
      emitOpeningSnapshot(
        stream.callbacks(),
        {
          messageId: "opening-message",
          revision: 2,
          worktreeIntent: null,
          state: {
            phase: "started",
            turnId: "turn-opening",
            assistantMessageId: "assistant-opening",
          },
        },
        true,
      );
    });

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "send",
      deliveryPolicy: "after_safe_point",
    });
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.followUps,
    ).toEqual([]);
  });
});
