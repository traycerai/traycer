/**
 * A message waiting in a chat when its computer changes owner, with the
 * desktop's real main process holding its draft.
 */
import {
  installDesktopFixture,
  flushDesktop,
  landingMain,
  putText,
  waitingRows,
} from "./chat-tile-reconnect-send-desktop-controls";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { resetHostDirectoryRows } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  sendFramesOf,
  streams,
} from "./chat-tile-evicted-send-support";
import {
  boxText,
  editNotSent,
  expectNotSent,
  ownedBy,
} from "./chat-tile-owner-change-rows";

installDesktopFixture();
afterEach(() => {
  resetHostDirectoryRows();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
});

const heldByMain = () => landingMain.store["readyState"]().chatSends;

it("keeps a message waiting for the connection as not sent, and Edit puts it back", async () => {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() =>
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  ownedBy("team-a");
  putText(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(waitingRows()).toHaveLength(1));
  expect(heldByMain()).toHaveLength(1);
  putText(SECOND_TEXT);
  ownedBy("team-b");

  await expectNotSent(FIRST_TEXT, SECOND_TEXT);
  await flushDesktop();
  expect(boxText()).toBe(SECOND_TEXT);
  expect(heldByMain()).toEqual([]);
  expect(sendFramesOf(streams[0])).toEqual([]);
  await editNotSent(FIRST_TEXT, `${FIRST_TEXT}\n${SECOND_TEXT}`);
});
