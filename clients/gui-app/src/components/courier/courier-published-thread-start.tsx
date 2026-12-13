import type { ReactNode } from "react";

/**
 * The top of a published copy of a thread whose starting message was removed
 * from its bot's chat, when the task holds no thread of its own under that
 * identity (a teammate's, or the person's own seen only as a copy): one
 * neutral line over a rule.
 */
export function CourierPublishedThreadStart(): ReactNode {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-4">
      <p className="m-0 border-b border-input pb-3.5 text-ui-sm text-muted-foreground">
        Started from a deleted message
      </p>
    </div>
  );
}
