import { unreachedMessage } from "@/lib/host/lease-unavailability";
import { WifiOff } from "lucide-react";
import { use, useState, type ReactNode } from "react";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { UnsentSendContext } from "@/components/chat/waiting-send-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  QueuedMessageStagesContext,
  ReconnectNotice,
} from "@/components/chat/queued-message-stages";

const CHAT_STREAM_RECONNECTING_COPY =
  "Reconnecting. Your messages go out when the connection is back.";

const accessCopy = {
  lost: "You no longer have access to this task.",
  unconfirmed: "Couldn't check your access. Sending is paused.",
} as const;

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
  const retryable = stages.onRetryConnection !== null;
  const reconnecting =
    (stages.streamReconnecting || stages.awaitingReconnectAccess === true) &&
    (!props.hideReconnecting || retryable);
  // A lease can drop while the stream still works. Keep delivery warnings
  // visible and start the outage clock only when the stream loses access.
  const computerNotice =
    stages.waitingForComputer &&
    !props.hideReconnecting &&
    stages.unconfirmedSendActionIds.size === 0;
  const notice = useReconnectTime(
    reconnecting,
    computerNotice,
    uncertain || stages.sendingPausedForAccess,
    retryable,
  );
  let message = notice;
  if (!reconnecting && computerNotice)
    message = "Reconnecting to your computer.";
  else if (reconnecting && stages.sendingPausedForAccess) {
    message =
      notice === KEPT_COPY
        ? "Still reconnecting. Sending is paused."
        : "Reconnecting. Sending is paused.";
  } else if (reconnecting && uncertain) message = KEPT_COPY;
  return <ReconnectNotice value={message}>{props.children}</ReconnectNotice>;
}

function useReconnectTime(
  reconnecting: boolean,
  computerNotice: boolean,
  immediate: boolean,
  retryable: boolean,
) {
  const gracePassed = useLoadDeadline(
    reconnecting ? "reconnecting" : null,
    3_000,
  );
  // A manual retry starts a new wait without hiding the line for another grace period.
  const prolonged = useLoadDeadline(
    reconnecting && !retryable ? "waiting" : null,
    30_000,
  );
  const [shown, setShown] = useState(false);
  const visible =
    computerNotice ||
    (reconnecting && (shown || immediate || gracePassed || retryable));
  if (shown !== visible) setShown(visible);
  if (!visible) return null;
  return prolonged || retryable ? KEPT_COPY : CHAT_STREAM_RECONNECTING_COPY;
}

export function ChatComposerDeliveryStatus({
  offlineComputer,
  unreached,
  returning,
  computerMoving,
}: {
  readonly computerMoving?: boolean;
  readonly returning?: string | null;
  readonly unreached?: boolean;
  readonly offlineComputer?: string | null;
}): ReactNode {
  const stages = use(QueuedMessageStagesContext);
  const reconnecting = use(ReconnectNotice);
  if (computerMoving) return <UnconfirmedDelivery />;
  if (stages.accessDenial === null && offlineComputer && !returning) {
    if (stages.unconfirmedSendActionIds.size > 0)
      return <UnconfirmedDelivery />;
    return (
      <div
        role="status"
        data-testid="chat-composer-offline"
        className="mb-2 flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
      >
        <WifiOff aria-hidden="true" className="size-4 shrink-0" />
        {unreached ? (
          <span className="min-w-0 wrap-anywhere">
            {unreachedMessage(offlineComputer, "full")} Sending is paused.
          </span>
        ) : (
          <span className="min-w-0 truncate">
            {offlineComputer} is offline — sending is paused
          </span>
        )}
      </div>
    );
  }
  const notice =
    stages.accessDenial === null
      ? (returning ?? reconnecting)
      : accessCopy[stages.accessDenial];
  if (notice === null) return <UnconfirmedDelivery />;
  const connecting = stages.accessDenial === null;
  const retry =
    stages.accessDenial === "lost" ? null : stages.onRetryConnection;
  return (
    <div
      role="status"
      data-testid={
        connecting
          ? "chat-composer-reconnecting"
          : "chat-composer-access-denied"
      }
      className="mb-2 flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
    >
      {connecting ? (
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
