import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/** Which greeting a chat's bot said first: a new task's, a new factory's or an added bot's. */
export type ChatGreetingScript = "task" | "factory" | "bot";

/**
 * How this device asked the bot to greet: with a turn of its own (`live`),
 * or with the fixed greeting drawn by the app (`fixed`). What the chat then
 * shows is read from its transcript once it has loaded; this only says what
 * to draw before that.
 */
export type ChatGreetingMode = "live" | "fixed";

/**
 * A chat whose bot greeted the person before their first message. Only the
 * device that started the chat knows it; anywhere else the chat starts at its
 * first message.
 */
export interface ChatGreeting {
  readonly taskId: string;
  readonly script: ChatGreetingScript;
  readonly mode: ChatGreetingMode;
  /**
   * The host's answer to a live greeting asked for: `true` started, `false`
   * not started, `null` not known (not asked, or the answer was lost).
   */
  readonly greetingStarted: boolean | null;
  /**
   * The computer this chat's create was sent to, until it is known to have
   * settled (answered, refused for good, or its row arrived): a "+" on that
   * task meanwhile, in this window or after a reload, sends it again under
   * this id. `null` once settled.
   */
  readonly unsettledOnHostId: string | null;
  /** When the bot greeted. */
  readonly at: number;
  /** When this device recorded it. */
  readonly recordedAt: number;
  /**
   * The canvas tab that asked for the chat and has not opened it yet: the
   * greeting is recorded before the chat is created, and a reload can lose the
   * create's answer. `null` once opened, or when no tab asked.
   */
  readonly opensInTabId: string | null;
}

interface ChatGreetingState {
  readonly byChatId: Readonly<Record<string, ChatGreeting>>;
}

const CHAT_GREETINGS_PERSIST_KEY = persistKey(STORE_KEYS.chatGreetings);

/** The newest greetings kept. An older chat only loses its greeting row. */
const MAX_CHAT_GREETINGS = 300;

/**
 * How long a greeted chat may be missing from its loaded task before its
 * greeting is forgotten: a chat's record can reach the task well after its
 * create returned.
 */
const MISSING_CHAT_GRACE_MS = 10 * 60_000;

const useChatGreetingStore = create<ChatGreetingState>()(
  persist(() => ({ byChatId: {} }), {
    ...basePersistOptions(CHAT_GREETINGS_PERSIST_KEY),
    storage: createJSONStorage(() => localStorage),
    merge: (persisted, current) => ({
      ...current,
      byChatId: readPersistedGreetings(persisted),
    }),
  }),
);

/** Another window's new chat keeps its greeting here too. */
installCrossWindowRehydrate(useChatGreetingStore, CHAT_GREETINGS_PERSIST_KEY);

export function recordChatGreeting(input: {
  readonly chatId: string;
  readonly taskId: string;
  readonly script: ChatGreetingScript;
  readonly mode: ChatGreetingMode;
  readonly at: number;
  readonly opensInTabId: string | null;
}): void {
  const greeting: ChatGreeting = {
    taskId: input.taskId,
    script: input.script,
    mode: input.mode,
    greetingStarted: null,
    unsettledOnHostId: null,
    at: input.at,
    recordedAt: Date.now(),
    opensInTabId: input.opensInTabId,
  };
  useChatGreetingStore.setState((state) => ({
    byChatId: newestGreetings({ ...state.byChatId, [input.chatId]: greeting }),
  }));
}

/** The chat `chatId` has opened in the tab that asked for it. */
export function markChatGreetingOpened(chatId: string): void {
  const greeting = readChatGreeting(chatId);
  if (greeting === null || greeting.opensInTabId === null) return;
  useChatGreetingStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: { ...greeting, opensInTabId: null },
    },
  }));
}

/** The host's answer to chat `chatId`'s live greeting. */
export function recordChatGreetingStarted(
  chatId: string,
  started: boolean,
): void {
  const greeting = readChatGreeting(chatId);
  if (greeting === null || greeting.greetingStarted === started) return;
  useChatGreetingStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: { ...greeting, greetingStarted: started },
    },
  }));
}

/** Chat `chatId`'s create is being sent to `hostId`, or its outcome is unknown. */
export function markChatGreetingUnsettled(
  chatId: string,
  hostId: string,
): void {
  const greeting = readChatGreeting(chatId);
  if (greeting === null) return;
  useChatGreetingStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: { ...greeting, unsettledOnHostId: hostId },
    },
  }));
}

/** Chat `chatId`'s create is known to have been made. */
export function markChatGreetingSettled(chatId: string): void {
  const greeting = readChatGreeting(chatId);
  if (greeting === null || greeting.unsettledOnHostId === null) return;
  useChatGreetingStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: { ...greeting, unsettledOnHostId: null },
    },
  }));
}

/** The bot of `taskId` whose create on `hostId` has not settled, if any. */
export function readUnsettledBotCreate(
  taskId: string,
  hostId: string,
): string | null {
  const byChatId = useChatGreetingStore.getState().byChatId;
  for (const [chatId, greeting] of Object.entries(byChatId)) {
    if (
      greeting.taskId === taskId &&
      greeting.script === "bot" &&
      greeting.unsettledOnHostId === hostId
    ) {
      return chatId;
    }
  }
  return null;
}

export function forgetChatGreeting(chatId: string): void {
  if (readChatGreeting(chatId) === null) return;
  useChatGreetingStore.setState((state) => ({
    byChatId: withoutChats(state.byChatId, (id) => id === chatId),
  }));
}

/**
 * Forget the greetings of `taskId`'s chats that are not in `chatIds`, once
 * each has had time to arrive. `chatIds` must come from a chat list that has
 * answered: rows read before it can lack chats that still exist.
 */
export function pruneChatGreetings(
  taskId: string,
  chatIds: ReadonlySet<string>,
  now: number,
): void {
  const gone = (chatId: string, greeting: ChatGreeting): boolean =>
    greeting.taskId === taskId &&
    !chatIds.has(chatId) &&
    now - greeting.recordedAt > MISSING_CHAT_GRACE_MS;
  const byChatId = useChatGreetingStore.getState().byChatId;
  if (!Object.entries(byChatId).some(([id, greeting]) => gone(id, greeting))) {
    return;
  }
  useChatGreetingStore.setState((state) => ({
    byChatId: withoutChats(state.byChatId, (id) =>
      gone(id, state.byChatId[id]),
    ),
  }));
}

export function readChatGreeting(chatId: string): ChatGreeting | null {
  return greetingIn(useChatGreetingStore.getState().byChatId, chatId);
}

export function useChatGreeting(chatId: string): ChatGreeting | null {
  return useChatGreetingStore((state) => greetingIn(state.byChatId, chatId));
}

function greetingIn(
  byChatId: Readonly<Record<string, ChatGreeting>>,
  chatId: string,
): ChatGreeting | null {
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

function withoutChats(
  byChatId: Readonly<Record<string, ChatGreeting>>,
  drop: (chatId: string) => boolean,
): Readonly<Record<string, ChatGreeting>> {
  return Object.fromEntries(
    Object.entries(byChatId).filter(([chatId]) => !drop(chatId)),
  );
}

function newestGreetings(
  byChatId: Readonly<Record<string, ChatGreeting>>,
): Readonly<Record<string, ChatGreeting>> {
  const entries = Object.entries(byChatId);
  if (entries.length <= MAX_CHAT_GREETINGS) return byChatId;
  return Object.fromEntries(
    entries
      .sort(([, left], [, right]) => right.recordedAt - left.recordedAt)
      .slice(0, MAX_CHAT_GREETINGS),
  );
}

function readPersistedGreetings(
  persisted: unknown,
): Readonly<Record<string, ChatGreeting>> {
  if (typeof persisted !== "object" || persisted === null) return {};
  const byChatId: unknown = Reflect.get(persisted, "byChatId");
  if (typeof byChatId !== "object" || byChatId === null) return {};
  const pairs: ReadonlyArray<[string, unknown]> = Object.entries(byChatId);
  const greetings: Record<string, ChatGreeting> = {};
  for (const [chatId, value] of pairs) {
    const greeting = persistedGreeting(value);
    if (greeting !== null) greetings[chatId] = greeting;
  }
  return greetings;
}

function persistedGreeting(value: unknown): ChatGreeting | null {
  if (typeof value !== "object" || value === null) return null;
  const taskId: unknown = Reflect.get(value, "taskId");
  const script: unknown = Reflect.get(value, "script");
  const at: unknown = Reflect.get(value, "at");
  const recordedAt: unknown = Reflect.get(value, "recordedAt");
  const opensInTabId: unknown = Reflect.get(value, "opensInTabId");
  const mode: unknown = Reflect.get(value, "mode");
  const greetingStarted: unknown = Reflect.get(value, "greetingStarted");
  const unsettledOnHostId: unknown = Reflect.get(value, "unsettledOnHostId");
  if (
    typeof taskId !== "string" ||
    (script !== "task" && script !== "factory" && script !== "bot") ||
    typeof at !== "number" ||
    typeof recordedAt !== "number"
  ) {
    return null;
  }
  return {
    taskId,
    script,
    // An entry from before live greetings greeted with the fixed one.
    mode: mode === "live" ? "live" : "fixed",
    greetingStarted:
      typeof greetingStarted === "boolean" ? greetingStarted : null,
    unsettledOnHostId:
      typeof unsettledOnHostId === "string" ? unsettledOnHostId : null,
    at,
    recordedAt,
    // An entry that names no tab waits to open in none.
    opensInTabId: typeof opensInTabId === "string" ? opensInTabId : null,
  };
}
