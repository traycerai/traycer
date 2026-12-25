import { use, type CSSProperties, type ReactNode } from "react";
import {
  NavigationHighlightStoreContext,
  type ChatNavigationHighlightTarget,
  type NavigationHighlightStore,
} from "@/components/chat/chat-navigation-highlight";
import {
  useChatQuoteJump,
  useReplyQuoteLanding,
} from "@/components/chat/chat-quote-jump";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import {
  useInDetailedView,
  useReplyQuoteBot,
} from "@/components/courier/detailed-bot-context";
import { useCourierBubbleQuoteColor } from "@/components/courier/use-courier-quote-color";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { cn } from "@/lib/utils";

/** The strip's own frame, the same whether it is a control or only text. */
const STRIP =
  "-mx-2 -mt-1 mb-2 flex w-[calc(100%+--spacing(4))] min-w-0 flex-col gap-px rounded-md px-2.5 py-1.5 text-left text-ui-sm";

/**
 * Its ground: the bot bubble's fill, or the chat's ground inside the person's.
 * The Detailed view outlines the person's message rather than filling it, so
 * there it takes the bot's, which shows on the chat's ground.
 */
const GROUND = {
  bot: "bg-foreground/6",
  person: "bg-background",
} as const;

/**
 * A pressed strip's hover and focus: colour and ring only, never its size. On
 * touch a one-line strip is a finger tall; a pointer never sees it grow.
 */
const PRESSABLE = {
  bot: "cursor-pointer transition-colors outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:justify-center",
  person:
    "cursor-pointer transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:justify-center",
} as const;

/**
 * A reply's quote at the top of its bubble: who wrote the message it answers
 * and that message's first line, each mention in it read as its name. A press
 * takes the reader to the message through the tile's transcript jump, which
 * finds it whether or not it is loaded and flashes it where it lands. Where
 * no message is found for it (`replyQuoteLandingId`), or outside a bot's
 * chat, the strip is only text. Both views of a bot's chat draw it.
 */
export function CourierQuoteStrip(props: {
  /** Whose bubble it tops, which sets its ground. */
  readonly side: "bot" | "person";
  readonly author: string | null;
  readonly text: string;
  /** The message it answers; `null` where none can be named. */
  readonly target: ReplyQuoteTarget | null;
  /** The find unit its author and text are searched as, `null` for none. */
  readonly findUnitId: string | null;
}): ReactNode {
  const { side, author, target } = props;
  const findUnit = props.findUnitId ?? undefined;
  const text = useMentionNamesInText(props.text, "kept");
  const quoteColor = useCourierBubbleQuoteColor();
  const botChatId = useReplyQuoteBot()?.botChatId ?? null;
  const detailed = useInDetailedView();
  const ground = detailed ? "bot" : side;
  const quotingBot =
    side === "person" &&
    target !== null &&
    (target.kind === "block" || target.kind === "sent-text");
  const quoteJump = useChatQuoteJump();
  const landing = useReplyQuoteLanding(quoteJump, target);
  const highlights = use(NavigationHighlightStoreContext);
  // The hidden separator keeps the author and the text two words apart when
  // the strip is read as one name.
  const content = (
    <>
      {author === null ? null : (
        <QuoteAuthor
          author={author}
          pictureOf={quotingBot ? botChatId : null}
        />
      )}
      {author === null || text.length === 0 ? null : (
        <span className="sr-only">: </span>
      )}
      {text.length === 0 ? null : (
        <span className="truncate text-foreground">{text}</span>
      )}
    </>
  );
  const style = { "--qc": quoteColor } as CSSProperties;
  if (quoteJump === null || landing === null) {
    return (
      <div
        data-testid="courier-bubble-quote"
        data-courier-quote-strip=""
        data-chat-find-unit={findUnit}
        style={style}
        className={cn(STRIP, GROUND[ground])}
      >
        {content}
      </div>
    );
  }
  // The name starts with what the strip reads, so a person who says what they
  // see on it reaches it; where it goes follows.
  return (
    <button
      type="button"
      data-testid="courier-bubble-quote"
      data-courier-quote-strip=""
      data-chat-find-unit={findUnit}
      // Find paints no text inside a button unless the button says so.
      data-find-include={findUnit === undefined ? undefined : "true"}
      onClick={(event) => {
        const scroller = event.currentTarget.closest(SCROLLER);
        // The jump takes the reader away from this bubble, and the list
        // later moves the row that holds it; a strip still focused there is
        // scrolled back into view by the browser, undoing the jump.
        event.currentTarget.blur();
        // A press from the keyboard (no pointer, so no click count) carries
        // focus on to the bubble it lands on, where the next Tab continues.
        if (event.detail === 0 && scroller !== null) {
          focusOnLanding(highlights, landing, (highlighted) =>
            detailed
              ? focusLandedMessage(
                  landedBubble(scroller, highlighted) ??
                    landedRoot(scroller, highlighted),
                )
              : landedBubble(scroller, highlighted)?.focus(IN_PLACE),
          );
        }
        quoteJump.jump(landing);
      }}
      style={style}
      className={cn(STRIP, GROUND[ground], PRESSABLE[ground])}
    >
      {content}
      <span className="sr-only">, go to message</span>
    </button>
  );
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';

/** How long a jump may take to land before its focus is given up. */
const LANDING_TIMEOUT_MS = 5000;

/** Who wrote the quoted message, with a bot's picture (`pictureOf`, its chat). */
function QuoteAuthor(props: {
  readonly author: string;
  readonly pictureOf: string | null;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {props.pictureOf === null ? null : (
        <TaskChatMark
          chat={{ chatId: props.pictureOf, ownerUserId: null, hostId: null }}
          className="size-3.5"
          mascotSize={14}
          fallback={null}
        />
      )}
      <b className="min-w-0 truncate font-semibold text-[var(--qc)]">
        {props.author}
      </b>
    </span>
  );
}

/** The jump has placed the view; focus must not move it. */
const IN_PLACE: FocusOptions = { preventScroll: true };

/**
 * Once the jump to `landing` has landed, which the transcript's highlight
 * names, `focus` puts focus on what it landed on without scrolling, unless the
 * reader has put focus somewhere else meanwhile. A bubble shows that it holds
 * focus the way a tapped one does.
 */
function focusOnLanding(
  highlights: NavigationHighlightStore,
  landing: ChatTranscriptJumpTarget,
  focus: (highlighted: ChatNavigationHighlightTarget) => void,
): void {
  let done = false;
  const finish = (): void => {
    done = true;
    unsubscribe();
    window.clearTimeout(timeout);
  };
  const tryFocus = (): void => {
    const highlighted = highlights.getSnapshot();
    if (done || highlighted === null || !lands(landing, highlighted)) return;
    finish();
    // After the frame the highlight renders in, so the bubble is mounted.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      focus(highlighted);
    });
  };
  const unsubscribe = highlights.subscribe(tryFocus);
  const timeout = window.setTimeout(finish, LANDING_TIMEOUT_MS);
}

function lands(
  landing: ChatTranscriptJumpTarget,
  highlighted: ChatNavigationHighlightTarget,
): boolean {
  switch (landing.kind) {
    case "message":
      return highlighted.messageId === landing.messageId;
    case "block":
      return highlighted.blockId === landing.blockId;
    default:
      return false;
  }
}

/** What the highlight names: the block's own box, else the message's row. */
function landedRoot(
  scroller: Element,
  highlighted: ChatNavigationHighlightTarget,
): HTMLElement | null {
  return highlighted.blockId === null
    ? scroller.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(highlighted.messageId)}"]`,
      )
    : scroller.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(highlighted.blockId)}"]`,
      );
}

/** The bubble the highlight names: the block's own, else the row's first. */
function landedBubble(
  scroller: Element,
  highlighted: ChatNavigationHighlightTarget,
): HTMLElement | null {
  // The bubble's own box, a tab stop or not (it is one on a touch screen).
  return (
    landedRoot(scroller, highlighted)?.querySelector<HTMLElement>(
      "[data-courier-bubble-box]",
    ) ?? null
  );
}

/**
 * Focuses the message a jump landed on in the Detailed view, whose messages
 * take no focus of their own: it takes it for this landing only, so a click on
 * a message there still focuses nothing.
 */
function focusLandedMessage(message: HTMLElement | null): void {
  if (message === null) return;
  message.tabIndex = -1;
  message.addEventListener(
    "blur",
    () => {
      message.removeAttribute("tabindex");
    },
    { once: true },
  );
  message.focus(IN_PLACE);
}
