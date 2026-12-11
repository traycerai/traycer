import { useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { useChatQuoteJump } from "@/components/chat/chat-quote-jump";
import type { QuoteJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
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

/** A pressed strip's hover and focus: colour and ring only, never its size. */
const PRESSABLE = {
  bot: "cursor-pointer transition-colors outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring",
  person:
    "cursor-pointer transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
} as const;

/**
 * A reply's quote at the top of its bubble: who wrote the message it answers
 * and that message's first line. A press takes the reader to the message
 * through the tile's transcript jump, which finds it whether or not it is
 * loaded and flashes it where it lands. Where the message is known to be gone
 * from the chat, or outside a chat tile, the strip is only text.
 *
 * Its two lines and padding make it taller than a finger already, so it needs
 * no larger hit area on touch and the bubble does not grow for one.
 */
export function CourierQuoteStrip(props: {
  /** Whose bubble it tops, which sets its ground. */
  readonly side: "bot" | "person";
  readonly author: string | null;
  readonly text: string;
  readonly target: QuoteJumpTarget;
}): ReactNode {
  const { side, author, text, target } = props;
  const quoteColor = useCourierBubbleQuoteColor();
  const quoteJump = useChatQuoteJump();
  const descriptionId = useId();
  const content = (
    <>
      {author === null ? null : (
        <b className="truncate font-semibold text-foreground">{author}</b>
      )}
      {text.length === 0 ? null : (
        <span className="truncate text-foreground">{text}</span>
      )}
    </>
  );
  const style = { "--qc": quoteColor } as CSSProperties;
  const gone = useMemo(
    () => quoteJump === null || quoteJump.isGone(target),
    [quoteJump, target],
  );
  if (quoteJump === null || gone) {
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
  return (
    <button
      type="button"
      data-testid="courier-bubble-quote"
      aria-label="Go to the message this replies to"
      aria-describedby={descriptionId}
      onClick={() => {
        quoteJump.jump(target);
      }}
      style={style}
      className={cn(STRIP, GROUND[side], PRESSABLE[side])}
    >
      <span id={descriptionId} className="contents">
        {content}
      </span>
    </button>
  );
}
