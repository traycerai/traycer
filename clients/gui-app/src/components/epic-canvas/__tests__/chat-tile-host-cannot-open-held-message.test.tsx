import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  CHAT_ADDRESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  answerHydrate,
  clickSend,
  closeStreamForGood,
  draftOf,
  listSaysDropped,
  mountRestoredOnThePool,
  mountTaggedOnThePool,
  openStream,
  pendingRows,
  putInComposer,
  refuseForNow,
  retainedToasts,
  sendFramesOf,
  streams,
  textInContent,
  HOSTS,
  SANDBOXES,
  runsOn,
  justWoke,
} from "./chat-tile-evicted-send-support";
import { hostDirectoryTestState } from "./chat-tile-evicted-send-mock-state";

/**
 * What a chat whose running host says it cannot open it now does with text
 * written before that: a message held for the dropped chat, and the saved text
 * of a window started again, through the real tile.
 */

const CLOSED_BOX = /can't open this bot right now/;

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  hostDirectoryTestState.listAnswers = true;
});

afterEach(teardownEvictedSendFixture);

describe("a message held for a chat its host cannot open now", () => {
  it.each(SANDBOXES)(
    "keeps a message held for the dropped chat while $host has just woken and cannot open it yet",
    async (hostCase) => {
      runsOn(hostCase);
      justWoke();
      await mountTaggedOnThePool(POOL_VIEWER_ACCESS, hostCase.source);
      putInComposer(FIRST_TEXT);
      clickSend();
      await answerHydrate(0);
      await waitFor(() => expect(streams).toHaveLength(2));

      refuseForNow(streams[1], "CHAT_OPEN_FAILED");
      await settleLegendList();

      expect(pendingRows()).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toHaveLength(0);
    },
  );

  it.each(SANDBOXES)(
    "gives back a message held for the dropped chat when $host has just woken and then refuses it for good",
    async (hostCase) => {
      runsOn(hostCase);
      justWoke();
      await mountTaggedOnThePool(POOL_VIEWER_ACCESS, hostCase.source);
      putInComposer(FIRST_TEXT);
      clickSend();
      await answerHydrate(0);
      await waitFor(() => expect(streams).toHaveLength(2));
      refuseForNow(streams[1], "CHAT_OPEN_FAILED");
      await settleLegendList();
      expect(pendingRows()).toHaveLength(1);

      closeStreamForGood(streams[1], "CHAT_OPEN_FAILED");
      await waitFor(() => expect(pendingRows()).toHaveLength(0));
      await settleLegendList();

      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      expect(toast.getToasts()).toHaveLength(1);
      expect(retainedToasts()).toHaveLength(0);
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
    },
  );

  it.each(HOSTS)(
    "gives back a message held for the dropped chat when $host has the chat again and cannot open it",
    async (hostCase) => {
      runsOn(hostCase);
      await mountTaggedOnThePool(POOL_VIEWER_ACCESS, hostCase.source);
      putInComposer(FIRST_TEXT);
      clickSend();
      await answerHydrate(0);
      await waitFor(() => expect(streams).toHaveLength(2));
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(pendingRows()).toHaveLength(1);

      refuseForNow(streams[1], "CHAT_OPEN_FAILED");
      await waitFor(() => expect(pendingRows()).toHaveLength(0));
      refuseForNow(streams[1], "CHAT_OPEN_FAILED");
      await settleLegendList();

      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      expect(toast.getToasts()).toHaveLength(1);
      expect(retainedToasts()).toHaveLength(0);
      expect(screen.getByText(CLOSED_BOX)).not.toBeNull();
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
    },
  );
});

describe("the text a restarted window holds for a chat its host cannot open now", () => {
  it("stays in its box with Send off until the host opens the chat, and is sent once", async () => {
    const { ownerUserId } = TEAM_CREATOR_CHAT_SOURCE;
    putInComposer(FIRST_TEXT);
    const editor = await mountRestoredOnThePool(TEAM_CREATOR_CHAT_SOURCE);
    await waitFor(() => expect(editor.textContent).toContain(FIRST_TEXT));
    // The window was started on the dropped chat; its host has it again.
    await listSaysDropped(false);
    await waitFor(() => expect(streams).toHaveLength(2));
    refuseForNow(streams[1], "CHAT_OPEN_FAILED");
    openStream(
      streams[0],
      { ...POOL_VIEWER_ACCESS, ownerUserId },
      undefined,
      ownerUserId,
    );
    await settleLegendList();

    expect(screen.queryAllByTestId("composer-editor")).toEqual([editor]);
    expect(editor.textContent).toContain(FIRST_TEXT);
    expect(
      screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
    expect(streams.flatMap(sendFramesOf)).toEqual([]);

    openStream(
      streams[1],
      { role: "owner", ownerUserId, canAct: true },
      undefined,
      ownerUserId,
    );
    await settleLegendList();

    const box = screen.getByTestId("composer-editor");
    expect(box.textContent).toContain(FIRST_TEXT);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
      ).toBe(false),
    );
    clickSend();
    await waitFor(() => expect(sendFramesOf(streams[1])).toHaveLength(1));
    await settleLegendList();
    expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
    expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
  });
});
