import { use, useEffect, useState, type ReactNode } from "react";
import { UnsentSendContext } from "@/components/chat/waiting-send-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  QueuedMessageStagesContext,
  ReconnectNotice,
} from "@/components/chat/queued-message-stages";

const CHAT_STREAM_RECONNECTING_COPY =
  "Reconnecting. Your messages go out when the connection is back.";

const KEPT_COPY = "Still reconnecting. Your messages are kept.";

/** Keep time above the editor, which remounts when a queue edit ends. */
export function ChatReconnectClock(props: {
  readonly hideReconnecting: boolean;
  readonly children: ReactNode;
}) {
  const stages = use(QueuedMessageStagesContext);
  const sends = use(UnsentSendContext);
  const uncertain =
    stages.unconfirmedSendActionIds.size > 0 ||
    (sends !== null &&
      [...sends.values()].some(
        (send) => "deliveryUnknown" in send && send.deliveryUnknown,
      ));
  const active =
    (stages.streamReconnecting || stages.awaitingReconnectAccess === true) &&
    !props.hideReconnecting;
  const [notice, setNotice] = useState<string | null>(null);
  if (!active && notice !== null) setNotice(null);
  if (active && notice === null && (uncertain || stages.sendingPausedForAccess))
    setNotice(CHAT_STREAM_RECONNECTING_COPY);
  useEffect(() => {
    if (!active) return;
    const show = setTimeout(
      () => setNotice(CHAT_STREAM_RECONNECTING_COPY),
      3_000,
    );
    const prolonged = setTimeout(() => setNotice(KEPT_COPY), 30_000);
    return () => {
      clearTimeout(show);
      clearTimeout(prolonged);
    };
  }, [active]);
  let message = active && uncertain ? KEPT_COPY : notice;
  if (active && stages.sendingPausedForAccess) {
    message =
      notice === KEPT_COPY
        ? "Still reconnecting. Sending is paused."
        : "Reconnecting. Sending is paused.";
  }
  return <ReconnectNotice value={message}>{props.children}</ReconnectNotice>;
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
      <span className="min-w-0 flex-1">Delivery not confirmed.</span>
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
