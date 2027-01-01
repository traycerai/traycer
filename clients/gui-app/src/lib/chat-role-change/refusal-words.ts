import { unreachedMessage } from "@/lib/host/lease-unavailability";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  COMPUTER_IS_OFF,
  ONE_AT_A_TIME,
  type Refusal,
} from "@/lib/chat-role-change/role-change-store";
import { ownValue } from "@/lib/own-value";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const BOT_CANNOT = "that bot cannot take it";

/** What the words need beside the refusal. */
export interface RefusalSubject {
  /** The name of the computer that was asked. */
  readonly computer: string;
  readonly unreached?: boolean;
  readonly chat: Pick<ChatProjection, "external">;
}

/** "Couldn't change: it is busy", or without a cause when none is known. */
export function refusalWords(
  refusal: Refusal,
  subject: RefusalSubject,
): string {
  const cause = causeWords(refusal, subject);
  return cause === null ? "Couldn't change" : `Couldn't change: ${cause}`;
}

/** The causes that are the same words for every chat. */
const CAUSES: Readonly<Partial<Record<string, string>>> = {
  busy: "it is busy",
  "not-updated": "it is not updated yet",
  "update-running": "it is not updated yet",
  "bot-archived": BOT_CANNOT,
  "bot-deleted": BOT_CANNOT,
  "not-a-bot": BOT_CANNOT,
  "bot-on-another-computer": BOT_CANNOT,
  "under-itself": BOT_CANNOT,
  "on-another-computer": "it is on another computer now",
  "changed-since-asked": "it was changed somewhere else",
  [ONE_AT_A_TIME]: "only one chat can be changed at a time",
};

export function causeWords(
  { reason, connections }: Refusal,
  { computer, unreached, chat }: RefusalSubject,
): string | null {
  switch (reason) {
    case COMPUTER_IS_OFF:
      return unreached
        ? unreachedMessage(computer, "clause")
        : `${computer} is offline`;
    case "outside-conversation": {
      const provider = connections.at(0)?.provider;
      if (provider === undefined) return null;
      // Else a thread below it is one.
      const what = chat.external ? "is a conversation" : "has conversations";
      return `it ${what} from ${connectorProviderLabel(provider)}`;
    }
    default:
      return ownValue(CAUSES, reason) ?? null;
  }
}

/**
 * Whether the same press can end otherwise when it is made again. One changed
 * somewhere else is not the chat it was made for, also while the list is behind.
 */
export function canTryAgain({ reason }: Refusal): boolean {
  switch (reason) {
    case "outside-conversation":
    case "bot-archived":
    case "bot-deleted":
    case "not-a-bot":
    case "bot-on-another-computer":
    case "under-itself":
    case "on-another-computer":
    case "changed-since-asked":
    case "thread-stays-in-bot":
    case ONE_AT_A_TIME:
      return false;
    default:
      return true;
  }
}
