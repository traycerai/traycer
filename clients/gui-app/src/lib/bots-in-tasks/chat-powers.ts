import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { EpicChatMigrationChat } from "@traycer/protocol/host/epic/status-subscribe";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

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
 * A kind-less chat of a team computer or team sandbox, which does not update
 * its chats, keeps the powers it had. On the task's own computer that is when
 * its host says it never sorts its chats and holds nothing of an update; on
 * another computer, when an environment owns the chat.
 */
export const TEAM_COMPUTER_CHAT_POWERS: ChatPowers = "full";

/** Whether `ownerUserId` is an environment's owner key, as a team computer's chats are filed. */
function isEnvironmentOwner(ownerUserId: string | null): boolean {
  return ownerUserId !== null && ownerUserId.startsWith("env_");
}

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

/** {@link chatPowersNotice} where the chat's kind is not known: "agent". */
export const CHAT_POWERS_NOTICE: Readonly<
  Record<Exclude<ChatPowers, "full">, string>
> = {
  unknown: chatPowersNotice("unknown", "chat"),
  older: chatPowersNotice("older", "chat"),
  unchecked: chatPowersNotice("unchecked", "chat"),
  updating: chatPowersNotice("updating", "chat"),
  "set-aside": chatPowersNotice("set-aside", "chat"),
};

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

/** Report for a chat set aside, wherever it is shown. */
export const SET_ASIDE_REPORT_CONTEXT = createReportIssueContext({
  title: "This agent couldn't be updated",
  message: CHAT_POWERS_NOTICE["set-aside"],
  code: "chat-migration:set-aside",
  source: "chat-migration",
});

/** Report for a chat that could not be checked. */
export const UNCHECKED_REPORT_CONTEXT = createReportIssueContext({
  title: "Couldn't finish checking this agent",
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
 * A chat with no stated kind takes no person's message until its own host
 * says it is open; one with a stated `bot` or `thread` is open at once.
 *
 * Order, the first that applies:
 * 1. set aside by the lane's host, which wins over a stale stated kind;
 * 2. on a host that runs an older Traycer, the lane's or another (with a
 *    lane): `older`, whatever kind it states and whoever made it, since that
 *    host refuses no person's message;
 * 3. created by this window in this session: open;
 * 4. a stated kind or thread origin: open;
 * 5. on the lane's host: as that host's result says, `unknown` with none yet
 *    or one no run has written,
 *    `unchecked` after a run that could not finish,
 *    {@link TEAM_COMPUTER_CHAT_POWERS} on a host that never sorts its chats
 *    and holds nothing of an update, and `updating` for any other chat it
 *    neither names nor exempts (the host refuses that chat as being updated,
 *    and opening it starts its run);
 * 6. on another host, owned by an environment:
 *    {@link TEAM_COMPUTER_CHAT_POWERS}; there, with no lane, or on no known
 *    host otherwise: `unknown`.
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
  if (facts.createdHere) return "full";
  if (statesRole(record)) return "full";
  if (onLane) return lanePowers(chatId, owner, result);
  return isEnvironmentOwner(owner) ? TEAM_COMPUTER_CHAT_POWERS : "unknown";
}

/** A kind-less chat of the lane's host, as that host's result says. */
function lanePowers(
  chatId: string,
  owner: string | null,
  result: ChatMigrationResult | null,
): ChatPowers {
  if (result === null) return "unknown";
  if (names(result.uncheckedChatIds, chatId, owner)) return "unchecked";
  if (names(result.exemptChatIds, chatId, owner)) return "full";
  // A run that stopped early labelled none it had not reached, and no update
  // of them is under way: they could not be checked, with Try again.
  if (result.outcome === "could-not-finish") return "unchecked";
  if (keepsEarlierPowers(result, chatId, owner))
    return TEAM_COMPUTER_CHAT_POWERS;
  // No run has said anything yet, and no host said it never sorts: nothing
  // says an update is under way, so nothing says it will finish.
  if (saysNothingYet(result)) return "unknown";
  return "updating";
}

/** A result no run has written: done, run 0, naming no chat, nothing held. */
function saysNothingYet(result: ChatMigrationResult): boolean {
  return (
    result.runId === 0 &&
    result.outcome === "done" &&
    !result.kindlessAreUpdating &&
    result.exemptChatIds.length === 0 &&
    result.uncheckedChatIds.length === 0 &&
    result.setAsideChatIds.length === 0
  );
}

/**
 * Whether the lane's host keeps its kind-less chat `chatId`'s earlier powers:
 * it never sorts its chats, and nothing of an update is left on it or under
 * way, nor does it name the chat unchecked. A computer handed to a team
 * without a restart can still hold an update's state, by which its host
 * refuses a person's write.
 */
function keepsEarlierPowers(
  result: ChatMigrationResult,
  chatId: string,
  ownerUserId: string | null,
): boolean {
  return (
    result.sortsChats === false &&
    result.outcome === "done" &&
    !result.kindlessAreUpdating &&
    !names(result.uncheckedChatIds, chatId, ownerUserId)
  );
}

/**
 * Whether a chat may have what only a stated bot or thread has, such as the
 * conversation view: it states a kind or a thread origin, or this window made
 * it, or it is a team computer's, which keeps it as before
 * ({@link TEAM_COMPUTER_CHAT_POWERS}'s rule). Its position alone decides only
 * where it is listed. `lane` says whether the chat is on the status lane's
 * host, and that lane's result.
 */
export function hasStatedOrKeptRole(
  record: ChatPowersRecord | null,
  createdHere: boolean,
  lane: {
    readonly onLane: boolean;
    readonly result: ChatMigrationResult | null;
  },
): boolean {
  if (statesRole(record) || createdHere) return true;
  if (record === null) return false;
  if (!lane.onLane) return isEnvironmentOwner(record.ownerUserId);
  return (
    lane.result !== null &&
    keepsEarlierPowers(lane.result, record.chatId, record.ownerUserId)
  );
}

/** Whether the row states a kind or a thread origin. */
function statesRole(record: ChatPowersRecord | null): boolean {
  return (
    record !== null && (record.chatKind !== null || record.threadOf !== null)
  );
}

/**
 * The kind the lane's result says an exempt chat of its host was made as, or
 * `null` when it names none: a held file stores no kind, so the result says
 * it. A host before that field says none.
 */
export function exemptKindOf(
  result: ChatMigrationResult | null,
  chatId: string,
  ownerUserId: string | null,
): ChatKind | null {
  if (result === null) return null;
  return entryNaming(result.exemptChatIds, chatId, ownerUserId)?.kind ?? null;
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

/**
 * The entry of `chats` that names `chatId`: by its owner when the row says it,
 * else by its id alone, since a host mints its chat ids, so the id on the
 * lane's host is this chat.
 */
function entryNaming<Chat extends EpicChatMigrationChat>(
  chats: readonly Chat[],
  chatId: string,
  ownerUserId: string | null,
): Chat | undefined {
  return chats.find(
    (chat) =>
      chat.chatId === chatId &&
      (ownerUserId === null || chat.ownerUserId === ownerUserId),
  );
}
