import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import { displayTitle } from "@/lib/display-title";

/**
 * The two sides while the task migrates, oldest chat first: what a chat becomes
 * is not known, so each stands alone on the line of its old row.
 */
export function waitPairs(
  rows: readonly CloudChatSummary[],
): readonly BeforeNowPair[] {
  return beforeNowPairs(
    rows.toSorted((a, b) => a.createdAt - b.createdAt).map(waitChat),
  ).map((pair) => ({
    ...pair,
    now: pair.before.map(({ chat }) => ({
      top: chat,
      threads: [],
      workers: [],
    })),
    movedUnder: null,
  }));
}

function waitChat(row: CloudChatSummary): BeforeNowChat {
  return {
    id: row.identity.chatId,
    name: displayTitle(row.title ?? "", "chat"),
    appearance: null,
    wasUnder: row.parentChatId,
    kind: "not-known",
    isUnder: null,
    threadOf: null,
    isNew: false,
    isArchived: row.isArchived,
  };
}
