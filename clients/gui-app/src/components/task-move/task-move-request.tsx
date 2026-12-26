import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
/** Checking or closed state for a `Team -> Person` request dialog. */
export function TaskMoveRequestClosedView(props: {
  readonly closedLine: string | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Move request</DialogTitle>
        <DialogDescription data-testid="task-move-request-closed">
          {props.closedLine === null ? (
            <span className="inline-flex items-center gap-2">
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
              Checking the request
            </span>
          ) : (
            props.closedLine
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" onClick={props.onClose}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

/** Top bar shown above the task's tabs while a transfer request awaits a member. */
export function TaskMoveRequestBarView(props: {
  readonly line: string;
  readonly action: {
    readonly label: string;
    readonly primary: boolean;
    readonly run: () => void;
  } | null;
  readonly pending: boolean;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-2 pl-4"
      data-testid="task-move-request-bar"
    >
      <p className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
        {props.line}
      </p>
      {props.action === null ? null : (
        <Button
          type="button"
          variant={props.action.primary ? "default" : "ghost"}
          size={props.action.primary ? "xs" : "sm"}
          disabled={props.pending}
          onClick={props.action.run}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone={props.action.primary ? undefined : "muted"}
            />
          ) : null}
          {props.action.label}
        </Button>
      )}
    </div>
  );
}
