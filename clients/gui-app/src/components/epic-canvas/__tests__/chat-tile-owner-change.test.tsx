/** A message waiting in an open chat when its computer changes owner, on the phone. */
import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { resetHostDirectoryRows } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  SECOND_TEXT,
  CHAT_ADDRESS,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import {
  boxText,
  editNotSent,
  expectNotSent,
  ownedBy,
} from "./chat-tile-owner-change-rows";

beforeAll(settleEvictedSendHostTier);
beforeEach(resetEvictedSendFixture);
afterEach(() => {
  teardownEvictedSendFixture();
  resetHostDirectoryRows();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
});

/** The desktop file's `putText`, which would bring the desktop with it. */
function putText(text: string): void {
  act(() =>
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null),
  );
}

async function waitsToReconnect(): Promise<void> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  ownedBy("team-a");
  act(() =>
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  putText(FIRST_TEXT);
  clickSend();
  await waitFor(() =>
    expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1),
  );
}

it("stays in the chat as not sent, and Edit puts it ahead of what is in the box", async () => {
  await waitsToReconnect();
  putText(SECOND_TEXT);
  ownedBy("team-b");

  await expectNotSent(FIRST_TEXT, SECOND_TEXT);
  expect(screen.queryAllByText("Sends when reconnected")).toEqual([]);
  expect(sendFramesOf(streams[0])).toEqual([]);
  await editNotSent(FIRST_TEXT, `${FIRST_TEXT}\n${SECOND_TEXT}`);
});

it("goes back to the box when the chat closes under the same owner", async () => {
  await waitsToReconnect();
  ownedBy("team-a");
  cleanup();
  await waitFor(() => expect(boxText()).toBe(FIRST_TEXT));
  expect(useUnsentMessageStore.getState().messages).toEqual({});
});
