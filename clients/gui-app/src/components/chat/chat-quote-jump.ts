import {
  createContext,
  use,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  buildReplyQuoteIndex,
  replyQuoteLandingId,
  type ReplyQuoteIndex,
  type ReplyQuoteTarget,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

/**
 * How a reply's quote takes the reader to the message it answers, from inside
 * a bot's chat or thread: the tile's transcript jump
 * (`useChatTranscriptJumpStore`), the one find and the minimap use, so the
 * row is found, hydrated and landed on whether or not it is mounted.
 *
 * One value for the tile's life: the rows change under it, and each quote
 * reads its own answer from `index` when `subscribe` says they did, so a turn
 * streaming in re-renders no quote whose answer stays the same.
 */
export interface ChatQuoteJump {
  readonly jump: (target: ChatTranscriptJumpTarget) => void;
  /** The chat's rows as one walk, built once per change of rows. */
  readonly index: () => ReplyQuoteIndex;
  readonly subscribe: (onChange: () => void) => () => void;
  /** Reads a member's name as the app knows it now, `null` for one it does
   *  not; another function, told through `subscribe`, when the names change. */
  readonly memberNames: () => MemberNameReader;
}

type MemberNameReader = (memberId: string) => string | null;

/**
 * The tile's quote jump, in either view of a bot's chat or thread; `null` in
 * any other chat, where a quote is ordinary content.
 */
export const ChatQuoteJumpContext = createContext<ChatQuoteJump | null>(null);

export function useChatQuoteJump(): ChatQuoteJump | null {
  return use(ChatQuoteJumpContext);
}

/**
 * The tile's `ChatQuoteJump`, one value for its life, or `null` where
 * `enabled` is false. `messages` and `transcriptWindow` are the rows as the
 * tile holds them; a change to either tells every quote to read again, and
 * the first to read walks them once for all.
 */
export function useChatQuoteJumpValue(input: {
  readonly enabled: boolean;
  readonly jump: (target: ChatTranscriptJumpTarget) => void;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly memberName: MemberNameReader;
}): ChatQuoteJump | null {
  const { enabled, jump, memberName, messages, transcriptWindow } = input;
  const latest = useRef({ jump, memberName, messages, transcriptWindow });
  const listeners = useRef(new Set<() => void>());
  const built = useRef<{
    readonly messages: ReadonlyArray<ChatMessage>;
    readonly transcriptWindow: TranscriptWindow | null;
    readonly index: ReplyQuoteIndex;
  } | null>(null);
  const value = useMemo<ChatQuoteJump>(
    () => ({
      jump: (target) => {
        latest.current.jump(target);
      },
      index: () => {
        const rows = latest.current;
        const last = built.current;
        if (
          last !== null &&
          last.messages === rows.messages &&
          last.transcriptWindow === rows.transcriptWindow
        ) {
          return last.index;
        }
        const index = buildReplyQuoteIndex(
          rows.messages,
          rows.transcriptWindow,
        );
        built.current = {
          messages: rows.messages,
          transcriptWindow: rows.transcriptWindow,
          index,
        };
        return index;
      },
      subscribe: (onChange) => {
        listeners.current.add(onChange);
        return () => {
          listeners.current.delete(onChange);
        };
      },
      memberNames: () => latest.current.memberName,
    }),
    [],
  );
  // Ahead of every layout effect of the commit: an open find reads the new rows
  // in the transcript's own, which runs before this hook's.
  useInsertionEffect(() => {
    latest.current = { jump, memberName, messages, transcriptWindow };
  }, [jump, memberName, messages, transcriptWindow]);
  // Before paint, so a quote never shows a frame of the rows before.
  useLayoutEffect(() => {
    for (const onChange of listeners.current) onChange();
  }, [jump, memberName, messages, transcriptWindow]);
  return enabled ? value : null;
}

/**
 * Where a press on a reply's quote lands, or `null` where it is only text:
 * outside a bot's chat, for no target, or where `replyQuoteLandingId` finds
 * no message.
 */
export function useReplyQuoteLanding(
  quoteJump: ChatQuoteJump | null,
  target: ReplyQuoteTarget | null,
): ChatTranscriptJumpTarget | null {
  const landingId = useSyncExternalStore(
    quoteJump?.subscribe ?? subscribeToNothing,
    () =>
      quoteJump === null || target === null
        ? null
        : replyQuoteLandingId(target, quoteJump.index()),
  );
  const kind = target?.kind ?? null;
  return useMemo(() => {
    if (landingId === null) return null;
    return kind === "message"
      ? { kind: "message", messageId: landingId }
      : { kind: "block", blockId: landingId };
  }, [kind, landingId]);
}

/**
 * Who wrote the person's message `messageId`, while the rows hold it: another
 * person's name, or `null` for the viewer's own. `undefined` outside a bot's
 * chat, for no message, or while the message is not loaded.
 */
export function useReplyQuotePersonAuthor(
  quoteJump: ChatQuoteJump | null,
  messageId: string | null,
): string | null | undefined {
  return useSyncExternalStore(quoteJump?.subscribe ?? subscribeToNothing, () =>
    quoteJump === null || messageId === null
      ? undefined
      : quoteJump.index().personAuthors.get(messageId),
  );
}

/**
 * Who settled the request the person's answer `messageId` answers, while the
 * rows hold the answer: `null` where the request is not loaded. `undefined`
 * outside a bot's chat, for no message, and for any other message.
 */
export function useReplyQuoteAnsweredBy(
  quoteJump: ChatQuoteJump | null,
  messageId: string | null,
): ChatRequestSettlement["by"] | null | undefined {
  return useSyncExternalStore(quoteJump?.subscribe ?? subscribeToNothing, () =>
    quoteJump === null || messageId === null
      ? undefined
      : quoteJump.index().answeredBy.get(messageId),
  );
}

/** `ChatQuoteJump.memberNames`, read again when the names change. */
export function useReplyQuoteMemberNames(
  quoteJump: ChatQuoteJump | null,
): MemberNameReader | null {
  return useSyncExternalStore(
    quoteJump?.subscribe ?? subscribeToNothing,
    () => quoteJump?.memberNames() ?? null,
  );
}

function subscribeToNothing(): () => void {
  return () => {};
}
