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

/** A press, from its first dots until the list shows its last end. */
export interface ChangeOnItsWay {
  readonly kind: "on-its-way";
  /** Counts the presses: an older one never takes the place of a newer. */
  readonly order: number;
  readonly personId: string;
  readonly epicId: string;
  /** Those that have no end yet, or none that the list shows. */
  readonly chatIds: readonly string[];
  /** Names the change it takes back, `null` when it makes one. */
  readonly undoId: string | null;
  /** When its request went out first, `null` until then. */
  readonly sentAt: number | null;
}

export interface RefusedChange {
  readonly kind: "refused";
  readonly refusal: Refusal;
  /** Where it was to go, `null` when that was not chosen. */
  readonly place: ChatRolePlace | null;
  /** Where it stood then, `null` when no list could tell. */
  readonly stood: string | null;
}

/** What the row of one chat says of its last press. */
export type ChatChange = ChangeOnItsWay | RefusedChange;

/** How many chats go along with bots that become workers. */
export type GoingAlong = Pick<
  Extract<ForeseenChange["chats"][number], { readonly status: "can-change" }>,
  "workers" | "threadsToBots" | "archivedThreadsToBots"
>;

/** What the person is asked before a change, or told instead of one. */
export interface RoleChangeQuestion {
  /** The `order` of the press that asks. */
  readonly press: number;
  readonly change: RoleChange;
  readonly about:
    | {
        readonly kind: "goes-along";
        /** The bots that become workers. */
        readonly botIds: readonly string[];
        readonly along: GoingAlong;
      }
    | {
        readonly kind: "connected";
        readonly chatId: string;
        readonly connections: RefusalCause["connections"];
      };
  readonly answer: (goOn: boolean) => void;
}

/** The last change of a task that is done. */
export interface DoneChange {
  /** The `order` of its press. */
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
  readonly onTheirWay: readonly ChangeOnItsWay[];
  /** By person, task and chat. */
  readonly refused: ReadonlyMap<string, RefusedChange>;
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
  onTheirWay: [],
  refused: new Map(),
  headings: new Map(),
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

/** Whether `chat` stands where a change was to put it. */
export function isAtPlace(chat: ChatProjection, place: ChatRolePlace): boolean {
  return (
    chat.chatKind === place.kind &&
    (place.kind === "bot" || chat.parentId === place.botChatId)
  );
}

/** The press that has one of the chats, or takes back the same change. */
export function pressHolding(
  { onTheirWay }: RoleChangeState,
  sought: Pick<ChangeOnItsWay, "personId" | "epicId" | "chatIds" | "undoId">,
): ChangeOnItsWay | null {
  return (
    onTheirWay.find(
      (press) =>
        press.personId === sought.personId &&
        press.epicId === sought.epicId &&
        ((sought.undoId !== null && press.undoId === sought.undoId) ||
          press.chatIds.some((id) => sought.chatIds.includes(id))),
    ) ?? null
  );
}

/** What the row of `chat` says, `null` once the chat has gone elsewhere. */
export function useChatChange(
  epicId: string,
  chat: ChatProjection,
): ChatChange | null {
  const personId = useCloudChatViewerId();
  const press = useRoleChangeStore((state) =>
    pressHolding(state, {
      personId,
      epicId,
      chatIds: [chat.id],
      undoId: null,
    }),
  );
  const refused = useRoleChangeStore((state) =>
    state.refused.get(roleChangeKey(personId, epicId, chat.id)),
  );
  if (press !== null) return press;
  return refused === undefined ||
    (refused.stood !== null && refused.stood !== standingOf(chat))
    ? null
    : refused;
}

export function useDoneChange(epicId: string): DoneChange | null {
  const personId = useCloudChatViewerId();
  return useRoleChangeStore(
    (state) =>
      state.headings.get(roleChangeKey(personId, epicId))?.done ?? null,
  );
}

/** Says nothing of `done` any more, also when its chats come back. */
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

/** Whether a press has one of the chats of `done`, or takes it back. */
export function useIsHeld(epicId: string, done: DoneChange): boolean {
  const personId = useCloudChatViewerId();
  return useRoleChangeStore(
    (state) =>
      pressHolding(state, {
        personId,
        epicId,
        chatIds: done.chatIds,
        undoId: done.undo?.undoId ?? null,
      }) !== null,
  );
}
