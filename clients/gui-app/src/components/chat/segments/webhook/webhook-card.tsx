import type { ReactNode, Ref } from "react";
import { Webhook, Zap } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { proposalFindUnitId } from "@/components/chat/segments/proposal-card-text";
import { cn } from "@/lib/utils";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/** What the card says it is, above the webhook's name. */
export type WebhookCardHeading =
  | "Add webhook"
  | "Webhook added"
  | "Webhook"
  | "Webhook removed"
  | "Resume webhook";

/**
 * A webhook in the conversation: what became of it, its name and what the bot
 * does with each request. What a person can do with it is the caller's.
 */
export function WebhookCard(props: {
  readonly blockId: string;
  readonly heading: WebhookCardHeading;
  readonly name: string;
  readonly instruction: string | null;
  /** The link to the worker or thread that gets the requests; none for the bot. */
  readonly receiver: ReactNode;
  readonly menu: ReactNode;
  /** Takes the focus when what had it leaves the card. */
  readonly section: Ref<HTMLElement> | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const { section } = props;
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={`${props.heading}: ${props.name}`}
      data-testid="webhook-card"
      data-mobile-shell-touch-scope=""
      className="@container/webhook flex w-full max-w-md min-w-0 flex-col gap-3 rounded-lg border border-input bg-foreground/3 px-[clamp(0.25rem,50%_-_3rem,0.875rem)] py-3.5 text-ui-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <p
        data-find-skip=""
        className="m-0 flex items-center gap-1.5 text-ui-xs font-semibold tracking-wide text-muted-foreground uppercase"
      >
        <Zap aria-hidden className="size-3.5" />
        {props.heading}
      </p>
      <div className="flex min-w-0 items-center gap-3 @max-[8rem]:flex-col @max-[8rem]:items-start @max-[8rem]:gap-1">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/8"
        >
          <Webhook className="size-5" />
        </span>
        <div
          data-chat-find-unit={proposalFindUnitId(props.blockId)}
          className="min-w-0 flex-1 wrap-anywhere @max-[8rem]:w-full"
        >
          <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="min-w-0 font-medium">{props.name}</span>
            {props.receiver === null ? null : (
              <span
                data-find-skip=""
                className="flex min-w-0 gap-1 text-ui-xs text-muted-foreground"
              >
                <span className="shrink-0">Requests go to</span>
                {props.receiver}
              </span>
            )}
          </p>
          {props.instruction === null ? null : (
            <p className="m-0 text-ui-xs whitespace-pre-line text-muted-foreground">
              {props.instruction}
            </p>
          )}
        </div>
        {props.menu}
      </div>
      {props.children}
    </section>
  );
}

/** Why Allow is asked every time: the address is all a sender needs. */
export function WebhookNoKeyLine(): ReactNode {
  return (
    <p data-find-skip="" className="m-0 text-ui-xs">
      No key: the address alone starts the bot
    </p>
  );
}

const STATUS_TONE = {
  quiet: { text: "text-muted-foreground", dot: "bg-muted-foreground" },
  good: { text: "text-foreground", dot: "bg-success" },
  attention: { text: "text-warning-foreground", dot: "bg-warning" },
} as const;

/** What became of the card itself, with the one thing to press about it. */
export function WebhookCardOutcome(props: {
  readonly tone: keyof typeof STATUS_TONE;
  readonly text: string;
  readonly action: ReactNode;
}): ReactNode {
  const tone = STATUS_TONE[props.tone];
  return (
    <WebhookCardBar action={props.action}>
      <p
        role="status"
        className={cn(
          "m-0 flex min-w-0 items-center gap-2 text-ui-xs wrap-anywhere",
          tone.text,
        )}
      >
        <span
          aria-hidden
          className={cn("size-1.75 shrink-0 rounded-full", tone.dot)}
        />
        {props.text}
      </p>
    </WebhookCardBar>
  );
}

/** The card's last line: how it stands, and what to press about that. */
export function WebhookCardBar(props: {
  readonly children: ReactNode;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div
      data-find-skip=""
      className="flex min-w-0 flex-wrap items-center gap-2 @max-[14rem]:flex-col @max-[14rem]:items-stretch @max-[14rem]:gap-4"
    >
      <div className="min-w-0 flex-1 wrap-anywhere">{props.children}</div>
      {props.action}
    </div>
  );
}

/** The card's answers, at its end as every proposal's are. */
export function WebhookCardAnswers(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-find-skip=""
      className="flex min-w-0 flex-wrap items-center justify-end gap-2 @max-md:w-full"
    >
      {props.children}
    </div>
  );
}

/** What the card waits for, where nobody can press anything. */
export function WebhookPending(props: {
  readonly label: "Preparing" | "Adding";
}): ReactNode {
  return (
    <WebhookCardAnswers>
      <Button type="button" variant="outline" size="default-touch" disabled>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="inherit"
        />
        {props.label}
      </Button>
    </WebhookCardAnswers>
  );
}
