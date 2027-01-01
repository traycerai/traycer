import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import type { EpicTreeRecord } from "@/lib/epic-selectors";

export type AgentTreeRecord = EpicTreeRecord & {
  readonly type: "chat";
};

/** A chat of the open task, as the GUI order reads it. */
export interface ListedChatRow {
  readonly record: AgentTreeRecord;
  readonly ownerUserId: string | null;
  /**
   * The list's known public id: `null` when the host knows none, `undefined`
   * when its list predates the field. Either way the row has none to match.
   */
  readonly publicId: string | null | undefined;
  /**
   * The owner the task's own projection records for this chat id (`null`
   * when it records none), or `undefined` when the projection has no chat
   * under the id.
   */
  readonly projectionOwnerUserId: string | null | undefined;
  /**
   * The host is still converting the chat from a terminal agent. The row
   * still counts toward ties, but nothing opens it until the conversion ends.
   */
  readonly pendingMove: boolean;
  /**
   * The harness this row's own chat is listed on, or `null` when it names
   * none or one this build does not know. Stated per row because another
   * owner's chat can hold the same storage id.
   */
  readonly listedHarnessId: GuiHarnessId | null;
}

export interface LegacyAgentReference {
  readonly agent: AgentTreeRecord;
  readonly label: string;
}

export type AgentReferenceResolution =
  /** A chat of the open task: opened by address after a check with the host. */
  | {
      readonly kind: "listed-chat";
      readonly chat: ListedChatRow;
      readonly label: string;
    }
  /** More than one target: drawn as written, and never asked of the host. */
  | { readonly kind: "tie" }
  /**
   * One listed chat the host is still converting: drawn as written, and never
   * asked of the host, until the conversion ends and the token draws again.
   */
  | { readonly kind: "pending-move" }
  | { readonly kind: "none" };

type Side<T> =
  | { readonly kind: "none" }
  | { readonly kind: "one"; readonly target: T }
  | { readonly kind: "many" };

const NONE = { kind: "none" } as const;
const MANY = { kind: "many" } as const;
const TIE: AgentReferenceResolution = { kind: "tie" };
const PENDING_MOVE: AgentReferenceResolution = { kind: "pending-move" };
const NO_RESOLUTION: AgentReferenceResolution = { kind: "none" };

/** Prefer whole public and storage ids over prefixes. Ambiguous matches stay plain text. */
export function resolveAgentReference(args: {
  readonly referenceId: string;
  readonly chats: ReadonlyArray<ListedChatRow>;
}): AgentReferenceResolution {
  const whole = wholeChatMatch(args.referenceId, args.chats);
  const match =
    whole.kind === "none"
      ? prefixChatMatch(args.referenceId, args.chats)
      : whole;
  if (match.kind === "many") return TIE;
  return match.kind === "one" ? listedChat(match.target) : NO_RESOLUTION;
}

/** Offline opens require a unique storage id match. */
export function resolveLegacyAgentReference(args: {
  readonly referenceId: string;
  readonly records: ReadonlyArray<EpicTreeRecord>;
}): LegacyAgentReference | null {
  const text = args.referenceId.toLowerCase();
  const candidates = args.records.filter(
    (record): record is AgentTreeRecord =>
      record.type === "chat" && record.id.toLowerCase().startsWith(text),
  );
  const exact = candidates.filter((record) => record.id.toLowerCase() === text);
  const matches = exact.length === 0 ? candidates : exact;
  return matches.length === 1
    ? { agent: matches[0], label: matches[0].name }
    : null;
}

function listedChat(chat: ListedChatRow): AgentReferenceResolution {
  if (chat.pendingMove) return PENDING_MOVE;
  return { kind: "listed-chat", chat, label: chat.record.name };
}

/** Owner and storage id: two owners' rows under one storage id are two agents. */
function chatIdentity(row: ListedChatRow): string {
  return JSON.stringify([row.ownerUserId, row.record.id]);
}

function single<T>(
  matches: readonly T[],
  identity: (match: T) => string,
): Side<T> {
  const byIdentity = new Map<string, T>();
  for (const match of matches) {
    const key = identity(match);
    if (!byIdentity.has(key)) byIdentity.set(key, match);
  }
  if (byIdentity.size === 0) return NONE;
  if (byIdentity.size > 1) return MANY;
  const [target] = byIdentity.values();
  return { kind: "one", target };
}

/**
 * The public id a row may be matched by. A row with no owner on record has no
 * address to open by, so it is matched by its storage id alone, whatever its
 * list row says.
 */
function matchablePublicId(row: ListedChatRow): string | null {
  return row.ownerUserId !== null && typeof row.publicId === "string"
    ? row.publicId.toLowerCase()
    : null;
}

export function isExactChatReference(
  text: string,
  row: ListedChatRow,
): boolean {
  return (
    row.record.id === text || matchablePublicId(row) === text.toLowerCase()
  );
}

function wholeChatMatch(
  text: string,
  chats: ReadonlyArray<ListedChatRow>,
): Side<ListedChatRow> {
  const folded = text.toLowerCase();
  const byPublicId = single(
    chats.filter((row) => matchablePublicId(row) === folded),
    chatIdentity,
  );
  if (byPublicId.kind !== "none") return byPublicId;
  return single(
    chats.filter((row) => row.record.id === text),
    chatIdentity,
  );
}

function prefixChatMatch(
  text: string,
  chats: ReadonlyArray<ListedChatRow>,
): Side<ListedChatRow> {
  const folded = text.toLowerCase();
  return single(
    chats.filter(
      (row) =>
        (matchablePublicId(row)?.startsWith(folded) ?? false) ||
        row.record.id.startsWith(text),
    ),
    chatIdentity,
  );
}
