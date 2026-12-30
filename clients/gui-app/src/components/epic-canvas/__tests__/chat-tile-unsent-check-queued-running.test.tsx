import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import type {
  ChatActiveTurn,
  ChatQueuedItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { chatSendConfirmed } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import {
  acknowledgeSend,
  warning,
} from "./chat-tile-unsent-check-retry-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStreamWith,
  putInComposer,
  sendFramesOf,
  streams,
} from "./chat-tile-evicted-send-support";

function activeTurn(): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: "running-turn",
    status: "running",
    harnessId: "claude",
    model: "haiku",
    profileId: null,
    userMessageId: "message-earlier",
    startedAt: 2,
    updatedAt: 2,
    reasoningEffort: null,
    serviceTier: null,
  };
}

async function startA(running: boolean) {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  if (running)
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn(),
        runStatus: "running",
        turnInProgress: true,
        sendWouldQueue: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
    );
  putInComposer(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const [first] = sendFramesOf(stream);
  if (running)
    await waitFor(() =>
      expect(screen.getByTestId("queued-message-in-flight-mark")).toBeTruthy(),
    );
  const handle = __getChatSessionRegistryForTests().peek(
    CHAT_ADDRESS.epicId,
    CHAT_ADDRESS.chatId,
    HOST_ID,
  );
  if (!handle) throw new Error("Missing chat session");
  expect(chatSendConfirmed(handle.store.getState(), first.messageId)).toBe(
    false,
  );
  return { stream, first, handle };
}

function reconnectWithoutA(
  stream: (typeof streams)[number],
  ownerUserId: string,
): void {
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  openStreamWith(
    stream,
    {
      activeTurn: activeTurn(),
      runStatus: "running",
      turnInProgress: true,
      queue: { status: "running", items: [] },
    },
    ADMITTED_SAVED_CREATOR_ACCESS,
    ownerUserId,
  );
}

it("checks an ACKed optimistic queue send when reconnect omits it", async () => {
  const { stream, first, handle } = await startA(true);
  act(() => acknowledgeSend(stream, first));
  reconnectWithoutA(stream, TEAM_CREATOR_CHAT_SOURCE.ownerUserId);

  await waitFor(() =>
    expect(
      stream.sent.filter((frame) => frame.kind === "checkSend"),
    ).toHaveLength(1),
  );
  const check = stream.sent.find((frame) => frame.kind === "checkSend");
  if (check?.kind !== "checkSend") throw new Error("Expected A's fresh check");
  expect(check.target).toEqual({
    messageId: first.messageId,
    clientActionId: first.clientActionId,
  });
  expect(screen.queryByText(warning)).not.toBeNull();
  expect(screen.getByTestId("composer-editor").textContent).not.toContain(
    FIRST_TEXT,
  );

  act(() =>
    stream.callbacks.onSendStatus?.({
      ...check,
      kind: "sendStatus",
      status: "accepted",
    }),
  );
  await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
  expect(screen.queryByText(warning)).toBeNull();
  expect(chatSendConfirmed(handle.store.getState(), first.messageId)).toBe(
    false,
  );
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  expect(sendFramesOf(stream)).toEqual([first]);
  expect(screen.getByTestId("composer-editor").textContent).not.toContain(
    FIRST_TEXT,
  );
});

it.each([true, false])(
  "remembers a confirmed queue entry when it disappears (running at send %s)",
  async (running) => {
    const { stream, first } = await startA(running);
    const queued: ChatQueuedItem = {
      kind: "prompt",
      queueItemId: `host-queued-${first.messageId}`,
      messageId: first.messageId,
      message: {
        kind: "user",
        content: first.content,
        browserAnnotations: [],
      },
      sender: first.sender,
      settings: first.settings,
      accountContext: first.accountContext,
      sentFromHostId: first.sentFromHostId,
      delivery: "next_turn",
      status: "pending",
      targetTurnId: null,
      steerRequest: null,
      fallbackReason: null,
      createdAt: 3,
      updatedAt: 3,
    };
    act(() => {
      acknowledgeSend(stream, first);
      stream.callbacks.onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: CHAT_ADDRESS.epicId,
        chatId: CHAT_ADDRESS.chatId,
        queue: { status: "running", items: [queued] },
      });
    });
    expect(queued.queueItemId).not.toBe(
      optimisticQueuedItemId(first.clientActionId),
    );
    if (running)
      reconnectWithoutA(stream, TEAM_CREATOR_CHAT_SOURCE.ownerUserId);
    else {
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      openStreamWith(
        stream,
        { queue: { status: "running", items: [] } },
        ADMITTED_SAVED_CREATOR_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
      );
    }
    await settleLegendList();
    expect(screen.queryByText(warning)).toBeNull();
    expect(stream.sent.filter((frame) => frame.kind === "checkSend")).toEqual(
      [],
    );
    expect(readUnsentMessage(first.messageId)).toBeNull();
    expect(sendFramesOf(stream)).toEqual([first]);
    expect(screen.getByTestId("composer-editor").textContent).not.toContain(
      FIRST_TEXT,
    );
  },
);
