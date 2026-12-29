import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  openStream,
  sendFramesOf,
  putInComposer,
  streams,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  teardownEvictedSendFixture,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

function restoredDraft() {
  return useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
    ?.content;
}

async function parkAndDispatch(): Promise<SendFrame> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => {
    expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
  });

  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
  return sendFramesOf(streams[0])[0];
}

beforeAll(settleEvictedSendHostTier);
beforeEach(resetEvictedSendFixture);
afterEach(teardownEvictedSendFixture);

it("keeps a retried parked send out of the draft when the chat closes", async () => {
  const first = await parkAndDispatch();
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => {
    expect(
      screen.queryAllByText("Couldn't check whether this was sent.").length,
    ).toBeGreaterThan(0);
  });

  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(2));
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });

  const draft = restoredDraft();
  expect(draft === undefined || !contentHasInput(draft)).toBe(true);
  expect(readUnsentMessage(first.messageId)).not.toBeNull();
  expect(sendFramesOf(streams[0])).toHaveLength(2);
  expect(sendFramesOf(streams[0])[0].messageId).toBe(first.messageId);
  expect(sendFramesOf(streams[0])[1].messageId).toBe(first.messageId);
});
