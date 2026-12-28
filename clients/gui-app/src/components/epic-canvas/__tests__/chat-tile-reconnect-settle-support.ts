import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type {
  ChatSubscribeClientFrame,
  ChatCheckSend,
  ChatSendStatus,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { expect } from "vitest";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  sendFramesOf,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";

export type SendFrame = Extract<
  ChatSubscribeClientFrame,
  { readonly kind: "send" }
>;
export type CheckFrame = ChatCheckSend;
export type SendStatusFrame = ChatSendStatus;
export type ChatStream = (typeof streams)[number];

export function openWindowedSnapshot(stream: ChatStream): void {
  const live = __getChatSessionRegistryForTests()
    .peek(CHAT_ADDRESS.epicId, CHAT_ADDRESS.chatId, HOST_ID)
    ?.store.getState();
  const snapshot = windowedSnapshotWith(
    {
      epicId: CHAT_ADDRESS.epicId,
      chatId: CHAT_ADDRESS.chatId,
      userId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
    },
    { role: "owner", canAct: true },
    [],
  );
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
    stream.callbacks.onWindowedSnapshot({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        worktreeBinding: live?.worktreeBinding ?? null,
        chat: {
          ...snapshot.snapshot.chat,
          hostId: HOST_ID,
          settings: live?.chat?.settings ?? null,
        },
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
    });
  });
}

export function replyToCheck(
  stream: ChatStream,
  check: CheckFrame,
  status: SendStatusFrame["status"],
): void {
  stream.callbacks.onSendStatus?.({
    kind: "sendStatus",
    hasBinaryPayload: false,
    epicId: check.epicId,
    chatId: check.chatId,
    requestId: check.requestId,
    target: check.target,
    status,
  });
}

export async function reconnectWithLaterMessage(): Promise<{
  readonly stream: ChatStream;
  readonly first: SendFrame;
  readonly check: CheckFrame;
}> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  putInComposer(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const first = sendFramesOf(stream)[0];

  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  putInComposer(SECOND_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await screen.findByText("Sends when reconnected");
  expect(sendFramesOf(stream)).toEqual([first]);

  openWindowedSnapshot(stream);
  await waitFor(() => {
    expect(
      stream.sent.filter((frame) => frame.kind === "checkSend"),
    ).toHaveLength(1);
  });
  const check = stream.sent.find(
    (frame): frame is CheckFrame => frame.kind === "checkSend",
  );
  if (!check) throw new Error("expected a check for the missing send");
  expect(check.target).toEqual({
    messageId: first.messageId,
    clientActionId: first.clientActionId,
  });
  expect(screen.getAllByText("Sends when reconnected")).toHaveLength(1);
  expect(screen.getAllByText(FIRST_TEXT)).toHaveLength(1);
  await screen.findByText("Sends after the message above.");
  await advanceLegendListTime(2_000);
  expect(screen.queryByText("Sends when reconnected")).toBeNull();
  expect(screen.getByText("Sends after the message above.")).toBeTruthy();
  expect(screen.getAllByText(FIRST_TEXT)).toHaveLength(1);
  expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);
  return { stream, first, check };
}
