import { createContext, use } from "react";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { useRenameCanvasTabCommit } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  isSettledBot,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import type { LiveGreetingState } from "@/lib/bots-in-tasks/live-greeting";
import { isFreshBot } from "@/lib/bots-in-tasks/start-thread";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import type { IntroChoice } from "./intro-scripts";

/**
 * A new bot's empty chat: `intro`, the fixed greeting and its choices, or
 * `waiting`, the bot's mascot while its own turn (its live greeting, or a
 * brief another bot sent it) has not reached the person yet. `composerKey` is
 * the composer the choices answer through, and `at` when it greeted.
 */
export interface NewBotGreeting {
  readonly kind: "intro" | "waiting";
  readonly composerKey: string;
  readonly at: number;
}

/** What the conversation knows of the chat's live greeting and its turn. */
export interface LiveGreetingView {
  readonly state: LiveGreetingState;
  /** A turn of the chat is running. */
  readonly working: boolean;
}

export const LiveGreetingContext = createContext<LiveGreetingView>({
  state: "absent",
  working: false,
});

/**
 * The empty chat below, when it greets: a task's top-level bot drawn as a
 * conversation. `null` for every other empty transcript. A bot whose turn is
 * under way waits for it; a fixed greeting is never followed by a live one,
 * because a live greeting's row is in the chat from its creation, and an
 * ended greeting that reached the person with nothing leaves the chat empty,
 * which shows the fixed greeting.
 */
export function useNewBotGreeting(): NewBotGreeting | null {
  const skin = useCourierSkin();
  const chatId = use(CourierChatIdContext);
  const live = use(LiveGreetingContext);
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  const recorded = useChatGreeting(chatId ?? "");
  if (!skin || chatId === null || createdAt === null) return null;
  // With a greeting row in the chat its transcript alone decides; without
  // one, a running turn (a brief another bot sent) or a greeting this device
  // was told started.
  const waiting =
    live.state === "working" ||
    (live.state === "absent" && (live.working || recorded?.mode === "live"));
  return {
    kind: waiting ? "waiting" : "intro",
    composerKey: chatId,
    at: createdAt,
  };
}

/**
 * The greeting of the bot `chatId` while its conversation loads, when this
 * window just added it: its chat is known to be empty, so the greeting its
 * empty chat will draw can be drawn at once. `null` for every other chat.
 */
export function useLoadingNewBotGreeting(
  chatId: string,
): NewBotGreeting | null {
  const skin = useCourierSkin();
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  const greeting = useChatGreeting(chatId);
  if (!skin || createdAt === null || greeting?.script !== "bot") return null;
  if (!isFreshBot(chatId)) return null;
  return {
    kind: greeting.mode === "live" ? "waiting" : "intro",
    composerKey: chatId,
    at: createdAt,
  };
}

/** What a chat's session holds of its conversation. */
export interface NewBotTranscript {
  readonly snapshotLoaded: boolean;
  /** No message and no windowed row yet. */
  readonly empty: boolean;
}

/**
 * Whether bot `chatId` is still greeting the person: drawn as a conversation,
 * and loaded with nothing in it yet. Until its first message it keeps the
 * task's computer and folders, so its box shows them locked.
 */
export function useNewBotStillGreeting(
  chatId: string,
  transcript: NewBotTranscript,
): boolean {
  const skin = useCourierChatSkin(chatId);
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  if (!skin || createdAt === null || !transcript.snapshotLoaded) return false;
  return transcript.empty;
}

/**
 * Names new bot `chatId` after the choice it is about to be sent as its first
 * job: the choice's bot name, numbered when another bot of the task has it.
 * Resolves once the host has answered, or at once for a bot that already has
 * a name. A bot it could not name is named by the generated title, which a
 * name given before the first message leaves alone.
 */
export function useNameNewBot(
  chatId: string,
): (choice: IntroChoice) => Promise<void> {
  const handle = useOpenEpicHandle();
  const viewTabId = useEpicViewTabId();
  const rename = useRenameCanvasTabCommit(handle.epicId, viewTabId ?? "");
  return async (choice) => {
    const state = handle.store.getState();
    if (viewTabId === null || !Object.hasOwn(state.chats.byId, chatId)) return;
    const bot = state.chats.byId[chatId];
    if (bot.title.trim().length > 0 || bot.hostId === null) return;
    await rename(
      {
        id: chatId,
        instanceId: chatId,
        type: "chat",
        name: bot.title,
        hostId: bot.hostId,
      },
      unusedBotName(state, chatId, choice.bot),
    ).catch(() => false);
  };
}

/** `name`, or the first of `name 2`, `name 3`… no other bot of the task has. */
function unusedBotName(
  state: OpenEpicState,
  chatId: string,
  name: string,
): string {
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
  });
  const taken = new Set<string>();
  for (const id of state.chats.allIds) {
    const chat = state.chats.byId[id];
    if (id === chatId || chat.archivedAt !== null) continue;
    if (!isSettledBot(classifiableChat(chat), census)) continue;
    taken.add(chat.title.trim().toLowerCase());
  }
  if (!taken.has(name.toLowerCase())) return name;
  for (let index = 2; ; index++) {
    const numbered = `${name} ${index}`;
    if (!taken.has(numbered.toLowerCase())) return numbered;
  }
}

function botCreatedAt(
  state: OpenEpicState,
  chatId: string | null,
): number | null {
  if (chatId === null || !Object.hasOwn(state.chats.byId, chatId)) return null;
  const chat = state.chats.byId[chatId];
  if (chat.parentId !== null) return null;
  if (chat.threadOf !== undefined && chat.threadOf.length > 0) return null;
  return chat.createdAt;
}
