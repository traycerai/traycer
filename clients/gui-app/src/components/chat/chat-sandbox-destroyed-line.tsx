import type { ReactNode } from "react";
import { useConfirmedSandboxLine } from "@/hooks/sandboxes/use-confirmed-sandbox-line";

export function ChatSandboxDestroyedLine(props: {
  readonly hostId: string | null;
}): ReactNode {
  const line = useConfirmedSandboxLine(props.hostId);
  if (line === null) return null;
  return (
    <p
      className="shrink-0 border-b border-border/60 px-4 py-2 text-ui-sm text-muted-foreground"
      data-testid="chat-sandbox-destroyed"
    >
      {line}
    </p>
  );
}
