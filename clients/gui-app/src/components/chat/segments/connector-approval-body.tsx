import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { RequestAsk } from "./request-shell";
import {
  fieldLabel,
  hasJudgeReason,
  type ConnectorApproval,
} from "./connector-approval";

function fieldValue(value: unknown): ReactNode {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null) return "None";
  if (typeof value === "string") return value || '""';
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return (
      <ul className="list-disc pl-4">
        {Object.entries(value).map(([key, item]) => (
          <li key={key}>{fieldValue(item)}</li>
        ))}
      </ul>
    );
  return <Fields values={value} />;
}

function Fields({ values }: { readonly values: object }): ReactNode {
  return (
    // Each nested list only has the space left by its parent's value column.
    <dl className="@container m-0 grid min-w-0 gap-y-1 wrap-anywhere">
      {Object.entries(values).map(([key, value]) => (
        <div
          key={key}
          className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 @max-[12rem]:grid-cols-1"
        >
          <dt className="text-muted-foreground">{fieldLabel(key)}</dt>
          <dd className="m-0 whitespace-pre-wrap">{fieldValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ConnectorApprovalBody(props: {
  readonly card: ChatApprovalState;
  readonly call: ConnectorApproval;
  readonly children: ReactNode;
}): ReactNode {
  const { card, call } = props;
  const bot = useReplyQuoteBot()?.botName;
  const [open, setOpen] = useState(call.expand);
  const reason = card.reason?.text ?? "";
  const question =
    call.question ??
    `${bot ? `Let ${bot} use` : "Use"} ${call.service}${call.tool ? `: ${call.tool}` : ""}?`;
  return (
    <>
      {call.question === null ? null : (
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          {call.service}
        </span>
      )}
      {call.unverified ? (
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          <span>Unverified</span> · <bdi>{call.unverified.server}</bdi> /{" "}
          <bdi>{call.unverified.tool}</bdi>
        </span>
      ) : null}
      <RequestAsk>{question}</RequestAsk>
      {call.action === "Reply" ? (
        <Fields
          values={{
            thread: call.fields["thread_ts"] ?? call.fields["thread_id"],
          }}
        />
      ) : null}
      <div className="max-h-64 min-w-0 overflow-y-auto">
        {call.question === null || call.expand ? (
          <Fields values={call.fields} />
        ) : (
          <div className="flex flex-col gap-1 rounded-md bg-foreground/5 px-3 py-2 whitespace-pre-wrap wrap-anywhere">
            {Object.entries(call.text).map(([key, text]) => (
              <p key={key} className="m-0">
                {text}
              </p>
            ))}
          </div>
        )}
      </div>
      <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
        <CollapsibleTrigger
          variant="quiet"
          className="group/details flex w-fit items-center text-ui-xs"
        >
          <ChevronRight
            aria-hidden
            className="size-3 shrink-0 transition-transform group-data-[state=open]/details:rotate-90"
          />
          Details
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1 flex min-w-0 flex-col gap-2">
          {props.children}
          <pre className="m-0 max-h-64 overflow-auto rounded-md bg-foreground/5 p-2 font-mono text-code-sm whitespace-pre-wrap wrap-anywhere">
            {open
              ? JSON.stringify(
                  {
                    tool: card.toolName,
                    description: card.description,
                    input: card.input,
                  },
                  null,
                  2,
                )
              : null}
          </pre>
        </CollapsibleContent>
      </Collapsible>
      {!open && hasJudgeReason(reason) ? (
        <p className="m-0 truncate text-ui-xs text-muted-foreground">
          {reason}
        </p>
      ) : null}
    </>
  );
}
