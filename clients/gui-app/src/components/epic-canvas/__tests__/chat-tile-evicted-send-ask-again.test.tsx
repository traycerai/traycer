import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import {
  FIRST_TEXT,
  answerHydrate,
  clickSend,
  closeForGood,
  hydrates,
  listSaysDropped,
  mountTaggedOnThePool,
  openStream,
  resetEvictedSendFixture,
  sendFramesOf,
  sessionPeers,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  COMPUTER,
  TEAM_SANDBOX,
  holdUntilTheHostsSessionOpens,
  expectHandedBack,
  expectOpenBox,
} from "./chat-tile-evicted-send-support";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message held for a chat its running host dropped, which the host then refuses to open", () => {
  it.each([
    { ...COMPUTER, list: "no longer says it was dropped", dropped: false },
    { ...TEAM_SANDBOX, list: "no longer says it was dropped", dropped: false },
    { ...COMPUTER, list: "still says it was dropped", dropped: true },
    { ...TEAM_SANDBOX, list: "still says it was dropped", dropped: true },
  ] as const)(
    "asks a $host for the chat again on the next Send and sends once, when the list $list",
    async (row) => {
      await holdUntilTheHostsSessionOpens(row, mountTaggedOnThePool);
      closeForGood("CHAT_OPEN_FAILED");
      await expectHandedBack();
      expectOpenBox();
      if (!row.dropped) await listSaysDropped(false);
      expectOpenBox();

      clickSend();

      await waitFor(() => {
        expect(hydrates).toHaveLength(2);
      });
      expect(streams).toHaveLength(2);
      await answerHydrate(1);
      await waitFor(() => {
        expect(streams).toHaveLength(3);
      });
      expect(sessionPeers()).toContain(HOST_ID);
      openStream(
        streams[2],
        { role: "owner", ownerUserId: row.source.ownerUserId, canAct: true },
        undefined,
        row.source.ownerUserId,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[2])).toHaveLength(1);
      });
      await settleLegendList();
      expect(textInContent(sendFramesOf(streams[2])[0].content)).toBe(
        FIRST_TEXT,
      );
      expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
      expect(hydrates).toHaveLength(2);
      expect(toast.getToasts()).toHaveLength(1);
    },
  );
});
