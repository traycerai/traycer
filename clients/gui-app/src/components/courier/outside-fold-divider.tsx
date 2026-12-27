import type { ReactNode } from "react";
import { ChevronDown, ChevronRight, UnfoldVertical } from "lucide-react";
import { ConversationWords } from "@/components/chat/conversation-words";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useSetActivityGroupOpen } from "@/stores/chats/activity-group-open-store-context";
import type {
  OutsideFoldBox,
  OutsideFoldEdges,
  OutsideFoldHead,
} from "@/stores/chats/transcript-list-rows";
import { OUTSIDE_FOLD_END_PX } from "@/components/courier/new-fold-lines";
import { OutsideFoldBoxContext } from "@/components/courier/outside-fold-box";
import { outsideFoldOpenId } from "@/components/courier/outside-fold-open";
import { NumberedPlace } from "@/components/chat/numbered-place";
import { cn } from "@/lib/utils";

/**
 * The divider an outside exchange folds into, drawn like the transcript's
 * other markers: who wrote and where, or the issue, between two rules, and how
 * many messages it stands for when it is more than one. Opened, the messages
 * and what the bot did with them follow it.
 */
export function OutsideFoldDivider(props: {
  readonly head: OutsideFoldHead;
}): ReactNode {
  const { events, label, number, count, noun, requests, open } = props.head;
  const unit = requests === true ? "requests" : noun;
  const setOpen = useSetActivityGroupOpen();
  const Chevron = open ? ChevronDown : ChevronRight;
  const counted =
    count !== null && count > 1 ? (
      <span className="shrink-0 whitespace-pre text-muted-foreground/80">{` · ${String(count)}${unit === undefined ? "" : ` ${unit}`}`}</span>
    ) : null;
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
          <span className="flex min-w-0">
            <NumberedPlace number={number}>
              {number === null ? (
                <ConversationWords lead={null} text={label} tail={counted} />
              ) : (
                label
              )}
            </NumberedPlace>
            {number === null ? null : counted}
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

/**
 * One item's share of the box a webhook's open fold draws: the time, the
 * fields and the bot's answer stand in it as one, whatever rows they come from.
 */
export function OutsideFoldBoxPart(props: {
  readonly box: OutsideFoldBox;
  readonly underDivider: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { first, last } = props.box;
  return (
    <OutsideFoldBoxContext value={props.box}>
      <div
        data-testid="outside-fold-box"
        className={cn(
          "flex w-full min-w-0 flex-col border-x border-input px-3",
          props.underDivider && "mt-2",
          first ? "rounded-t-md border-t pt-2.5" : "pt-2",
          last && "rounded-b-md border-b pb-2.5",
        )}
      >
        {props.children}
      </div>
    </OutsideFoldBoxContext>
  );
}

/** A worker's row under a fold: the divider over it, and its share of an open box. */
export function OutsideFoldRow(props: {
  readonly fold: OutsideFoldEdges;
  readonly children: ReactNode;
}): ReactNode {
  const { head, box } = props.fold;
  return (
    <>
      {head === null ? null : <OutsideFoldDivider head={head} />}
      {box === undefined ? null : (
        <OutsideFoldBoxPart box={box} underDivider={head !== null}>
          {props.children}
        </OutsideFoldBoxPart>
      )}
    </>
  );
}

/** The rule under the last item of an open fold, which a box closes by itself. */
export function OutsideFoldEnd(props: {
  readonly fold: OutsideFoldEdges | null;
}): ReactNode {
  const { fold } = props;
  if (fold?.end !== true || fold.box !== undefined) return null;
  return (
    <div
      aria-hidden
      className="w-full border-b border-border/60"
      style={{ height: OUTSIDE_FOLD_END_PX }}
    />
  );
}
