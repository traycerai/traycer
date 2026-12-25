import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { mentionsAnswer } from "@/components/chat/segments/__tests__/connector-right-fixture";

declare global {
  interface Window {
    /** Lets the held reads of that name be answered. */
    __answerHeld: (op: string) => void;
  }
}

/**
 * Reads a page can hold: `?held=mentions.list` leaves that one without an
 * answer until `window.__answerHeld("mentions.list")`, and `&right=may_not`
 * is a person who may not change what the bot is connected to.
 */
const params = new URLSearchParams(window.location.search);
const answerHeld = new Map<string, () => void>();
const held = new Map(
  params.getAll("held").map((op) => [
    op,
    new Promise<void>((resolve) => {
      answerHeld.set(op, resolve);
    }),
  ]),
);
window.__answerHeld = (op) => answerHeld.get(op)?.();

export async function untilAnswered(op: string): Promise<void> {
  await held.get(op);
}

/** The read that says whether the person may change the bot's connectors. */
export function connectorRightAnswer(): BotConnectorSettingsResult {
  return mentionsAnswer(params.get("right") !== "may_not");
}
