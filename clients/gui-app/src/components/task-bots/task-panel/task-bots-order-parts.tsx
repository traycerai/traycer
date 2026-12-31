import { useDroppable } from "@dnd-kit/core";
import { useLayoutEffect, type ReactNode } from "react";
import { useTaskBotOrderLineEdge } from "@/components/epic-canvas/dnd/dnd-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { DropLine } from "@/components/ui/drop-line";
import { cn } from "@/lib/utils";
import type {
  BotOrderDropZoneProps,
  BotOrderSaid,
} from "./task-bots-order-target";

/**
 * The reorder line on one edge of the row `rowKey`, while a drop there is
 * where a bot dragged in the list would land. Drawn as a stacked section's
 * drop line is.
 */
export function BotOrderDropLine(props: {
  /** The mounted list the row is drawn in (`useBotOrderDropTarget`). */
  readonly listId: string;
  readonly rowKey: string;
}): ReactNode {
  const edge = useTaskBotOrderLineEdge(props.listId, props.rowKey);
  if (edge === null) return null;
  if (edge === "inside") {
    return (
      <div
        aria-hidden
        data-testid="thread-parent-highlight"
        className="pointer-events-none absolute inset-0 z-20 rounded-md bg-primary/10 ring-2 ring-inset ring-primary"
      />
    );
  }
  return (
    <div
      aria-hidden
      data-bot-order-drop-edge={edge}
      className={cn(
        "pointer-events-none absolute inset-x-3 z-20",
        edge === "top" ? "top-0" : "bottom-0",
      )}
    >
      <DropLine
        orientation="horizontal"
        glow
        className="w-full"
        testId="task-panel-bot-order-drop-line"
      />
    </div>
  );
}

/** The Bots list's one polite live region, for what a reorder did. */
export function BotOrderAnnouncer(props: {
  readonly said: BotOrderSaid | null;
}): ReactNode {
  const { said } = props;
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {said === null ? null : <span key={said.nonce}>{said.text}</span>}
    </span>
  );
}

/**
 * The Bots list's droppable, on its own: the drag context it reads changes
 * on every drag, and only this draws again, not the list.
 */
export function BotOrderDropZone(props: BotOrderDropZoneProps): ReactNode {
  const { setNodeRef } = useDroppable({
    id: props.id,
    disabled: props.disabled,
    data: props.data,
  });
  const { element } = props;
  useLayoutEffect(() => {
    setNodeRef(element);
  }, [element, setNodeRef]);
  return null;
}

/** Shown while a thread dropped on a new parent is being moved there. */
export function ThreadMovePending(): ReactNode {
  return (
    <span role="status" className="inline-flex items-center gap-1 text-ui-sm">
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
      <span className="sr-only">Moving thread</span>
    </span>
  );
}
