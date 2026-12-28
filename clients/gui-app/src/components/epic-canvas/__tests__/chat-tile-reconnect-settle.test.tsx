import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";
import {
  reconnectWithLaterMessage,
  replyToCheck,
} from "./chat-tile-reconnect-settle-support";

installDeliveryFixture();

it.each(["accepted", "changed"] as const)(
  "retires the exact uncertain send after %s and releases its later message",
  async (status) => {
    const { stream, first, check } = await reconnectWithLaterMessage();
    act(() => replyToCheck(stream, check, status));

    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
    const [initial, later] = sendFramesOf(stream);
    expect(initial).toBe(first);
    expect(later.messageId).not.toBe(first.messageId);
    expect(later.clientActionId).not.toBe(first.clientActionId);
    expect(textInContent(later.content)).toBe(SECOND_TEXT);
    expect(
      sendFramesOf(stream).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(
      sendFramesOf(stream).filter(
        (frame) => frame.messageId === first.messageId,
      ),
    ).toEqual([first]);
    expect(
      stream.sent.filter((frame) => frame.kind === "checkSend"),
    ).toHaveLength(1);
    expect(screen.queryByText("Sends after the message above.")).toBeNull();
    expect(
      screen.queryByText("Couldn't check whether this was sent."),
    ).toBeNull();
    expect(screen.getByText(SECOND_TEXT)).toBeTruthy();
  },
);

it("keeps the original recovery controls and the later message parked after an unknown result", async () => {
  const { stream, first, check } = await reconnectWithLaterMessage();
  act(() => replyToCheck(stream, check, "unknown"));
  await screen.findByText("Couldn't check whether this was sent.");
  expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
  expect(screen.getByText("Sends after the message above.")).toBeTruthy();
  expect(screen.getAllByText(FIRST_TEXT)).toHaveLength(1);
  act(() => replyToCheck(stream, check, "accepted"));
  expect(sendFramesOf(stream)).toEqual([first]);
  expect(
    screen.getByText("Couldn't check whether this was sent."),
  ).toBeTruthy();
});
