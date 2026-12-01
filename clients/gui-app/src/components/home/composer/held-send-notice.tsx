import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { InitialChatHandoff } from "@/stores/epics/initial-chat-handoff-store";

/**
 * A draft whose Send is still being delivered, in every window that shows
 * it. Its Send stays off until the host answers.
 */
export function HeldSendNotice(props: {
  readonly held: InitialChatHandoff | null;
  readonly signedInUserId: string | null;
}): ReactNode {
  const held = props.held;
  if (held === null) return null;
  const label =
    held.userId === props.signedInUserId
      ? "Sending. It goes out as soon as the device answers."
      : "Sent from another account. It goes out when that account signs in.";
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="composer-held-send"
      className="flex w-full max-w-full min-w-0 items-center gap-2 px-1 text-ui-sm text-muted-foreground"
    >
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
      <span className="min-w-0 truncate">{label}</span>
    </div>
  );
}
