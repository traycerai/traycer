import type { ReactNode } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  webhookStatus,
  type WebhookStatusTone,
} from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

const DOT = {
  ok: "bg-success",
  quiet: "bg-muted-foreground",
  bad: "bg-warning",
} as const satisfies Record<WebhookStatusTone, string>;

const WORDS = {
  ok: "text-foreground",
  quiet: "text-muted-foreground",
  bad: "text-warning-foreground",
} as const satisfies Record<WebhookStatusTone, string>;

/** A dot and a few words, in the tone of what they tell. */
export function WebhookWords(props: {
  readonly tone: WebhookStatusTone;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 items-start gap-1.75 text-ui-xs",
        WORDS[props.tone],
      )}
    >
      <span aria-hidden className="flex h-lh shrink-0 items-center">
        <span className={cn("size-1.75 rounded-full", DOT[props.tone])} />
      </span>
      <span className="min-w-0">{props.children}</span>
    </span>
  );
}

/**
 * A webhook's status line. Only the answer to a press is read out: the rest
 * counts minutes, and a live region would read each of them.
 */
export function WebhookStatusLine(props: {
  readonly webhook: ConnectorWebhook;
  /** The bot's computer by name, or null while the app does not know it. */
  readonly computer: string | null;
  /** Null for someone who may not see the requests. */
  readonly onOpenRequests: ((opener: HTMLElement) => void) | null;
}) {
  const { webhook, onOpenRequests } = props;
  const now = useSampledNow();
  const press = useWebhookPressStore(
    (state) => state.presses[webhook.bindingId] ?? null,
  );
  const status = webhookStatus(webhook, {
    press,
    now,
    computer: props.computer,
  });
  return (
    <div className="min-w-0" data-testid="webhook-status">
      <WebhookWords tone={status.tone}>
        {status.opensRequests && onOpenRequests !== null ? (
          <button
            type="button"
            className="relative z-1 rounded-sm text-start underline underline-offset-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3.5"
            onClick={(event) => onOpenRequests(event.currentTarget)}
          >
            {status.text}
          </button>
        ) : (
          status.text
        )}
      </WebhookWords>
      <span role="status" className="sr-only">
        {status.answersPress ? status.text : null}
      </span>
    </div>
  );
}
