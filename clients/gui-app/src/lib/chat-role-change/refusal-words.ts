import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  COMPUTER_IS_OFF,
  type Refusal,
} from "@/lib/chat-role-change/role-change-store";
import { ownValue } from "@/lib/own-value";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const BOT_CANNOT = "that bot cannot take it";

/** What the words need beside the refusal. */
export interface RefusalSubject {
  /** The name of the computer that was asked. */
  readonly computer: string;
  readonly chat: Pick<ChatProjection, "chatKind" | "hostId">;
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
  "connections-not-checked": "its connections could not be checked",
  "bot-archived": BOT_CANNOT,
  "bot-deleted": BOT_CANNOT,
  "not-a-bot": BOT_CANNOT,
  "bot-on-another-computer": BOT_CANNOT,
  "under-itself": BOT_CANNOT,
  "changed-since-asked": "it was changed somewhere else",
};

function causeWords(
  { hostId, reason, connections }: Refusal,
  { computer, chat }: RefusalSubject,
): string | null {
  switch (reason) {
    case COMPUTER_IS_OFF:
      return `${computer} is offline`;
    case "clock-wrong":
      return `the clock on ${computer} is wrong`;
    case "connected": {
      const channel = connections.find(({ kind }) => kind === "channel");
      return channel === undefined
        ? "it has a trigger"
        : `it is connected to ${connectorProviderLabel(channel.provider)}`;
    }
    case "outside-conversation": {
      const provider = connections.at(0)?.provider;
      return provider === undefined
        ? null
        : `it has conversations from ${connectorProviderLabel(provider)}`;
    }
    case "on-another-computer":
      // Only a bot can be refused for others than itself.
      return chat.chatKind !== "bot" || chat.hostId !== hostId
        ? "it is on another computer now"
        : "one of its threads is on another computer";
    default:
      return ownValue(CAUSES, reason) ?? null;
  }
}

/** Whether the same press can end otherwise when it is made again. */
export function canTryAgain({ reason }: Refusal): boolean {
  switch (reason) {
    case "outside-conversation":
    case "bot-archived":
    case "bot-deleted":
    case "not-a-bot":
    case "bot-on-another-computer":
    case "under-itself":
    case "on-another-computer":
      return false;
    default:
      return true;
  }
}
