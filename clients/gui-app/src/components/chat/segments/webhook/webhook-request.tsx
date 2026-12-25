import { useId, useState, type ReactNode } from "react";
import { ChevronRight, Webhook } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  WEBHOOK_REQUEST_NO_TEXT,
  type WebhookRequestParts,
} from "@/components/chat/segments/webhook/webhook-request-parts";
import { useOutsideFoldBox } from "@/components/courier/outside-fold-box";
import { cn } from "@/lib/utils";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * What an open fold's divider says already, kept for a screen reader and for
 * find, which shows it while its current match is in it. Find passes over the
 * bare `sr-only` class, so it is only ever written under a variant here.
 */
const SAID_BY_THE_DIVIDER = "text-ellipsis not-data-find-whole-line:sr-only";

/**
 * A request a webhook received, as its sender wrote it. Every word but the
 * webhook's name is a stranger's, so all of it is drawn as plain text: no
 * Markdown, and no link that can be pressed.
 */
export function WebhookRequest(props: {
  readonly parts: WebhookRequestParts;
  readonly time: ReactNode;
  readonly senderFindUnitId: string | undefined;
  readonly contentFindUnitId: string | undefined;
}): ReactNode {
  const { fields, name, noText, revealed, text, title } = props.parts;
  const [open, setOpen] = useState(false);
  const wholeId = useId();
  const box = useOutsideFoldBox();
  const titleSaid = box !== null && !box.titled;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-ui-sm">
      <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
        {box === null ? (
          <Webhook aria-hidden className="size-4 shrink-0" />
        ) : null}
        <span className="sr-only">Webhook</span>
        <span
          data-chat-find-unit={props.senderFindUnitId}
          className={
            box === null ? "min-w-0 flex-1 truncate" : SAID_BY_THE_DIVIDER
          }
        >
          {name}
        </span>
        {props.time}
      </div>
      <div
        data-chat-find-unit={props.contentFindUnitId}
        className={cn(
          "flex min-w-0 flex-col gap-2 wrap-anywhere",
          // With its title said by the divider and nothing more to it, a
          // request takes no line, and no gap, until find shows the title.
          titleSaid &&
            saysOnlyItsTitle(props.parts) &&
            "-mt-2 has-data-find-whole-line:mt-0",
        )}
      >
        <p
          dir="auto"
          className={titleSaid ? SAID_BY_THE_DIVIDER : "m-0 font-semibold"}
        >
          {title}
        </p>
        {fields.length === 0 ? null : (
          // A name is the sender's and can be long: it takes what it needs of
          // the row and no more, so the value it belongs to keeps its own.
          <dl className="m-0 grid min-w-0 grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-3 gap-y-1">
            {fields.map((field, index) => (
              // A sender may name two fields alike; their order never changes.
              <div key={`${String(index)}:${field.label}`} className="contents">
                <dt dir="auto" className="min-w-22 text-muted-foreground">
                  {field.label}
                </dt>
                <dd dir="auto" className="m-0 min-w-0">
                  {field.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {noText ? (
          <p className="m-0 text-muted-foreground">{WEBHOOK_REQUEST_NO_TEXT}</p>
        ) : null}
        {text === null ? null : (
          // Show all adds the remainder below and drops the ellipsis as a
          // sibling node so the preview's own text node and its find highlight
          // stay untouched.
          <p dir="auto" className="m-0 whitespace-pre-wrap">
            {text}
            {revealed !== null && !open ? "…" : null}
          </p>
        )}
      </div>
      {revealed === null ? null : (
        <div
          data-mobile-shell-touch-scope=""
          data-find-skip=""
          className="flex min-w-0 flex-col items-start gap-2"
        >
          <Button
            type="button"
            variant="muted"
            size="inline-xs"
            aria-expanded={open}
            aria-controls={wholeId}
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
            id={wholeId}
            dir="auto"
            hidden={!open}
            className="m-0 max-w-full min-w-0 font-mono text-code-sm wrap-anywhere whitespace-pre-wrap"
          >
            {open ? revealed : null}
          </pre>
        </div>
      )}
    </div>
  );
}

function saysOnlyItsTitle({
  fields,
  noText,
  text,
}: WebhookRequestParts): boolean {
  return fields.length === 0 && !noText && text === null;
}
