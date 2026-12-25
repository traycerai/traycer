import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  CHAT_ADDRESS,
  FIRST_TEXT,
  draftOf,
  pendingRows,
  refuseForNow,
  sendFramesOf,
  streams,
  holdForANewAttempt,
  REFUSALS_BEFORE_A_NEW_ATTEMPT,
} from "./chat-tile-evicted-send-support";
import { hostDirectoryTestState } from "./chat-tile-evicted-send-mock-state";

/**
 * A message sent after the running host said it cannot open the chat, which
 * comes back to the box when the new attempt fails, through the real tile.
 */

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  hostDirectoryTestState.listAnswers = true;
});

afterEach(teardownEvictedSendFixture);

describe("a message sent after its host could not open the chat", () => {
  describe.each(REFUSALS_BEFORE_A_NEW_ATTEMPT)(
    "which refused it $order, on $host",
    (hostCase) => {
      beforeEach(() => holdForANewAttempt(hostCase));

      it("comes back when the new attempt fails", async () => {
        refuseForNow(streams[2], "CHAT_EVICTED_UNREACHABLE");
        await waitFor(() => expect(pendingRows()).toHaveLength(0));
        await settleLegendList();

        expect(
          useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
            ?.content,
        ).toEqual(draftOf(FIRST_TEXT));
        expect(toast.getToasts()).toHaveLength(1);
        expect(streams.flatMap(sendFramesOf)).toEqual([]);
      });
    },
  );
});
