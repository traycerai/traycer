import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  HOST_VIEWER_ACCESS,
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
  textInContent,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";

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

async function dispatchFirstSend(): Promise<SendFrame> {
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
  return sendFramesOf(streams[0])[0];
}

async function reopenWithoutMessage(): Promise<void> {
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
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

beforeEach(() => {
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
});

afterEach(() => {
  teardownEvictedSendFixture();
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
});

describe("an unanswered send through reconnect", () => {
  it("treats the prompt reappearing in the fresh snapshot as delivered without another send", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const frame = await dispatchFirstSend();
    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    snapshotMessages.push(asSnapshotMessage(frame));

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(pendingRows()).toHaveLength(0));
    expect(sendFramesOf(streams[0])).toHaveLength(1);
    expect(
      screen.queryByText("Couldn't check whether this was sent."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });

  it("keeps an absent prompt uncertain across five reconnects and retries only after Send again", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await dispatchFirstSend();
    await reopenWithoutMessage();

    for (let cut = 0; cut < 5; cut += 1) {
      expect(sendFramesOf(streams[0])).toHaveLength(1);
      await reopenWithoutMessage();
    }

    expect(sendFramesOf(streams[0])).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(2));
    expect(textInContent(sendFramesOf(streams[0])[1].content)).toBe(FIRST_TEXT);
  });

  it("lets the person remove an uncertain send without retrying it", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await dispatchFirstSend();
    await reopenWithoutMessage();
    expect(sendFramesOf(streams[0])).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(
      screen.queryByText("Couldn't check whether this was sent."),
    ).toBeNull();
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("keeps Send again disabled through a fresh access refusal and enables it only after access returns", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await dispatchFirstSend();
    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    openStream(
      streams[0],
      HOST_VIEWER_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Send again" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    expect(sendFramesOf(streams[0])).toHaveLength(1);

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
        screen
          .getByRole("button", { name: "Send again" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(2));
    expect(textInContent(sendFramesOf(streams[0])[1].content)).toBe(FIRST_TEXT);
  });
});
