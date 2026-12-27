import { create } from "zustand";
import type {
  ChangeChatRoleResponse,
  ChatRolePlace,
  PreviewChatRoleChangeResponse,
} from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import {
  readCloudChatViewerId,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The chats of one press, all on one computer, and where they are to go. */
export interface RoleChange {
  readonly epicId: string;
  readonly hostId: string;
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

export interface Refusal extends RefusalCause {
  readonly of: "change" | "undo";
  readonly hostId: string;
}

/** What the row of one chat says of its last press. */
export type ChatChange =
  | { readonly kind: "on-its-way"; readonly press: symbol }
  | RefusedChange;

export interface RefusedChange {
  readonly kind: "refused";
  readonly refusal: Refusal;
  /** Where it was to go, `null` when that was not chosen. */
  readonly place: ChatRolePlace | null;
  /** Where it stood then, `null` while no list can tell. */
  readonly stood: string | null;
}

/** How many chats go along with bots that become workers. */
export type GoingAlong = Pick<
  Extract<ForeseenChange["chats"][number], { readonly status: "can-change" }>,
  "workers" | "threadsToBots" | "archivedThreadsToBots"
>;

/** What the person is asked before a change, or told instead of one. */
export interface RoleChangeQuestion {
  readonly press: symbol;
  readonly change: RoleChange;
  readonly about:
    | { readonly kind: "goes-along"; readonly along: GoingAlong }
    | {
        readonly kind: "connected";
        readonly chatId: string;
        readonly connections: RefusalCause["connections"];
      };
  readonly answer: (goOn: boolean) => void;
}

/** The last change of a task that is done. */
export interface DoneChange {
  /** Counts the presses: an older one never takes the place of a newer. */
  readonly order: number;
  readonly hostId: string;
  readonly chatIds: readonly string[];
  readonly place: ChatRolePlace;
  /** Takes back `chatIds`, without the chats that were there before. */
  readonly undo:
    | (NonNullable<ChangeChatRoleResponse["undo"]> & {
        readonly chatIds: readonly string[];
      })
    | null;
  /** Why its last Undo was refused. */
  readonly undoRefused: Refusal | null;
}

interface RoleChangeState {
  /** By person, task and chat. */
  readonly chats: ReadonlyMap<string, ChatChange>;
  /** The presses that take long and have no end yet. */
  readonly long: readonly symbol[];
  /** By person and task. */
  readonly done: ReadonlyMap<string, DoneChange>;
  readonly questions: readonly RoleChangeQuestion[];
}

export const useRoleChangeStore = create<RoleChangeState>(() => ({
  chats: new Map(),
  long: [],
  done: new Map(),
  questions: [],
}));

export function roleChangeKey(...ids: readonly string[]): string {
  return JSON.stringify(ids);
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

/** What the row of `chat` says, `null` once the chat has gone elsewhere. */
export function useChatChange(
  epicId: string,
  chat: ChatProjection,
): ChatChange | null {
  const personId = useCloudChatViewerId();
  const change = useRoleChangeStore((state) =>
    state.chats.get(roleChangeKey(personId, epicId, chat.id)),
  );
  if (change === undefined) return null;
  return change.kind === "refused" &&
    change.stood !== null &&
    change.stood !== standingOf(chat)
    ? null
    : change;
}

export function useTakesLong(press: symbol): boolean {
  return useRoleChangeStore((state) => state.long.includes(press));
}

export function useDoneChange(epicId: string): DoneChange | null {
  const personId = useCloudChatViewerId();
  return useRoleChangeStore(
    (state) => state.done.get(roleChangeKey(personId, epicId)) ?? null,
  );
}

/** Calls `onDone` with each change of the task that is done from now on. */
export function subscribeDoneChange(
  epicId: string,
  onDone: (done: DoneChange) => void,
): () => void {
  return useRoleChangeStore.subscribe((now, before) => {
    const key = roleChangeKey(readCloudChatViewerId(), epicId);
    const done = now.done.get(key);
    if (done !== undefined && done.order !== before.done.get(key)?.order)
      onDone(done);
  });
}

/** Whether a press of one of the chats is on its way. */
export function useAnyIsChanging(
  epicId: string,
  chatIds: readonly string[],
): boolean {
  const personId = useCloudChatViewerId();
  return useRoleChangeStore(({ chats }) =>
    chatIds.some(
      (id) =>
        chats.get(roleChangeKey(personId, epicId, id))?.kind === "on-its-way",
    ),
  );
}
