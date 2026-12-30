import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  indexOf,
  pagedSnapshotOf,
  rangeOf,
  rowSkeletonOf,
} from "@/stores/chats/__tests__/paged-chat-frames";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { chatSendConfirmed } from "@/stores/chats/chat-session-store";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import {
  asSnapshotMessage,
  installDeliveryFixture,
} from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  putInComposer,
  sendFramesOf,
  streams,
  textInContent,
  HOST_ONLY_MESSAGE,
} from "./chat-tile-evicted-send-support";

installDeliveryFixture();

const warning = "Couldn't check whether this was sent.";

export async function reconnectWithOlderMessage(waitForGrant: boolean) {
  const source = TEAM_CREATOR_CHAT_SOURCE;
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, source);
  const stream = streams[0];
  const { callbacks } = stream;
  stream.sendCheckProtocolSupported = true;
  const park = async (text: string) => {
    act(() => callbacks.onConnectionStatus("reconnecting", null, null, null));
    putInComposer(text);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await screen.findByText("Sends when reconnected");
  };
  await park(FIRST_TEXT);
  openStream(
    stream,
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    source.ownerUserId,
  );
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const [first] = sendFramesOf(stream);
  await park(SECOND_TEXT);
  const result = await openOlderMessage(stream, first, waitForGrant, false);
  await screen.findByText(SECOND_TEXT);
  return result;
}

export function openOlderTail(
  stream: (typeof streams)[number],
  first: Parameters<typeof asSnapshotMessage>[0],
  waitForGrant: boolean,
) {
  const { callbacks } = stream;
  const messages = [
    asSnapshotMessage(first),
    { ...HOST_ONLY_MESSAGE, timestamp: 5 },
  ];
  const chat = {
    messages,
    skeleton: rowSkeletonOf(CHAT_ADDRESS.chatId, messages),
    epoch: 4,
    focused: false,
  };
  openStream(
    {
      ...stream,
      callbacks: {
        ...callbacks,
        onSnapshot(frame) {
          const paged = pagedSnapshotOf(frame, chat, 1);
          callbacks.onWindowedSnapshot(
            waitForGrant
              ? {
                  ...paged,
                  snapshot: {
                    ...paged.snapshot,
                    accessVerdict: { kind: "pending" },
                  },
                }
              : paged,
          );
          callbacks.onSkeletonChunk(indexOf(CHAT_ADDRESS, chat));
        },
      },
    },
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
  );
  return chat;
}

export async function openOlderMessage(
  stream: (typeof streams)[number],
  first: Parameters<typeof asSnapshotMessage>[0],
  waitForGrant: boolean,
  jump: boolean,
) {
  const { callbacks } = stream;
  const chat = openOlderTail(stream, first, waitForGrant);
  await screen.findByText(warning);
  const handle = __getChatSessionRegistryForTests().peek(
    CHAT_ADDRESS.epicId,
    CHAT_ADDRESS.chatId,
    HOST_ID,
  );
  if (!handle) throw Error("Missing chat session");
  let release: (() => void) | undefined;
  if (jump)
    act(() => {
      release = handle.store.getState().holdJumpTranscriptOrdinal(0);
    });
  await waitFor(() => expect(stream.ranges?.length).toBeGreaterThan(0));
  const request = stream.ranges?.[0];
  if (!request) throw Error("Missing history request");
  const load = () => {
    act(() => callbacks.onRange(rangeOf(CHAT_ADDRESS, chat, request)));
    if (release) act(release);
    expect(chatSendConfirmed(handle.store.getState(), first.messageId)).toBe(
      true,
    );
  };
  return { stream, load, first };
}

export function testReceiptOrder(status: "accepted" | "changed") {
  it.each(["range before check", "range before reply", "reply before range"])(
    `%s with ${status} releases B exactly once`,
    async (order) => {
      const late = order === "range before check";
      const { stream, load, first } = await reconnectWithOlderMessage(late);
      const checks = () => stream.sent.filter((f) => f.kind === "checkSend");
      if (late) {
        expect(checks()).toHaveLength(0);
        load();
        expect(screen.queryByText(warning)).toBeNull();
        act(() =>
          stream.callbacks.onAccessPublicationChanged({
            ...CHAT_ADDRESS,
            kind: "accessPublicationChanged",
            hasBinaryPayload: false,
            chatRole: { kind: "bot" },
            publication: { kind: "published" },
            accessVerdict: { kind: "allowed" },
          }),
        );
        await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
        expect(checks()).toHaveLength(0);
        expect(
          sendFramesOf(stream).map((frame) => textInContent(frame.content)),
        ).toEqual([FIRST_TEXT, SECOND_TEXT]);
        return;
      }
      expect(checks()).toHaveLength(1);
      const [check] = checks();
      expect(check.target).toEqual({
        messageId: first.messageId,
        clientActionId: first.clientActionId,
      });
      if (order === "range before reply") load();
      expect(
        sendFramesOf(stream).map((frame) => textInContent(frame.content)),
      ).toEqual(
        order === "range before reply"
          ? [FIRST_TEXT, SECOND_TEXT]
          : [FIRST_TEXT],
      );
      act(() =>
        stream.callbacks.onSendStatus?.({
          ...check,
          kind: "sendStatus",
          status,
        }),
      );
      await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
      if (order === "reply before range") load();
      expect(screen.queryByText(warning)).toBeNull();
      expect(checks()).toHaveLength(1);
      expect(sendFramesOf(stream).map((f) => textInContent(f.content))).toEqual(
        [FIRST_TEXT, SECOND_TEXT],
      );
    },
  );
}
