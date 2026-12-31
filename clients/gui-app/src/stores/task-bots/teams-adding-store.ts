import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { settingStorage } from "@/lib/persist/setting-storage";

const TEAMS_ADDING_PERSIST_KEY = persistKey(STORE_KEYS.teamsAdding);

/**
 * The bot somebody is adding to Teams, by environment. Connecting Teams is for
 * the whole environment, so this is what says whose row shows it and which bot
 * goes on afterwards. An administrator can take days, so it is kept.
 */
interface TeamsAddingState {
  readonly adding: Readonly<Record<string, string>>;
}

const persistedSchema = lazySchema(() =>
  z.object({ adding: z.record(z.string(), z.string()) }),
);

const useTeamsAddingStore = create<TeamsAddingState>()(
  persist((): TeamsAddingState => ({ adding: {} }), {
    ...basePersistOptions(TEAMS_ADDING_PERSIST_KEY),
    storage: createJSONStorage(() => settingStorage),
    merge: (persisted, current) => {
      const kept = persistedSchema.safeParse(persisted);
      return kept.success ? { ...current, ...kept.data } : current;
    },
  }),
);

/** A press in another window shows on the bot's row here too. */
installCrossWindowRehydrate(useTeamsAddingStore, TEAMS_ADDING_PERSIST_KEY);

function keyOf(bot: ConnectorBotKey): string {
  return JSON.stringify([bot.taskId, bot.botChatId]);
}

/** `bot` goes on once Teams is connected. It takes any other bot's place. */
export function beginTeamsAdding(
  environmentId: string,
  bot: ConnectorBotKey,
): void {
  useTeamsAddingStore.setState(({ adding }) => ({
    adding: { ...adding, [environmentId]: keyOf(bot) },
  }));
}

/** Ends it for `bot` alone: another bot can have taken its place since. */
export function endTeamsAdding(
  environmentId: string,
  bot: ConnectorBotKey,
): void {
  useTeamsAddingStore.setState((state) =>
    state.adding[environmentId] === keyOf(bot)
      ? {
          adding: Object.fromEntries(
            Object.entries(state.adding).filter(
              ([environment]) => environment !== environmentId,
            ),
          ),
        }
      : state,
  );
}

/** Ends it for whichever bot was waiting on this environment's connection. */
export function clearTeamsAdding(environmentId: string): void {
  useTeamsAddingStore.setState((state) =>
    Object.hasOwn(state.adding, environmentId)
      ? {
          adding: Object.fromEntries(
            Object.entries(state.adding).filter(
              ([environment]) => environment !== environmentId,
            ),
          ),
        }
      : state,
  );
}

export function useTeamsAdding(
  environmentId: string | null,
  bot: ConnectorBotKey,
): boolean {
  return useTeamsAddingStore(
    ({ adding }) =>
      environmentId !== null && adding[environmentId] === keyOf(bot),
  );
}
