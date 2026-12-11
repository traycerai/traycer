import type { ReactNode } from "react";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** A bot's chat as its tile provides it to the reply quotes inside. */
export function BotChat(props: {
  readonly jump: (target: ChatTranscriptJumpTarget) => void;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly children: ReactNode;
}): ReactNode {
  const quoteJump = useChatQuoteJumpValue({
    enabled: true,
    jump: props.jump,
    messages: props.messages,
    transcriptWindow: props.transcriptWindow,
  });
  return (
    <ChatQuoteJumpContext value={quoteJump}>
      {props.children}
    </ChatQuoteJumpContext>
  );
}
