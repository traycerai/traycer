import { useId, useState, type ReactNode } from "react";
import { ChevronRight, Webhook } from "lucide-react";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/** What a request without a title of its own is called. */
export const UNTITLED_REQUEST = "Request";

/** Marks that turn the direction of the text after them. */
const DIRECTION_MARKS = /[\u202a-\u202e\u2066-\u2069]/g;

/**
 * A request a webhook received, as its sender wrote it. Every word but the
 * webhook's name is a stranger's, so all of it is drawn as plain text: no
 * Markdown, and no link that can be pressed.
 */
export function WebhookRequest(props: {
  readonly name: string;
  readonly title: string | null;
  readonly fields: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
  }>;
  /** The body as sent, where the title and the fields don't already show it. */
  readonly body: string | null;
  readonly time: ReactNode;
  readonly senderFindUnitId: string | undefined;
  readonly contentFindUnitId: string | undefined;
}): ReactNode {
  const { body, fields } = props;
  const title = connectorHeaderLabel(props.title ?? "");
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-ui-sm">
      <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
        <Webhook aria-hidden className="size-4 shrink-0" />
        <span className="sr-only">Webhook</span>
        <span
          data-chat-find-unit={props.senderFindUnitId}
          className="min-w-0 flex-1 truncate"
        >
          {connectorHeaderLabel(props.name)}
        </span>
        {props.time}
      </div>
      <div
        data-chat-find-unit={props.contentFindUnitId}
        className="flex min-w-0 flex-col gap-2 wrap-anywhere"
      >
        <p dir="auto" className="m-0 font-semibold">
          {title === "" ? UNTITLED_REQUEST : title}
        </p>
        {fields.length === 0 ? null : (
          <dl className="m-0 grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1">
            {fields.map((field, index) => (
              // A sender may name two fields alike; their order never changes.
              <div key={`${String(index)}:${field.name}`} className="contents">
                <dt dir="auto" className="min-w-22 text-muted-foreground">
                  {connectorHeaderLabel(field.name)}
                </dt>
                <dd dir="auto" className="m-0 min-w-0">
                  {connectorHeaderLabel(field.value)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {body !== null && fields.length === 0 ? (
          <p dir="auto" className="m-0 whitespace-pre-wrap">
            {body.replace(DIRECTION_MARKS, "")}
          </p>
        ) : null}
      </div>
      {body !== null && fields.length > 0 ? <WholeBody body={body} /> : null}
    </div>
  );
}

function WholeBody(props: { readonly body: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div
      data-mobile-shell-touch-scope=""
      className="flex min-w-0 flex-col items-start gap-2"
    >
      <Button
        type="button"
        variant="muted"
        size="inline-xs"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        Show all
      </Button>
      <pre
        id={bodyId}
        dir="auto"
        hidden={!open}
        className="m-0 max-w-full min-w-0 font-mono text-code-sm wrap-anywhere whitespace-pre-wrap"
      >
        {open ? props.body.replace(DIRECTION_MARKS, "") : null}
      </pre>
    </div>
  );
}
