import type { ReactNode } from "react";
import { BotMessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The mark an agent wears wherever a task's chats are named: the Agents
 * panel's own glyph. In a tab it is the status icon's resting state, so
 * working and needs-you still show in its place.
 */
export function WorkerMark(props: { readonly className: string }): ReactNode {
  return (
    <BotMessageSquare
      className={cn("shrink-0 text-muted-foreground", props.className)}
      aria-hidden
      data-testid="worker-mark"
    />
  );
}
