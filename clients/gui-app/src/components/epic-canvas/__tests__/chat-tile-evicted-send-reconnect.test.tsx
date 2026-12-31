import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  CHAT_ADDRESS,
  EPIC_ID,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  answerHydrate,
  armReconnectBetweenGrantingRenderAndEffects,
  clickSend,
  draftOf,
  hydrates,
  mountOnThePool,
  mountOnItsHost,
  openStream,
  pendingRows,
  putInComposer,
  reconnectBetweenRenderAndEffectsHappened,
  resetEvictedSendFixture,
  retainedToasts,
  rowsWithText,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it("sends nothing when a reconnect lands between the render that saw access and its effect, and sends both once the new snapshot grants it", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(2);
    });
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });

    armReconnectBetweenGrantingRenderAndEffects();
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(reconnectBetweenRenderAndEffectsHappened()).toBe(true);
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(pendingRows()).toHaveLength(2);

    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(2);
    });
    await settleLegendList();
    expect(
      sendFramesOf(streams[1]).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(toast.getToasts()).toHaveLength(0);
  });

  async function parkQueuedSendBeforeHydration(): Promise<void> {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(1);
    });
    const failedFrame = sendFramesOf(streams[0])[0];
    act(() => {
      streams[0].callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: failedFrame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Chat was evicted",
        code: "CHAT_EVICTED_UNREACHABLE",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
      expect(hydrates).toHaveLength(1);
    });

    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
      streams[0].callbacks.onConnectionStatus("open", null, null, null);
    });
  }

  async function parkOnReconnectedLiveHost(): Promise<void> {
    await parkQueuedSendBeforeHydration();
    await answerHydrate(0);
    await settleLegendList();

    expect(pendingRows()).toHaveLength(1);
    expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  }

  it("holds a parked send across a reconnect until a snapshot confirms access, and hands it back immediately on a pre-snapshot refusal", async () => {
    await parkOnReconnectedLiveHost();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
    });

    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("dispatches a parked send held across a reconnect once the new connection's allowed snapshot arrives", async () => {
    await parkOnReconnectedLiveHost();

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(2);
    });
    const dispatched = sendFramesOf(streams[0])[1];
    expect(textInContent(dispatched.content)).toBe(SECOND_TEXT);

    acceptMessage(streams[0], dispatched);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
  });
  it("restores a send queued before hydration once, and never replays it, when a reconnect's refusal and allowed snapshot land in one commit", async () => {
    await parkQueuedSendBeforeHydration();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(SECOND_TEXT));
      openStream(
        streams[0],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    });
    await answerHydrate(0);
    await settleLegendList();

    expect(sendFramesOf(streams[0])).toHaveLength(1);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(retainedToasts()).toHaveLength(0);
  });
});
