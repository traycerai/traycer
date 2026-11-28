import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

interface BotSlackRecord {
  /** Chat ids of the bots whose Slack connection was asked for. */
  readonly wanted: Readonly<Record<string, true>>;
}

interface BotSlackState extends BotSlackRecord {
  readonly markWanted: (chatId: string) => void;
}

const BOT_SLACK_PERSIST_KEY = persistKey(STORE_KEYS.taskBotSlackWanted);

function persistedRecord(persistedState: unknown): BotSlackRecord {
  if (typeof persistedState !== "object" || persistedState === null) {
    return { wanted: {} };
  }
  const wanted: unknown = Reflect.get(persistedState, "wanted");
  if (typeof wanted !== "object" || wanted === null) return { wanted: {} };
  const kept: Record<string, true> = {};
  for (const [chatId, value] of Object.entries(wanted)) {
    if (value === true) kept[chatId] = true;
  }
  return { wanted: kept };
}

/**
 * The bots whose Slack connection the person asked for, on this device.
 * Kept until connecting Slack exists, so the bot's settings can say the
 * request was saved.
 */
export const useBotSlackStore = create<BotSlackState>()(
  persist(
    (set) => ({
      wanted: {},
      markWanted: (chatId) => {
        set((state) => ({ wanted: { ...state.wanted, [chatId]: true } }));
      },
    }),
    {
      ...basePersistOptions(BOT_SLACK_PERSIST_KEY),
      storage: createJSONStorage(() => localStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...persistedRecord(persistedState),
      }),
      partialize: (state): BotSlackRecord => ({ wanted: state.wanted }),
    },
  ),
);

installCrossWindowRehydrate(useBotSlackStore, BOT_SLACK_PERSIST_KEY);
