import "./chat-tile-evicted-send-stubs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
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
  return { click, reply, sends, released, first, load };
}
