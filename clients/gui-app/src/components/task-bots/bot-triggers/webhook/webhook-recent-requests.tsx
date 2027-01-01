import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WebhookRequestList } from "@/hooks/bot-connectors/use-bot-webhooks";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type {
  ConnectorWebhookRefusalReason,
  ConnectorWebhookRequest,
} from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookOutcome } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import {
  webhookClock,
  webhookFailure,
  webhookRequestCount,
  type WebhookStatusTone,
} from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { WebhookWords } from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/** Where a delivered request landed: the bot, a worker or a thread. */
export type WebhookLanding = NonNullable<ConnectorWebhookRequest["landed"]>;

/** One webhook's recent requests, in the place of the list of triggers. */
export function WebhookRecentRequests(props: {
  readonly name: string;
  readonly requests: WebhookRequestList;
  readonly onBack: () => void;
  readonly onOpenLanding: (landing: WebhookLanding) => void;
  readonly send: (requestId: string) => Promise<WebhookOutcome>;
}) {
  const back = useRef<HTMLButtonElement | null>(null);
  // What opened the list left with the triggers it stands in for.
  useEffect(() => back.current?.focus(), []);
  return (
    <section
      aria-label={`${props.name}: recent requests`}
      className="flex min-w-0 flex-col gap-3"
      data-testid="webhook-recent-requests"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Button
          ref={back}
          type="button"
          size="icon-touch"
          variant="muted"
          aria-label="Back to triggers"
          onClick={props.onBack}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <h2 className="min-w-0 truncate text-ui-sm font-medium text-foreground">
          {props.name} · recent requests
        </h2>
      </div>
      <RequestList
        requests={props.requests}
        onOpenLanding={props.onOpenLanding}
        send={props.send}
      />
    </section>
  );
}

function RequestList(props: {
  readonly requests: WebhookRequestList;
  readonly onOpenLanding: (landing: WebhookLanding) => void;
  readonly send: (requestId: string) => Promise<WebhookOutcome>;
}) {
  const {
    query: requests,
    rows,
    unsettled,
    showOlder,
    loadingOlder,
    olderFailed,
  } = props.requests;
  const now = useSampledNow();
  const slot = useWriteSlot<string>();
  const [failed, setFailed] = useState<{
    readonly id: string;
    readonly text: string;
  } | null>(null);
  if (requests.isPending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="webhook-requests-loading"
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (props.requests.denied || requests.data === undefined) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-ui-xs text-destructive">
          Couldn’t load recent requests.
        </span>
        <Button
          type="button"
          variant="ghost"
          size="default-touch"
          disabled={requests.isFetching}
          onClick={() => {
            void requests.refetch();
          }}
        >
          Retry
          {requests.isFetching ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="inherit"
            />
          ) : null}
        </Button>
      </div>
    );
  }
  if (rows.length === 0 && showOlder === null) {
    return <WebhookWords tone="quiet">No requests yet</WebhookWords>;
  }
  const send = (id: string): void => {
    const release = slot.take(id);
    if (release === null) return;
    setFailed(null);
    void props
      .send(id)
      .then((outcome) => {
        if (outcome === "offline" || outcome === "refused") {
          setFailed({
            id,
            text: webhookFailure("Couldn’t send", outcome === "offline"),
          });
        }
      })
      .finally(release);
  };
  return (
    <>
      <ul className="@container grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] divide-y divide-border/60 rounded-lg border border-border/60">
        {rows.map((request) => (
          <RequestRow
            key={request.id}
            request={request}
            now={now}
            failed={requestFailure(request, unsettled, failed)}
            sending={slot.holder}
            onSend={send}
            onOpenLanding={props.onOpenLanding}
          />
        ))}
      </ul>
      {showOlder === null ? null : (
        <div className="text-center">
          <Button
            type="button"
            variant="link"
            size="default-touch"
            className="w-full"
            disabled={loadingOlder}
            onClick={showOlder}
          >
            {loadingOlder ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="inherit"
              />
            ) : null}
            Show older
          </Button>
          <div className="min-h-lh text-ui-xs text-destructive">
            {olderFailed ? (
              <span role="alert">
                Couldn&apos;t load older requests. Try again.
              </span>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * A Send that got no answer says so until a read tells what became of the
 * request. One that went after all, or can no longer go, tells so itself.
 */
function requestFailure(
  request: ConnectorWebhookRequest,
  unsettled: ReadonlyArray<string>,
  failed: { readonly id: string; readonly text: string } | null,
): string | null {
  if (unsettled.includes(request.id)) {
    return webhookFailure("Couldn’t send", true);
  }
  return request.canSend && failed?.id === request.id ? failed.text : null;
}

const ROW =
  "col-span-full grid min-h-11 min-w-0 grid-cols-subgrid items-center gap-x-3.5 gap-y-1.5 px-3 py-2.5 text-start";

function RequestRow(props: {
  readonly request: ConnectorWebhookRequest;
  readonly now: number;
  readonly failed: string | null;
  /** The request being sent, or null. */
  readonly sending: string | null;
  readonly onSend: (requestId: string) => void;
  readonly onOpenLanding: (landing: WebhookLanding) => void;
}) {
  const { request, sending } = props;
  const { landed } = request;
  const words = (
    <>
      <time
        dateTime={request.at}
        className="self-start pt-0.5 text-ui-xs text-muted-foreground tabular-nums @md:self-center @md:pt-0"
      >
        {webhookClock(request.at, props.now)}
      </time>
      <span className="col-span-2 min-w-0 truncate text-ui-sm @md:col-span-1">
        {request.title ?? (
          <span className="text-muted-foreground">
            {webhookRequestCount(request.count)}
          </span>
        )}
      </span>
    </>
  );
  const outcome =
    props.failed === null ? (
      <RequestOutcome request={request} />
    ) : (
      <span role="alert">
        <WebhookWords tone="bad">{props.failed}</WebhookWords>
      </span>
    );
  if (landed !== null) {
    return (
      <li className="col-span-full grid grid-cols-subgrid">
        <button
          type="button"
          className={cn(
            ROW,
            "outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
          )}
          onClick={() => props.onOpenLanding(landed)}
        >
          {words}
          <RowEnd>
            {outcome}
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </RowEnd>
        </button>
      </li>
    );
  }
  return (
    <li className={ROW}>
      {words}
      <RowEnd>
        {outcome}
        {request.canSend ? (
          <Button
            type="button"
            size="default-touch"
            variant="outline"
            aria-disabled={sending === null ? undefined : true}
            aria-label={
              request.title === null
                ? undefined
                : `Send to bot: ${request.title}`
            }
            onClick={() => props.onSend(request.id)}
          >
            {sending === request.id ? (
              <AgentSpinningDots
                className={undefined}
                testId="webhook-request-sending"
                variant={undefined}
                tone="inherit"
              />
            ) : null}
            Send to bot
          </Button>
        ) : null}
      </RowEnd>
    </li>
  );
}

/** What became of it: beside the title, or under it where the list is narrow. */
function RowEnd(props: { readonly children: ReactNode }) {
  return (
    <span className="col-span-2 col-start-2 flex min-w-0 items-center justify-between gap-3 @md:col-span-1 @md:col-start-3 @md:justify-end">
      {props.children}
    </span>
  );
}

function RequestOutcome(props: { readonly request: ConnectorWebhookRequest }) {
  const { tone, text } = requestOutcome(props.request);
  return <WebhookWords tone={tone}>{text}</WebhookWords>;
}

function requestOutcome(request: ConnectorWebhookRequest): {
  readonly tone: WebhookStatusTone;
  readonly text: string;
} {
  switch (request.outcome) {
    case "delivered":
      return { tone: "ok", text: "Delivered" };
    case "waiting":
      return { tone: "bad", text: "Waiting" };
    case "paused":
      return { tone: "bad", text: "Paused" };
    case "expired":
      return { tone: "bad", text: "Expired" };
    case "repeat":
      return { tone: "quiet", text: "Repeat" };
    case "refused":
      return {
        tone: "bad",
        text: request.reason === null ? "Refused" : REFUSED[request.reason],
      };
  }
}

const REFUSED = {
  wrong_key: "Wrong key",
  old_key: "Old key",
  no_key: "No key",
  signature_not_recognised: "Signature not recognised",
  too_large: "Over 1 MB",
  not_a_post: "Not a POST",
} as const satisfies Record<ConnectorWebhookRefusalReason, string>;
