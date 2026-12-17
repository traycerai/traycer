import type { ReactNode } from "react";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { cn } from "@/lib/utils";

/** The mark a thread wears wherever a task's chats are named. */
export function ThreadMark(props: { readonly className: string }): ReactNode {
  return (
    <ThreadGlyph
      className={cn("shrink-0 text-muted-foreground", props.className)}
      aria-hidden
      data-testid="thread-mark"
    />
  );
}
