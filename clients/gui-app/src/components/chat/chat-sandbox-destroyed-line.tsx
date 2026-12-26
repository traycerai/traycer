import type { ReactNode } from "react";
import { useUnderChatCorner } from "@/components/epic-canvas/assistant/chat-corner";
import { cn } from "@/lib/utils";
import { sandboxDestroyedLine } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHost } from "@/stores/sandboxes/ended-sandbox-hosts-store";

/**
 * The line a chat shows once a member destroyed the sandbox it ran on: who
 * and when, in place of a fault. Nothing for any other host.
 */
export function ChatSandboxDestroyedLine(props: {
  readonly hostId: string | null;
}): ReactNode {
  const ended = useEndedSandboxHost(props.hostId);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const underCorner = useUnderChatCorner();
  if (ended === null) return null;
  return (
    <p
      className={cn(
        "shrink-0 border-b border-border/60 px-4 py-2 text-ui-sm text-muted-foreground",
        underCorner && "pr-12",
      )}
      data-testid="chat-sandbox-destroyed"
    >
      {sandboxDestroyedLine(ended, viewerUserId)}
    </p>
  );
}
