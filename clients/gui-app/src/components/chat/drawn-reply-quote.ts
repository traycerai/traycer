import { useMemo } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  useChatQuoteJump,
  useReplyQuoteMemberNames,
} from "@/components/chat/chat-quote-jump";
import {
  courierPersonName,
  courierReplyQuoteAuthor,
  courierReplyQuoteFirstBlock,
  courierReplyQuoteOf,
} from "@/components/courier/courier-reply-quote";
import { otherAnswererOf } from "@/components/courier/courier-thread-marks";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import { chatRow } from "@/components/task-bots/chat-rows";
import type { ReplyQuoteIndex } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { mentionNamesFromOpenTasks } from "@/hooks/composer/use-mention-names-in-text";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { omitImageAtomsByHash } from "@/lib/composer/image-atoms";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** A person's reply as its message draws it: the quote's strip, then `rest`. */
export interface DrawnReplyQuote {
  readonly author: string;
  /** The one line the strip shows of the quoted message. */
  readonly line: string;
  /** What the person wrote. */
  readonly rest: JsonContent;
}

export type DrawnReplyQuoteReader = (
  message: ChatMessage,
) => DrawnReplyQuote | null;

/** A sent message's content as its bubble draws it. */
export function userMessageDisplayContent(
  message: ChatMessage,
): JsonContent | null {
  if (message.structuredContent === null) return null;
  const hashes = new Set(
    (message.browserAnnotations ?? []).flatMap((annotation) =>
      annotation.imageHash === null ? [] : [annotation.imageHash],
    ),
  );
  return omitImageAtomsByHash(message.structuredContent, hashes);
}

/**
 * Who gave the person's answer a reply's quote leads to: the reader
 * (`author: null`), a member by id, or someone the chat cannot name
 * (`author: ""`). `none` for a quote of any other message, or of an answer
 * the rows do not hold, whose quote keeps the author it was sent with.
 */
export type QuotedAnswerer =
  | { readonly kind: "none" }
  | { readonly kind: "author"; readonly author: string | null }
  | { readonly kind: "member"; readonly memberId: string };

export const NO_QUOTED_ANSWERER: QuotedAnswerer = { kind: "none" };

/** The people a request's answerer is told from. */
interface AnswerPeople {
  readonly viewerUserId: string | null;
  readonly ownerUserId: string | null;
}

/**
 * {@link QuotedAnswerer} for an answer to a request, by how it was settled
 * (`ReplyQuoteIndex.settlements`). `none` too while the request, the viewer or
 * the owner is not known: that says nothing of who answered, and the quote
 * holds the name it was sent with.
 */
export function quotedAnswererOf(
  settlement: ChatRequestSettlement | null | undefined,
  people: AnswerPeople,
): QuotedAnswerer {
  if (
    settlement === undefined ||
    settlement === null ||
    people.viewerUserId === null ||
    people.ownerUserId === null
  ) {
    return NO_QUOTED_ANSWERER;
  }
  const memberId = otherAnswererOf(settlement, people);
  if (memberId === null) return { kind: "author", author: null };
  return memberId.length === 0
    ? { kind: "author", author: "" }
    : { kind: "member", memberId };
}

/** The viewer and the owner of the chat a reply's quote is drawn in. */
export function useQuotedAnswerPeople(): AnswerPeople {
  const chatId = useReplyQuoteBot()?.chatId ?? null;
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  const ownerUserId = useMaybeEpicStore(
    (s) =>
      chatId === null ? null : (chatRow(s.chats.byId, chatId)?.userId ?? null),
    null,
  );
  return useMemo(
    () => ({ viewerUserId, ownerUserId }),
    [ownerUserId, viewerUserId],
  );
}

/**
 * Reads a message as its bubble draws it when it leads with a reply's quote,
 * `null` for any other message: what find searches, so that it finds the words
 * on screen and none of the quote's that are not. `null` itself in a chat that
 * draws a quote as the message's own content.
 */
export function useDrawnReplyQuoteReader(): DrawnReplyQuoteReader | null {
  const quoteJump = useChatQuoteJump();
  const botName = useReplyQuoteBot()?.botName ?? null;
  const people = useQuotedAnswerPeople();
  const memberName = useReplyQuoteMemberNames(quoteJump);
  return useMemo(() => {
    if (quoteJump === null || memberName === null) return null;
    return (message) =>
      drawnReplyQuote(message, {
        botName,
        index: quoteJump.index(),
        people,
        memberName,
      });
  }, [botName, memberName, people, quoteJump]);
}

function drawnReplyQuote(
  message: ChatMessage,
  reading: {
    readonly botName: string | null;
    readonly index: ReplyQuoteIndex;
    readonly people: AnswerPeople;
    readonly memberName: (memberId: string) => string | null;
  },
): DrawnReplyQuote | null {
  // A Slack message draws its plain text (`SlackMessageDisplayView`).
  if (message.role !== "user" || message.slackMessage !== undefined) {
    return null;
  }
  const quote = courierReplyQuoteOf(
    userMessageDisplayContent(message),
    reading.botName,
  );
  if (quote === null) return null;
  const { index } = reading;
  const quotedAuthor = (): string | null | undefined => {
    if (quote.quoted?.kind !== "message") return undefined;
    const { messageId } = quote.quoted;
    const answerer = quotedAnswererOf(
      index.settlements.get(messageId),
      reading.people,
    );
    switch (answerer.kind) {
      case "author":
        return answerer.author;
      case "member":
        return courierPersonName(
          reading.memberName(answerer.memberId),
          answerer.memberId,
        );
      case "none":
        return index.personAuthors.get(messageId);
    }
  };
  return {
    author: courierReplyQuoteAuthor(
      quote,
      quotedAuthor(),
      message.senderUserId === undefined,
    ),
    line: mentionNamesFromOpenTasks(courierReplyQuoteFirstBlock(quote), "kept"),
    rest: quote.rest,
  };
}
