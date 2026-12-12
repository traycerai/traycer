import { ChevronRight, History } from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";

/** How long the fold takes to ease in: the `duration-300` below. */
export const OLD_HISTORY_FOLD_EASE_MS = 300;

/**
 * The divider an old chat's conversation from before bots in tasks folds into
 * once the person writes again, drawn like the transcript's other markers: a
 * centred label between two rules in the reading column, saying how many
 * messages it holds. It opens to the old rows, drawn classic below it, and
 * closes back over them.
 *
 * It stands at its full height from its first frame, so the list never holds
 * a height it is about to give up. When it arrives while the chat is open
 * (`easeIn`) it fades in; mounted at any other time it is simply there.
 */
export function OldHistoryFoldRow(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly easeIn: boolean;
  readonly messageCount: number | null;
}): ReactNode {
  const motionEnabled = useMotionEnabled();
  const readingWidth = useReadingWidthStyle();
  const count = messageCountLabel(props.messageCount);
  return (
    <div
      data-testid="old-history-fold"
      className={cn(
        "mx-auto box-content w-[calc(100%-2rem)] px-4 pt-3 pb-1",
        readingWidth.className,
        motionEnabled &&
          props.easeIn &&
          "transition-opacity duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] starting:opacity-0 motion-reduce:transition-none",
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <Collapsible
        open={props.open}
        onOpenChange={props.onToggle}
        className="flex items-center gap-3"
      >
        <span aria-hidden className="h-px flex-1 bg-border/60" />
        <CollapsibleTrigger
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
        <span aria-hidden className="h-px flex-1 bg-border/60" />
      </Collapsible>
    </div>
  );
}

function messageCountLabel(count: number | null): string | null {
  if (count === null) return null;
  return count === 1 ? "1 message" : `${String(count)} messages`;
}
