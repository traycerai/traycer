import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { EpicChatMigrationChat } from "@traycer/protocol/host/epic/status-subscribe";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/** What stands where an agent's message box would be. */
export const AGENT_CHAT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";

/** What the app knows of a chat for its migration state. */
export interface ChatPowersRecord {
  readonly chatId: string;
  /** The owner key the task's record listing uses, `null` when unknown. */
  readonly ownerUserId: string | null;
  readonly chatKind: ChatKind | null;
  /** A stated thread origin, which states the chat a thread. */
  readonly threadOf: string | null;
}

/** Where a chat stands with the task's chat migration, on the status lane's host. */
export interface ChatPowersHere {
  /** The host the task's status lane is bound to. */
  readonly laneHostId: string | null;
  /** The migration's current result on that lane, `null` until it has said. */
  readonly result: ChatMigrationResult | null;
}

/** What else the app knows of a chat and its hosts. */
export interface ChatPowersFacts {
  /** This window created the chat in this session (`created-here.ts`). */
  readonly createdHere: boolean;
  /** The chat's host is known to run an older Traycer (`older-computer.ts`). */
  readonly hostRunsOlder: boolean;
  /** The lane's host is known to run an older Traycer. */
  readonly laneHostRunsOlder: boolean;
}

/**
 * What a person may do with a chat while the task's chats are updated.
 *
 * - `full`: open. A stated `agent` still meets its own rule.
 * - `unknown`: no stated kind, and nothing yet says it is open; it takes no
 *   person's message until its own host says.
 * - `older`: on a computer that runs an older Traycer, whatever kind it states
 *   and whoever made it.
 * - `unchecked`, `updating`: readable, and takes no person's message, for that
 *   reason (see {@link isReadOnlyChatPowers}).
 * - `set-aside`: its data could not be converted; it does not open.
 */
export type ChatPowers =
  | "full"
  | "unknown"
  | "older"
  | "unchecked"
  | "updating"
  | "set-aside";

/**
 * What a chat that is not `full` says in place of its message box or body,
 * naming it by its kind ("This bot is read-only…").
 */
export function chatPowersNotice(
  powers: Exclude<ChatPowers, "full">,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  switch (powers) {
    case "unknown":
      return `This ${noun} is read-only until Traycer has checked it.`;
    case "older":
      return olderComputerNotice(null, chatKind);
    case "unchecked":
      return `We couldn't finish checking this ${noun}. It's read-only for now.`;
    case "updating":
      return `This ${noun} is read-only until its update finishes.`;
    case "set-aside":
      return `This ${noun} couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.`;
  }
}

/** What a panel row says of a chat that is not `full`, in its state line. */
export const CHAT_POWERS_ROW_LINE: Readonly<
  Record<Exclude<ChatPowers, "full">, string>
> = {
  unknown: "Not ready yet",
  older: "On an older Traycer",
  unchecked: "Couldn't be checked",
  updating: "Read-only until updated",
  "set-aside": "Couldn't be updated",
};

/** Report for a chat set aside, wherever it is shown, naming it by its kind. */
export function setAsideReportContext(
  chatKind: ChatTitleKind,
): ReportIssueContext {
  return createReportIssueContext({
    title: `This ${chatNoun(chatKind)} couldn't be updated`,
    message: chatPowersNotice("set-aside", chatKind),
    code: "chat-migration:set-aside",
    source: "chat-migration",
  });
}

/** Report for a chat that could not be checked, naming it by its kind. */
export function uncheckedReportContext(
  chatKind: ChatTitleKind,
): ReportIssueContext {
  return createReportIssueContext({
    title: `Couldn't finish checking this ${chatNoun(chatKind)}`,
    message: chatPowersNotice("unchecked", chatKind),
    code: "chat-migration:unchecked",
    source: "chat-migration",
  });
}

/** Notice when a chat's committed local kind disagrees with the cloud kind. */
export function conflictChatNotice(chatKind: ChatTitleKind): string {
  const noun = chatNoun(chatKind);
  return `This ${noun} is read-only because this computer and your account disagree on what kind of chat it is. Report it so we can fix it.`;
}

/** Report context for a local/cloud chat kind conflict. */
export function conflictReportContext(
  chatKind: ChatTitleKind,
): ReportIssueContext {
  return createReportIssueContext({
    title: `Conflicting ${chatNoun(chatKind)} record`,
    message: conflictChatNotice(chatKind),
    code: "chat-access:kind-conflict",
    source: "chat-access",
  });
}

/** Notice when write access could not be confirmed yet (retryable). */
export function unconfirmedAccessNotice(chatKind: ChatTitleKind): string {
  return `We couldn't confirm write access to this ${chatNoun(chatKind)}. Try again in a moment.`;
}

/** Notice when access details could not be loaded (retryable + reportable). */
export function unavailableAccessNotice(chatKind: ChatTitleKind): string {
  return `We couldn't load access details for this ${chatNoun(chatKind)}. It's read-only for now.`;
}

/** Report context when chat access details could not be loaded. */
export function unavailableAccessReportContext(
  chatKind: ChatTitleKind,
): ReportIssueContext {
  return createReportIssueContext({
    title: `Couldn't load ${chatNoun(chatKind)} access`,
    message: unavailableAccessNotice(chatKind),
    code: "chat-access:unavailable",
    source: "chat-access",
  });
}

/** Whether a Bots row omits the migration placeholder for an ordinary team chat. */
export function omitsTeamMigrationLine(
  powers: ChatPowers,
  ordinaryTeamChat: boolean,
): boolean {
  return ordinaryTeamChat && (powers === "unknown" || powers === "updating");
}

/** Readable, taking no person's message: `unchecked` or `updating`. */
export function isReadOnlyChatPowers(
  powers: ChatPowers,
): powers is "unchecked" | "updating" {
  return powers === "unchecked" || powers === "updating";
}

/**
 * A chat with no stated kind takes no person's message until its own host
 * says it is open; one with a stated `bot` or `thread` is open at once.
 *
 * Order, the first that applies:
 * 1. set aside by the lane's host, which wins over a stale stated kind;
 * 2. on a host that runs an older Traycer, the lane's or another (with a
 *    lane): `older`, whatever kind it states and whoever made it, since that
 *    host refuses no person's message;
 * 3. a committed kind, or a chat explicitly named unchecked by its host;
 * 4. created here or with a durable thread origin;
 * 5. the lane's result, or unknown until its host answers.
 *
 * `hostId` is the host the chat is read on; `record` is its row there, if any.
 */
export function chatPowers(
  chat: {
    readonly chatId: string;
    readonly hostId: string | null;
    readonly record: ChatPowersRecord | null;
  },
  here: ChatPowersHere,
  facts: ChatPowersFacts,
): ChatPowers {
  const { result, laneHostId } = here;
  const { chatId, hostId, record } = chat;
  const onLane = hostId !== null && hostId === laneHostId;
  const owner = record?.ownerUserId ?? null;
  if (
    onLane &&
    result !== null &&
    names(result.setAsideChatIds, chatId, owner)
  ) {
    return "set-aside";
  }
  const runsOlder = onLane
    ? facts.laneHostRunsOlder
    : hostId !== null && laneHostId !== null && facts.hostRunsOlder;
  if (runsOlder) return "older";
  if (record !== null && record.chatKind !== null) return "full";
  return kindlessPowers(
    chatId,
    record,
    facts.createdHere,
    onLane ? result : null,
  );
}

/** Only the chat's own host can name it unchecked. */
function kindlessPowers(
  chatId: string,
  record: ChatPowersRecord | null,
  createdHere: boolean,
  result: ChatMigrationResult | null,
): ChatPowers {
  const owner = record?.ownerUserId ?? null;
  if (result !== null && names(result.uncheckedChatIds, chatId, owner))
    return "unchecked";
  if (createdHere || (record !== null && record.threadOf !== null))
    return "full";
  if (result === null) return "unknown";
  // A run that stopped early labelled none it had not reached, and no update
  // of them is under way: they could not be checked, with Try again.
  if (result.outcome === "could-not-finish") return "unchecked";
  // A held file can block creation while its existing chats remain usable.
  // The chat stream still decides whether this subscriber can send.
  if (
    record !== null &&
    result.chatCreateReadiness === "file-converting" &&
    !result.kindlessAreUpdating
  )
    return "full";
  if (saysNothingYet(result)) return "unknown";
  return "updating";
}

/** A result no run has written: done, run 0, naming no chat, nothing held. */
function saysNothingYet(result: ChatMigrationResult): boolean {
  return (
    result.runId === 0 &&
    result.outcome === "done" &&
    !result.kindlessAreUpdating &&
    result.uncheckedChatIds.length === 0 &&
    result.setAsideChatIds.length === 0
  );
}

const membershipByList = new WeakMap<
  readonly EpicChatMigrationChat[],
  ReadonlyMap<string, ReadonlySet<string>>
>();

function names(
  chats: readonly EpicChatMigrationChat[],
  chatId: string,
  ownerUserId: string | null,
): boolean {
  let members = membershipByList.get(chats);
  if (members === undefined) {
    const next = new Map<string, Set<string>>();
    for (const chat of chats) {
      const owners = next.get(chat.chatId);
      if (owners === undefined)
        next.set(chat.chatId, new Set([chat.ownerUserId]));
      else owners.add(chat.ownerUserId);
    }
    members = next;
    membershipByList.set(chats, members);
  }
  const owners = members.get(chatId);
  return (
    owners !== undefined && (ownerUserId === null || owners.has(ownerUserId))
  );
}
