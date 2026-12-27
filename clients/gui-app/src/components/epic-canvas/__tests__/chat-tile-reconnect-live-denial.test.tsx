import "./chat-tile-evicted-send-stubs";
import { expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { createReconnectOwner } from "@/hooks/chats/reconnect-send-owner";
import { markOwnerReadRetried } from "@/stores/chats/chat-owner-return";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  closeStreamForGood,
  mountOnItsHost,
  openStream,
  sendFramesOf,
  snapshotMessages,
  streams,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import {
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  asSnapshotMessage,
  installDeliveryFixture,
  otherWindow,
} from "./chat-tile-reconnect-delivery-support";

installDeliveryFixture();

function typeDraft(words: string) {
  act(() =>
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(words), null),
  );
}
async function parkBehindLiveSend(ahead: Promise<"release"> | null) {
  const { other } = otherWindow("live", ahead);
  const source = { callbacks: other.callbacks(), sent: other.sent };
  const first = sendFramesOf(source)[0];
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  typeDraft(SECOND_TEXT);
  clickSend();
  await screen.findByText("Sends when reconnected");
  const reopen = () =>
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
  return { source, first, stream, handle: other.handle, other, reopen };
}

it.each(["present", "missing", "present after a read retry"] as const)(
  "returns the waiting batch when the other window loses access with its live send %s",
  async (evidence) => {
    const ahead =
      evidence === "present after a read retry"
        ? Promise.withResolvers<"release">()
        : null;
    const { source, first, stream, handle, reopen } = await parkBehindLiveSend(
      ahead?.promise ?? null,
    );
    typeDraft("and commit");
    clickSend();
    await waitFor(() =>
      expect(screen.getAllByText("Sends when reconnected")).toHaveLength(2),
    );
    typeDraft("newer typing");
    if (evidence !== "missing") snapshotMessages.push(asSnapshotMessage(first));
    reopen();
    await waitFor(() =>
      expect(
        screen.getAllByText("Sends after the message above."),
      ).toHaveLength(2),
    );
    expect(sendFramesOf(stream)).toEqual([]);
    closeStreamForGood(source, "EPIC_ACCESS_DENIED");
    if (ahead) {
      expect(handle.store.getState().retryAfterComputerReturn()).toBe(true);
      expect(handle.store.getState().fatalClose).toBeNull();
      ahead.resolve("release");
    }
    const returned = SECOND_TEXT + "and commit" + "newer typing";
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toBe(returned),
    );
    expect(screen.queryByText("Sends after the message above.")).toBeNull();
    expect(sendFramesOf(stream)).toEqual([]);
    expect(sendFramesOf(source)).toEqual([first]);
    expect(
      createReconnectOwner().blocked({
        ...CHAT_ADDRESS,
        userId: SAVED_CREATOR_USER_ID,
      }),
    ).toBe(false);
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    clickSend();
    await screen.findByText("Sends when reconnected");
    reopen();
    await waitFor(() =>
      expect(
        sendFramesOf(stream).map((frame) => textInContent(frame.content)),
      ).toEqual([returned]),
    );
  },
);

it.each([
  "warning",
  "retryable close",
  "first owner close",
  "second refusal",
] as const)(
  "keeps a live send ahead of a waiting batch through a %s",
  async (step) => {
    const { source, first, stream, handle, other, reopen } =
      await parkBehindLiveSend(null);
    reopen();
    await screen.findByText("Sends after the message above.");
    if (step === "warning") {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(
        handle.store
          .getState()
          .unconfirmedSendActionIds.has(first.clientActionId),
      ).toBe(true);
    } else if (step === "retryable close") {
      act(() =>
        source.callbacks.onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "CHAT_OPEN_FAILED",
            reason: "Try later",
            retryable: true,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
          null,
        ),
      );
    } else {
      closeStreamForGood(source, "TEAM_MEMBER_REMOVED");
      await settleLegendList();
      expect(screen.getByText("Sends after the message above.")).toBeTruthy();
      markOwnerReadRetried(handle, handle.store.getState());
      expect(handle.store.getState().retryAfterComputerReturn()).toBe(true);
    }
    await settleLegendList();
    expect(sendFramesOf(stream)).toEqual([]);
    expect(screen.getByText("Sends after the message above.")).toBeTruthy();
    const current = { callbacks: other.callbacks(), sent: other.sent };
    if (step === "second refusal") {
      closeStreamForGood(current, "TEAM_MEMBER_REMOVED");
      await waitFor(() =>
        expect(screen.getByTestId("composer-editor").textContent).toBe(
          SECOND_TEXT,
        ),
      );
      expect(sendFramesOf(stream)).toEqual([]);
      return;
    }
    snapshotMessages.push(asSnapshotMessage(first));
    openStream(
      current,
      { ...ADMITTED_SAVED_CREATOR_ACCESS, ownerUserId: SAVED_CREATOR_USER_ID },
      undefined,
      SAVED_CREATOR_USER_ID,
    );
    await waitFor(() =>
      expect(
        sendFramesOf(stream).map((frame) => textInContent(frame.content)),
      ).toEqual([SECOND_TEXT]),
    );
    expect(sendFramesOf(source)).toEqual([first]);
  },
);
