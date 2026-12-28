import { useState, type ReactNode } from "react";
import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { SandboxStopDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxTileWakeButton } from "@/components/hosts/sandbox-tile-state-frame";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  sandboxRetryConfirmation,
  useSandboxOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import type {
  ChatSandboxLine,
  ChatSandboxState,
  RestingChatSandbox,
} from "@/lib/sandboxes/chat-sandbox-state";
import { useSampledNow } from "@/lib/relative-time";
import { costLine } from "@/lib/sandboxes/sandbox-strings";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  sandboxFrozenCause,
  sandboxFrozenClock,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useConfigurationBillingUrl } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * The resolver's footer line under a chat: a resting sandbox whose
 * configuration is known, one on its way or not connected yet that the message
 * box waits for, or an awake one that cannot be reached.
 */
export function ChatSandboxFooter(props: {
  readonly line: ChatSandboxLine | null;
  /** Whether a message box stands over the line, whose first edit starts the sandbox. */
  readonly typingStarts: boolean;
  /** Change host for the chat over the line; `null` where no chat is. */
  readonly changeHost: ReactNode;
}): ReactNode {
  if (props.line?.place !== "footer") return null;
  const state = props.line.state;
  if (state.kind === "unreachable")
    return (
      <UnreachableSandboxFooter state={state} changeHost={props.changeHost} />
    );
  if (state.kind === "connecting" && state.late)
    return (
      <UnreachableSandboxFooter state={state} changeHost={props.changeHost} />
    );
  if (state.kind === "moving" || state.kind === "connecting")
    return (
      <div
        data-chat-sandbox-footer=""
        className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
      >
        <p className="min-w-0 flex-1">{props.line.text}</p>
        {sandboxCapacityWait(state.sandbox) === null ? null : (
          <SandboxCapacityWait summary={state.sandbox} actionOnly />
        )}
      </div>
    );
  if (state.sandbox.frozen)
    return <FrozenSandboxFooter state={state} changeHost={props.changeHost} />;
  const { sandbox } = state;
  const stopped = sandbox.state === "stopped";
  const wake = stopped
    ? " · starts from a cold boot when you type"
    : " · resumes when you type";
  const price =
    sandbox.priceMcPerHour === null
      ? ""
      : ` · ${costLine(
          sandbox.priceMcPerHour.awakeMc,
          sandbox.priceMcPerHour.offer ?? null,
          state.configuration,
        )}`;
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1">
        {props.line.text}
        {props.typingStarts ? wake : ""}
        {price}
      </p>
      <SandboxTileWakeButton
        summary={sandbox}
        verb={stopped ? "start" : "resume"}
        label={stopped ? "Start" : "Resume"}
        variant="outline"
      />
      <RestingChatActions
        sandboxId={sandbox.id}
        changeHost={props.changeHost}
      />
    </div>
  );
}

/** Change host and Details, beside a resting sandbox's own way to wake. */
function RestingChatActions(props: {
  readonly sandboxId: string;
  readonly changeHost: ReactNode;
}): ReactNode {
  if (props.changeHost === null) return null;
  return (
    <>
      {props.changeHost}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => requestSandboxPage(props.sandboxId, null)}
      >
        Details
      </Button>
    </>
  );
}

function FrozenSandboxFooter(props: {
  readonly state: RestingChatSandbox;
  readonly changeHost: ReactNode;
}): ReactNode {
  const { sandbox, configuration } = props.state;
  const verb = useSandboxVerb(sandbox);
  const operation = useSandboxOperation(sandbox.id);
  const pending = operation?.kind === "pending";
  const wakeVerb = sandbox.state === "stopped" ? "start" : "resume";
  const showPending =
    pending && (operation.verb !== "resume" || wakeVerb === "resume");
  const retryVerb =
    configuration.kind === "team" &&
    operation?.kind === "failed" &&
    (operation.verb === "start" || operation.verb === "resume")
      ? operation.verb
      : null;
  const billingUrl = useConfigurationBillingUrl(configuration);
  const openLink = useOpenLink();
  const pageConfiguration = {
    ...configuration,
    environmentId: sandbox.environmentId,
  };
  const removal = sandboxFrozenClock(sandbox.frozenAt);
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex min-w-0 shrink-0 flex-col items-start gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 w-full wrap-anywhere font-medium">
        {hostSandboxStateWord(sandbox.state)} · {HOST_FROZEN_WORD}
      </p>
      <p className="min-w-0 w-full wrap-anywhere">
        {sandboxFrozenCause(pageConfiguration)}
      </p>
      {removal === null ? null : (
        <p className="min-w-0 w-full wrap-anywhere">{removal}</p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {configuration.kind === "team" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => verb.mutate(wakeVerb)}
          >
            {showPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Resume
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void openLink(billingUrl, "account", null)}
          >
            Add credits ↗
          </Button>
        )}
        <RestingChatActions
          sandboxId={sandbox.id}
          changeHost={props.changeHost}
        />
      </div>
      <SandboxOperationFailure
        sandboxId={sandbox.id}
        name={sandbox.displayName}
        configuration={configuration}
        operation={retryVerb === null ? null : operation}
        busy={pending}
        onDetails={() => requestSandboxPage(sandbox.id, null)}
        onRetry={retryVerb === null ? null : () => verb.mutate(retryVerb)}
      />
    </div>
  );
}

function UnreachableSandboxFooter(props: {
  readonly state: Pick<
    Extract<ChatSandboxState, { readonly kind: "unreachable" }>,
    "sandbox" | "lastSeenAt"
  >;
  readonly changeHost: ReactNode;
}): ReactNode {
  const { sandbox, lastSeenAt } = props.state;
  const now = useSampledNow();
  const lastContactMinutes =
    lastSeenAt === null
      ? null
      : Math.max(0, Math.floor((now - lastSeenAt) / 60_000));
  const stop = useSandboxVerb(sandbox);
  const operation = useSandboxOperation(sandbox.id);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const pending = operation?.kind === "pending";
  const retryVerb =
    operation?.kind === "failed" && operation.verb === "stop"
      ? operation.verb
      : null;
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1">
        {sandbox.displayName} is running, but Traycer can’t connect
        {lastContactMinutes === null
          ? ""
          : ` · last contact ${lastContactMinutes} min ago`}
      </p>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => stop.mutate("stop")}
      >
        {pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Stop
      </Button>
      {props.changeHost}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => requestSandboxPage(sandbox.id, null)}
      >
        Details
      </Button>
      <SandboxOperationFailure
        sandboxId={sandbox.id}
        name={sandbox.displayName}
        hostId={sandbox.hostId}
        operation={retryVerb === null ? null : operation}
        busy={pending}
        onDetails={() => requestSandboxPage(sandbox.id, null)}
        onRetry={
          retryVerb === null
            ? null
            : () => {
                const retry = sandboxRetryConfirmation(sandbox.kind, retryVerb);
                if (retry.asks !== null) setConfirmOpen(true);
                else stop.mutate(retry.run);
              }
        }
      />
      {confirmOpen ? (
        <SandboxStopDialog
          sandbox={sandbox}
          name={sandbox.displayName}
          open
          onOpenChange={setConfirmOpen}
        />
      ) : null}
    </div>
  );
}
