import "./chat-tile-evicted-send-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { reconnectWithOlderMessage } from "./chat-tile-unsent-check-range-support";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";

const warning = "Couldn't check whether this was sent.";

it.each([
  "unknown before history",
  "unknown after history",
  "no reply",
] as const)(
  "retires A's uncertain row and releases B when history contains A (%s)",
  async (order) => {
    const { stream, first, load } = await reconnectWithOlderMessage(false);
    const checks = () =>
      stream.sent.filter((frame) => frame.kind === "checkSend");
    const [check] = checks();
    expect(checks()).toHaveLength(1);
    expect(screen.getByText(warning)).not.toBeNull();
    expect(sendFramesOf(stream)).toEqual([first]);

    const replyUnknown = () =>
      act(() => {
        stream.callbacks.onSendStatus?.({
          ...check,
          kind: "sendStatus",
          status: "unknown",
        });
      });

    if (order === "unknown before history") replyUnknown();
    load();
    if (order === "unknown after history") replyUnknown();

    await waitFor(() => {
      expect(
        sendFramesOf(stream).map((frame) => textInContent(frame.content)),
      ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    });
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    expect(checks()).toHaveLength(1);
    expect(
      sendFramesOf(stream).filter(
        (frame) => textInContent(frame.content) === FIRST_TEXT,
      ),
    ).toEqual([first]);
  },
);
