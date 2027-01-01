import { useDroppable } from "@dnd-kit/core";
import { useLayoutEffect, type ReactNode } from "react";
import { TASK_BOT_ORDER_DROP_TARGET_TYPE } from "@/components/epic-canvas/dnd/dnd";
import {
  botOrderTargets,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import {
  BotLiftContext,
  type BotOrderDropZoneProps,
  type BotOrderSaid,
} from "./task-bots-order-target";

export function BotOrderRow(props: {
  readonly listId: string;
  readonly rowKey: string;
  readonly head: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const state = useEpicDndStore((store) => {
    const drop = store.dropPreview;
    if (
      drop?.kind !== TASK_BOT_ORDER_DROP_TARGET_TYPE ||
      drop.rowKey !== props.rowKey
    )
      return null;
    const here = drop.listId === props.listId;
    if (drop.type === "thread") return here ? "parent" : null;
    return here ? "lift" : "dim";
  });
  const lifted = state === "lift";
  return (
    <>
      {props.head ? (
        <BotLiftContext value={state === "parent" ? null : state}>
          {lifted ? (
            <div
              aria-hidden
              data-testid="task-panel-bot-order-slot"
              className="pointer-events-none absolute inset-0 rounded-lg bg-primary/14 ring-1 ring-inset ring-primary/45"
            />
          ) : null}
          <div
            data-testid={lifted ? "task-panel-bot-lift" : undefined}
            className={cn(
              "flow-root",
              lifted && [
                "pointer-events-none relative rounded-lg",
                "bg-[color-mix(in_srgb,var(--background)_92%,var(--foreground))]",
                "ring-1 ring-inset ring-foreground/16",
                "shadow-[0_10px_24px_rgb(0_0_0/0.34),0_2px_6px_rgb(0_0_0/0.2)]",
              ],
            )}
            style={
              lifted
                ? { transform: "translateY(var(--bot-lift-y))" }
                : undefined
            }
          >
            {props.children}
          </div>
        </BotLiftContext>
      ) : (
        props.children
      )}
      {state === "parent" && (
        <div
          aria-hidden
          data-testid="thread-parent-highlight"
          className="pointer-events-none absolute inset-0 z-20 rounded-md bg-primary/10 ring-2 ring-inset ring-primary"
        />
      )}
    </>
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
  const { element, data } = props;
  useLayoutEffect(() => {
    setNodeRef(element);
    if (!element) return;
    botOrderTargets.set(element, data);
    return () => {
      botOrderTargets.delete(element);
    };
  }, [data, element, setNodeRef]);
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
