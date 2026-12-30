import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import {
  FIRST_TEXT,
  SECOND_TEXT,
  putInComposer,
  sendFramesOf,
} from "./chat-tile-evicted-send-support";
import {
  acknowledgeSend,
  retryAfterCheck,
} from "./chat-tile-unsent-check-retry-support";

const THIRD_TEXT = "third prompt while A and B wait";

it("keeps B and C in order when the old check answers after Send again", async () => {
  const { stream, first, retry, sends, reply, load } = await retryAfterCheck();
  putInComposer(THIRD_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await screen.findByText(THIRD_TEXT);
  expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]);

  await reply("accepted");
  expect(readUnsentMessage(first.messageId)).toMatchObject({
    unconfirmedActionId: retry.clientActionId,
  });
  expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]);

  act(() => acknowledgeSend(stream, retry));
  await waitFor(() =>
    expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT, SECOND_TEXT]),
  );
  const b = sendFramesOf(stream)[2];
  act(() => acknowledgeSend(stream, b));
  const expected = [FIRST_TEXT, FIRST_TEXT, SECOND_TEXT, THIRD_TEXT];
  await waitFor(() => expect(sends()).toEqual(expected));
  load();
  expect(readUnsentMessage(first.messageId)).toBeNull();
  expect(sends()).toEqual(expected);
});
