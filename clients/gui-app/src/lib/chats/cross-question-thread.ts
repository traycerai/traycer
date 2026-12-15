import { toast } from "sonner";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { interviewAnchorText } from "@/components/courier/use-thread-anchor-text";
import {
  createBotThread,
  createBotThreadWithDraft,
  sideConversationOf,
} from "@/lib/bots-in-tasks/start-thread";
import { crossQuestionQuote } from "@/lib/chats/cross-question-quote";

/**
 * Cross Question in a bot's or a thread's chat: ask about the question in a
 * thread of the bot, routed exactly as `/side` is (`sideConversationOf`).
 *
 * In the bot's own chat the thread hangs off the question card, so a second
 * press opens the same thread (`createBotThread`'s reuse). In a thread the
 * card belongs to that thread, not to the bot's chat, so the new thread is a
 * sibling with no anchor. Either way a thread copies none of the
 * conversation, so a thread this creates opens with the question quoted in
 * its message box (questions, options and any recorded answer), for the
 * person to ask under it; nothing is sent on its own.
 *
 * Answers whether it handled the press: `false` where `/side` would fork (no
 * live task, not a live bot of the viewer's, another computer, a host that
 * cannot make threads), for the caller's fork dialog; `true` once it started
 * or opened a thread, or said why the bot cannot take one.
 */
export function crossQuestionInThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly interviewBlockId: string;
}): boolean {
  const side = sideConversationOf(input.taskId, input.chatId, input.hostId);
  if (side.kind === "fork") return false;
  if (side.kind === "refused") {
    toast.error(side.message);
    return true;
  }
  const block = interviewBlockIn(input.messages, input.interviewBlockId);
  const draft =
    block === null ? null : crossQuestionQuote(block.questions, block.answers);
  const anchor =
    side.botChatId === input.chatId
      ? {
          messageId: input.interviewBlockId,
          at: block === null ? null : block.timestamp,
          text:
            block === null ? "" : (interviewAnchorText(block.questions) ?? ""),
        }
      : null;
  if (draft === null) createBotThread(input.taskId, side.botChatId, anchor);
  else createBotThreadWithDraft(input.taskId, side.botChatId, anchor, draft);
  return true;
}

type InterviewBlock = Extract<
  Extract<OpenMessage, { role: "assistant" }>["blocks"][number],
  { type: "interview" }
>;

function interviewBlockIn(
  messages: ReadonlyArray<OpenMessage>,
  blockId: string,
): InterviewBlock | null {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.blocks) {
      if (block.blockId === blockId && block.type === "interview") return block;
    }
  }
  return null;
}
