import "./chat-tile-evicted-send-stubs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  streams,
  ADMITTED_SAVED_CREATOR_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  textInContent,
} from "./chat-tile-evicted-send-support";

export const warning = "Couldn't check whether this was sent.";

export async function ready() {
  const { stream, first, load } = await reconnectWithOlderMessage(false);
  const checks = () =>
    stream.sent.filter((frame) => frame.kind === "checkSend");
  const [check] = checks();
  expect(checks()).toHaveLength(1);
  const reply = (status: "accepted" | "changed") =>
    act(() => {
      stream.callbacks.onSendStatus?.({ ...check, kind: "sendStatus", status });
      return Promise.resolve();
    });
  const click = (name: string) => {
    const row = screen
      .getByText(warning)
      .closest<HTMLElement>("[data-row-key]");
    if (!row) throw Error("Missing uncertain message");
    const button = within(row).getByRole("button", { name });
    expect(button).toHaveProperty("disabled", false);
    fireEvent.click(button);
  };
  const sends = () =>
    sendFramesOf(stream).map((frame) => textInContent(frame.content));
  const released = async () => {
    await waitFor(() => expect(sends()).toEqual([FIRST_TEXT, SECOND_TEXT]));
    expect(screen.queryByText(warning)).toBeNull();
    expect(readUnsentMessage(first.messageId)).toBeNull();
    expect(checks()).toHaveLength(1);
  };
  return { stream, click, reply, sends, released, first, load };
}

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

export function acknowledgeSend(
  stream: (typeof streams)[number],
  frame: SendFrame,
): void {
  stream.callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: frame.epicId,
    chatId: frame.chatId,
    clientActionId: frame.clientActionId,
    action: "send",
    status: "accepted",
    reason: null,
    code: null,
    backgroundStopTaskIds: [],
    token: null,
  });
}

export async function retryAfterCheck() {
  const fixture = await ready();
  const { stream, click, sends, first } = fixture;
  const saved = readUnsentMessage(first.messageId);
  expect(saved).not.toBeNull();
  click("Send again");
  await waitFor(() => expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]));
  const retry = sendFramesOf(stream)[1];
  expect(retry.messageId).toBe(first.messageId);
  expect(readUnsentMessage(first.messageId)).toMatchObject({
    unconfirmedActionId: retry.clientActionId,
  });
  return { ...fixture, saved, retry };
}

export async function acceptedOrdinarySend() {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  putInComposer(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const first = sendFramesOf(stream)[0];
  act(() => acknowledgeSend(stream, first));
  return { stream, first };
}
