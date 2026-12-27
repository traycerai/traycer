import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { retainRows } from "@/lib/retain-rows";
import { changedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

export type BotAndThreadReader = (
  state: Pick<OpenEpicState, "chats">,
) => readonly ChatProjection[];

/**
 * Reads every chat only when the list's ids change, or when a change does not
 * name its rows. Any other change is read by the rows it names: which role a
 * chat has rests on its own record and on the list's ids alone.
 */
export function makeBotAndThreadReader(
  unstated: "infer" | "keep",
): BotAndThreadReader {
  let previous: ChatsSlice | undefined;
  let placeById: ReadonlyMap<string, number> = new Map();
  let census = censusOf({ chatIds: [], uncheckedChatIds: [] });
  let ids: ReadonlySet<string> = new Set();
  let records: readonly ChatProjection[] = [];
  return ({ chats }) => {
    if (chats === previous) return records;
    const changed =
      previous?.allIds === chats.allIds
        ? changedRows(previous.byId, chats.byId)
        : null;
    if (previous?.allIds !== chats.allIds) {
      placeById = new Map(chats.allIds.map((id, place) => [id, place]));
      // Without the chats no computer could check: they say whether a bot's
      // role is settled, never that a chat is a worker.
      if (unstated === "infer") {
        census = censusOf({ chatIds: chats.allIds, uncheckedChatIds: [] });
      }
    }
    previous = chats;
    const isWorker = (id: string): boolean => {
      const chat = chats.byId[id];
      return unstated === "keep"
        ? chat.chatKind === "agent"
        : classifyTaskChat(classifiableChat(chat), census) === "agent";
    };
    if (changed === null) {
      ids = new Set(chats.allIds.filter((id) => !isWorker(id)));
    } else {
      const members = new Set(ids);
      for (const id of changed) {
        if (isWorker(id)) members.delete(id);
        else members.add(id);
      }
      if (changed.every((id) => !ids.has(id) && !members.has(id))) {
        return records;
      }
      const placeOf = (id: string): number => placeById.get(id) ?? 0;
      ids = new Set(
        Array.from(members).sort(
          (left, right) => placeOf(left) - placeOf(right),
        ),
      );
    }
    records = retainRows(
      records,
      Array.from(ids, (id) => chats.byId[id]),
    );
    return records;
  };
}
