import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useReservedChatDetailedView } from "@/stores/home/pending-task";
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
 *
 * A write changes only its own chat, against the record as stored now: two
 * windows that write before either hears of the other keep both choices. A
 * write the storage refuses (full, blocked) still applies in this window and
 * never throws into what made it, and its pick stays over what is stored
 * until a later write lands (`unsavedPicks`).
 */
interface CourierDetailedViewState {
  readonly detailedChatIds: Readonly<Record<string, true>>;
  readonly conversationChatIds: Readonly<Record<string, true>>;
  /**
   * When this device first ran this build, in its own clock: written once,
   * right after the first load, and never moved later. `null` only before it.
   */
  readonly botsSince: number | null;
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

/**
 * Local Storage for these records, best effort: a write the browser refuses
 * leaves this window's state as it is and throws nowhere.
 */
const bestEffortLocalStorage = {
  getItem: (name: string): string | null => {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem: (name: string, value: string): void => {
    try {
      localStorage.setItem(name, value);
    } catch {
      // Kept in this window only.
    }
  },
  removeItem: (name: string): void => {
    try {
      localStorage.removeItem(name);
    } catch {
      // Nothing stored to remove.
    }
  },
};

type ViewChoice = "detailed" | "conversation";

/**
 * This window's chat picks that storage has not taken yet: a write that
 * carried them was refused. Each keeps what was stored for its chat when it
 * was made. Every later write and every re-read of the stored record lays
 * them over what is stored, so a stale stored choice never replaces one the
 * person made here, until the record answers for that chat: holding the pick
 * confirms it, and holding anything else that was not there when it was made
 * is another window's later choice, which wins. Either retires the pick. A
 * write that lands carries all of them, because the store always holds them,
 * and so retires them all.
 */
interface UnsavedPick {
  readonly choice: ViewChoice;
  readonly storedThen: ViewChoice | null;
}

const unsavedPicks = new Map<string, UnsavedPick>();

type ChatChoices = Pick<
  CourierDetailedViewState,
  "detailedChatIds" | "conversationChatIds"
>;

function withChoice(
  choices: ChatChoices,
  chatId: string,
  choice: ViewChoice,
): ChatChoices {
  return choice === "detailed"
    ? {
        detailedChatIds: { ...choices.detailedChatIds, [chatId]: true },
        conversationChatIds: without(choices.conversationChatIds, chatId),
      }
    : {
        detailedChatIds: without(choices.detailedChatIds, chatId),
        conversationChatIds: { ...choices.conversationChatIds, [chatId]: true },
      };
}

function storedChoices(stored: unknown): ChatChoices {
  return {
    detailedChatIds: persistedChatIds(stored, "detailedChatIds"),
    conversationChatIds: persistedChatIds(stored, "conversationChatIds"),
  };
}

/**
 * The stored choices with this window's unsaved picks laid over them, each
 * pick the record has confirmed or overtaken retired first.
 */
function withUnsavedPicks(stored: unknown): ChatChoices {
  const storedNow = storedChoices(stored);
  let choices = storedNow;
  for (const [chatId, pick] of unsavedPicks) {
    const answer = viewChoiceOf(storedNow, chatId);
    if (answer === pick.choice || answer !== pick.storedThen) {
      unsavedPicks.delete(chatId);
      continue;
    }
    choices = withChoice(choices, chatId, pick.choice);
  }
  return choices;
}

/** The chat record's storage: a write that lands retires the unsaved picks. */
const chatViewStorage = {
  ...bestEffortLocalStorage,
  setItem: (name: string, value: string): void => {
    try {
      localStorage.setItem(name, value);
      unsavedPicks.clear();
    } catch {
      // The picks stay unsaved, in this window only.
    }
  },
};

/** The record as stored now, or `null` when it cannot be read. */
function storedRecord(name: string): unknown {
  const raw = bestEffortLocalStorage.getItem(name);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    return Reflect.get(parsed, "state");
  } catch {
    return null;
  }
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
    (): CourierDetailedViewState => ({
      detailedChatIds: {},
      conversationChatIds: {},
      botsSince: null,
    }),
    {
      ...basePersistOptions(COURIER_DETAILED_VIEW_PERSIST_KEY),
      storage: createJSONStorage(() => chatViewStorage),
      partialize: (state) => ({
        detailedChatIds: state.detailedChatIds,
        conversationChatIds: state.conversationChatIds,
        botsSince: state.botsSince,
      }),
      // Hand-edited storage or a record from another build cannot put a
      // non-boolean flag in the store. This window's unsaved picks stay over
      // what is stored. Another window's record never moves this device's
      // time later.
      merge: (persistedState, currentState): CourierDetailedViewState => ({
        ...currentState,
        ...withUnsavedPicks(persistedState),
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

/**
 * Record `chatId`'s view against the record as stored now, so another
 * window's choices that this one has not heard of yet are kept. With
 * `onlyIfUnchosen`, a chat that already has a choice keeps it.
 */
function writeChatView(
  chatId: string,
  detailed: boolean,
  onlyIfUnchosen: boolean,
): void {
  const held = useCourierDetailedViewStore.getState();
  const stored = storedRecord(COURIER_DETAILED_VIEW_PERSIST_KEY);
  const fresh: ChatChoices = stored === null ? held : withUnsavedPicks(stored);
  if (
    onlyIfUnchosen &&
    (viewChoiceOf(fresh, chatId) !== null ||
      viewChoiceOf(held, chatId) !== null)
  ) {
    return;
  }
  const choice: ViewChoice = detailed ? "detailed" : "conversation";
  // Unsaved until the write below lands, which retires it.
  unsavedPicks.set(chatId, {
    choice,
    storedThen:
      stored === null ? null : viewChoiceOf(storedChoices(stored), chatId),
  });
  useCourierDetailedViewStore.setState({
    ...withChoice(fresh, chatId, choice),
    botsSince:
      stored === null
        ? held.botsSince
        : earliest(persistedBotsSince(stored), held.botsSince),
  });
}

/**
 * The view this device last picked for a bot before its first message, on
 * the New task screen or in an empty new bot. Its own record, so it and a
 * chat's choice never overwrite each other.
 */
const COURIER_NEW_BOTS_VIEW_PERSIST_KEY = persistKey(
  STORE_KEYS.courierNewBotsView,
);

interface NewBotsViewState {
  readonly detailed: boolean;
}

const useNewBotsViewStore = create<NewBotsViewState>()(
  persist((): NewBotsViewState => ({ detailed: false }), {
    ...basePersistOptions(COURIER_NEW_BOTS_VIEW_PERSIST_KEY),
    storage: createJSONStorage(() => bestEffortLocalStorage),
    merge: (persistedState, currentState): NewBotsViewState => ({
      ...currentState,
      detailed:
        persistedState !== null &&
        typeof persistedState === "object" &&
        Reflect.get(persistedState, "detailed") === true,
    }),
  }),
);

installCrossWindowRehydrate(
  useNewBotsViewStore,
  COURIER_NEW_BOTS_VIEW_PERSIST_KEY,
);

function viewChoiceOf(
  state: Pick<
    CourierDetailedViewState,
    "detailedChatIds" | "conversationChatIds"
  >,
  chatId: string,
): "detailed" | "conversation" | null {
  if (Object.hasOwn(state.detailedChatIds, chatId)) return "detailed";
  if (Object.hasOwn(state.conversationChatIds, chatId)) return "conversation";
  return null;
}

/**
 * Whether this chat shows the Detailed view on this device: the person's own
 * choice when they made one, else for a bot of the open task made before this
 * device first ran this build, whose old answers only the Detailed view shows.
 * That default is only for a chat whose host stated nothing about its old
 * conversation: a chat with one draws it classic itself (`old-history-cut.ts`),
 * and one its host says never folds is a new chat.
 */
export function useCourierDetailedView(chatId: string): boolean {
  const choice = useCourierDetailedViewStore((state) =>
    viewChoiceOf(state, chatId),
  );
  const botsSince = useCourierDetailedViewStore((state) => state.botsSince);
  const madeBefore = useMaybeEpicStore((s) => {
    if (botsSince === null || !Object.hasOwn(s.chats.byId, chatId)) {
      return false;
    }
    const chat = s.chats.byId[chatId];
    return (
      chat.oldHistory === undefined &&
      chat.chatKind === "bot" &&
      chat.createdAt < botsSince
    );
  }, false);
  const reserved = useReservedChatDetailedView(chatId);
  return choice === null ? (reserved ?? madeBefore) : choice === "detailed";
}

export function setCourierDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  writeChatView(chatId, detailed, false);
}

/** Whether a bot made from here on starts in Detailed view on this device. */
export function useNewBotsDetailedView(): boolean {
  return useNewBotsViewStore((state) => state.detailed);
}

/**
 * The same, read once: what a New task Send or an Add a bot press takes with
 * it, so a pick made while that create waits applies to the next one.
 */
export function readNewBotsDetailedView(): boolean {
  return useNewBotsViewStore.getState().detailed;
}

export function setNewBotsDetailedView(detailed: boolean): void {
  useNewBotsViewStore.setState({ detailed });
}

/**
 * A pick in a bot nothing has been written in yet: that bot switches, and
 * the bots made after it start in the same view.
 */
export function setUnwrittenBotDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  setCourierDetailedView(chatId, detailed);
  setNewBotsDetailedView(detailed);
}

/**
 * Start the bot `chatId`, which the person is making now, in the view read at
 * their press. Called once, by the call that makes it, before the chat
 * exists. A chat that already has a choice keeps it, and the conversation,
 * which a chat with no choice shows, writes nothing.
 */
export function startNewBotInView(chatId: string, detailed: boolean): void {
  if (detailed) writeChatView(chatId, true, true);
}
