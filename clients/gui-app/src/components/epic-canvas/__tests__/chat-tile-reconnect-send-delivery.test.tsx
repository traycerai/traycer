import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

function reopenWithoutMessage(): void {
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
}

async function loseBothAttempts(): Promise<void> {
  const original = await dispatchFirstSend();
  reopenWithoutMessage();
  expect(sendFramesOf(streams[0])).toEqual([original, original]);
  reopenWithoutMessage();
  await screen.findByRole("button", { name: "Send again" });
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

beforeEach(() => {
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
});

afterEach(() => {
  vi.useRealTimers();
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

  it("shows the original send as unconfirmed at 30s even when the next snapshot is late", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();
    const stream = streams[0];
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      stream.callbacks.onConnectionStatus("reconnecting", null, null, "held");
      await vi.advanceTimersByTimeAsync(10_000);
      stream.callbacks.onConnectionStatus("open", null, null, "continued");
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      await vi.advanceTimersByTimeAsync(19_999);
    });
    const unknown = "Couldn't check whether this was sent.";
    expect(pendingRows()).toHaveLength(1);
    expect(screen.queryByText(unknown)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText(unknown).closest(".sr-only")).toBeNull();
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    snapshotMessages.push(asSnapshotMessage(sendFramesOf(stream)[0]));
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(screen.queryByText(unknown)).toBeNull();
    expect(sendFramesOf(stream)).toHaveLength(1);
  });

  it("leaves a second loss uncertain across five reconnects until Send again", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await loseBothAttempts();

    for (let cut = 0; cut < 5; cut += 1) {
      expect(sendFramesOf(streams[0])).toHaveLength(2);
      reopenWithoutMessage();
    }

    expect(sendFramesOf(streams[0])).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(3));
    expect(textInContent(sendFramesOf(streams[0])[2].content)).toBe(FIRST_TEXT);
  });

  it("lets the person remove an uncertain send without retrying it", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await loseBothAttempts();
    expect(sendFramesOf(streams[0])).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(
      screen.queryByText("Couldn't check whether this was sent."),
    ).toBeNull();
    expect(sendFramesOf(streams[0])).toHaveLength(2);
  });

  it("blocks Send again after reconnect opens without a snapshot and through a fresh access refusal", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await loseBothAttempts();
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Send again" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
      streams[0].callbacks.onConnectionStatus("open", null, null, null);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Send again" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });
    expect(sendFramesOf(streams[0])).toHaveLength(2);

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
    expect(sendFramesOf(streams[0])).toHaveLength(2);
  });
});
