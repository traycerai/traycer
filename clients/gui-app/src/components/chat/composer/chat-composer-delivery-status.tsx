import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";

const CHAT_STREAM_RECONNECTING_COPY =
  "Reconnecting. Your messages go out when the connection is back.";

const ReconnectNotice = createContext<string | null>(null);

/** Keep time above the editor, which remounts when a queue edit ends. */
export function ChatReconnectClock(props: {
  readonly hideReconnecting: boolean;
  readonly children: ReactNode;
}) {
  const stages = use(QueuedMessageStagesContext);
  const active = stages.streamReconnecting && !props.hideReconnecting;
  const [notice, setNotice] = useState<string | null>(null);
  if (!active && notice !== null) setNotice(null);
  useEffect(() => {
    if (!active) return;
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
  }, [active]);
  return <ReconnectNotice value={notice}>{props.children}</ReconnectNotice>;
}

export function ChatComposerDeliveryStatus(): ReactNode {
  const notice = use(ReconnectNotice);
  if (notice === null) return <UnconfirmedDelivery />;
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
