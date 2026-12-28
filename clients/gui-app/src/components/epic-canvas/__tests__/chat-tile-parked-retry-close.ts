import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "@/stores/chats/queue-edit-custody";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  sendFramesOf,
  textInContent,
} from "./chat-tile-evicted-send-support";
import {
  enter,
  idle,
  reload,
  setupFails,
  startRetry,
} from "./chat-tile-retry-attempt";

export function checkParkedClose(
  events: readonly ("ack" | "idle" | "setup" | "timeout")[],
) {
  installDeliveryFixture();

  it.each(events)(
    "returns only B on reload after a parked retry and %s",
    async (event) => {
      const { stream, first } = await startRetry("acked", "parked");
      const retry = sendFramesOf(stream)[1];
      expect(retry).toMatchObject({
        messageId: first.messageId,
        clientActionId: first.clientActionId,
      });
      if (event === "idle") idle(stream, retry);
      if (event === "timeout")
        await advanceLegendListTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
      if (event === "setup") setupFails(stream, retry);
      await settleLegendList();
      enter(SECOND_TEXT);
      await settleLegendList();
      expect(screen.getByText("Sends after the message above.")).toBeTruthy();
      expect(sendFramesOf(stream)).toHaveLength(2);
      const before = readUnsentMessage(first.messageId);
      expect(before?.offerId).toBeTruthy();
      const next = await reload();
      await settleLegendList();
      expect(
        next.sent.filter((f) => f.kind === "checkSend").map((f) => f.target),
      ).toEqual([
        { messageId: first.messageId, clientActionId: first.clientActionId },
      ]);
      expect(sendFramesOf(next)).toHaveLength(0);
      expect(readUnsentMessage(first.messageId)).toEqual(before);
      expect(screen.getAllByText(FIRST_TEXT)).toHaveLength(1);
      expect(
        screen.getByText("Send again", { selector: "button" }),
      ).toBeTruthy();
      expect(
        textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content).trim(),
      ).toBe(SECOND_TEXT);
    },
  );
}
