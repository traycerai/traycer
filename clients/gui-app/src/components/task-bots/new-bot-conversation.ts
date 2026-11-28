import { use, type RefObject } from "react";
import { create } from "zustand";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  useNewConversationModalOpenStore,
  type NewConversationModalOpenRequest,
} from "@/stores/epics/new-conversation-modal-open-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useIntroChoiceSubmit } from "./intro-choices";

/** A new bot's greeting: the composer its choices answer through, and when it greeted. */
export interface NewBotGreeting {
  readonly composerKey: string;
  readonly at: number;
}

/**
 * The empty chat below, when it greets: a task's top-level bot drawn as a
 * conversation. `null` for every other empty transcript.
 */
export function useNewBotGreeting(): NewBotGreeting | null {
  const skin = useCourierSkin();
  const chatId = use(CourierChatIdContext);
  const createdAt = useMaybeEpicStore(
    (state: OpenEpicState) => botCreatedAt(state, chatId),
    null,
  );
  if (!skin || chatId === null || createdAt === null) return null;
  return { composerKey: chatId, at: createdAt };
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

interface NewBotConversation {
  readonly request: NewConversationModalOpenRequest;
  readonly openedAt: number;
}

/** The New Conversation request a task's "new bot" opened, while it is the one open. */
const useNewBotConversationStore = create<{
  readonly current: NewBotConversation | null;
}>()(() => ({ current: null }));

/**
 * A new bot is a draft until its first message: the task's New Conversation
 * composer, opened for a top-level chat, with the bot's greeting above it.
 * Nothing is created until that message is sent, and closing it discards it.
 */
export function openNewBotConversation(epicId: string, tabId: string): void {
  const request: NewConversationModalOpenRequest = {
    epicId,
    tabId,
    placement: null,
    parentId: null,
    hostId: null,
  };
  useNewBotConversationStore.setState({
    current: { request, openedAt: Date.now() },
  });
  useNewConversationModalOpenStore.getState().open(request);
}

/**
 * The greeting of the New Conversation composer below, when a task's "new
 * bot" opened it; `null` when anything else did.
 */
export function useNewBotConversationGreeting(): NewBotGreeting | null {
  const request = useNewConversationModalOpenStore((state) => state.request);
  const current = useNewBotConversationStore((state) => state.current);
  if (current === null || request !== current.request) return null;
  return {
    composerKey: `new-bot:${current.request.epicId}:${current.request.tabId}`,
    at: current.openedAt,
  };
}

/** Lets the new bot's greeting answer through the New Conversation composer, while it greets. */
export function useNewBotConversationChoices(input: {
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly canSubmit: boolean;
  readonly submit: () => unknown;
}): void {
  const greeting = useNewBotConversationGreeting();
  useIntroChoiceSubmit({
    key: greeting === null ? null : greeting.composerKey,
    editorRef: input.editorRef,
    canSubmit: input.canSubmit,
    submit: input.submit,
  });
}
