import { createContext, useContext } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { CourierBotDoing } from "@/components/courier/courier-bot-doing";
import type { BotChatView } from "@/stores/chats/chat-transcript-jump-store";

/**
 * Whether the components below draw a bot's chat as a conversation: bubbles,
 * cards and the working line, in place of the full transcript. Provided by a
 * bot's chat tile while its Detailed view is off; everywhere else it is false,
 * so a child agent's or a terminal agent's transcript keeps the app's look. A
 * component that changes in the skin reads it and selects its variant
 * explicitly: nothing changes by inheritance.
 */
export const CourierSkinContext = createContext(false);

export function useCourierSkin(): boolean {
  return useContext(CourierSkinContext);
}

/** The view a bot's chat is drawn in, by whether its skin is on. */
export function botChatView(courierSkin: boolean): BotChatView {
  return courierSkin ? "conversation" : "detailed";
}

/**
 * Whether the chat below is a bot's or a thread's, in either view. Its line
 * above the message box - what the bot is doing, its workers and their lists -
 * stands in the same place in the conversation and in Detailed view, so
 * switching views never moves it. The skin is drawn only for such a chat, so
 * a chat drawn in it has the line whether or not this is provided.
 */
export const CourierLineContext = createContext(false);

export function useCourierLine(): boolean {
  const line = useContext(CourierLineContext);
  const skin = useContext(CourierSkinContext);
  return line || skin;
}

const NO_APPROVALS: ReadonlySet<string> = new Set();

/**
 * The approvals of the conversation below that an automatic judge is still
 * deciding, by approval id. The bot is not waiting on the person for these:
 * there is nothing for them to answer until the judge hands one over.
 */
export const CourierJudgingApprovalsContext =
  createContext<ReadonlySet<string>>(NO_APPROVALS);

export function useCourierJudgingApprovals(): ReadonlySet<string> {
  return useContext(CourierJudgingApprovalsContext);
}

/**
 * The old conversation the chat's list draws, as the chat's host recorded it,
 * or `null`: a chat with none, one its host says never folds, and every chat
 * not drawn as a conversation (the Detailed view included).
 */
export const CourierOldHistoryContext = createContext<ChatOldHistory | null>(
  null,
);

export function useCourierOldHistory(): ChatOldHistory | null {
  return useContext(CourierOldHistoryContext);
}

/**
 * Whether the bot of the conversation below is working: a turn running, or a
 * message queued to start one.
 */
export const CourierWorkingContext = createContext(false);

export function useCourierWorking(): boolean {
  return useContext(CourierWorkingContext);
}

/** The step the bot of the conversation below is in, while it works. */
export const CourierBotDoingContext = createContext<CourierBotDoing>("working");

export function useCourierBotDoing(): CourierBotDoing {
  return useContext(CourierBotDoingContext);
}
