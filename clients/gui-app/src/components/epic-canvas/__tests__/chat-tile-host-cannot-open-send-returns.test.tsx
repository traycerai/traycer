import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";
import {
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  refuseForNow,
  streams,
  expectHandedBack,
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
    "which refused it $order, on a $host",
    (hostCase) => {
      beforeEach(() => holdForANewAttempt(hostCase));

      it("comes back when the new attempt fails", async () => {
        refuseForNow(streams[2], "CHAT_EVICTED_UNREACHABLE");
        await expectHandedBack();
      });
    },
  );
});
