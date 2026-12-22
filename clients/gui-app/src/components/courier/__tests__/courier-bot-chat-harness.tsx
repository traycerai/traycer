import type { ReactNode } from "react";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { DetailedBotScope } from "@/components/courier/detailed-bot-scope";
import { DetailedBotContext } from "@/components/courier/detailed-bot-context";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * A bot's chat drawn as its conversation, as its tile provides it to the reply
 * quotes inside: the bot's name and the jump.
 */
export function BotChat(props: {
  readonly session: OpenEpicStoreHandle;
  readonly botName: string;
  readonly jump: (target: ChatTranscriptJumpTarget) => void;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly detailed?: boolean;
  readonly memberName?: (memberId: string) => string | null;
  readonly children: ReactNode;
}): ReactNode {
  const quoteJump = useChatQuoteJumpValue({
    memberName: props.memberName ?? noMemberName,
    enabled: true,
    jump: props.jump,
    messages: props.messages,
    transcriptWindow: props.transcriptWindow,
  });
  return (
    <EpicSessionContext value={props.session}>
      {props.detailed ? (
        <DetailedBotContext
          value={{
            chatId: BOT_CHAT_ID,
            botChatId: BOT_CHAT_ID,
            botName: props.botName,
          }}
        >
          <ChatQuoteJumpContext value={quoteJump}>
            {props.children}
          </ChatQuoteJumpContext>
        </DetailedBotContext>
      ) : (
        <CourierChatScopeContext
          value={{
            taskId: EPIC_ID,
            chatId: BOT_CHAT_ID,
            hostId: HOST_ID,
            botChatId: BOT_CHAT_ID,
            botName: props.botName,
            botTitle: props.botName,
            canCreateThread: false,
          }}
        >
          <ChatQuoteJumpContext value={quoteJump}>
            {props.children}
          </ChatQuoteJumpContext>
        </CourierChatScopeContext>
      )}
    </EpicSessionContext>
  );
}

const noMemberName = (_memberId: string): null => null;

/** A thread of a bot, with the same contexts its Detailed tile supplies. */
export function DetailedBotThreadChat(props: {
  readonly session: OpenEpicStoreHandle;
  readonly threadChatId: string;
  readonly jump: (target: ChatTranscriptJumpTarget) => void;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly memberName?: (memberId: string) => string | null;
  readonly children: ReactNode;
}): ReactNode {
  const quoteJump = useChatQuoteJumpValue({
    memberName: props.memberName ?? noMemberName,
    enabled: true,
    jump: props.jump,
    messages: props.messages,
    transcriptWindow: props.transcriptWindow,
  });
  return (
    <EpicSessionContext value={props.session}>
      <DetailedBotScope chatId={props.threadChatId}>
        <ChatQuoteJumpContext value={quoteJump}>
          {props.children}
        </ChatQuoteJumpContext>
      </DetailedBotScope>
    </EpicSessionContext>
  );
}
