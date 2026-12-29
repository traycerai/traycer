import { create } from "zustand";

/** How long a rename may take to reach the bot's mention names. */
const RENAME_SETTLES_WITHIN_MS = 15_000;

export interface BotRename {
  readonly title: string;
  readonly at: number;
}

interface BotRenameStore {
  readonly renames: ReadonlyMap<string, BotRename>;
  /** The bot's rows in a service that were given another name since, by id. */
  readonly namedSince: ReadonlyMap<string, BotRename>;
  readonly note: (taskId: string, chatId: string, title: string) => void;
  readonly noteRowName: (rowId: string, rename: BotRename) => void;
}

function renameKey(taskId: string, chatId: string): string {
  return JSON.stringify([taskId, chatId]);
}

/**
 * The renames made in this window that the mention names may not show yet. It
 * outlives the bot's settings: Save closes them, and they can be opened again
 * before the server has the new name.
 */
export const useBotRenameStore = create<BotRenameStore>()((set) => ({
  renames: new Map(),
  namedSince: new Map(),
  noteRowName: (rowId, rename) =>
    set((state) => ({
      namedSince: new Map(state.namedSince).set(rowId, rename),
    })),
  note: (taskId, chatId, title) => {
    const key = renameKey(taskId, chatId);
    const rename: BotRename = { title, at: Date.now() };
    set((state) => ({ renames: new Map(state.renames).set(key, rename) }));
    window.setTimeout(() => {
      set((state) => {
        const namedSince = new Map(
          [...state.namedSince].filter(([, over]) => over !== rename),
        );
        if (state.renames.get(key) !== rename) return { namedSince };
        const renames = new Map(state.renames);
        renames.delete(key);
        return { renames, namedSince };
      });
    }, RENAME_SETTLES_WITHIN_MS);
  },
}));

/** The bot's rename while its mention names may still be the old ones. */
export function useRecentBotRename(
  taskId: string,
  chatId: string,
): BotRename | null {
  return useBotRenameStore(
    (state) => state.renames.get(renameKey(taskId, chatId)) ?? null,
  );
}
