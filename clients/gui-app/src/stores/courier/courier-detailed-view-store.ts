import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/**
 * The bot chats this device shows in Detailed view, the full transcript, by
 * chat id. A chat absent here shows its conversation. Only the chats switched
 * on are kept, so the record grows with the chats a person opened that way.
 */
interface CourierDetailedViewState {
  readonly detailedChatIds: Readonly<Record<string, true>>;
  readonly setDetailed: (chatId: string, detailed: boolean) => void;
}

const COURIER_DETAILED_VIEW_PERSIST_KEY = persistKey(
  STORE_KEYS.courierDetailedView,
);

function persistedChatIds(persistedState: unknown): Record<string, true> {
  if (persistedState === null || typeof persistedState !== "object") {
    return {};
  }
  const ids: unknown = Reflect.get(persistedState, "detailedChatIds");
  if (ids === null || typeof ids !== "object") return {};
  const kept: Record<string, true> = {};
  for (const [chatId, on] of Object.entries(ids)) {
    if (on === true) kept[chatId] = true;
  }
  return kept;
}

const useCourierDetailedViewStore = create<CourierDetailedViewState>()(
  persist(
    (set) => ({
      detailedChatIds: {},
      setDetailed: (chatId, detailed) => {
        set((state) => {
          if (detailed) {
            return {
              detailedChatIds: { ...state.detailedChatIds, [chatId]: true },
            };
          }
          return {
            detailedChatIds: Object.fromEntries(
              Object.entries(state.detailedChatIds).filter(
                ([id]) => id !== chatId,
              ),
            ),
          };
        });
      },
    }),
    {
      ...basePersistOptions(COURIER_DETAILED_VIEW_PERSIST_KEY),
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ detailedChatIds: state.detailedChatIds }),
      // Hand-edited storage or a record from another build cannot put a
      // non-boolean flag in the store.
      merge: (persistedState, currentState) => ({
        ...currentState,
        detailedChatIds: persistedChatIds(persistedState),
      }),
    },
  ),
);

/** Another window's switch reaches this one live. */
installCrossWindowRehydrate(
  useCourierDetailedViewStore,
  COURIER_DETAILED_VIEW_PERSIST_KEY,
);

/** Whether this chat shows Detailed view on this device. */
export function useCourierDetailedView(chatId: string): boolean {
  return useCourierDetailedViewStore(
    (state) => Object.hasOwn(state.detailedChatIds, chatId),
  );
}

export function setCourierDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  useCourierDetailedViewStore.getState().setDetailed(chatId, detailed);
}
