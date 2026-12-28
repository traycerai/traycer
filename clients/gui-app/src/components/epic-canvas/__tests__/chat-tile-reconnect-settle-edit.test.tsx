import {
  failClaimedRead,
  holdPublication,
  installDesktopFixture,
  landingMain,
  landingRequests,
  rowFor,
  putText,
  WINDOW_ID,
} from "./chat-tile-reconnect-send-desktop-controls";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it } from "vitest";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { SECOND_TEXT, sendFramesOf } from "./chat-tile-evicted-send-support";
import {
  reconnectWithLaterMessage,
  replyToCheck,
} from "./chat-tile-reconnect-settle-support";

installDesktopFixture();

it("settles the earlier send without releasing the waiting message whose Edit main saved", async () => {
  const { stream, first, check } = await reconnectWithLaterMessage();
  const newer = "Keep my newer typing";
  putText(newer);
  const row = rowFor(SECOND_TEXT);
  const read = failClaimedRead();
  const release = holdPublication();
  try {
    landingMain.loseNextReply(WINDOW_ID, "restore-draft");
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    await within(row).findByText("Couldn’t open it to edit. Try again.");
    expect(
      landingRequests.some((request) => request.kind === "read-claimed-draft"),
    ).toBe(true);
    act(() => replyToCheck(stream, check, "accepted"));
    await waitFor(() => expect(readUnsentMessage(first.messageId)).toBeNull());
    expect(sendFramesOf(stream)).toEqual([first]);
    expect(rowFor(SECOND_TEXT)).toBeTruthy();
  } finally {
    read.mockRestore();
    await release();
  }
  await waitFor(() => {
    const editor = editorOf(screen.getByTestId("composer-editor"));
    const image = {
      type: "paragraph",
      content: [
        { type: "imageAttachment", attrs: { fileName: "screenshot.png" } },
      ],
    };
    expect(editor.getJSON().content).toMatchObject([
      { type: "paragraph", content: [{ type: "text", text: SECOND_TEXT }] },
      image,
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: newer }] },
    ]);
    expect(row.isConnected).toBe(false);
  });
  expect(sendFramesOf(stream)).toEqual([first]);
});
