import { MessageSquare } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";

/**
 * The comments toggle where comments cannot be left right now, kept in its
 * place so the controls around it do not move, with the reason as its tooltip.
 */
export function FrameCommentsUnavailable(props: { readonly reason: string }) {
  return (
    <TooltipWrapper
      label={props.reason}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <Button size="icon-sm" variant="ghost" aria-label="Comments" disabled>
          <MessageSquare />
        </Button>
      </span>
    </TooltipWrapper>
  );
}

/** The comments toggle, with a count of open threads on it; 0 shows none. */
export function FrameCommentsToolbar(props: {
  readonly active: boolean;
  readonly openCount: number;
  readonly onToggle: () => void;
}) {
  return (
    <TooltipWrapper
      label="Comments"
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        // Turning comments off asks an unsent comment its question itself.
        {...(props.active ? COMMENT_OPENER : {})}
        size="icon-sm"
        variant={props.active ? "secondary" : "ghost"}
        aria-label={
          props.openCount > 0
            ? `Comments, ${String(props.openCount)} open`
            : "Comments"
        }
        aria-pressed={props.active}
        className="relative"
        onClick={props.onToggle}
      >
        <MessageSquare />
        <CornerCountBadge count={props.openCount} />
      </Button>
    </TooltipWrapper>
  );
}
