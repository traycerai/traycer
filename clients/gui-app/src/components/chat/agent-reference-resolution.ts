import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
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
   * under the id. A role claim is held by the projection's chat, so it names
   * this row only when the two owners agree.
   */
  readonly projectionOwnerUserId: string | null | undefined;
  /**
   * The host is still converting the chat from a terminal agent. The row
   * still counts toward ties, but nothing opens it until the conversion ends.
   */
  readonly pendingMove: boolean;
}

type LegacyCandidate =
  | {
      readonly kind: "agent";
      readonly agent: AgentTreeRecord;
      readonly referenceId: string;
    }
  | {
      readonly kind: "role";
      readonly agent: AgentTreeRecord;
      readonly referenceId: string;
      readonly roleClaim: RoleClaim;
    };

/** A role claim's or terminal agent's chip, drawn and opened as before. */
export interface LegacyAgentReference {
  readonly agent: AgentTreeRecord;
  readonly label: string;
  readonly roleClaim: RoleClaim | null;
}

export type AgentReferenceResolution =
  /** A chat of the open task: opened by address after a check with the host. */
  | {
      readonly kind: "listed-chat";
      readonly chat: ListedChatRow;
      readonly label: string;
    }
  /** A role claim or a terminal agent. */
  | ({ readonly kind: "legacy" } & LegacyAgentReference)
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

/**
 * What an id-shaped reference in markdown names, for the chip that shows it
 * and for read-aloud, which speaks the same label.
 *
 * Two sides, whole matches before prefixes across both:
 * - the GUI order over the open task's chats: a whole public id (letter case
 *   ignored), then a whole storage id (exact), then one prefix pass over both
 *   (a storage prefix is case-sensitive). Two different agents on a step is
 *   more than one target.
 * - role claims and terminal agents, matched as before: a whole id with letter
 *   case ignored, then a unique prefix.
 *
 * A whole match on one side beats any prefix on the other. Whole matches on
 * both sides, or prefixes naming different targets, are a tie. A role-claim or
 * terminal prefix that ties with a listed chat's public-id prefix is a tie
 * too, where it drew its own chip before the list carried public ids.
 */
export function resolveAgentReference(args: {
  readonly referenceId: string;
  readonly records: ReadonlyArray<EpicTreeRecord>;
  readonly roleClaimsByAgentId: Readonly<Record<string, readonly RoleClaim[]>>;
  readonly chats: ReadonlyArray<ListedChatRow>;
}): AgentReferenceResolution {
  const text = args.referenceId;
  const candidates = legacyCandidates(
    args.records,
    args.roleClaimsByAgentId,
    false,
  );
  const guiWhole = wholeChatMatch(text, args.chats);
  const legacyWhole = legacyMatch(text, candidates, "whole");
  if (guiWhole.kind !== "none" || legacyWhole.kind !== "none") {
    if (guiWhole.kind === "one" && legacyWhole.kind === "none") {
      return listedChat(guiWhole.target);
    }
    if (guiWhole.kind === "none" && legacyWhole.kind === "one") {
      return legacyUnlessConverting(legacyWhole.target, args.chats);
    }
    return TIE;
  }
  const guiPrefix = prefixChatMatch(text, args.chats);
  const legacyPrefix = legacyMatch(text, candidates, "prefix");
  if (guiPrefix.kind === "many" || legacyPrefix.kind === "many") return TIE;
  if (guiPrefix.kind === "one" && legacyPrefix.kind === "one") {
    return roleClaimOnListedChat(legacyPrefix.target, guiPrefix.target)
      ? listedChat(guiPrefix.target)
      : TIE;
  }
  if (guiPrefix.kind === "one") return listedChat(guiPrefix.target);
  if (legacyPrefix.kind === "one") {
    return legacyUnlessConverting(legacyPrefix.target, args.chats);
  }
  return NO_RESOLUTION;
}

/**
 * A legacy target whose own chat (a role claim's holder among them) is
 * listed as converting draws as written, the same as a listed chat
 * converting does. The holder is the task projection's chat, so only a row
 * under the projection's owner counts: a converting namesake under another
 * owner does not hide it (as in {@link roleClaimOnListedChat}).
 */
function legacyUnlessConverting(
  target: LegacyCandidate,
  chats: ReadonlyArray<ListedChatRow>,
): AgentReferenceResolution {
  if (
    chats.some(
      (row) =>
        row.record.id === target.agent.id &&
        row.pendingMove &&
        row.projectionOwnerUserId !== undefined &&
        row.projectionOwnerUserId === row.ownerUserId,
    )
  ) {
    return PENDING_MOVE;
  }
  return { kind: "legacy", ...legacyReference(target) };
}

/**
 * One target in total: a role claim held by the very chat the prefix names,
 * under the same owner. A claim on the id's projection chat under another
 * owner, or under none known, names a different chat.
 */
function roleClaimOnListedChat(
  legacy: LegacyCandidate,
  chat: ListedChatRow,
): boolean {
  return (
    legacy.kind === "role" &&
    legacy.agent.id === chat.record.id &&
    chat.projectionOwnerUserId !== undefined &&
    chat.projectionOwnerUserId === chat.ownerUserId
  );
}

/**
 * The lookup the app made before the list carried public ids: chats by
 * storage id, terminal agents and role claims in one pool, a whole id (letter
 * case ignored) before a unique prefix. An open with no host to check against
 * stands only on this lookup's winner, which is what the chip used to open.
 */
export function resolveLegacyAgentReference(args: {
  readonly referenceId: string;
  readonly records: ReadonlyArray<EpicTreeRecord>;
  readonly roleClaimsByAgentId: Readonly<Record<string, readonly RoleClaim[]>>;
}): LegacyAgentReference | null {
  const candidates = legacyCandidates(
    args.records,
    args.roleClaimsByAgentId,
    true,
  );
  const whole = legacyMatch(args.referenceId, candidates, "whole");
  if (whole.kind === "one") return legacyReference(whole.target);
  if (whole.kind === "many") return null;
  const prefix = legacyMatch(args.referenceId, candidates, "prefix");
  return prefix.kind === "one" ? legacyReference(prefix.target) : null;
}

function listedChat(chat: ListedChatRow): AgentReferenceResolution {
  if (chat.pendingMove) return PENDING_MOVE;
  return { kind: "listed-chat", chat, label: chat.record.name };
}

function legacyReference(candidate: LegacyCandidate): LegacyAgentReference {
  return candidate.kind === "agent"
    ? { agent: candidate.agent, label: candidate.agent.name, roleClaim: null }
    : {
        agent: candidate.agent,
        label: candidate.roleClaim.role,
        roleClaim: candidate.roleClaim,
      };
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
    chats.filter((row) => row.record.id.toLowerCase() === folded),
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
        row.record.id.toLowerCase().startsWith(folded),
    ),
    chatIdentity,
  );
}

function legacyCandidates(
  records: ReadonlyArray<EpicTreeRecord>,
  roleClaimsByAgentId: Readonly<Record<string, readonly RoleClaim[]>>,
  includeChats: boolean,
): LegacyCandidate[] {
  const agents = records.filter(
    (record): record is AgentTreeRecord => record.type === "chat",
  );
  return agents.flatMap((agent): LegacyCandidate[] => [
    ...(includeChats
      ? [{ kind: "agent" as const, agent, referenceId: agent.id }]
      : []),
    ...(Object.hasOwn(roleClaimsByAgentId, agent.id)
      ? roleClaimsByAgentId[agent.id].map((roleClaim): LegacyCandidate => ({
          kind: "role",
          agent,
          referenceId: roleClaim.claimId,
          roleClaim,
        }))
      : []),
  ]);
}

/** Letter case ignored, and no deduplication: each candidate counts once. */
function legacyMatch(
  text: string,
  candidates: readonly LegacyCandidate[],
  step: "whole" | "prefix",
): Side<LegacyCandidate> {
  const folded = text.toLowerCase();
  const matches = candidates.filter((candidate) => {
    const id = candidate.referenceId.toLowerCase();
    return step === "whole" ? id === folded : id.startsWith(folded);
  });
  if (matches.length === 0) return NONE;
  return matches.length === 1 ? { kind: "one", target: matches[0] } : MANY;
}
