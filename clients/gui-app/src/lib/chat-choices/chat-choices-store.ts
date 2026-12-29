import { create } from "zustand";
import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { samePlace, type Choices } from "@/lib/chat-choices/chat-places";
import type { RefusalCause } from "@/lib/chat-role-change/role-change-store";

/** The app's own reason: the computer had begun to give the chats their roles. */
export const CAME_LATE = "came-late";

/** The app's own reason: no answer came in time that said how it went. */
export const NO_ANSWER = "no-answer";

export type ChoicesList = Extract<
  ChatChoicesResponse,
  { readonly kind: "choices" }
>;

/** The app's own reason: the computer refused another chat of the same list. */
export const OTHER_REFUSED = "other-refused";

/** Why a chat was not chosen as the person wanted, until it is pressed again. */
export interface NotChosen {
  readonly cause: RefusalCause;
  /** What Try again asks for, `null` to take the choice back. */
  readonly wanted: ChatChoicePlace | null;
  /** Its choice then, `null` for none. Another one ends the word. */
  readonly stood: ChatChoicePlace | null;
}

/** The last press that was kept, while the list is the one it made. */
export interface LastPress {
  /** The chats that were pressed, without those that only went along. */
  readonly chatIds: readonly string[];
  /** All that was chosen before it. Undo puts back exactly that. */
  readonly before: Choices;
  readonly made: ChoicesList;
}

/** What is known of the choices of one person in one task on one computer. */
export interface TaskChoices {
  /** The last answer of the computer, `null` before the first. */
  readonly newest: ChatChoicesResponse | null;
  /** The chats whose press has no end yet. No other is taken until it has. */
  readonly onTheWay: ReadonlySet<string>;
  readonly notChosen: ReadonlyMap<string, NotChosen>;
  readonly last: LastPress | null;
}

export const NOTHING_KNOWN: TaskChoices = {
  newest: null,
  onTheWay: new Set(),
  notChosen: new Map(),
  last: null,
};

/** By person, task and computer. */
export const useChatChoicesStore = create<{
  readonly tasks: ReadonlyMap<string, TaskChoices>;
}>(() => ({ tasks: new Map() }));

export function taskChoicesKey(
  personId: string,
  epicId: string,
  hostId: string,
): string {
  return JSON.stringify([personId, epicId, hostId]);
}

export function readTaskChoices(key: string): TaskChoices {
  return useChatChoicesStore.getState().tasks.get(key) ?? NOTHING_KNOWN;
}

export function changeTaskChoices(
  key: string,
  change: (task: TaskChoices) => Partial<TaskChoices>,
): void {
  useChatChoicesStore.setState(({ tasks }) => {
    const task = tasks.get(key) ?? NOTHING_KNOWN;
    return { tasks: new Map(tasks).set(key, { ...task, ...change(task) }) };
  });
}

/** For a task that is gone, or a person who has left. */
export function forgetTaskChoices(key: string): void {
  useChatChoicesStore.setState(({ tasks }) => {
    const others = new Map(tasks);
    others.delete(key);
    return { tasks: others };
  });
}

export function useTaskChoices(epicId: string, hostId: string): TaskChoices {
  const key = taskChoicesKey(useCloudChatViewerId(), epicId, hostId);
  return useChatChoicesStore((state) => state.tasks.get(key) ?? NOTHING_KNOWN);
}

/**
 * Whether the computer refused `place` where it is chosen already, such as a
 * worker of a bot that was archived since. Its list has it until the next press.
 */
export function isRefused(
  { notChosen }: Pick<TaskChoices, "notChosen">,
  chatId: string,
  place: ChatChoicePlace,
): boolean {
  const word = notChosen.get(chatId);
  return (
    word !== undefined &&
    samePlace(word.wanted, place) &&
    samePlace(word.stood, place)
  );
}

/** The last press if it can be undone now. */
export function pressToUndo({
  last,
  newest,
  onTheWay,
}: TaskChoices): LastPress | null {
  const isOpen = newest?.kind === "choices" && newest.open;
  return isOpen && onTheWay.size === 0 ? last : null;
}
