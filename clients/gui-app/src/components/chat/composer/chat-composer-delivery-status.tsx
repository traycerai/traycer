import { use, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  type QueuedMessageStages,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";

/** One sentence for both the disabled Send's tooltip and the line beside it. */
export const CHAT_STREAM_RECONNECTING_COPY =
  "Reconnecting to the host — sending is paused";

const accessCopy = {
  lost: "You no longer have access to this task.",
  unconfirmed: "Couldn't check your access. Sending is paused.",
} as const;

function connectionNotice(
  stages: QueuedMessageStages,
  hideReconnecting: boolean,
): string | null {
  if (stages.accessDenial !== null) return accessCopy[stages.accessDenial];
  // A move or sandbox can explain the wait, but only this notice can retry a stalled read.
  if (hideReconnecting && stages.onRetryConnection === null) return null;
  if (stages.streamReconnecting) return CHAT_STREAM_RECONNECTING_COPY;
  // A lease can drop while Send still works. Preserve a delivery warning in that case.
  if (stages.waitingForComputer && stages.unconfirmedSendActionIds.size === 0)
    return "Reconnecting to your computer.";
  return null;
}

/**
 * This chat's own delivery state, said beside the composer for as long as it
 * holds.
 *
 * Access loss takes precedence over connection and delivery notices.
 * While the chat's stream is not open, sending is
 * paused and the line says so - the same sentence the disabled Send button
 * carries in its tooltip, which a person only finds by hovering a control that
 * has stopped working. A sandbox line can explain reconnection instead.
 * Without a reconnect line, a send unanswered past the display deadline keeps
 * its delivery warning and check. That warning is not a failure: the send
 * keeps its ids and content, nothing is sent again, and it clears the moment
 * the host answers.
 */
export function ChatComposerDeliveryStatus(props: {
  readonly hideReconnecting: boolean;
}): ReactNode {
  const stages = use(QueuedMessageStagesContext);
  const notice = connectionNotice(stages, props.hideReconnecting);
  if (notice !== null) {
    const reconnecting = stages.accessDenial === null;
    const retry =
      stages.accessDenial === "lost" ? null : stages.onRetryConnection;
    return (
      <div
        role="status"
        data-testid={
          reconnecting
            ? "chat-composer-reconnecting"
            : "chat-composer-access-denied"
        }
        className="mb-2 flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
      >
        {reconnecting ? (
          <AgentSpinningDots
            className={undefined}
            testId="chat-composer-reconnecting-spinner"
            variant={undefined}
          />
        ) : null}
        <span className="min-w-0 flex-1">{notice}</span>
        {retry === null ? null : (
          <Button type="button" variant="outline" size="xs" onClick={retry}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  if (stages.unconfirmedSendActionIds.size === 0) return null;
  return (
    <div
      role="status"
      data-testid="chat-composer-delivery-unconfirmed"
      className="mb-2 flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
    >
      <span className="min-w-0 flex-1">
        Delivery not confirmed. The host has not acknowledged your message yet,
        and nothing was sent again.
      </span>
      {stages.onCheckDelivery === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={stages.onCheckDelivery}
        >
          Check delivery
        </Button>
      )}
    </div>
  );
}
