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
 * Whether the bot greeted with the fixed greeting (`fixed`), drawn above the
 * person's first message, or with nothing (`none`): a bot added to a task
 * opens empty.
 */
export type ChatGreetingMode = "fixed" | "none";

/**
 * A chat whose bot greeted the person before their first message. Only the
 * device that started the chat knows it; anywhere else the chat starts at its
 * first message.
 */
export interface ChatGreeting {
  readonly taskId: string;
  readonly script: ChatGreetingScript;
  readonly mode: ChatGreetingMode;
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

/**
 * Bot `chatId` of task `taskId` was found empty on its own live session: an
 * added bot that greeted with the fixed greeting no longer shows it there, so
 * none is drawn above its first message. Another task's chat under the same
 * id keeps its record.
 */
export function markEmptyBotUngreeted(taskId: string, chatId: string): void {
  const greeting = readChatGreeting(chatId);
  if (greeting === null || greeting.taskId !== taskId) return;
  if (greeting.script !== "bot" || greeting.mode === "none") return;
  useChatGreetingStore.setState((state) => ({
    byChatId: {
      ...state.byChatId,
      [chatId]: { ...greeting, mode: "none" },
    },
  }));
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
    mode: persistedMode(mode, greetingStarted),
    at,
    recordedAt,
    // An entry that names no tab waits to open in none.
    opensInTabId: typeof opensInTabId === "string" ? opensInTabId : null,
  };
}

/**
 * An entry that names no mode greeted with the fixed greeting. One that asked
 * for a live greeting draws the fixed one only where its host said it started
 * none; otherwise its transcript holds what it greeted with.
 */
function persistedMode(
  mode: unknown,
  greetingStarted: unknown,
): ChatGreetingMode {
  if (mode === "none") return "none";
  if (mode === "live") return greetingStarted === false ? "fixed" : "none";
  return "fixed";
}
