import { use, useEffect, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";

export const CHAT_STREAM_RECONNECTING_COPY =
  "Reconnecting. Your messages go out when the connection is back.";

/** One mount per uninterrupted, visible outage. A brief retry must not
 * displace a delivery warning or move the transcript under the reader. */
function ReconnectingStatus({ children }: { readonly children: ReactNode }) {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const show = setTimeout(
      () => setNotice(CHAT_STREAM_RECONNECTING_COPY),
      3_000,
    );
    const prolonged = setTimeout(
      () => setNotice("Still reconnecting. Your messages are kept."),
      30_000,
    );
    return () => {
      clearTimeout(show);
      clearTimeout(prolonged);
    };
  }, []);
  if (notice === null) return children;
  return (
    <div
      role="status"
      data-testid="chat-composer-reconnecting"
      className="mb-2 flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
    >
      <AgentSpinningDots
        className={undefined}
        testId="chat-composer-reconnecting-spinner"
        variant={undefined}
      />
      <span className="min-w-0 flex-1">{notice}</span>
    </div>
  );
}

export function ChatComposerDeliveryStatus(props: {
  readonly hideReconnecting: boolean;
}): ReactNode {
  const stages = use(QueuedMessageStagesContext);
  const delivery = <UnconfirmedDelivery />;
  return stages.streamReconnecting && !props.hideReconnecting ? (
    <ReconnectingStatus>{delivery}</ReconnectingStatus>
  ) : (
    delivery
  );
}

function UnconfirmedDelivery() {
  const stages = use(QueuedMessageStagesContext);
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
