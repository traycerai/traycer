import { useMemo, useState, type ReactNode } from "react";
import {
  COMPOSER_COLUMN_CLASS,
  composerFrame,
} from "@/components/chat/composer/composer-frame";
import { CourierEmptyStart } from "@/components/courier/courier-empty-start";
import {
  NEW_THREAD_NOTE,
  newThreadTitle,
} from "@/components/courier/new-thread-words";
import {
  OpeningBotContext,
  useIsCourierChat,
} from "@/components/courier/use-courier-chat";
import {
  useChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningSessionContext } from "@/components/epic-canvas/renderers/opening-session";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { SentThreadStart } from "@/components/courier/courier-thread-start";
import { OpeningTranscript } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import { chatRow } from "@/components/task-bots/chat-rows";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

interface ChatDraftFrameProps {
  readonly draft: ChatDraft;
  /** The chat its first message is on its way to, or `null` before Send. */
  readonly sentTo: OpeningChat | null;
  /** That chat's session, once its create has answered. */
  readonly session: ChatSessionStoreHandle | null;
  /** Draws the message the thread starts from, when the draft has one. */
  readonly startMessage: ReactNode;
  /** The message box. */
  readonly children: ReactNode;
}

/**
 * A New bot or New thread tab, laid out as the chat it becomes: what it is in
 * the middle, or the message it starts from, or its first message once sent,
 * over a message box that stays where the chat's own will be.
 */
export function ChatDraftFrame(props: ChatDraftFrameProps): ReactNode {
  const { sentTo } = props;
  const openingBot = useMemo(
    () =>
      sentTo === null
        ? null
        : { chatId: sentTo.chatId, hostId: sentTo.hostId, previews: null },
    [sentTo],
  );
  return (
    <OpeningBotContext value={openingBot}>
      <ChatDraftPane {...props} />
    </OpeningBotContext>
  );
}

function ChatDraftPane(props: ChatDraftFrameProps): ReactNode {
  const { draft, sentTo, startMessage, children } = props;
  const readingWidth = useReadingWidthStyle();
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [dockRows, setDockRows] = useState<HTMLDivElement | null>(null);
  const sentThreadStart = useMemo(() => sentThreadStartOf(draft), [draft]);
  const drawnAsBot = useIsCourierChat(sentTo?.chatId ?? draft.chatId);
  // Once sent, the bot's working line stands on the box.
  const frame = composerFrame(
    false,
    sentTo !== null && drawnAsBot ? "connected" : "normal",
    null,
  );
  return (
    // `contain-layout`: the box's sheet for a long message is laid out against
    // this tab, as a chat's is against its tile.
    <div className="relative flex h-full min-h-0 flex-col contain-layout">
      {sentTo === null && draft.startMessage ? (
        <div className="flex min-h-0 flex-1 flex-col px-4 pt-4">
          <div
            className={cn(
              "mx-auto flex min-h-0 w-full flex-1 flex-col",
              readingWidth.className,
            )}
            style={{ maxWidth: readingWidth.maxWidth }}
          >
            {startMessage}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain">
          {sentTo === null ? <ChatDraftStart draft={draft} /> : null}
        </div>
      )}
      {sentTo === null ? null : (
        <ChatTimelineHeaderContext value={sentThreadStart}>
          <OpeningSessionContext value={props.session}>
            <SentDraftTranscript
              chat={sentTo}
              dock={dock}
              dockRows={dockRows}
            />
          </OpeningSessionContext>
        </ChatTimelineHeaderContext>
      )}
      <div
        ref={setDock}
        data-chat-lower-surfaces-overlay=""
        // The transcript's scrollbar gutter, as the chat's dock reserves it. A
        // box taller than the tab loses its top, never its Send row.
        className="group/lower-surfaces pointer-events-none relative z-10 flex max-h-full shrink-0 flex-col justify-end overflow-hidden [scrollbar-gutter:stable]"
      >
        <div ref={setDockRows} className="contents" />
        <div
          data-chat-composer=""
          {...KEYBOARD_FOCUS_OWNER_PROPS}
          className={cn("pointer-events-none shrink-0", frame.gutter)}
        >
          <div
            className={cn(
              COMPOSER_COLUMN_CLASS,
              readingWidth.className,
              frame.block,
            )}
            style={{ maxWidth: readingWidth.maxWidth }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The first message a draft was sent with, as the chat it becomes draws it. */
function SentDraftTranscript(props: {
  readonly chat: OpeningChat;
  readonly dock: HTMLDivElement | null;
  readonly dockRows: HTMLDivElement | null;
}): ReactNode {
  const opening = useChatTileOpening(props.chat, true);
  return (
    <OpeningTranscript
      {...props}
      opening={opening?.rows ?? null}
      liveDrawn={false}
      top={null}
    />
  );
}

/**
 * The top of the thread a sent draft becomes, when it is from a message. One
 * moved off its bot's computer carries that message in its first message.
 */
function sentThreadStartOf(draft: ChatDraft): ReactNode {
  const { thread, startMessage, anchorTitle, botHostId } = draft;
  if (!startMessage || botHostId !== undefined) return null;
  if (thread === null || thread.anchorMessageId === null) return null;
  return (
    <SentThreadStart
      title={anchorTitle ?? ""}
      anchorAt={thread.anchorAt}
      message={startMessage}
    />
  );
}

function ChatDraftStart({ draft }: { readonly draft: ChatDraft }): ReactNode {
  const { thread, fork } = draft;
  const bot = useEpicStore((state) =>
    thread === null ? null : chatRow(state.chats.byId, thread.botChatId),
  );
  if (thread === null)
    return (
      <CourierEmptyStart
        botChatId={draft.chatId}
        appearance={null}
        title="Start a new bot"
        note="Send a message to get started."
      />
    );
  const fresh = fork === null && thread.anchorMessageId === null;
  return (
    <CourierEmptyStart
      botChatId={thread.botChatId}
      appearance={bot?.appearance ?? null}
      title={newThreadTitle(displayTitle(bot?.title ?? "", "bot"))}
      note={fresh ? NEW_THREAD_NOTE : "Send a message to get started."}
    />
  );
}
