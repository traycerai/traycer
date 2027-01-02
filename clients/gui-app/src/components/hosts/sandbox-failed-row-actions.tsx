import { ScopedSandboxRetry } from "@/components/settings/panels/scoped-sandbox-create";
import { useState, type ReactNode } from "react";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_PROVIDER_FAILED,
  type SandboxCreateAccepted,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  isSandboxTerminalState,
  SANDBOX_REFUSAL_CODE_PAYER_NOT_AVAILABLE,
  type SandboxControlFailure,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { SandboxDestroyDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { useOpenAutomationTerminal } from "@/components/settings/panels/use-open-automation-terminal";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { sandboxCreditsOf } from "@/hooks/sandboxes/sandbox-credits";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  SandboxCreateError,
  useSandboxCreate,
} from "@/hooks/sandboxes/use-sandbox-create-mutation";
import { useAccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useDefaultTraycerAccount } from "@/hooks/traycer-accounts/use-traycer-accounts";
import {
  sandboxOperationShown,
  useSandboxOperation,
  useSandboxOperationInFlight,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import {
  sandboxRowActions,
  type SandboxPageConfiguration,
  type SandboxRowActions,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  retryPayerLine,
  sandboxVerbPendingLine,
} from "@/lib/sandboxes/sandbox-strings";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  useFailedRowRetryAccount,
  useSandboxFailedRowRetryStore,
} from "@/stores/sandboxes/sandbox-failed-row-retry-store";

function failedRowRetryScope(
  userId: string | null,
  sandboxId: string,
): string | null {
  return userId === null ? null : `${userId}:${sandboxId}`;
}

/** Nothing more can come of the create this refused, so a Retry is a new one. */
function refusalEndsAttempt(failure: SandboxControlFailure | null): boolean {
  if (failure?.kind !== "refused") return false;
  switch (failure.code) {
    case SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT:
      return failure.status === 402;
    case SANDBOX_REFUSAL_CODE_PAYER_NOT_AVAILABLE:
      return failure.status === 400;
    case SANDBOX_REFUSAL_CODE_PROVIDER_FAILED:
      return (
        failure.status === 502 &&
        "createdSandbox" in failure &&
        failure.createdSandbox !== undefined
      );
    default:
      return false;
  }
}

async function sendClaimedRetry(
  send: () => Promise<SandboxCreateAccepted>,
  accountAndRow: string | null,
  requestKey: string,
): Promise<void> {
  let clearKey = false;
  try {
    const accepted = await send();
    clearKey = isSandboxTerminalState(accepted.sandbox.state);
  } catch (error: unknown) {
    clearKey =
      error instanceof SandboxCreateError && refusalEndsAttempt(error.failure);
  } finally {
    useSandboxFailedRowRetryStore
      .getState()
      .settle(accountAndRow, requestKey, clearKey);
  }
}

/** A chat's Retry waits until its sandbox's environment is identified. */
export function SandboxFailedChatActions(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const environments = useEnvironmentListQuery(
    props.summary.environmentId !== null,
  );
  const configuration = sandboxConfigurationOf(props.summary, configurations);
  // The resolver's Personal fallback is not proof: both personal sandboxes
  // and team pods can carry an environment id without a recorded creator,
  // and a missing environment id says nothing about whose it is.
  const personal =
    environments.data?.environments.some(
      (environment) =>
        environment.environmentId === props.summary.environmentId &&
        environment.ownerKind === "user",
    ) === true;
  const resolved =
    configuration?.kind === "personal" && !configuration.scope && !personal
      ? null
      : configuration;
  if (props.summary.kind === "automation") {
    return (
      <SandboxFailedPodActions
        summary={props.summary}
        configuration={resolved}
      />
    );
  }
  return (
    <SandboxFailedRowActions
      summary={props.summary}
      configuration={resolved}
      credits={
        resolved === null
          ? null
          : sandboxCreditsOf(props.summary, configurations)
      }
    />
  );
}

/**
 * A failed pod's chat slot. Its Retry starts the same pod through Automations,
 * as its Settings row's Retry does; a failed pod is never created again.
 */
function SandboxFailedPodActions(props: {
  readonly summary: SandboxSummary;
  /** `null` holds Retry back. */
  readonly configuration: SandboxPageConfiguration | null;
}): ReactNode {
  const { summary, configuration } = props;
  const automation = useOpenAutomationTerminal({
    existing: { hostId: summary.hostId, sandboxId: summary.id, awake: false },
    teamEnvironmentId:
      configuration?.kind === "team" ? summary.environmentId : null,
  });
  const operation = useSandboxOperation(summary.id);
  const pendingVerb = operation?.kind === "pending" ? operation.verb : null;
  const busy = pendingVerb !== null || automation.starting;
  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
      {automation.failure === null ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {automation.failure}
        </p>
      )}
      <FailedRowRetryButton
        pendingVerb={pendingVerb}
        busy={busy}
        disabled={busy || configuration === null}
        onRetry={automation.retry}
      />
      <FailedRowDetailsButton sandboxId={summary.id} />
    </div>
  );
}

function FailedRowRetryButton(props: {
  readonly pendingVerb: SandboxRowVerb | null;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="sandbox-row-retry"
      disabled={props.disabled}
      onClick={props.onRetry}
    >
      {props.busy ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {props.pendingVerb === null ? (
        "Retry"
      ) : (
        <span role="status">{sandboxVerbPendingLine(props.pendingVerb)}</span>
      )}
    </Button>
  );
}

function FailedRowDetailsButton(props: {
  readonly sandboxId: string;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => requestSandboxPage(props.sandboxId, null)}
    >
      Details
    </Button>
  );
}

interface SandboxFailedRowProps {
  readonly summary: SandboxSummary;
  /** `null` holds Retry back. */
  readonly configuration: SandboxPageConfiguration | null;
  readonly credits: SandboxPageConfiguration | null;
}

/** The chat slot's controls for a failed create. */
export function SandboxFailedRowActions(
  props: SandboxFailedRowProps,
): ReactNode {
  const { summary, configuration, credits } = props;
  return (
    <SandboxFailedRow {...props} onCloseAutoFocus={undefined}>
      {({ actions, pendingVerb, busy, operation, ...row }) => (
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
          {pendingVerb !== null || actions.primary === "retry" ? (
            <FailedRowRetryButton
              pendingVerb={pendingVerb}
              busy={busy}
              disabled={busy || configuration === null}
              onRetry={row.retry}
            />
          ) : null}
          {row.retryPayer === null ? null : (
            <span className="min-w-0 text-ui-xs wrap-anywhere text-muted-foreground">
              {row.retryPayer}
            </span>
          )}
          <FailedRowDetailsButton sandboxId={summary.id} />
          {pendingVerb === null && actions.menu.includes("destroy") ? (
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              disabled={busy}
              data-testid="sandbox-row-menu-destroy"
              aria-label={`Destroy ${summary.displayName}`}
              onClick={row.destroy}
            >
              Destroy
            </Button>
          ) : null}
          <SandboxOperationFailure
            sandboxId={summary.id}
            name={summary.displayName}
            hostId={summary.hostId}
            configuration={credits ?? undefined}
            operation={operation}
            busy={busy}
            onDetails={() => requestSandboxPage(summary.id, null)}
            onRetry={row.retryDestroy}
          />
        </div>
      )}
    </SandboxFailedRow>
  );
}

/** What a failed create offers, and where its last action stands. */
export interface SandboxFailedRowState {
  readonly actions: SandboxRowActions;
  readonly pendingVerb: SandboxRowVerb | null;
  /** A verb or a Retry has not settled. */
  readonly busy: boolean;
  /** The last Destroy, where it failed or left the sandbox as it is. */
  readonly operation: SandboxRowOperation | null;
  /** Whose credits a Retry uses; `null` where the row offers none. */
  readonly retryPayer: string | null;
  readonly retry: () => void;
  /** Asks first. */
  readonly destroy: () => void;
  /** Asks first, as `destroy` does; `null` unless what failed was a Destroy. */
  readonly retryDestroy: (() => void) | null;
  readonly dialogOpen: boolean;
  readonly inFlight: boolean;
}

function matchingScope(
  configuration: SandboxFailedRowProps["configuration"],
  summary: SandboxFailedRowProps["summary"],
) {
  const scope = configuration?.scope;
  return scope?.id === summary.environmentId ? scope : null;
}

function useRetryInFlight(accountAndRow: string | null) {
  return useSandboxFailedRowRetryStore(
    (state) =>
      accountAndRow !== null &&
      state.byAccountAndRow[accountAndRow]?.inFlight === true,
  );
}

/**
 * The failed-create row's safe actions, shared by Settings and the chat slot,
 * which `children` draws. The dialog is outside it, so a row that draws
 * nothing keeps an open one.
 */
export function SandboxFailedRow(
  props: SandboxFailedRowProps & {
    readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
    readonly children: (row: SandboxFailedRowState) => ReactNode;
  },
): ReactNode {
  const { summary, configuration } = props;
  const [review, showReview] = useState(false);
  const scope = matchingScope(configuration, summary);
  const accountCredits = useAccountCredits(null);
  const accountAndRow = useAuthStore((state) =>
    failedRowRetryScope(state.contextMetadata?.userId ?? null, summary.id),
  );
  const createAccount = useDefaultTraycerAccount();
  const retryAccount = useFailedRowRetryAccount(accountAndRow) ?? createAccount;
  // Whose credits a Retry draws on, which the failed row's need not be. Not
  // known: worded as for someone who cannot buy.
  const retryCredits =
    configuration === null ? null : accountCredits(configuration, retryAccount);
  const buysTeamCredits = useOffersAddCredits(retryCredits);
  const create = useSandboxCreate("toast", buysTeamCredits);
  const operation = useSandboxOperation(summary.id);
  const operationInFlight = useSandboxOperationInFlight(summary.id);
  const [destroyOpen, setDestroyOpen] = useState(false);
  const actions = sandboxRowActions({
    summary,
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
  });
  const pendingVerb = operation?.kind === "pending" ? operation.verb : null;
  // Failures follow a sandbox here from other surfaces; this row shows only
  // a failure of the Destroy it offers. Its callers route pods elsewhere, but
  // the prop still admits one, so a pod's would stay hidden here.
  const shown = sandboxOperationShown(
    summary.kind,
    operation,
    (verb) => verb === "destroy" && actions.menu.includes("destroy"),
  );
  const retryInFlight = useRetryInFlight(accountAndRow);
  const busy = pendingVerb !== null || create.isPending || retryInFlight;

  const retry = async (): Promise<void> => {
    if (configuration === null || actions.primary !== "retry" || busy) return;
    const sameAccount = (): boolean =>
      failedRowRetryScope(signedInUserId(), summary.id) === accountAndRow;
    if (!sameAccount()) return;
    const claim = await useSandboxFailedRowRetryStore
      .getState()
      .claim(
        accountAndRow,
        configuration.kind === "personal" ? retryAccount : null,
      );
    if (claim === null) return;
    const { key: requestKey, account } = claim;
    // The claim can wait for another window's, and the sign-in can end then.
    if (!sameAccount()) {
      useSandboxFailedRowRetryStore
        .getState()
        .settle(accountAndRow, requestKey, false);
      return;
    }
    const claimedCredits = accountCredits(configuration, account);
    await sendClaimedRetry(
      () =>
        create.mutateAsync({
          request: {
            os: summary.os,
            cpus: summary.cpus,
            memoryMb: summary.memoryMb,
            diskMb: summary.diskMb,
            region: summary.region,
            displayName: summary.displayName,
            idleMinutes: summary.idleMinutes,
            ...(summary.os === "linux" &&
            summary.keepProgramsMinutes !== undefined
              ? { keepProgramsMinutes: summary.keepProgramsMinutes }
              : {}),
            burst: false,
            createdByHostId: null,
            createdByAgentId: null,
            environmentId: summary.environmentId,
            // A row's null is never; on a create, null uses the default.
            destroyAfterRestingMinutes: summary.destroyAfterRestingMinutes ?? 0,
            createdByTaskId: null,
            clientRequestId: requestKey,
            ...(configuration.kind === "personal"
              ? { accountContext: account }
              : {}),
          },
          teamName:
            claimedCredits?.kind === "team" ? claimedCredits.teamName : null,
        }),
      accountAndRow,
      requestKey,
    );
  };

  const askDestroy = (): void => setDestroyOpen(true);

  return (
    <>
      {props.children({
        actions,
        pendingVerb,
        busy,
        operation: shown,
        retryPayer:
          configuration === null || actions.primary !== "retry"
            ? null
            : retryPayerLine(retryCredits),
        retry: () => (scope ? showReview(true) : void retry()),
        destroy: askDestroy,
        retryDestroy:
          shown?.kind === "failed" && shown.verb === "destroy"
            ? askDestroy
            : null,
        dialogOpen: destroyOpen || review,
        inFlight: busy || operationInFlight,
      })}
      {review && scope ? (
        <ScopedSandboxRetry
          home={scope}
          summary={summary}
          close={() => showReview(false)}
        />
      ) : null}
      <SandboxDestroyDialog
        sandbox={summary}
        name={summary.displayName}
        hostState={undefined}
        open={destroyOpen}
        onOpenChange={setDestroyOpen}
        onCloseAutoFocus={props.onCloseAutoFocus}
        onDestroyed={null}
      />
    </>
  );
}
