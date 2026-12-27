import { create } from "zustand";
import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { choicesOf, samePlace } from "@/lib/chat-choices/chat-places";
import type { RefusalCause } from "@/lib/chat-role-change/role-change-store";

/** The app's own reason: the computer had begun to give the chats their roles. */
export const CAME_LATE = "came-late";

/** The app's own reason: no answer came in time that said how it went. */
export const NO_ANSWER = "no-answer";

/** Why a chat was not chosen as the person wanted, until it is pressed again. */
export interface NotChosen {
  readonly cause: RefusalCause;
  /** What Try again asks for, `null` to take the choice back. */
  readonly wanted: ChatChoicePlace | null;
  /** Its choice then, `null` for none. Another one ends the word. */
  readonly stood: ChatChoicePlace | null;
}

/** What a press has changed of one chat. `null` is no choice. */
export interface ChoiceChange {
  readonly before: ChatChoicePlace | null;
  readonly after: ChatChoicePlace | null;
}

/** The last press that was kept. */
export interface LastPress {
  /** The chats that were pressed, without those that only went along. */
  readonly chatIds: readonly string[];
  /** Of every chat it changed, also of those. */
  readonly changes: ReadonlyMap<string, ChoiceChange>;
}

/** What is known of the choices of one person in one task on one computer. */
export interface TaskChoices {
  /** The last answer of the computer, `null` before the first. */
  readonly newest: ChatChoicesResponse | null;
  /** The chats whose press has no end yet. */
  readonly onTheWay: ReadonlySet<string>;
  readonly notChosen: ReadonlyMap<string, NotChosen>;
  readonly last: LastPress | null;
}

const NOTHING_KNOWN: TaskChoices = {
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

export function useTaskChoices(epicId: string, hostId: string): TaskChoices {
  const key = taskChoicesKey(useCloudChatViewerId(), epicId, hostId);
  return useChatChoicesStore((state) => state.tasks.get(key) ?? NOTHING_KNOWN);
}

/**
 * The last press while each chat it changed is as it left it: another device
 * can have chosen anew since.
 */
export function lastPressOf({ newest, last }: TaskChoices): LastPress | null {
  const choices = choicesOf(newest);
  return last !== null &&
    [...last.changes].every(([chatId, { after }]) =>
      samePlace(choices.get(chatId) ?? null, after),
    )
    ? last
    : null;
}

/** The last press if it can be undone now. */
export function pressToUndo(task: TaskChoices): LastPress | null {
  return task.newest?.kind === "choices" &&
    task.newest.open &&
    task.onTheWay.size === 0
    ? lastPressOf(task)
    : null;
}
