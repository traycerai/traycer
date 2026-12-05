import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { EpicChatMigrationChat } from "@traycer/protocol/host/epic/status-subscribe";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

/** What the app knows of a chat for its migration state. */
export interface ChatPowersRecord {
  readonly chatId: string;
  /** The owner key the task's record listing uses, `null` when unknown. */
  readonly ownerUserId: string | null;
  /** The host the chat lives on, `null` for a legacy or optimistic row. */
  readonly originHostId: string | null;
  readonly chatKind: ChatKind | null;
}

/** Where a chat stands with the task's chat migration, on the status lane's host. */
export interface ChatPowersHere {
  /** The host the task's status lane is bound to. */
  readonly laneHostId: string | null;
  /** The migration's current result on that lane, `null` until it has said. */
  readonly result: ChatMigrationResult | null;
}

/**
 * What a person may do with a chat while the task's chats are updated.
 *
 * - `full`: as on the branch today. A stated `agent` still meets its own rule.
 * - `unchecked`, `updating`: readable, and takes no person's message, for that
 *   reason (see {@link isReadOnlyChatPowers}).
 * - `set-aside`: its data could not be converted; it does not open.
 */
export type ChatPowers = "full" | "unchecked" | "updating" | "set-aside";

/** What a chat that is not `full` says in place of its message box or body. */
export const CHAT_POWERS_NOTICE: Readonly<
  Record<Exclude<ChatPowers, "full">, string>
> = {
  unchecked: "We couldn't finish checking this chat. It's read-only for now.",
  updating: "This chat is read-only until its update finishes.",
  "set-aside":
    "This chat couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
};

/** What a panel row says of a chat that is not `full`, in its state line. */
export const CHAT_POWERS_ROW_LINE: Readonly<
  Record<Exclude<ChatPowers, "full">, string>
> = {
  unchecked: "Couldn't be checked",
  updating: "Read-only until updated",
  "set-aside": "Couldn't be updated",
};

/** Report for a chat set aside, wherever it is shown. */
export const SET_ASIDE_REPORT_CONTEXT = createReportIssueContext({
  title: "This chat couldn't be updated",
  message: CHAT_POWERS_NOTICE["set-aside"],
  code: "chat-migration:set-aside",
  source: "chat-migration",
});

/** Report for a chat that could not be checked. */
export const UNCHECKED_REPORT_CONTEXT = createReportIssueContext({
  title: "Couldn't finish checking this chat",
  message: CHAT_POWERS_NOTICE.unchecked,
  code: "chat-migration:unchecked",
  source: "chat-migration",
});

/** Readable, taking no person's message: `unchecked` or `updating`. */
export function isReadOnlyChatPowers(
  powers: ChatPowers,
): powers is "unchecked" | "updating" {
  return powers === "unchecked" || powers === "updating";
}

/**
 * A chat is read-only only when it carries a reason, and a reason applies only
 * to a chat whose origin host is the lane's host, matched by equality: a chat
 * under a host id the host has retired gets none here, and its host still
 * refuses its writes. A chat whose record or result is not known yet has no
 * reason either, so for that moment the app lets a person write and the host
 * refuses.
 *
 * Order: set aside, which wins over a stale stated kind; then a stated kind;
 * then unchecked; then being updated, which covers every kind-less chat of the
 * host except the exempt ones while the flag is up.
 */
export function chatPowers(
  record: ChatPowersRecord | null,
  here: ChatPowersHere,
): ChatPowers {
  const { result, laneHostId } = here;
  if (record === null || result === null || laneHostId === null) return "full";
  if (record.originHostId !== laneHostId) return "full";
  if (names(result.setAsideChatIds, record)) return "set-aside";
  if (record.chatKind !== null) return "full";
  if (names(result.uncheckedChatIds, record)) return "unchecked";
  if (result.kindlessAreUpdating && !names(result.exemptChatIds, record)) {
    return "updating";
  }
  return "full";
}

function names(
  chats: readonly EpicChatMigrationChat[],
  record: ChatPowersRecord,
): boolean {
  return chats.some(
    (chat) =>
      chat.chatId === record.chatId && chat.ownerUserId === record.ownerUserId,
  );
}
