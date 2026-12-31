import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Where a change stands, over the tab it is about, with what to do next. */
export function ChangeBar(props: {
  readonly title: ReactNode;
  /** Each its own line. */
  readonly lines: readonly string[];
  /** `null` for a person who may only look. */
  readonly actions: ReactNode;
  readonly testId: string;
}): ReactNode {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-lg border border-border bg-foreground/5 p-3"
      data-testid={props.testId}
    >
      <div className="min-w-0 flex-1 basis-64 text-pretty">
        <p className="text-ui-sm font-medium wrap-anywhere">{props.title}</p>
        {props.lines.map((line) => (
          <p
            key={line}
            className="line-clamp-6 text-ui-xs whitespace-pre-line text-muted-foreground wrap-anywhere"
          >
            {line}
          </p>
        ))}
      </div>
      {props.actions === null ? null : (
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {props.actions}
        </div>
      )}
    </div>
  );
}

export function BarButton(props: {
  readonly label: string;
  readonly look: "ghost" | "outline" | "default";
  /** Its place in the row, where the row does not say. */
  readonly className: string | undefined;
  /** The write this button began is on its way. */
  readonly pending: boolean;
  /** Any write of this dashboard is. */
  readonly busy: boolean;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant={props.look}
      className={cn("aria-disabled:opacity-50", props.className)}
      // Not `disabled`, which would lose the keyboard its place.
      aria-disabled={props.busy || undefined}
      onClick={props.busy ? undefined : props.onPress}
    >
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {props.label}
    </Button>
  );
}
