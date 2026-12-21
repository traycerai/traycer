/**
 * Privacy that runs down a bot's chats, as the server keeps it: a private bot
 * hides its threads and every worker under them, and a private thread hides
 * its workers. Each row carries its own choice (`ownVisibility`) beside what
 * collaborators actually get (`visibility`), so sharing a bot again brings
 * back only the chats nobody made private on their own.
 *
 * The rows a client sees are the viewer's own, linked the way the server links
 * them: a bot starts a chain, a thread hangs off its bot (`threadOf`), and any
 * other chat hangs off its parent (`parentChatId`).
 */

import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";

type PrivacyRow = Pick<
  CloudChatSummaryV16,
  | "identity"
  | "visibility"
  | "ownVisibility"
  | "chatKind"
  | "threadOf"
  | "parentChatId"
>;

/**
 * `epic.listCloudChats` states each row's own choice and the task's sharing
 * default from 1.6 on.
 */
const LIST_OWN_VISIBILITY_VERSION: SchemaVersion = { major: 1, minor: 6 };

/** `epic.setCloudChatVisibility` returns every row a flip moved from 1.2 on. */
const SET_CHANGED_CHATS_VERSION: SchemaVersion = { major: 1, minor: 2 };

function meets(
  version: NegotiatedMethodVersion,
  required: SchemaVersion,
): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === required.major &&
    version.minor >= required.minor
  );
}

/**
 * Whether the host passes the hierarchy through: each row's own choice and
 * the task's sharing default on the list, and every row a flip moved on the
 * answer. The list also has to state `sharingDefault` before any control
 * shows: a server leaves it out where it does not keep the hierarchy, which
 * includes every team task.
 */
export function hostCarriesChatPrivacyHierarchy(
  listVersion: NegotiatedMethodVersion,
  setVersion: NegotiatedMethodVersion,
): boolean {
  return (
    meets(listVersion, LIST_OWN_VISIBILITY_VERSION) &&
    meets(setVersion, SET_CHANGED_CHATS_VERSION)
  );
}

function isThreadRow(row: PrivacyRow): boolean {
  return row.chatKind === "thread" || row.threadOf !== undefined;
}

/** The chat a row's privacy comes down from; `null` for a bot. */
function privacyParentId(row: PrivacyRow): string | null {
  if (row.chatKind === "bot") return null;
  if (isThreadRow(row)) return row.threadOf ?? null;
  return row.parentChatId;
}

function sitsUnder(
  row: PrivacyRow,
  botChatId: string,
  byChatId: ReadonlyMap<string, PrivacyRow>,
): boolean {
  const seen = new Set<string>();
  let parent = privacyParentId(row);
  while (parent !== null && !seen.has(parent)) {
    if (parent === botChatId) return true;
    seen.add(parent);
    const next = byChatId.get(parent);
    if (next === undefined) return false;
    parent = privacyParentId(next);
  }
  return false;
}

export interface ChatCounts {
  readonly threads: number;
  readonly workers: number;
}

export interface BotPrivacyCounts {
  /** Its chats collaborators see now, which Make private hides with it. */
  readonly becomingPrivate: ChatCounts;
  /** Its chats made private on their own, which Share with task leaves private. */
  readonly stayingPrivate: ChatCounts;
}

/**
 * What flipping a bot does to the chats under it. `ownRowsByChatId` is the
 * viewer's own cloud rows by cloud chat id; `botChatId` is the bot's.
 */
export function botPrivacyCounts(
  botChatId: string,
  ownRowsByChatId: ReadonlyMap<string, PrivacyRow>,
): BotPrivacyCounts {
  const becoming = { threads: 0, workers: 0 };
  const staying = { threads: 0, workers: 0 };
  for (const row of ownRowsByChatId.values()) {
    if (row.identity.chatId === botChatId) continue;
    if (!sitsUnder(row, botChatId, ownRowsByChatId)) continue;
    const key = isThreadRow(row) ? "threads" : "workers";
    if (row.visibility === "task") becoming[key] += 1;
    // A row the server has not given its own choice yet reads as what it
    // shows, as the server reads it, so a private one is never counted open.
    if ((row.ownVisibility ?? row.visibility) === "private") staying[key] += 1;
  }
  return { becomingPrivate: becoming, stayingPrivate: staying };
}

export function countsAreEmpty(counts: ChatCounts): boolean {
  return counts.threads === 0 && counts.workers === 0;
}

function countPhrase(counts: ChatCounts): string {
  const parts: string[] = [];
  if (counts.threads > 0) {
    parts.push(
      `${String(counts.threads)} ${counts.threads === 1 ? "thread" : "threads"}`,
    );
  }
  if (counts.workers > 0) {
    parts.push(
      `${String(counts.workers)} ${counts.workers === 1 ? "worker" : "workers"}`,
    );
  }
  return parts.join(" and ");
}

/** Make private's confirm, for a bot with chats collaborators see now. */
export function makeBotPrivateDescription(counts: ChatCounts): string {
  const existingCopies = "Collaborators keep any copies they already cloned.";
  if (countsAreEmpty(counts)) return existingCopies;
  return `Its ${countPhrase(counts)} will also become private. ${existingCopies}`;
}

/** What Share with task leaves private, or `null` when it shares everything. */
export function shareBotKeepsPrivateNote(counts: ChatCounts): string | null {
  if (countsAreEmpty(counts)) return null;
  return `${countPhrase(counts)} you made private will stay private.`;
}
