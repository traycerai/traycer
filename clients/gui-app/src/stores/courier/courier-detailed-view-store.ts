import { useStoreWhen } from "@/hooks/use-store-when";
import { use, useCallback, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ChatHistoryFact } from "@traycer/protocol/host/epic/chat-records";
import {
  PublishedCloudChatHistoryContext,
  useResolvedChatHistoryFact,
} from "@/components/courier/chat-history-fact";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/**
 * How this device shows each bot chat and thread: the person's own choice of
 * the Detailed view (the full transcript) or the conversation, by chat id. A
 * chat the person never chose for shows this device's default view
 * (`useDefaultDetailedView`), on every open. The conversation draws an old
 * chat's earlier part classic (`old-history-cut.ts`): whole until the person
 * writes again, folded from then on. `pending` and `unavailable` histories
 * select neither view. Only chosen chats are kept, so the record grows with
 * the chats a person switched. Builds before the default covered every chat
 * also wrote Detailed here for a bot made while new bots started in it; such
 * an entry reads as the person's own choice.
 *
 * A write changes only its own chat, against the record as stored now: two
 * windows that write before either hears of the other keep both choices. A
 * write the storage refuses (full, blocked) still applies in this window and
 * never throws into what made it, and its pick stays over what is stored
 * until a later write lands (`unsavedPicks`).
 */
interface CourierDetailedViewState {
  /** Local intent only. Storage rehydration must not animate another window. */
  readonly pick?: { readonly chatId: string; readonly choice: ViewChoice };
  readonly detailedChatIds: Readonly<Record<string, true>>;
  readonly conversationChatIds: Readonly<Record<string, true>>;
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
    }),
    {
      ...basePersistOptions(COURIER_DETAILED_VIEW_PERSIST_KEY),
      storage: createJSONStorage(() => chatViewStorage),
      partialize: (state) => ({
        detailedChatIds: state.detailedChatIds,
        conversationChatIds: state.conversationChatIds,
      }),
      // Hand-edited storage or a record from another build cannot put a
      // non-boolean flag in the store. This window's unsaved picks stay over
      // what is stored.
      merge: (persistedState, currentState): CourierDetailedViewState => ({
        ...currentState,
        ...withUnsavedPicks(persistedState),
      }),
    },
  ),
);

/** Another window's switch reaches this one live. */
installCrossWindowRehydrate(
  useCourierDetailedViewStore,
  COURIER_DETAILED_VIEW_PERSIST_KEY,
);

/**
 * Record `chatId`'s view against the record as stored now, so another
 * window's choices that this one has not heard of yet are kept.
 */
export function setCourierDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  const held = useCourierDetailedViewStore.getState();
  const stored = storedRecord(COURIER_DETAILED_VIEW_PERSIST_KEY);
  const fresh: ChatChoices = stored === null ? held : withUnsavedPicks(stored);
  const choice: ViewChoice = detailed ? "detailed" : "conversation";
  // Unsaved until the write below lands, which retires it.
  unsavedPicks.set(chatId, {
    choice,
    storedThen:
      stored === null ? null : viewChoiceOf(storedChoices(stored), chatId),
  });
  useCourierDetailedViewStore.setState({
    ...withChoice(fresh, chatId, choice),
    pick: { chatId, choice },
  });
}

/** Watch only the switch we start, until a later pick takes it over. */
function beginLinkedSwitch(
  chatId: string,
  onPick: () => void,
): (() => void) | null {
  const current = useCourierDetailedViewStore.getState();
  if (viewChoiceOf(current, chatId) === "detailed") return null;
  setCourierDetailedView(chatId, true);
  return useCourierDetailedViewStore.subscribe((state, before) => {
    if (
      (state.pick !== before.pick && state.pick?.chatId === chatId) ||
      viewChoiceOf(state, chatId) !== "detailed"
    )
      onPick();
  });
}

/**
 * Until Detailed reaches the screen, reader movement can withdraw a switch
 * started by a link. Replacing the landing leaves the switch alone. An
 * explicit pick for this chat takes over even if it picks Detailed again.
 */
export function useDetailedViewForLink(chatId: string, focused: boolean) {
  const pending = useRef<(() => void) | null>(null);
  const release = useCallback(() => {
    pending.current?.();
    pending.current = null;
  }, []);
  useLayoutEffect(() => release, [chatId, focused, release]);

  const open = useCallback(() => {
    if (pending.current === null) {
      pending.current = beginLinkedSwitch(chatId, release);
    }
  }, [chatId, release]);

  const cancel = useCallback(() => {
    if (pending.current === null) return;
    release();
    setCourierDetailedView(chatId, false);
  }, [chatId, release]);
  return { open, cancel };
}

/** Every chat's choice: the website's clean-up for a person who is gone. */
export function forgetCourierDetailedViews(): void {
  unsavedPicks.clear();
  useCourierDetailedViewStore.setState({
    detailedChatIds: {},
    conversationChatIds: {},
  });
}

/**
 * This device's default view: what every bot chat and thread the person has
 * not switched shows. Set in Settings, on the New task screen, and in a bot
 * nothing has been written in yet. Its own record, so it and a chat's choice
 * never overwrite each other. The stored name is from when it covered new
 * bots only; it stays so that a pick made then is kept.
 */
const DEFAULT_VIEW_PERSIST_KEY = persistKey(STORE_KEYS.courierNewBotsView);

interface DefaultViewState {
  readonly detailed: boolean;
}

const useDefaultViewStore = create<DefaultViewState>()(
  persist((): DefaultViewState => ({ detailed: false }), {
    ...basePersistOptions(DEFAULT_VIEW_PERSIST_KEY),
    storage: createJSONStorage(() => bestEffortLocalStorage),
    merge: (persistedState, currentState): DefaultViewState => ({
      ...currentState,
      detailed:
        persistedState !== null &&
        typeof persistedState === "object" &&
        Reflect.get(persistedState, "detailed") === true,
    }),
  }),
);

/** A default set in another window reaches this one live. */
installCrossWindowRehydrate(useDefaultViewStore, DEFAULT_VIEW_PERSIST_KEY);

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

/** Which view to prepare even while history is pending. A transcript
 * already drawn before the cloud identified the chat stays in Detailed
 * unless the reader chose a view for this chat. */
export function useCourierViewPreference(
  chatId: string,
  enabled: boolean,
): {
  choice: ViewChoice | null;
  preference: ViewChoice;
} {
  const choice = useCourierViewChoiceWhen(chatId, enabled);
  const byDefault = useDefaultDetailedViewWhen(enabled && choice === null);
  const cloudChat = use(PublishedCloudChatHistoryContext);
  const drawnBefore = cloudChat?.chatId === chatId && cloudChat.drawnBefore;
  return {
    choice,
    preference:
      choice ?? (drawnBefore || byDefault ? "detailed" : "conversation"),
  };
}

/**
 * Whether this chat shows the Detailed view on this device: the person's own
 * choice when they made one, even while its history is `pending`; else
 * neither view for a `pending` history; else Detailed where the full
 * transcript was on screen before the chat was known to be a bot's, so that
 * the reader keeps their place; else this device's default. An
 * `unavailable` history selects neither view. It does not ask whether the
 * chat is a bot's or a thread: only those draw the conversation at all
 * (`useIsCourierChat`), so a worker's chat is the same whatever this says.
 */
export function useCourierDetailedView(chatId: string): boolean {
  const { choice, preference } = useCourierViewPreference(chatId, true);
  const history = useResolvedChatHistoryFact(chatId);
  if (history?.state === "unavailable") return false;
  if (history?.state === "pending" && choice === null) return false;
  return preference === "detailed";
}

/**
 * {@link useCourierDetailedView} read once, for a chat whose history as the
 * task's row states it is `history`.
 */
export function readCourierDetailedView(
  chatId: string,
  history: ChatHistoryFact["state"] | null,
): boolean {
  if (history === "unavailable") return false;
  const choice = viewChoiceOf(useCourierDetailedViewStore.getState(), chatId);
  if (choice !== null) return choice === "detailed";
  if (history === "pending") return false;
  return useDefaultViewStore.getState().detailed;
}

/** Calls `onPick` when a view is picked for this chat, before it is drawn. */
export function subscribeCourierViewPick(
  chatId: string,
  onPick: () => void,
): () => void {
  return useCourierDetailedViewStore.subscribe((state, before) => {
    if (viewChoiceOf(state, chatId) !== viewChoiceOf(before, chatId)) onPick();
  });
}

/** The view the person chose for this chat on this device, or `null` for none. */
export function useCourierViewChoice(chatId: string): ViewChoice | null {
  return useCourierViewChoiceWhen(chatId, true);
}

export function useCourierViewChoiceWhen(
  chatId: string,
  enabled: boolean,
): "detailed" | "conversation" | null {
  return useStoreWhen(
    enabled,
    {
      subscribe: useCourierDetailedViewStore.subscribe,
      getState: useCourierDetailedViewStore.getState,
      getInitialState: useCourierDetailedViewStore.getInitialState,
    },
    (state) => viewChoiceOf(state, chatId),
  );
}

/**
 * Only replace the list when a local pick reaches the screen. A second pick
 * can withdraw the first while its rows are still on the way. A history or
 * role arriving late changes the presentation inside the existing list.
 */
export function useLandedViewPick(
  chatId: string,
  focused: boolean,
  enabled: boolean,
): number {
  const pick = useStoreWhen(
    enabled,
    {
      subscribe: useCourierDetailedViewStore.subscribe,
      getState: useCourierDetailedViewStore.getState,
      getInitialState: useCourierDetailedViewStore.getInitialState,
    },
    (s) => (s.pick?.chatId === chatId ? s.pick : null),
  );
  const choice = useCourierViewChoiceWhen(chatId, enabled);
  const [prior, remember] = useState({
    chatId,
    pick,
    focused,
    pending: null as ViewChoice | null,
    key: 0,
  });
  const shown = focused ? "conversation" : "detailed";
  const requested =
    pick !== null && prior.pick !== pick ? pick.choice : prior.pending;
  const target =
    prior.chatId === chatId && requested === choice ? requested : null;
  const pending = shown === target ? null : target;
  const key = prior.key + Number(prior.focused !== focused && shown === target);
  if (
    pick !== prior.pick ||
    pending !== prior.pending ||
    focused !== prior.focused ||
    chatId !== prior.chatId
  ) {
    remember({ chatId, pick, focused, pending, key });
  }
  return key;
}

/** Whether this device's default view is the Detailed view. */
export function useDefaultDetailedView(): boolean {
  return useDefaultDetailedViewWhen(true);
}

export function useDefaultDetailedViewWhen(enabled: boolean): boolean {
  return useStoreWhen(
    enabled,
    {
      subscribe: useDefaultViewStore.subscribe,
      getState: useDefaultViewStore.getState,
      getInitialState: useDefaultViewStore.getInitialState,
    },
    (state) => state.detailed,
  );
}

export function setDefaultDetailedView(detailed: boolean): void {
  useDefaultViewStore.setState({ detailed });
}

/**
 * A pick in a bot nothing has been written in yet: that bot's own choice, and
 * this device's default.
 */
export function setUnwrittenBotDetailedView(
  chatId: string,
  detailed: boolean,
): void {
  setCourierDetailedView(chatId, detailed);
  setDefaultDetailedView(detailed);
}
