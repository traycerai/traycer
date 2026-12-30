import { act } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "../unsent-message-store";
import { createWaitingSendHarness, plainContent } from "./waiting-send-harness";

it.each(["pending", "acknowledged", "consumed"] as const)(
  "keeps a %s opening message out of the editor when reconnect omits it",
  (stage) => {
    const harness = createWaitingSendHarness();
    harness.open(false);
    const messageId = "opening-" + stage;
    const clientActionId = "attempt-" + stage;
    harness.sendSeeded("Deploy it", { messageId, clientActionId });
    if (stage !== "pending") harness.ack(clientActionId, "accepted");
    if (stage === "consumed")
      act(() => harness.state().ackAcceptedAction(clientActionId));
    harness.disconnect();
    harness.open(false);
    expect(harness.state().failedSendRestoration).toBeNull();
    expect(readUnsentMessage(messageId)).toMatchObject({
      unconfirmedActionId: clientActionId,
      content: plainContent("Deploy it"),
      reason: null,
    });
    harness.accept(messageId, 4000);
    expect(readUnsentMessage(messageId)).toBeNull();
  },
);
