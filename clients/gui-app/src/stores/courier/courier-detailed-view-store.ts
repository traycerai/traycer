import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/**
 * How this device shows each bot chat: the person's own choice of the
 * Detailed view (the full transcript) or the conversation, by chat id, and
 * when this device first ran a build with this rule (`botsSince`). A chat
 * the person never chose for shows its conversation, unless it is a bot made
 * before that time: an old chat the update labelled, whose old answers only
 * the Detailed view shows. Only chosen chats are kept, so the record grows
 * with the chats a person switched.
 */
interface CourierDetailedViewState {
  readonly detailedChatIds: Readonly<Record<string, true>>;
  readonly conversationChatIds: Readonly<Record<string, true>>;
  /**
   * When this device first ran this build, in its own clock: written once,
   * right after the first load, and never moved later. `null` only before it.
   */
  readonly botsSince: number | null;
  readonly setDetailed: (chatId: string, detailed: boolean) => void;
}

const COURIER_DETAILED_VIEW_PERSIST_KEY = persistKey(
  STORE_KEYS.courierDetailedView,
);

function persistedChatIds(
  persistedState: unknown,
  field: "detailedChatIds" | "conversationChatIds",
): Record<string, true> {
  if (persistedState === null || typeof persistedState !== "object") {
    return {};
  }
  const ids: unknown = Reflect.get(persistedState, field);
  if (ids === null || typeof ids !== "object") return {};
  const kept: Record<string, true> = {};
  for (const [chatId, on] of Object.entries(ids)) {
    if (on === true) kept[chatId] = true;
  }
  return kept;
}

function persistedBotsSince(persistedState: unknown): number | null {
  if (persistedState === null || typeof persistedState !== "object") {
    return null;
  }
  const time: unknown = Reflect.get(persistedState, "botsSince");
  return typeof time === "number" && Number.isFinite(time) ? time : null;
}

/** The earlier of two times; another window's never moves this one later. */
function earliest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function without(
  ids: Readonly<Record<string, true>>,
  chatId: string,
): Record<string, true> {
  return Object.fromEntries(
    Object.entries(ids).filter(([id]) => id !== chatId),
  );
}

const useCourierDetailedViewStore = create<CourierDetailedViewState>()(
  persist(
    (set) => ({
      detailedChatIds: {},
      conversationChatIds: {},
      botsSince: null,
      setDetailed: (chatId, detailed) => {
        set((state) =>
          detailed
            ? {
                detailedChatIds: { ...state.detailedChatIds, [chatId]: true },
                conversationChatIds: without(state.conversationChatIds, chatId),
              }
            : {
                detailedChatIds: without(state.detailedChatIds, chatId),
                conversationChatIds: {
                  ...state.conversationChatIds,
                  [chatId]: true,
                },
              },
        );
      },
    }),
    {
      ...basePersistOptions(COURIER_DETAILED_VIEW_PERSIST_KEY),
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        detailedChatIds: state.detailedChatIds,
        conversationChatIds: state.conversationChatIds,
        botsSince: state.botsSince,
      }),
      // Hand-edited storage or a record from another build cannot put a
      // non-boolean flag in the store. Another window's record never moves
      // this device's time later.
      merge: (persistedState, currentState) => ({
        ...currentState,
        detailedChatIds: persistedChatIds(persistedState, "detailedChatIds"),
        conversationChatIds: persistedChatIds(
          persistedState,
          "conversationChatIds",
        ),
        botsSince: earliest(
          persistedBotsSince(persistedState),
          currentState.botsSince,
        ),
      }),
    },
  ),
);

/**
 * The device's time, written to storage the moment it is set, so a reload
 * reads it rather than setting it again.
 */
function recordBotsSinceOnce(): void {
  if (useCourierDetailedViewStore.getState().botsSince !== null) return;
  useCourierDetailedViewStore.setState({ botsSince: Date.now() });
}

if (useCourierDetailedViewStore.persist.hasHydrated()) {
  recordBotsSinceOnce();
} else {
  useCourierDetailedViewStore.persist.onFinishHydration(recordBotsSinceOnce);
}

// A Clear in another window removes the record and puts this store back on
// its defaults (`installCrossWindowRehydrate`): the cleared device starts a
// new time at once, as a reload would.
useCourierDetailedViewStore.subscribe((state) => {
  if (state.botsSince === null) recordBotsSinceOnce();
});

/** Another window's switch reaches this one live. */
installCrossWindowRehydrate(
  useCourierDetailedViewStore,
  COURIER_DETAILED_VIEW_PERSIST_KEY,
);

function viewChoiceOf(
  state: CourierDetailedViewState,
  chatId: string,
): "detailed" | "conversation" | null {
  if (Object.hasOwn(state.detailedChatIds, chatId)) return "detailed";
  if (Object.hasOwn(state.conversationChatIds, chatId)) return "conversation";
  return null;
}

/**
 * What decides a chat's view when the person made no choice for it:
 * - `old`: its host recorded an old conversation in it, which the chat itself
 *   draws in full before the person writes again and folds after;
 * - `made-before`: its host stated nothing, and it is a bot of the open task
 *   made before this device first ran this build, whose old answers only the
 *   Detailed view shows;
 * - `none`: anything else, a chat its host says never folds included.
 */
type ViewDefault = "old" | "made-before" | "none";

/**
 * Whether this chat shows the Detailed view on this device. The person's
 * choice of it always wins. A chat with an old conversation is otherwise drawn
 * as its host recorded it, so a stored choice of the conversation view does
 * not hide its old answers; any other chat follows the person's choice, else
 * its default.
 */
export function useCourierDetailedView(chatId: string): boolean {
  const choice = useCourierDetailedViewStore((state) =>
    viewChoiceOf(state, chatId),
  );
  const botsSince = useCourierDetailedViewStore((state) => state.botsSince);
  const viewDefault = useMaybeEpicStore<ViewDefault>((s) => {
    if (!Object.hasOwn(s.chats.byId, chatId)) return "none";
    const chat = s.chats.byId[chatId];
    if (chat.oldHistory !== undefined) {
      return chat.oldHistory.state === "never" ? "none" : "old";
    }
    return botsSince !== null &&
      chat.chatKind === "bot" &&
      chat.createdAt < botsSince
      ? "made-before"
      : "none";
  }, "none");
  if (choice === "detailed") return true;
  if (viewDefault === "old" || choice === "conversation") return false;
  return viewDefault === "made-before";
}

export function setCourierDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  useCourierDetailedViewStore.getState().setDetailed(chatId, detailed);
}
