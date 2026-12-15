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
 * cannot make threads), and where the card's block is not in the transcript
 * this tile holds, since a thread without the question would know nothing of
 * it: the caller's fork dialog carries the conversation instead. `true` once
 * it started or opened a thread, or said why the bot cannot take one.
 */
export function crossQuestionInThread(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly interviewBlockId: string;
}): boolean {
  const block = interviewBlockIn(input.messages, input.interviewBlockId);
  if (block === null) return false;
  const side = sideConversationOf(input.taskId, input.chatId, input.hostId);
  if (side.kind === "fork") return false;
  if (side.kind === "refused") {
    toast.error(side.message);
    return true;
  }
  const draft = crossQuestionQuote({
    blockId: block.blockId,
    status: block.status,
    questions: block.questions,
    answers: block.answers,
    draftAnswers: block.draftAnswers,
    outcome: block.outcome,
    settlement: block.settlement,
    error: block.error,
    delivery: block.delivery,
    forkedWithoutAnswer: block.metadata?.["forkedWithoutAnswer"] === true,
  });
  const anchor =
    side.botChatId === input.chatId
      ? {
          messageId: input.interviewBlockId,
          at: block.timestamp,
          text: interviewAnchorText(askedQuestions(block)) ?? "",
        }
      : null;
  if (draft === null) createBotThread(input.taskId, side.botChatId, anchor);
  else createBotThreadWithDraft(input.taskId, side.botChatId, anchor, draft);
  return true;
}

/**
 * The questions a card asked: its own, or for a card resumed without them,
 * the questions its answers name.
 */
function askedQuestions(
  block: InterviewBlock,
): ReadonlyArray<{ readonly question: string }> {
  if (block.questions.length > 0) return block.questions;
  return block.answers.flatMap((answer) =>
    answer.question === null ? [] : [{ question: answer.question }],
  );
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
