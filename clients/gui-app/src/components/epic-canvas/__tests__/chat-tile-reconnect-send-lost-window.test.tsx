import {
  installDesktopFixture,
  landingMain,
  landingSends,
  putText,
  rowFor,
  flushDesktop,
} from "./chat-tile-reconnect-send-desktop-controls";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  FIRST_TEXT,
  SECOND_TEXT,
  mountOnItsHost,
  sendFramesOf,
  streams,
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  acceptMessage,
  textInContent,
} from "./chat-tile-evicted-send-support";

installDesktopFixture();
function enter(text: string) {
  putText(text);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
}

it("shows the lost window's send with its controls and waits for proof before releasing the next message", async () => {
  // Two separate chat sessions, each submitting through its own desktop document.
  const first = landingMain.openWindow("first");
  const bridge = vi
    .spyOn(landingSends, "call")
    .mockImplementation((request) => first.landingSends.call(request));
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  enter(FIRST_TEXT);
  await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
  const [original] = sendFramesOf(streams[0]);
  await flushDesktop();
  teardownEvictedSendFixture();
  bridge.mockRestore();
  resetEvictedSendFixture();
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const sibling = streams[0];
  act(() => landingMain.loseRenderer("first"));
  await screen.findByText(FIRST_TEXT);
  const row = within(rowFor(FIRST_TEXT));
  await row.findByText("Couldn't check whether this was sent.");
  for (const name of ["Edit", "Remove", "Send again"])
    expect(row.getByRole("button", { name })).toHaveProperty("disabled", false);
  enter(SECOND_TEXT);
  await screen.findByText("Sends after the message above.");
  expect(sendFramesOf(sibling)).toHaveLength(0);
  acceptMessage(sibling, original);
  await waitFor(() => expect(sendFramesOf(sibling)).toHaveLength(1));
  expect(textInContent(sendFramesOf(sibling)[0].content)).toBe(SECOND_TEXT);
  expect(
    screen.queryByText("Couldn't check whether this was sent."),
  ).toBeNull();
});
