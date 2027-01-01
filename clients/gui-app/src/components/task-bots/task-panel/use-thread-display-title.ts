import { useShallow } from "zustand/react/shallow";
import {
  useMaybeEpicStore,
  useMaybeEpicStoreWhen,
} from "@/hooks/use-epic-store";
import type { BotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
import { displayTitle } from "@/lib/display-title";
import { SORT_FIELD } from "@/lib/epic-sort";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  ArchivedTaskBot,
  TaskBotSummary,
  TaskChatRow,
} from "./task-bots-model";

/** The linked titles threads show, by chat id; a thread showing its own has none. */
export type LinkedThreadTitles = Readonly<Record<string, string>>;

const NO_LINKED_TITLES: LinkedThreadTitles = {};

/**
 * The linked conversation's title a thread shows in place of its own: the
 * task holds that chat for the thread's computer and owner, and the person
 * has not renamed it. Empty when the thread shows its own title.
 */
function linkedThreadTitle(state: OpenEpicState, thread: TaskChatRow): string {
  if (!Object.hasOwn(state.chats.byId, thread.id)) return "";
  const chat = state.chats.byId[thread.id];
  if (
    thread.hostId === null ||
    chat.hostId !== thread.hostId ||
    chat.userId !== thread.userId ||
    chat.isTitleEditedByUser
  )
    return "";
  return chat.external?.title.trim() ?? "";
}

/** The name a thread shows: its linked title where it has one. */
function shownThreadTitle(thread: TaskChatRow, linked: string): string {
  return displayTitle(linked || thread.title, "thread");
}

/** A thread row's name, the same one its chip and header show. */
export function useThreadDisplayTitle(thread: TaskChatRow): string {
  return shownThreadTitle(
    thread,
    useMaybeEpicStore((state) => linkedThreadTitle(state, thread), ""),
  );
}

/**
 * The linked titles of the list's threads while it is sorted by name, so the
 * sort reads the name each row shows ({@link sortedThreadTitle}). Empty under
 * any other ordering, which reads no title, and while the task's session is
 * not open: no chat is held then, so no thread has a linked title.
 */
export function useLinkedThreadTitles(
  bots: ReadonlyArray<TaskBotSummary>,
  archived: ReadonlyArray<ArchivedTaskBot>,
  ordering: BotsOrdering,
): LinkedThreadTitles {
  return useMaybeEpicStoreWhen(
    useShallow((state) => {
      const titles: Record<string, string> = {};
      const read = (thread: TaskChatRow) => {
        const linked = linkedThreadTitle(state, thread);
        if (linked !== "") titles[thread.id] = linked;
      };
      for (const bot of bots) {
        for (const thread of bot.threads) read(thread.chat);
        bot.archivedThreads.forEach(read);
      }
      for (const bot of archived) bot.threads.forEach(read);
      return titles;
    }),
    NO_LINKED_TITLES,
    ordering?.field === SORT_FIELD.Name,
  );
}

/** The name a sort by name reads for a thread: the one its row shows. */
export function sortedThreadTitle(
  thread: TaskChatRow,
  linked: LinkedThreadTitles,
): string {
  return shownThreadTitle(
    thread,
    Object.hasOwn(linked, thread.id) ? linked[thread.id] : "",
  );
}
