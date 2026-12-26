import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  CHAT_ADDRESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  closeForGood,
  draftOf,
  expectRetainedDraftToast,
  failHydrate,
  hydrates,
  listSaysDropped,
  mountOnThePool,
  mountOnThePoolUnanswered,
  mountTaggedOnThePool,
  openStream,
  openStreamWith,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  retainedToasts,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  COMPUTER,
  PERSONAL_SANDBOX,
  TEAM_SANDBOX,
  holdUntilTheHostsSessionOpens,
  expectHandedBack,
  expectMessageHeld,
  expectOpenBox,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message held for a chat its running host dropped, which the host then refuses to open", () => {
  it.each([
    { ...COMPUTER, code: "CHAT_OPEN_FAILED" },
    { ...COMPUTER, code: "FORBIDDEN" },
    { ...PERSONAL_SANDBOX, code: "CHAT_OPEN_FAILED" },
    { ...TEAM_SANDBOX, code: "FORBIDDEN" },
  ] as const)(
    "goes back to the box when a $host closes its session for good with $code before a snapshot",
    async (row) => {
      await holdUntilTheHostsSessionOpens(row, mountOnThePoolUnanswered);
      expect(pendingRows()).toHaveLength(1);

      closeForGood(row.code);

      await expectHandedBack();
      expectOpenBox();
    },
  );

  it("goes back to the draft when the list catches up before the host closes its session for good", async () => {
    await holdUntilTheHostsSessionOpens(COMPUTER, mountOnThePoolUnanswered);
    await listSaysDropped(false);

    closeForGood("CHAT_OPEN_FAILED");

    await expectHandedBack();
  });

  it.each([COMPUTER, PERSONAL_SANDBOX])(
    "goes back to the box when a $host's first snapshot says the chat is now another person's",
    async (host) => {
      await holdUntilTheHostsSessionOpens(host, mountTaggedOnThePool);
      expect(pendingRows()).toHaveLength(1);

      openStream(
        streams[1],
        { ...POOL_VIEWER_ACCESS, ownerUserId: "another-person" },
        undefined,
        "another-person",
      );

      await expectHandedBack();
      expectOpenBox();
    },
  );

  it.each(["read-only-pool", "updating"] as const)(
    "goes on waiting when the host's first snapshot answers %s",
    async (code) => {
      await holdUntilTheHostsSessionOpens(COMPUTER, mountOnThePoolUnanswered);

      openStreamWith(
        streams[1],
        { accessVerdict: { kind: "refused", code } },
        { ...POOL_VIEWER_ACCESS, ownerUserId: COMPUTER.source.ownerUserId },
        COMPUTER.source.ownerUserId,
      );

      await expectMessageHeld();
      expect(streams).toHaveLength(2);
    },
  );
});

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it.each([
    { box: "empty", newer: null, kept: FIRST_TEXT },
    { box: "holding a newer draft", newer: SECOND_TEXT, kept: SECOND_TEXT },
  ])(
    "gives the message back when the host refuses to bring the chat back, with the box $box",
    async ({ newer, kept }) => {
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      if (newer !== null) putInComposer(newer);

      await failHydrate(0);

      await waitFor(() => {
        expect(pendingRows()).toHaveLength(0);
        expect(toast.getToasts().length).toBeGreaterThan(0);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(kept));
      if (newer === null) expect(retainedToasts()).toHaveLength(0);
      else expectRetainedDraftToast(FIRST_TEXT);
      expect(streams).toHaveLength(1);
    },
  );
});
