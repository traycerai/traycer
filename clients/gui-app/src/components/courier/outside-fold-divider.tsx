import type { ReactNode } from "react";
import { ChevronDown, ChevronRight, UnfoldVertical } from "lucide-react";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import type { OutsideFoldHead } from "@/stores/chats/transcript-list-rows";
import { OUTSIDE_FOLD_END_PX } from "@/components/courier/new-fold-lines";
import { outsideFoldOpenId } from "@/components/courier/outside-fold-open";

/**
 * The divider an outside exchange folds into, drawn like the transcript's
 * other markers: who wrote and where, or the issue, between two rules, and how
 * many messages it stands for when it is more than one. Opened, the messages
 * and what the bot did with them follow it.
 */
export function OutsideFoldDivider(props: {
  readonly head: OutsideFoldHead;
}): ReactNode {
  const { events, label, count, noun, open } = props.head;
  const setOpen = useSetActivityGroupOpen();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(outsideFoldOpenId(events[0]), true);
        else
          for (const event of events) setOpen(outsideFoldOpenId(event), false);
      }}
      asChild
    >
      <div
        data-testid="outside-fold"
        data-find-skip=""
        className="flex items-center gap-3"
      >
        <OutsideFoldRule />
        <CollapsibleTrigger
          variant="quiet"
          className="flex min-w-0 shrink items-center text-ui-xs pointer-coarse:min-h-11"
        >
          <UnfoldVertical className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">
            {label}
            {count > 1 ? (
              <span className="text-muted-foreground/80">
                {` · ${String(count)}${noun === undefined ? "" : ` ${noun}`}`}
              </span>
            ) : null}
          </span>
          <Chevron className="size-3 shrink-0" aria-hidden />
        </CollapsibleTrigger>
        <OutsideFoldRule />
      </div>
    </Collapsible>
  );
}

function OutsideFoldRule(): ReactNode {
  return <span aria-hidden className="h-px flex-1 bg-border/60" />;
}

/** The rule under the last item of an open fold. */
export function OutsideFoldEnd(): ReactNode {
  return (
    <div
      aria-hidden
      className="w-full border-b border-border/60"
      style={{ height: OUTSIDE_FOLD_END_PX }}
    />
  );
}
