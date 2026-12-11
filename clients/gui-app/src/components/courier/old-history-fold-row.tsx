import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";

/** How long the fold takes to ease in: the `duration-300` below. */
export const OLD_HISTORY_FOLD_EASE_MS = 300;

/**
 * The block an old chat's conversation from before bots in tasks folds into
 * once the person writes again. It opens to the old rows, drawn classic below
 * it, and closes back over them. When it arrives while the chat is open
 * (`easeIn`) it eases in where the old rows were, so the fold is seen
 * happening; mounted at any other time it is simply there.
 */
export function OldHistoryFoldRow(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly easeIn: boolean;
}): ReactNode {
  const motionEnabled = useMotionEnabled();
  return (
    <div
      data-testid="old-history-fold"
      className={cn(
        "grid grid-rows-[1fr] px-4 pt-2 pb-3",
        motionEnabled &&
          props.easeIn &&
          "transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] starting:grid-rows-[0fr] starting:opacity-0 motion-reduce:transition-none",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <Collapsible
          open={props.open}
          onOpenChange={props.onToggle}
          className="text-ui-sm text-muted-foreground"
        >
          <CollapsibleTrigger
            variant="quiet"
            className="group/old-history flex max-w-full items-center text-left pointer-coarse:min-h-11"
          >
            <span className="min-w-0 truncate">Earlier conversation</span>
            <ChevronRight
              className="ml-1 size-3.5 shrink-0 transition-transform group-data-[state=open]/old-history:rotate-90"
              aria-hidden
            />
          </CollapsibleTrigger>
        </Collapsible>
      </div>
    </div>
  );
}
