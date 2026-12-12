import type { CSSProperties, ReactNode } from "react";
import {
  useChatQuoteJump,
  useReplyQuoteLanding,
} from "@/components/chat/chat-quote-jump";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { useCourierBubbleQuoteColor } from "@/components/courier/use-courier-quote-color";
import { cn } from "@/lib/utils";

/** The strip's own frame, the same whether it is a control or only text. */
const STRIP =
  "-mx-2 -mt-1 mb-2 flex w-[calc(100%+--spacing(4))] min-w-0 flex-col gap-px rounded-md border-l-3 border-(--qc) px-2.5 py-1.5 text-left text-ui-sm";

/** Its ground: the bot bubble's fill, or the chat's ground inside the person's. */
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
 * and that message's first line. A press takes the reader to the message
 * through the tile's transcript jump, which finds it whether or not it is
 * loaded and flashes it where it lands. Where no message is found for it
 * (`replyQuoteLandingId`), or outside a bot's chat, the strip is only text.
 */
export function CourierQuoteStrip(props: {
  /** Whose bubble it tops, which sets its ground. */
  readonly side: "bot" | "person";
  readonly author: string | null;
  readonly text: string;
  /** The message it answers; `null` where none can be named. */
  readonly target: ReplyQuoteTarget | null;
}): ReactNode {
  const { side, author, text, target } = props;
  const quoteColor = useCourierBubbleQuoteColor();
  const quoteJump = useChatQuoteJump();
  const landing = useReplyQuoteLanding(quoteJump, target);
  // The hidden separator keeps the author and the text two words apart when
  // the strip is read as one name.
  const content = (
    <>
      {author === null ? null : (
        <b className="truncate font-semibold text-foreground">{author}</b>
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
        style={style}
        className={cn(STRIP, GROUND[side])}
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
      onClick={(event) => {
        // The jump takes the reader away from this bubble, and the list
        // later moves the row that holds it; a strip still focused there is
        // scrolled back into view by the browser, undoing the jump.
        event.currentTarget.blur();
        quoteJump.jump(landing);
      }}
      style={style}
      className={cn(STRIP, GROUND[side], PRESSABLE[side])}
    >
      {content}
      <span className="sr-only">, go to message</span>
    </button>
  );
}
