import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  openStream,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";

import { mountedTiles } from "./chat-tile-reconnect-duplicate-support";

type SendFrame = Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>;

function hasStatus(text: string): boolean {
  return screen
    .queryAllByRole("status")
    .some((status) => status.textContent === text);
}

function currentDraftText(): string {
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  return draft?.content.content?.map(textInContent).join("\n") ?? "";
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("duplicate tiles for a reconnecting chat", () => {
  it("keeps the second tile's live draft until the first tile's send is acknowledged", async () => {
    mountedTiles(true);
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams[0];
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(2);
    });

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const firstEditor = within(screen.getByTestId("first-tile")).getByTestId(
      "composer-editor",
    );
    typeInto(firstEditor, FIRST_TEXT);
    fireEvent.keyDown(firstEditor, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
    });

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    const first: SendFrame = sendFramesOf(stream)[0];
    expect(textInContent(first.content)).toBe(FIRST_TEXT);

    const second = within(screen.getByTestId("second-tile"));
    const secondEditor = second.getByTestId("composer-editor");
    typeInto(secondEditor, SECOND_TEXT);
    fireEvent.keyDown(secondEditor, { key: "Enter" });
    await waitFor(() => {
      expect(
        second.getAllByText(
          "Your messages in another tab are still waiting to send.",
        ),
      ).toHaveLength(1);
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(secondEditor.textContent).toContain(SECOND_TEXT);

    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: CHAT_ADDRESS.epicId,
        chatId: CHAT_ADDRESS.chatId,
        clientActionId: first.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    await waitFor(() => {
      expect(
        second.queryByText(
          "Your messages in another tab are still waiting to send.",
        ),
      ).toBeNull();
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(secondEditor.textContent).toContain(SECOND_TEXT);
  });

  it("returns an unconfirmed send once to the surviving tile when the snapshot omits it", async () => {
    const mounted = mountedTiles(true);
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams[0];
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(2);
    });

    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const firstEditor = within(screen.getByTestId("first-tile")).getByTestId(
      "composer-editor",
    );
    typeInto(firstEditor, FIRST_TEXT);
    fireEvent.keyDown(firstEditor, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));

    const surviving = screen.getByTestId("second-tile");
    mounted.render(false);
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
      expect(hasStatus("This may already have been sent.")).toBe(true);
      expect(currentDraftText().replace(/\n+$/, "")).toBe(FIRST_TEXT);
      expect(
        within(surviving).queryByRole("button", { name: "Send again" }),
      ).toBeNull();
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
  });
});
