import "./chat-tile-evicted-send-stubs";
import { hostWithdrawal } from "@traycer/protocol/host-transport/dispatch-lifetime";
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
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  SECOND_TEXT,
  textOnlyDraftOf,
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
    expect(
      screen.getByText("Still reconnecting. Your messages are kept."),
    ).toBeTruthy();
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(
      screen
        .getByRole("button", { name: "Send again" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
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
    const [first, retry] = sendFramesOf(streams[0]);
    expect(textInContent(retry.content)).toBe(FIRST_TEXT);
    expect(retry.messageId).toBe(first.messageId);
    expect(retry.clientActionId).toBe(first.clientActionId);
  });

  it.each(["original", "edited", "removed"] as const)(
    "reconciles the %s prompt above newer text on late confirmation",
    async (variant) => {
      await mountOnItsHost(
        ADMITTED_SAVED_CREATOR_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      const stream = streams[0];
      putInComposer(FIRST_TEXT);
      vi.useFakeTimers();
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const [frame] = sendFramesOf(stream);
      expect(hostWithdrawal(frame)?.aborted).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      act(() => {
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(21_000);
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: variant === "removed" ? "Remove" : "Edit",
        }),
      );
      expect(hostWithdrawal(frame)?.aborted).toBe(true);
      const draft = () =>
        useComposerDraftStore
          .getState()
          .drafts[chatDraftKey(CHAT_ADDRESS)]?.content.content?.map(
            textInContent,
          )
          .join("\n")
          .trimEnd();
      expect(draft()).toBe(
        variant === "removed" ? SECOND_TEXT : FIRST_TEXT + "\n\n" + SECOND_TEXT,
      );
      expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
      if (variant === "edited") {
        const row =
          useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
        if (!row) throw new Error("expected the recovered draft");
        act(() =>
          useComposerDraftStore.getState().setSnapshot(
            CHAT_ADDRESS,
            {
              type: "doc",
              content: [
                ...(textOnlyDraftOf("new version").content ?? []),
                ...(row.content.content?.slice(1) ?? []),
              ],
            },
            null,
          ),
        );
      }
      snapshotMessages.push(asSnapshotMessage(frame));
      openStream(
        stream,
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      expect(draft()).toBe(
        variant === "edited" ? "new version\n\n" + SECOND_TEXT : SECOND_TEXT,
      );
      expect(sendFramesOf(stream)).toHaveLength(1);
      expect(pendingRows()).toHaveLength(0);
    },
  );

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
      useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(CHAT_ADDRESS)]?.content.content?.map(textInContent)
        .join("") ?? "",
    ).toBe("");

    expect(
      screen.queryByText("Couldn't check whether this was sent."),
    ).toBeNull();
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("blocks Send again after reconnect opens without a snapshot and through a fresh access refusal", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await dispatchFirstSend();
    await reopenWithoutMessage();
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
    expect(sendFramesOf(streams[0])).toHaveLength(1);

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
    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Send again" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });
});
