import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  POOL_VIEWER_ACCESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  openStream,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

function putTextOnlyDraft(text: string): void {
  act(() => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null);
  });
}

function draftParagraphText(
  content: Parameters<typeof textInContent>[0],
): string {
  return content.content?.map(textInContent).join("\n") ?? "";
}

function reconnectWaitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("sending while a chat stream reconnects", () => {
  it("keeps messages in order across repeated drops and sends each once after a fresh allowed snapshot", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));
    expect(sendFramesOf(stream)).toEqual([]);

    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(2));
    expect(sendFramesOf(stream)).toEqual([]);

    act(() => {
      stream.callbacks.onConnectionStatus("open", null, null, null);
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      stream.callbacks.onConnectionStatus("open", null, null, null);
    });
    expect(sendFramesOf(stream)).toEqual([]);

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);

    const first = sendFramesOf(stream)[0];
    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: "epic-evicted-send",
        chatId: "chat-1",
        clientActionId: first.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
    expect(textInContent(sendFramesOf(stream)[1].content)).toBe(SECOND_TEXT);

    const second = sendFramesOf(stream)[1];
    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: "epic-evicted-send",
        chatId: "chat-1",
        clientActionId: second.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    await settleLegendList();

    expect(
      sendFramesOf(stream).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(stream)).toHaveLength(2);
  });

  it("does not let a later message overtake a rejected first send and restores both as a separated draft", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putTextOnlyDraft(FIRST_TEXT);
    clickSend();
    putTextOnlyDraft(SECOND_TEXT);
    clickSend();

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const first = sendFramesOf(stream)[0];
    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: "epic-evicted-send",
        chatId: "chat-1",
        clientActionId: first.clientActionId,
        action: "send",
        status: "rejected",
        reason: "The chat refused the message.",
        code: "not-owner",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    expect(sendFramesOf(stream)).toHaveLength(1);
    openStream(
      stream,
      POOL_VIEWER_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(0));
    const restored =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(restored).toBeDefined();
    expect(
      restored === undefined ? "" : draftParagraphText(restored.content),
    ).toBe(`${FIRST_TEXT}\n\n${SECOND_TEXT}`);
    expect(sendFramesOf(stream)).toHaveLength(1);
  });

  it("does not send parked B past unanswered A when A is absent from the reopened snapshot", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putTextOnlyDraft(FIRST_TEXT);
    clickSend();
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putTextOnlyDraft(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    const first = sendFramesOf(stream)[0];
    expect(sendFramesOf(stream)).toEqual([first, first]);
    expect(reconnectWaitingRows()).toHaveLength(1);
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(
        screen.queryAllByText("Couldn't check whether this was sent.").length,
      ).toBeGreaterThan(0);
      expect(reconnectWaitingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(textOnlyDraftOf(SECOND_TEXT));
    });

    expect(sendFramesOf(stream)).toHaveLength(2);
    expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);
    expect(screen.getByRole("button", { name: "Send again" })).not.toBeNull();
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(sendFramesOf(stream)).toHaveLength(2);
  });
});
