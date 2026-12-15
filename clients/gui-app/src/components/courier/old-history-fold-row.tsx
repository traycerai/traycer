import { ChevronRight, History } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { cn } from "@/lib/utils";
import { OLD_HISTORY_FOLD_KEY } from "@/stores/chats/transcript-list-rows";

/** How long the fold takes to arrive: the divider drawing itself in. */
export const OLD_HISTORY_FOLD_EASE_MS = 300;

/**
 * The divider an old chat's conversation from before bots in tasks folds into
 * once the person writes again, drawn like the transcript's other markers: a
 * centred label between two rules in the reading column, saying how many
 * messages it holds. It opens to the old rows, drawn classic below it, and
 * closes back over them.
 *
 * It stands at its full height from its first frame, so the list never holds
 * a height it is about to give up. When it is drawn as part of the fold's
 * arrival while the chat is open (`takeArrival`) it draws itself in: its rules
 * grow out from the label as the label fades and settles. Only its own parts
 * move, inside its own box. Mounted at any other time, or opened and closed,
 * it is simply there.
 */
export function OldHistoryFoldRow(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly messageCount: number | null;
  readonly takeArrival: () => boolean;
}): ReactNode {
  const motionEnabled = useMotionEnabled();
  const readingWidth = useReadingWidthStyle();
  const startRuleRef = useRef<HTMLSpanElement>(null);
  const endRuleRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLButtonElement>(null);
  const takeArrival = useEffectEvent(props.takeArrival);
  const playsMotion = useEffectEvent(() => motionEnabled);
  useLayoutEffect(() => {
    // Asked once the commit that drew it is done, which is when the arrival
    // it belongs to is offered; still before the frame is painted.
    let animations: readonly Animation[] = [];
    let asked = true;
    queueMicrotask(() => {
      if (!asked || !takeArrival() || !playsMotion()) return;
      animations = drawDividerIn({
        startRule: startRuleRef.current,
        endRule: endRuleRef.current,
        label: labelRef.current,
      });
    });
    return () => {
      asked = false;
      for (const animation of animations) animation.cancel();
    };
  }, []);
  const count = messageCountLabel(props.messageCount);
  return (
    <div
      data-testid="old-history-fold"
      data-row-key={OLD_HISTORY_FOLD_KEY}
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "pt-3 pb-1",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <Collapsible open={props.open} onOpenChange={props.onToggle} asChild>
        <div className="flex items-center gap-3">
          <span
            ref={startRuleRef}
            aria-hidden
            className="h-px flex-1 origin-right bg-border/60"
          />
          <CollapsibleTrigger
            ref={labelRef}
            variant="quiet"
            aria-label={
              count === null
                ? "Earlier conversation"
                : `Earlier conversation, ${count}`
            }
            className="group/old-history flex min-w-0 shrink items-center text-ui-xs pointer-coarse:min-h-11"
          >
            <History className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              Earlier conversation
              {count === null ? null : (
                <span className="text-muted-foreground/80">{` · ${count}`}</span>
              )}
            </span>
            <ChevronRight
              className="-ml-1 size-3 shrink-0 transition-transform group-data-[state=open]/old-history:rotate-90"
              aria-hidden
            />
          </CollapsibleTrigger>
          <span
            ref={endRuleRef}
            aria-hidden
            className="h-px flex-1 origin-left bg-border/60"
          />
        </div>
      </Collapsible>
    </div>
  );
}

function messageCountLabel(count: number | null): string | null {
  if (count === null) return null;
  return count === 1 ? "1 message" : `${String(count)} messages`;
}

const ARRIVAL_TIMING: KeyframeAnimationOptions = {
  duration: OLD_HISTORY_FOLD_EASE_MS,
  easing: "cubic-bezier(0.23, 1, 0.32, 1)",
};

/**
 * The divider drawing itself in: each rule grows out from the label's side
 * (its `origin-*`) while the label settles from just above. Transforms and
 * opacity only, so nothing around it moves.
 */
function drawDividerIn(parts: {
  readonly startRule: HTMLElement | null;
  readonly endRule: HTMLElement | null;
  readonly label: HTMLElement | null;
}): readonly Animation[] {
  const grow: Keyframe[] = [
    { transform: "scaleX(0)" },
    { transform: "scaleX(1)" },
  ];
  const settle: Keyframe[] = [
    { opacity: 0, transform: "translateY(-6px)" },
    { opacity: 1, transform: "translateY(0)" },
  ];
  return [
    parts.startRule?.animate(grow, ARRIVAL_TIMING),
    parts.endRule?.animate(grow, ARRIVAL_TIMING),
    parts.label?.animate(settle, ARRIVAL_TIMING),
  ].filter((animation) => animation !== undefined);
}
