import { useEffect } from "react";
import { create } from "zustand";
import type {
  ChatRolePlace,
  PreviewChatRoleChangeResponse,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import {
  readCloudChatViewerId,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** What a press asks for: the chats, their computer, and where they are to go. */
export interface RoleChange {
  readonly epicId: string;
  readonly hostId: string;
  /** More than one is refused for now. */
  readonly chats: readonly { readonly id: string; readonly kind: ChatKind }[];
  readonly place: ChatRolePlace;
}

export type ForeseenChange = Extract<
  PreviewChatRoleChangeResponse,
  { readonly kind: "change" }
>;

/** Why a computer, or the app itself, did not do it. */
export type RefusalCause = NonNullable<ForeseenChange["stopped"]>;

/** The app's own reason: the computer is known to be off, nothing was sent. */
export const COMPUTER_IS_OFF = "computer-is-off";

/** The app's own reason: several chats were picked, nothing was sent. */
export const ONE_AT_A_TIME = "one-at-a-time";

export interface Refusal extends RefusalCause {
  readonly hostId: string;
}

/** A press, from its first dots until the list shows its end. */
export interface ChangeOnItsWay {
  readonly kind: "on-its-way";
  /** Counts the presses. */
  readonly order: number;
  /** When its request went out first, `null` until then. */
  readonly sentAt: number | null;
}

export interface RefusedChange {
  readonly kind: "refused";
  readonly refusal: Refusal;
  /** Where it was to go, `null` when that was not chosen. */
  readonly place: ChatRolePlace | null;
  /** Where the chat stood then, `null` when no list could tell. */
  readonly stood: string | null;
  /** The list did not show the reason yet, so its next move ends nothing. */
  readonly isListLate: boolean;
}

/** What the row of one chat says of its last press. */
export type ChatChange = ChangeOnItsWay | RefusedChange;

/** How many chats go along with a bot that becomes a worker. */
export type GoingAlong = Pick<
  Extract<ForeseenChange["chats"][number], { readonly status: "can-change" }>,
  "workers" | "threadsToBots" | "archivedThreadsToBots"
>;

/** What the person is asked before a change, or told instead of one. */
export interface RoleChangeQuestion {
  /** The `order` of the press that asks. */
  readonly press: number;
  readonly epicId: string;
  readonly chatId: string;
  readonly place: ChatRolePlace;
  readonly about:
    | { readonly kind: "goes-along"; readonly along: GoingAlong }
    | {
        readonly kind: "connected";
        readonly connections: RefusalCause["connections"];
      };
  readonly answer: (goOn: boolean) => void;
}

/** The last change of a task that is done. */
export interface DoneChange {
  /** The `order` of its press. */
  readonly order: number;
  readonly hostId: string;
  readonly chatId: string;
  readonly place: ChatRolePlace;
}

interface RoleChangeState {
  /** By person, task and chat. */
  readonly changes: ReadonlyMap<string, ChatChange>;
  /**
   * By person and task. `order` is the last press that had a say, also when it
   * left nothing to say: one before it has none any more.
   */
  readonly headings: ReadonlyMap<
    string,
    { readonly order: number; readonly done: DoneChange | null }
  >;
  readonly questions: readonly RoleChangeQuestion[];
}

export const useRoleChangeStore = create<RoleChangeState>(() => ({
  changes: new Map(),
  headings: new Map(),
  questions: [],
}));

export function roleChangeKey(...ids: readonly string[]): string {
  return JSON.stringify(ids);
}

export function putChange(key: string, change: ChatChange | null): void {
  useRoleChangeStore.setState((state) => {
    const changes = new Map(state.changes);
    if (change === null) changes.delete(key);
    else changes.set(key, change);
    return { changes };
  });
}

/** Where a chat stands, to tell whether it has gone elsewhere. */
export function standingOf(chat: ChatProjection): string {
  return JSON.stringify([
    chat.chatKind,
    chat.parentId,
    chat.originThreadId ?? null,
    chat.threadOf ?? null,
    chat.hostId,
  ]);
}

/** Whether `chat` stands where a change was to put it, on the same computer. */
export function isAtPlace(
  chat: ChatProjection,
  { hostId, place }: Pick<RoleChange, "hostId" | "place">,
): boolean {
  if (chat.hostId !== hostId || chat.chatKind !== place.kind) return false;
  switch (place.kind) {
    case "bot":
      return true;
    case "agent":
      return chat.parentId === place.botChatId;
    case "thread":
      return (
        chat.threadOf === place.botChatId &&
        // Directly under its bot a thread has no origin.
        (chat.originThreadId ?? place.botChatId) === place.parentChatId
      );
  }
}

/** What the row of `chat` says. A refusal ends when the chat goes elsewhere. */
export function useChatChange(
  epicId: string,
  chat: ChatProjection,
): ChatChange | null {
  const key = roleChangeKey(useCloudChatViewerId(), epicId, chat.id);
  const change = useRoleChangeStore((state) => state.changes.get(key) ?? null);
  const stands = standingOf(chat);
  const moved =
    change?.kind === "refused" &&
    change.stood !== null &&
    change.stood !== stands
      ? change
      : null;
  useEffect(() => {
    if (
      moved === null ||
      useRoleChangeStore.getState().changes.get(key) !== moved
    )
      return;
    putChange(
      key,
      moved.isListLate ? { ...moved, stood: stands, isListLate: false } : null,
    );
  }, [key, moved, stands]);
  return moved === null || moved.isListLate ? change : null;
}

export function useDoneChange(epicId: string): DoneChange | null {
  const personId = useCloudChatViewerId();
  return useRoleChangeStore(
    (state) =>
      state.headings.get(roleChangeKey(personId, epicId))?.done ?? null,
  );
}

/** Says nothing of `done` any more, also when its chat comes back. */
export function dropDoneChange(epicId: string, done: DoneChange): void {
  const key = roleChangeKey(readCloudChatViewerId(), epicId);
  useRoleChangeStore.setState((state) => {
    const held = state.headings.get(key);
    if (held?.done !== done) return state;
    return {
      headings: new Map(state.headings).set(key, { ...held, done: null }),
    };
  });
}

/** Calls `onDone` with each change of the task that is done from now on. */
export function subscribeDoneChange(
  epicId: string,
  onDone: (done: DoneChange) => void,
): () => void {
  return useRoleChangeStore.subscribe((now, before) => {
    const key = roleChangeKey(readCloudChatViewerId(), epicId);
    const done = now.headings.get(key)?.done ?? null;
    if (done !== null && done.order !== before.headings.get(key)?.done?.order)
      onDone(done);
  });
}
