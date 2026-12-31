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

const PERSIST_KEY = persistKey(STORE_KEYS.jiraRemovalsDismissed);

/**
 * The bots whose "Removed in Jira" a person dismissed. The server keeps saying
 * it until the bot is added again, and nothing names one removal from the next:
 * an entry lasts until the bot's app answers anything else.
 */
interface JiraRemovalsDismissedState {
  readonly bots: readonly string[];
}

const persistedSchema = lazySchema(() =>
  z.object({ bots: z.array(z.string()) }),
);

const useJiraRemovalsDismissedStore = create<JiraRemovalsDismissedState>()(
  persist((): JiraRemovalsDismissedState => ({ bots: [] }), {
    ...basePersistOptions(PERSIST_KEY),
    storage: createJSONStorage(() => settingStorage),
    merge: (persisted, current) => {
      const kept = persistedSchema.safeParse(persisted);
      return kept.success ? { ...current, ...kept.data } : current;
    },
  }),
);

installCrossWindowRehydrate(useJiraRemovalsDismissedStore, PERSIST_KEY);

function keyOf(bot: ConnectorBotKey): string {
  return JSON.stringify([bot.taskId, bot.botChatId]);
}

export function dismissJiraRemoval(bot: ConnectorBotKey): void {
  const key = keyOf(bot);
  useJiraRemovalsDismissedStore.setState((state) =>
    state.bots.includes(key) ? state : { bots: [...state.bots, key] },
  );
}

/** The bot's app answers something else, so a later removal shows. */
export function forgetJiraRemoval(bot: ConnectorBotKey): void {
  const key = keyOf(bot);
  useJiraRemovalsDismissedStore.setState((state) =>
    state.bots.includes(key)
      ? { bots: state.bots.filter((item) => item !== key) }
      : state,
  );
}

export function useJiraRemovalDismissed(bot: ConnectorBotKey): boolean {
  const key = keyOf(bot);
  return useJiraRemovalsDismissedStore(({ bots }) => bots.includes(key));
}
