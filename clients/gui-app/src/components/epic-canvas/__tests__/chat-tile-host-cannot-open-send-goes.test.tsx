import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import {
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  CHAT_ADDRESS,
  POOL_VIEWER_ACCESS,
  answerHydrate,
  listSaysDropped,
  mountTaggedOnThePool,
  openStream,
  refuseForNow,
  sendFramesOf,
  streams,
  type ChatSourceFixture,
  SANDBOXES,
  runsOn,
  justWoke,
  sendFirstText,
  expectMessageHeld,
  holdForANewAttempt,
  REFUSALS_BEFORE_A_NEW_ATTEMPT,
} from "./chat-tile-evicted-send-support";
import { hostDirectoryTestState } from "./chat-tile-evicted-send-mock-state";

/**
 * A message sent after the running host said it cannot open the chat, which
 * goes out once the host opens it, through the real tile.
 */

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  hostDirectoryTestState.listAnswers = true;
});

afterEach(teardownEvictedSendFixture);

describe("a message sent after its host could not open the chat", () => {
  async function expectSentOnceOpen(
    attempt: number,
    { ownerUserId }: ChatSourceFixture,
  ): Promise<void> {
    openStream(
      streams[attempt],
      { role: "owner", ownerUserId, canAct: true },
      undefined,
      ownerUserId,
    );
    await waitFor(() => expect(sendFramesOf(streams[attempt])).toHaveLength(1));
    await settleLegendList();
    expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    expect(toast.getToasts()).toHaveLength(0);
  }

  describe.each(REFUSALS_BEFORE_A_NEW_ATTEMPT)(
    "which refused it $order, on a $host",
    (hostCase) => {
      beforeEach(() => holdForANewAttempt(hostCase));

      it("goes once when the new attempt opens", () =>
        expectSentOnceOpen(2, hostCase.source));
    },
  );

  it.each(SANDBOXES)(
    "stays held while a $host has just woken, and goes once when that opens the chat",
    async (hostCase) => {
      runsOn(hostCase);
      justWoke();
      await mountTaggedOnThePool(POOL_VIEWER_ACCESS, hostCase.source);
      await listSaysDropped(false);
      await waitFor(() => expect(streams).toHaveLength(2));
      refuseForNow(streams[1], "CHAT_EVICTED_UNREACHABLE");

      await sendFirstText();
      await answerHydrate(0);
      await waitFor(() => expect(streams).toHaveLength(3));
      await expectMessageHeld();
      refuseForNow(streams[2], "CHAT_EVICTED_UNREACHABLE");
      await expectMessageHeld();

      await expectSentOnceOpen(2, hostCase.source);
    },
  );
});
