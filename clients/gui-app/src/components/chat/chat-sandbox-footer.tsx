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
import {
  useAccountCredits,
  useSandboxPayerLost,
} from "@/hooks/sandboxes/use-account-credits";
import { useSampledNow } from "@/lib/relative-time";
import { sandboxPayerAccount } from "@/lib/sandboxes/sandbox-payer";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  CHANGE_WHO_PAYS,
  TEAM_NO_LONGER_PAYS,
  costLine,
} from "@/lib/sandboxes/sandbox-strings";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  sandboxFrozenCause,
  sandboxFrozenClock,
} from "@/lib/sandboxes/sandbox-row-lines";
import { useConfigurationBillingUrl } from "@/hooks/sandboxes/use-configuration-billing-url";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { creditLine } from "@/lib/buying/buying-offer";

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
  return (
    <RestingSandboxFooter
      state={state}
      text={props.line.text}
      typingStarts={props.typingStarts}
      changeHost={props.changeHost}
    />
  );
}

function RestingSandboxFooter(props: {
  readonly state: RestingChatSandbox;
  readonly text: string;
  readonly typingStarts: boolean;
  readonly changeHost: ReactNode;
}): ReactNode {
  const accountCredits = useAccountCredits(null);
  const payerLost = useSandboxPayerLost();
  const { sandbox } = props.state;
  if (payerLost(sandbox))
    return (
      <UnpaidSandboxFooter sandbox={sandbox} changeHost={props.changeHost} />
    );
  const credits = accountCredits(
    props.state.configuration,
    sandboxPayerAccount(sandbox),
  );
  if (sandbox.frozen)
    return (
      <FrozenSandboxFooter
        sandbox={sandbox}
        credits={credits}
        changeHost={props.changeHost}
      />
    );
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
          credits,
        )}`;
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1">
        {props.text}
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

const PERSONAL_CREDITS: StageConfiguration = { kind: "personal" };

/** A resting sandbox whose team stopped paying: only its owner's own change starts it. */
function UnpaidSandboxFooter(props: {
  readonly sandbox: RestingChatSandbox["sandbox"];
  readonly changeHost: ReactNode;
}): ReactNode {
  const { sandbox } = props;
  const removal = sandboxFrozenClock(sandbox.frozenAt);
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex min-w-0 shrink-0 flex-col items-start gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 w-full wrap-anywhere font-medium">
        {hostSandboxStateWord(sandbox.state)}
      </p>
      <p className="min-w-0 w-full wrap-anywhere">{TEAM_NO_LONGER_PAYS}</p>
      {removal === null ? null : (
        <p className="min-w-0 w-full wrap-anywhere">{removal}</p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => requestSandboxPage(sandbox.id, null)}
        >
          {CHANGE_WHO_PAYS}
        </Button>
        {props.changeHost}
      </div>
    </div>
  );
}

function FrozenSandboxFooter(props: {
  readonly sandbox: RestingChatSandbox["sandbox"];
  readonly credits: StageConfiguration | null;
  readonly changeHost: ReactNode;
}): ReactNode {
  const { sandbox, credits } = props;
  const offer = useBuyingOffer();
  const personal = credits?.kind === "personal";
  // Credit can also be added elsewhere, so where this app leads nowhere the
  // sandbox can still be resumed from here.
  const addsCredits = personal && offer === "link";
  const cause = sandboxFrozenCause(credits);
  const verb = useSandboxVerb(sandbox);
  const operation = useSandboxOperation(sandbox.id);
  const pending = operation?.kind === "pending";
  const retryVerb =
    !addsCredits &&
    operation?.kind === "failed" &&
    (operation.verb === "start" || operation.verb === "resume")
      ? operation.verb
      : null;
  const billingUrl = useConfigurationBillingUrl(PERSONAL_CREDITS);
  const openBillingPage = useOpenBillingPage();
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
        {personal ? creditLine(cause, null, offer) : cause}
      </p>
      {removal === null ? null : (
        <p className="min-w-0 w-full wrap-anywhere">{removal}</p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {addsCredits ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => openBillingPage(billingUrl, null)}
          >
            Add credits ↗
          </Button>
        ) : (
          <FrozenResumeButton sandbox={sandbox} />
        )}
        <RestingChatActions
          sandboxId={sandbox.id}
          changeHost={props.changeHost}
        />
      </div>
      <SandboxOperationFailure
        sandboxId={sandbox.id}
        name={sandbox.displayName}
        configuration={credits ?? undefined}
        operation={retryVerb === null ? null : operation}
        busy={pending}
        onDetails={() => requestSandboxPage(sandbox.id, null)}
        onRetry={retryVerb === null ? null : () => verb.mutate(retryVerb)}
      />
    </div>
  );
}

function FrozenResumeButton(props: {
  readonly sandbox: RestingChatSandbox["sandbox"];
}): ReactNode {
  const { sandbox } = props;
  const verb = useSandboxVerb(sandbox);
  const operation = useSandboxOperation(sandbox.id);
  const pending = operation?.kind === "pending";
  const wakeVerb = sandbox.state === "stopped" ? "start" : "resume";
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() => verb.mutate(wakeVerb)}
    >
      {pending && (operation.verb !== "resume" || wakeVerb === "resume") ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Resume
    </Button>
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
