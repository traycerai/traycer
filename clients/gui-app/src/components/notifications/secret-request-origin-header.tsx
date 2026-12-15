import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Bot, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRelativeTimestamp } from "@/lib/relative-time";
import type { SecretRequestOriginDisplay } from "@/lib/sandboxes/secret-request-view-model";

function stopRowActivation(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
): void {
  event.stopPropagation();
}

function formatSandboxSuffix(sandboxLabel: string): string {
  return /\bsandbox$/i.test(sandboxLabel)
    ? sandboxLabel
    : `${sandboxLabel} sandbox`;
}

function OriginTimestamp(props: { readonly createdAt: number }): ReactNode {
  const label = useRelativeTimestamp(props.createdAt);
  return (
    <span
      data-testid="secret-grant-request-timestamp"
      className="text-ui-xs text-muted-foreground tabular-nums"
    >
      {label}
    </span>
  );
}

function OriginByline(props: {
  readonly agentLabel: string | null;
  readonly sandboxLabel: string | null;
}): ReactNode {
  const { agentLabel, sandboxLabel } = props;
  if (agentLabel !== null && sandboxLabel !== null) {
    return (
      <span className="text-ui-sm font-semibold text-foreground">
        {agentLabel}{" "}
        <span className="text-ui-xs font-normal text-muted-foreground">
          · {formatSandboxSuffix(sandboxLabel)}
        </span>
      </span>
    );
  }
  if (agentLabel !== null) {
    return (
      <span className="text-ui-sm font-semibold text-foreground">
        {agentLabel}
      </span>
    );
  }
  if (sandboxLabel !== null) {
    return (
      <span className="text-ui-sm font-semibold text-foreground">
        {formatSandboxSuffix(sandboxLabel)}
      </span>
    );
  }
  return (
    <span className="text-ui-sm font-semibold text-foreground">
      Sandbox request
    </span>
  );
}

function OriginTaskLine(props: {
  readonly taskTitle: string | null;
  readonly canExpandContext: boolean;
}): ReactNode {
  const { taskTitle, canExpandContext } = props;
  if (canExpandContext) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground">
        {taskTitle !== null ? (
          <>
            <span>Task</span>
            <span className="truncate font-medium text-primary group-hover/summary:underline">
              {taskTitle}
            </span>
          </>
        ) : (
          <span className="font-medium text-primary group-hover/summary:underline">
            Why the agent asked
          </span>
        )}
        <ChevronDown
          aria-hidden
          className="size-3.5 shrink-0 text-primary transition-transform group-open/source:rotate-180"
        />
      </span>
    );
  }
  if (taskTitle !== null) {
    return (
      <span className="truncate text-ui-xs text-muted-foreground">
        Task <span className="font-medium text-foreground">{taskTitle}</span>
      </span>
    );
  }
  return null;
}

function OriginAside(props: {
  readonly createdAt: number | null | undefined;
  readonly showTimestamp: boolean;
  readonly trailing: ReactNode | undefined;
  readonly onOpenChat: (() => void) | null | undefined;
}): ReactNode {
  const { createdAt, trailing, onOpenChat, showTimestamp } = props;
  const hasTimestamp =
    showTimestamp && createdAt !== null && createdAt !== undefined;
  const hasChat = onOpenChat !== null && onOpenChat !== undefined;
  if (!hasTimestamp && trailing === undefined && !hasChat) {
    return null;
  }
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        {hasTimestamp ? <OriginTimestamp createdAt={createdAt} /> : null}
        {trailing}
      </div>
      {hasChat ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          data-testid="secret-grant-request-open-chat"
          onClick={(event) => {
            event.stopPropagation();
            onOpenChat();
          }}
          onKeyDown={stopRowActivation}
        >
          Open chat
        </Button>
      ) : null}
    </div>
  );
}

export function SecretRequestOriginHeader(props: {
  readonly originDisplay: SecretRequestOriginDisplay;
  readonly teamName: string | null;
  readonly createdAt: number | null | undefined;
  readonly showAsideTimestamp: boolean | undefined;
  readonly trailing: ReactNode | undefined;
  readonly onOpenChat: (() => void) | null | undefined;
}): ReactNode {
  const { originDisplay, teamName } = props;
  const { agentLabel, sandboxLabel, taskTitle, taskSummary, reason } =
    originDisplay;
  const summaryLabel =
    taskTitle === null
      ? "View request reason"
      : `View task context for ${taskTitle}`;

  const identityContent = (
    <>
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/8 text-primary"
      >
        <Bot className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-nowrap items-baseline gap-x-1.5 overflow-hidden">
          <span className="min-w-0 truncate">
            <OriginByline agentLabel={agentLabel} sandboxLabel={sandboxLabel} />
          </span>
          {teamName !== null ? (
            <span className="shrink-0 whitespace-nowrap text-ui-xs text-muted-foreground">
              · {teamName}
            </span>
          ) : null}
        </span>
        <OriginTaskLine
          taskTitle={taskTitle}
          canExpandContext={originDisplay.canExpandContext}
        />
      </span>
    </>
  );

  return (
    <div
      data-testid="secret-grant-request-origin"
      className="flex w-full min-w-0 flex-col gap-2 pb-2"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        {originDisplay.canExpandContext ? (
          <details
            data-testid="secret-grant-request-context"
            className="group/source min-w-0 flex-1"
          >
            <summary
              aria-label={summaryLabel}
              onClick={stopRowActivation}
              onKeyDown={stopRowActivation}
              className="group/summary flex cursor-pointer list-none items-center gap-2.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden"
            >
              {identityContent}
            </summary>
            <div className="mt-2 flex flex-col gap-2 rounded-md bg-foreground/6 p-2.5 text-ui-xs text-muted-foreground">
              {taskSummary !== null ? (
                <p className="flex flex-col gap-0.5 break-words">
                  <span className="font-semibold text-foreground">Task</span>
                  <span>{taskSummary}</span>
                </p>
              ) : null}
              {reason !== null ? (
                <p className="flex flex-col gap-0.5 break-words whitespace-pre-wrap">
                  <span className="font-semibold text-foreground">
                    {agentLabel ?? "Agent reason"}
                  </span>
                  <span data-testid="secret-grant-request-reason">
                    {reason}
                  </span>
                </p>
              ) : null}
            </div>
          </details>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {identityContent}
          </div>
        )}
        <OriginAside
          createdAt={props.createdAt}
          showTimestamp={props.showAsideTimestamp !== false}
          trailing={props.trailing}
          onOpenChat={props.onOpenChat}
        />
      </div>
    </div>
  );
}
