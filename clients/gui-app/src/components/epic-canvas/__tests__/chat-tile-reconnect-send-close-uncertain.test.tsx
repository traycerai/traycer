import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  openStream,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  snapshotMessages,
  streams,
  teardownEvictedSendFixture,
  draftOf,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

function asSnapshotMessage(frame: SendFrame) {
  return {
    role: "user" as const,
    messageId: frame.messageId,
    sender: frame.sender,
    message: {
      kind: "user" as const,
      content: frame.content,
      browserAnnotations: frame.browserAnnotations,
    },
    timestamp: 4,
    sessionAnchor: null,
  };
}

function restoredDraft() {
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  return draft?.content;
}

function hasStatus(text: string): boolean {
  return screen
    .queryAllByRole("status")
    .some((status) => status.textContent === text);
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

describe("closing a tile after a parked send was dispatched without an ack", () => {
  it.each([
    {
      mode: "absent",
      title: "restores the unconfirmed send with its exact notice when omitted",
    },
    {
      mode: "present",
      title: "does not restore or warn when the snapshot contains the send",
    },
  ] as const)("$title", async ({ mode }) => {
    const frame = await parkAndDispatch();
    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    if (mode === "present") snapshotMessages.push(asSnapshotMessage(frame));
    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    if (mode === "present")
      await waitFor(() => expect(pendingRows()).toHaveLength(0));
    else {
      expect(sendFramesOf(streams[0])).toEqual([frame, frame]);
      act(() => {
        streams[0].callbacks.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        );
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
    }

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(sendFramesOf(streams[0])).toHaveLength(mode === "present" ? 1 : 2);
    if (mode === "absent") {
      await waitFor(() => expect(restoredDraft()).toEqual(draftOf(FIRST_TEXT)));
      await waitFor(() => {
        expect(hasStatus("This may already have been sent.")).toBe(true);
      });
    } else {
      const draft = restoredDraft();
      expect(draft !== undefined && contentHasInput(draft)).toBe(false);
      expect(hasStatus("This may already have been sent.")).toBe(false);
    }
  });
});
