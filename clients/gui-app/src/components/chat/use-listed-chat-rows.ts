import { useMemo } from "react";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useEpicStore } from "@/hooks/use-epic-store";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { displayTitle } from "@/lib/display-title";
import {
  useEpicArtifactRecords,
  type EpicTreeRecord,
} from "@/lib/epic-selectors";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  resolveAgentReference,
  resolveLegacyAgentReference,
  type ListedChatRow,
} from "./agent-reference-resolution";

/**
 * The open task's chats as the agent-reference chip matches them, one row per
 * owner and chat: every row the record list serves or a read by id brought
 * (`chatRecordRefs`, the viewer's own once projected), then each chat of the
 * task's own projection the list does not hold under its owner (a document
 * chat, a pending one, or every chat of a host without the list). A
 * projection chat with no owner joins only when the list holds no row under
 * its id.
 */
export function listedChatRows(
  refs: Readonly<Record<string, ChatRecordRef>>,
  chatsById: Readonly<Record<string, ChatProjection>>,
  treeRecords: ReadonlyArray<EpicTreeRecord>,
): ReadonlyArray<ListedChatRow> {
  return chatRows(refs, chatsById, treeRecords, false);
}

/**
 * {@link listedChatRows}, less, when `leaveOutReadRows`, each row a read by
 * id wrote and the projection's chat that row holds under its owner.
 */
function chatRows(
  refs: Readonly<Record<string, ChatRecordRef>>,
  chatsById: Readonly<Record<string, ChatProjection>>,
  treeRecords: ReadonlyArray<EpicTreeRecord>,
  leaveOutReadRows: boolean,
): ReadonlyArray<ListedChatRow> {
  const listedChatIds = new Set<string>();
  const rows: ListedChatRow[] = [];
  for (const ref of Object.values(refs)) {
    if (!refLanded(ref, chatsById)) continue;
    listedChatIds.add(ref.chatId);
    if (leaveOutReadRows && ref.readById !== null) continue;
    rows.push({
      record: {
        id: ref.chatId,
        parentId: null,
        name: ref.title,
        type: "chat",
        status: null,
        hostId: ref.hostId,
      },
      ownerUserId: ref.ownerUserId,
      publicId: ref.publicId,
      projectionOwnerUserId: Object.hasOwn(chatsById, ref.chatId)
        ? chatsById[ref.chatId].userId
        : undefined,
      pendingMove:
        ref.pendingMove || projectionPendingMove(chatsById, ref.chatId),
      listedHarnessId: ref.listedHarnessId,
    });
  }
  for (const record of treeRecords) {
    if (record.type !== "chat" || !Object.hasOwn(chatsById, record.id)) {
      continue;
    }
    const chat = chatsById[record.id];
    const ownerUserId = chat.userId;
    if (projectionChatHeldInRefs(refs, listedChatIds, chat)) continue;
    rows.push({
      record: { ...record, type: "chat" },
      ownerUserId,
      publicId: undefined,
      projectionOwnerUserId: ownerUserId,
      pendingMove: chatsById[record.id].pendingMove,
      // This row IS the projection's chat, so its harness is that entry's.
      listedHarnessId: chatsById[record.id].listedHarnessId ?? null,
    });
  }
  return rows;
}

function projectionChatHeldInRefs(
  refs: Readonly<Record<string, ChatRecordRef>>,
  listedChatIds: ReadonlySet<string>,
  chat: ChatProjection,
): boolean {
  if (chat.userId === null) return listedChatIds.has(chat.id);
  if (chat.hostId === null || chat.hostId.length === 0) {
    return Object.values(refs).some(
      (ref) => ref.chatId === chat.id && ref.ownerUserId === chat.userId,
    );
  }
  return Object.hasOwn(refs, chatRecordKey(chat.userId, chat.hostId, chat.id));
}

/**
 * Whether a reference row counts yet: a row a read by id wrote for the
 * viewer's own or team's chat counts once the projection holds the chat, as
 * the task holds it only then, and every other row at once.
 */
function refLanded(
  ref: ChatRecordRef,
  chatsById: Readonly<Record<string, ChatProjection>>,
): boolean {
  return ref.readById !== "projected" || Object.hasOwn(chatsById, ref.chatId);
}

/**
 * The tile reads the projection's flag, so a chat either the list or the
 * projection states as converting opens from no chip.
 */
function projectionPendingMove(
  chatsById: Readonly<Record<string, ChatProjection>>,
  chatId: string,
): boolean {
  return Object.hasOwn(chatsById, chatId) && chatsById[chatId].pendingMove;
}

/**
 * The rows chips are drawn from: {@link listedChatRows} without a chat only a
 * read by id brought, neither its row nor the projection's copy of it, so
 * the read a click starts never redraws, and so cancels, the chip it was
 * made on. The click and its checks read every row ({@link listedChatRowsOf}).
 */
export function useListedChatRows(): ReadonlyArray<ListedChatRow> {
  const treeRecords = useEpicArtifactRecords();
  const chatsById = useEpicStore((state) => state.chats.byId);
  const refs = useEpicStore((state) => state.chatRecordRefs.byKey);
  return useMemo(
    () => chatRows(refs, chatsById, treeRecords, true),
    [refs, chatsById, treeRecords],
  );
}

/** {@link listedChatRows} of the task as `state` stands, outside a render. */
export function listedChatRowsOf(
  state: OpenEpicState,
): ReadonlyArray<ListedChatRow> {
  return listedChatRows(
    state.chatRecordRefs.byKey,
    state.chats.byId,
    chatTreeRecordsOf(state),
  );
}

/**
 * What a click on a listed chat's chip stands on, read from the store at the
 * click against the row the chip was drawn from.
 *
 * - A chip drawn from an owned row keeps that row's address and public id:
 *   the click checks with the host against them, and the row must still be
 *   listed under that owner and host. A row that lost its owner since never
 *   opens directly.
 * - A chip drawn from a row with no owner opens directly while the chat still
 *   has none and its storage id still matches the text as written. A pending
 *   chat whose owner landed since is checked like any owned row, by the one
 *   row it now has.
 */
export type ListedChatAtClick =
  | { readonly kind: "gone" }
  | { readonly kind: "ownerless" }
  | { readonly kind: "owned"; readonly shown: ReferencedAgent };

export function listedChatAtClick(input: {
  readonly state: OpenEpicState;
  readonly epicId: string;
  readonly drawn: ListedChatRow;
  readonly askedText: string;
}): ListedChatAtClick {
  const { state, epicId, drawn, askedText } = input;
  const chatId = drawn.record.id;
  const owners = listedOwnersOf(state, chatId);
  if (drawn.ownerUserId !== null) {
    const still = owners.some(
      (row) =>
        row.ownerUserId === drawn.ownerUserId &&
        (row.hostId === null || row.hostId === drawn.record.hostId) &&
        !row.pendingMove,
    );
    if (!still) return { kind: "gone" };
    return {
      kind: "owned",
      shown: {
        identity: { taskId: epicId, chatId, ownerUserId: drawn.ownerUserId },
        ownerHostId: drawn.record.hostId,
        publicId: drawn.publicId ?? null,
        title: drawn.record.name,
      },
    };
  }
  const owned = owners.filter(
    (row): row is ListedOwner & { readonly ownerUserId: string } =>
      row.ownerUserId !== null,
  );
  if (owned.length === 1) {
    const [row] = owned;
    if (row.pendingMove) return { kind: "gone" };
    return {
      kind: "owned",
      shown: {
        identity: { taskId: epicId, chatId, ownerUserId: row.ownerUserId },
        ownerHostId: row.hostId ?? drawn.record.hostId,
        publicId: row.publicId ?? null,
        title: drawn.record.name,
      },
    };
  }
  if (owned.length > 1 || owners.length === 0) return { kind: "gone" };
  if (owners[0].pendingMove) return { kind: "gone" };
  return chatId.startsWith(askedText)
    ? { kind: "ownerless" }
    : { kind: "gone" };
}

/**
 * Whether the storage id lookup names this chat in the
 * store as it stands now. The unpinned open stands on it, so it is asked at
 * the open, never kept from the draw.
 */
export function legacyWinnerAt(input: {
  readonly state: OpenEpicState;
  readonly text: string;
  readonly chatId: string;
}): boolean {
  const { state } = input;
  const legacy = resolveLegacyAgentReference({
    referenceId: input.text,
    records: chatTreeRecordsOf(state),
  });
  return (
    legacy !== null &&
    legacy.agent.id === input.chatId &&
    !listedOwnersOf(state, input.chatId).some((row) => row.pendingMove)
  );
}

/**
 * Whether the text still draws the chip of this chat and owner, resolved
 * against the store as it stands now: a chat that came to share the text
 * since the draw makes it a tie, and a tie opens nothing.
 */
export function listedChipStillNamedAt(input: {
  readonly state: OpenEpicState;
  readonly text: string;
  readonly chatId: string;
  readonly ownerUserId: string | null;
  readonly hostId: string | null;
}): boolean {
  const resolution = resolveAgentReference({
    referenceId: input.text,
    chats: listedChatRowsOf(input.state),
  });
  return (
    resolution.kind === "listed-chat" &&
    resolution.chat.record.id === input.chatId &&
    resolution.chat.ownerUserId === input.ownerUserId &&
    (input.hostId === null || resolution.chat.record.hostId === input.hostId)
  );
}

function chatTreeRecordsOf(state: OpenEpicState): EpicTreeRecord[] {
  return state.chats.allIds.map((id) => {
    const chat = state.chats.byId[id];
    return {
      id,
      parentId: chat.parentId,
      name: displayTitle(chat.title, chatTitleKindIn(state, id)),
      type: "chat",
      status: null,
      hostId: chat.hostId ?? "",
    };
  });
}

export interface ListedOwner {
  readonly ownerUserId: string | null;
  /** `null` for a projection chat with no host of its own. */
  readonly hostId: string | null;
  readonly publicId: string | null | undefined;
  readonly pendingMove: boolean;
}

/** Every row listed under a chat id now: the record list's, then the projection's when the list does not hold it. */
export function listedOwnersOf(
  state: OpenEpicState,
  chatId: string,
): ReadonlyArray<ListedOwner> {
  const rows: ListedOwner[] = [];
  for (const ref of Object.values(state.chatRecordRefs.byKey)) {
    if (ref.chatId !== chatId || !refLanded(ref, state.chats.byId)) continue;
    rows.push({
      ownerUserId: ref.ownerUserId,
      hostId: ref.hostId,
      publicId: ref.publicId,
      pendingMove:
        ref.pendingMove || projectionPendingMove(state.chats.byId, chatId),
    });
  }
  if (!Object.hasOwn(state.chats.byId, chatId)) return rows;
  const chat = state.chats.byId[chatId];
  const held =
    chat.userId === null
      ? rows.length > 0
      : rows.some(
          (row) =>
            row.ownerUserId === chat.userId &&
            (chat.hostId === null || row.hostId === chat.hostId),
        );
  if (!held) {
    rows.push({
      ownerUserId: chat.userId,
      hostId: chat.hostId,
      publicId: undefined,
      pendingMove: chat.pendingMove,
    });
  }
  return rows;
}
