import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** For a person who may not change what the bot is connected to. */
export function AskAdminLine(props: {
  readonly shown: boolean;
  readonly className: string | undefined;
}): ReactNode {
  if (!props.shown) return null;
  return (
    <p className={cn("text-ui-xs text-muted-foreground", props.className)}>
      Ask a team admin to change the triggers.
    </p>
  );
}
