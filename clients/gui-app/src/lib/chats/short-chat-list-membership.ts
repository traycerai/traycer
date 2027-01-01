import type { StoreApi } from "zustand";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { ChatRowIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

type ChatStore = StoreApi<OpenEpicState>;

interface Membership {
  readonly viewerGeneration: number;
  readonly byId: Map<string, Map<string, ChatRowIdentity>>;
}

const byStore = new WeakMap<ChatStore, Membership>();
const framesByStore = new WeakMap<ChatStore, RecordListRevision>();

export function lastShortListFrame(
  store: ChatStore,
): RecordListRevision | null {
  return framesByStore.get(store) ?? null;
}

export function noteShortListFrameRevision(
  store: ChatStore,
  revision: RecordListRevision | null,
): void {
  if (revision !== null) framesByStore.set(store, revision);
}

function membershipOf(store: ChatStore): Membership | undefined {
  const membership = byStore.get(store);
  return membership?.viewerGeneration ===
    store.getState().chatRecordRefs.viewerGeneration
    ? membership
    : undefined;
}

export function holdsShortChatList(store: ChatStore): boolean {
  return membershipOf(store) !== undefined;
}

function keyOf({ ownerUserId, originHostId, chatId }: ChatRowIdentity): string {
  return chatRecordKey(ownerUserId, originHostId, chatId);
}

function addRow(byId: Membership["byId"], row: ChatRowIdentity): void {
  const key = keyOf(row);
  const group = byId.get(row.chatId);
  if (group !== undefined) group.set(key, row);
  else byId.set(row.chatId, new Map([[key, row]]));
}

/** A whole snapshot releases short-list membership. A short one remembers every listed copy. */
export function replaceShortChatList(
  store: ChatStore,
  rows: readonly ChatRowIdentity[] | null,
  issuedAtSeq: number | null,
): void {
  if (rows === null) {
    byStore.delete(store);
    return;
  }
  const byId: Membership["byId"] = new Map();
  for (const row of rows) {
    const { ownerUserId, originHostId, chatId } = row;
    addRow(byId, { ownerUserId, originHostId, chatId });
  }
  const refs = store.getState().chatRecordRefs;
  if (issuedAtSeq !== null && refs.seq > issuedAtSeq) {
    for (const [id, group] of byId) {
      for (const key of group.keys()) {
        if (
          Object.hasOwn(refs.removedAt, key) &&
          refs.removedAt[key].seq > issuedAtSeq &&
          !Object.hasOwn(refs.byKey, key)
        )
          group.delete(key);
      }
      if (group.size === 0) byId.delete(id);
    }
    const newer = Object.values(refs.byKey)
      .filter(
        ({ deltaSeq, frameChatKind }) =>
          deltaSeq !== null &&
          deltaSeq > issuedAtSeq &&
          frameChatKind !== undefined,
      )
      .sort((a, b) => (a.deltaSeq ?? 0) - (b.deltaSeq ?? 0));
    for (const ref of newer) {
      if (ref.frameChatKind === "agent") byId.delete(ref.chatId);
      else
        addRow(byId, {
          chatId: ref.chatId,
          ownerUserId: ref.ownerUserId,
          originHostId: ref.hostId,
        });
    }
  }
  byStore.set(store, {
    byId,
    viewerGeneration: refs.viewerGeneration,
  });
}

interface MembershipDelta {
  readonly concernsList: boolean;
  /** Copies leaving the inventory because the chat is now stated to be a worker. */
  readonly leaving: readonly ChatRowIdentity[];
}

/** Classification uses the list's rows, independently of copies held by ID. */
export function takeShortChatListDelta(
  store: ChatStore,
  delta: ChatRecordDelta,
): MembershipDelta | null {
  const membership = membershipOf(store);
  if (membership === undefined) return null;
  const { byId } = membership;
  if (delta.kind === "remove") {
    const group = byId.get(delta.chatId);
    const concernsList = group?.delete(keyOf(delta)) ?? false;
    if (group?.size === 0) byId.delete(delta.chatId);
    return { concernsList, leaving: [] };
  }
  const { chatId, ownerUserId, originHostId, chatKind } = delta.record;
  if (chatKind !== "agent") {
    addRow(byId, { chatId, ownerUserId, originHostId });
    return { concernsList: true, leaving: [] };
  }
  const group = byId.get(chatId);
  byId.delete(chatId);
  return {
    concernsList: group !== undefined,
    leaving: [...(group?.values() ?? [])],
  };
}

/** An incomplete inventory cannot prove that a chat ID prefix is unique. */
export function canMatchLocalChatPrefix(
  state: Pick<
    OpenEpicState,
    "chatRecordListAuthoritative" | "chatRecordListWithoutAgents"
  >,
): boolean {
  return (
    state.chatRecordListAuthoritative && !state.chatRecordListWithoutAgents
  );
}
