import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { retryClosedChatSessions } from "@/lib/chats/chat-session-wake-retry";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import type { SentChatMessage } from "@/components/share-on-x/sent-messages";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  HOST_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  EPIC_ID,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  answerHydrate,
  clickSend,
  closeForGood,
  draftOf,
  expectRetainedDraftToast,
  mountOnThePool,
  mountOnItsHost,
  observeSentMessages,
  openStream,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  retainedToasts,
  rowsWithText,
  runningShell,
  sendFramesOf,
  settleEvictedSendHostTier,
  stageRebind,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

/**
 * A message to a chat its host dropped the records of, through the real tile:
 * the pool serves the transcript (a copy that cannot act), the message is
 * parked and drawn as a pending send, the host is asked for the chat
 * (`epic.hydrateChat`), and once the host answers the session moves there and
 * sends the message by the ordinary road. Faked: the chat streams, the
 * serving witness's stream and the `epic.hydrateChat` RPC. Everything between
 * the composer and the transcript is the real code.
 */

async function armConsentForTwoParkedSends(): Promise<void> {
  stageRebind();
  await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => expect(pendingRows()).toHaveLength(1));
  putInComposer(SECOND_TEXT);
  clickSend();
  await waitFor(() => expect(pendingRows()).toHaveLength(2));
  await settleLegendList();
  await answerHydrate(0);
  await settleLegendList();
  await waitFor(() => expect(streams).toHaveLength(2));
  await settleLegendList();
  openStream(
    streams[1],
    ADMITTED_SAVED_CREATOR_ACCESS,
    [runningShell()],
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await settleLegendList();

  expect(await screen.findByTestId("teardown-commit-dialog")).not.toBeNull();
  expect(pendingRows()).toHaveLength(2);
}

function reconnectAndRefuseBeforeSnapshot(
  stream: (typeof streams)[number],
): void {
  act(() => {
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    stream.callbacks.onConnectionStatus("open", null, null, null);
    stream.callbacks.onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ADDRESS.chatId,
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "not-owner" },
      publication: { kind: "published" },
    });
  });
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it("holds consent across a reconnect and dispatches parked sends in order once access is confirmed", async () => {
    const reported: SentChatMessage[] = [];
    observeSentMessages(reported);
    await armConsentForTwoParkedSends();
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
    expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(reported).toEqual([]);

    act(() => {
      streams[1].callbacks.onConnectionStatus("reconnecting", null, null, null);
      streams[1].callbacks.onConnectionStatus("open", null, null, null);
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(screen.getByTestId("teardown-commit-dialog")).not.toBeNull();
    expect(pendingRows()).toHaveLength(2);

    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await waitFor(() => expect(sendFramesOf(streams[1])).toHaveLength(2));
    await waitFor(() => expect(reported).toHaveLength(2));
    expect(
      sendFramesOf(streams[1]).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(reported).toEqual([
      { text: FIRST_TEXT, epicId: EPIC_ID, hostId: HOST_ID },
      { text: SECOND_TEXT, epicId: EPIC_ID, hostId: HOST_ID },
    ]);
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    const [first, second] = sendFramesOf(streams[1]);
    acceptMessage(streams[1], first);
    acceptMessage(streams[1], second);
    await waitFor(() => expect(pendingRows()).toHaveLength(0));
  });

  it("restores both parked sends when each consent is cancelled", async () => {
    const reported: SentChatMessage[] = [];
    observeSentMessages(reported);
    await armConsentForTwoParkedSends();
    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
    await waitFor(() => expect(pendingRows()).toHaveLength(1));
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(reported).toEqual([]);

    expect(await screen.findByTestId("teardown-commit-dialog")).not.toBeNull();
    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
    await waitFor(() => expect(pendingRows()).toHaveLength(0));
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(streams[0].sent).toEqual([]);
    expect(reported).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
    expectRetainedDraftToast(SECOND_TEXT);
  });

  it("hands both parked sends back once when a reconnect's refusal arrives before its snapshot, and a later grant does not revive the consent", async () => {
    const reported: SentChatMessage[] = [];
    observeSentMessages(reported);
    await armConsentForTwoParkedSends();

    reconnectAndRefuseBeforeSnapshot(streams[1]);

    await waitFor(() =>
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull(),
    );
    await waitFor(() => expect(pendingRows()).toHaveLength(0));
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(reported).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
    expectRetainedDraftToast(SECOND_TEXT);
    expect(retainedToasts()).toHaveLength(1);

    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(pendingRows()).toHaveLength(0);
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(reported).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
    expect(retainedToasts()).toHaveLength(1);
  });

  it("closes the folder dialog when the host's final close hands both messages back, so that a reopened session sends neither", async () => {
    await armConsentForTwoParkedSends();

    closeForGood("CHAT_OPEN_FAILED");

    await waitFor(() =>
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull(),
    );
    expect(pendingRows()).toHaveLength(0);
    act(() => {
      retryClosedChatSessions(
        __getChatSessionRegistryForTests().listHandles(),
        "wake-resume",
      );
    });
    await waitFor(() => expect(streams).toHaveLength(3));
    openStream(
      streams[2],
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
    expectRetainedDraftToast(SECOND_TEXT);
    expect(retainedToasts()).toHaveLength(1);
  });
});

it("keeps a manual send's folder consent open when access is refused", async () => {
  stageRebind();
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    [runningShell()],
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  putInComposer(FIRST_TEXT);
  clickSend();
  const dialog = await screen.findByTestId("teardown-commit-dialog");

  reconnectAndRefuseBeforeSnapshot(streams[0]);

  expect(screen.getByTestId("teardown-commit-dialog")).toBe(dialog);
  expect(sendFramesOf(streams[0])).toEqual([]);
  expect(
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content,
  ).toEqual(draftOf(FIRST_TEXT));
});
