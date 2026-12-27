import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** What the bot does with each event of a trigger, whole and as it was written. */
export function TriggerInstruction(props: {
  /** Absent for a trigger that doesn't say. */
  readonly text: string | null | undefined;
  readonly removed: boolean;
}): ReactNode {
  const { text, removed } = props;
  if (text === null || text === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-ui-xs">
      <span data-find-skip="" className="text-muted-foreground">
        What to do
      </span>
      <p
        className={cn(
          "m-0 wrap-anywhere whitespace-pre-line",
          removed && "line-through",
        )}
      >
        {text}
      </p>
    </div>
  );
}
