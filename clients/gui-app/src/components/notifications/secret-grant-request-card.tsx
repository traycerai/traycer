import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { SecretRequestOriginHeader } from "@/components/notifications/secret-request-origin-header";
import { GrantRequestCardActiveContent } from "@/components/notifications/secret-grant-request-card-active-content";
import { SecretGrantRequestLegacyDecision } from "@/components/notifications/secret-grant-request-legacy-decision";
import {
  useGrantRequestCardData,
  type UseGrantRequestCardDataResult,
} from "@/hooks/sandboxes/use-grant-request-card-data";
import { useGrantRequestCardResolveActions } from "@/hooks/sandboxes/use-grant-request-card-resolve-actions";
import { useGrantRequestGithubDetailRefetch } from "@/hooks/sandboxes/use-grant-request-github-detail-refetch";
import { useSecretRequestOriginLookupQuery } from "@/hooks/sandboxes/use-secret-request-origin-lookup-query";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import {
  type SecretGrantRequestCardOrigin,
  type SecretRequestCandidate,
} from "@/lib/sandboxes/secret-request-view-model";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

export function SecretGrantRequestCard(props: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
  readonly origin?: SecretGrantRequestCardOrigin;
  readonly createdAt?: number | null;
  readonly suppressAsideTimestamp?: boolean | undefined;
}): ReactNode {
  const { detail, resolved } = props;
  const needsOriginLookup = detail.environmentId === null;
  const originQuery = useSecretRequestOriginLookupQuery(
    detail.requestId,
    detail.hostId ?? null,
    needsOriginLookup,
  );
  const verifiedEnvironmentId =
    detail.environmentId ??
    (originQuery.data?.kind === "ok"
      ? originQuery.data.body.environmentId
      : null);

  if (needsOriginLookup) {
    if (originQuery.isFetching) {
      return <LoadingDetail />;
    }
    if (
      originQuery.data === undefined ||
      originQuery.data.kind === "skipped" ||
      originQuery.data.kind === "unauthorized" ||
      originQuery.data.kind === "not-found" ||
      originQuery.data.kind === "network-error"
    ) {
      return (
        <UnverifiedOrigin
          onRetry={() => {
            void originQuery.refetch();
          }}
          loading={originQuery.isFetching}
        />
      );
    }
  }

  if (verifiedEnvironmentId === null) {
    return (
      <UnverifiedOrigin
        onRetry={() => {
          void originQuery.refetch();
        }}
        loading={originQuery.isFetching}
      />
    );
  }

  return (
    <SecretGrantRequestCardBody
      detail={detail}
      resolved={resolved}
      environmentId={verifiedEnvironmentId}
      origin={props.origin}
      createdAt={props.createdAt}
      suppressAsideTimestamp={props.suppressAsideTimestamp}
    />
  );
}

function SecretGrantRequestCardBody(props: {
  readonly detail: GrantRequestDetail;
  readonly resolved: boolean;
  readonly environmentId: string;
  readonly origin?: SecretGrantRequestCardOrigin;
  readonly createdAt?: number | null;
  readonly suppressAsideTimestamp?: boolean | undefined;
}): ReactNode {
  const { detail } = props;
  const data = useGrantRequestCardData({
    detail,
    resolved: props.resolved,
    environmentId: props.environmentId,
    origin: props.origin,
  });

  useGrantRequestGithubDetailRefetch({
    enabled:
      !data.isTerminal &&
      (data.activeStep === "github-inspect" || data.awaitingGitHubReturn),
    refetch: data.detailQuery.refetch,
  });

  return (
    <div
      data-testid="secret-grant-request-card"
      className="flex w-full min-w-0 flex-col gap-2 text-ui-xs"
    >
      <SecretRequestOriginHeader
        originDisplay={data.originDisplay}
        teamName={detail.teamName}
        createdAt={props.createdAt}
        showAsideTimestamp={props.suppressAsideTimestamp !== true}
        trailing={undefined}
        onOpenChat={props.origin?.onOpenChat ?? null}
      />
      <SecretGrantRequestCardAnswer
        detail={detail}
        environmentId={props.environmentId}
        origin={props.origin}
        data={data}
      />
    </div>
  );
}

/**
 * Which answer the card offers follows the server's negotiated capability: a
 * settled request shows its outcome whatever the server supports; otherwise a
 * server without `requestResolve` keeps the legacy decision controls.
 */
function SecretGrantRequestCardAnswer(props: {
  readonly detail: GrantRequestDetail;
  readonly environmentId: string;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
  readonly data: UseGrantRequestCardDataResult;
}): ReactNode {
  const { data } = props;
  if (data.terminalView === null && data.negotiation === "legacy") {
    return (
      <SecretGrantRequestLegacyDecision
        environmentId={props.environmentId}
        requestId={props.detail.requestId}
        teamName={props.detail.teamName}
        secretName={props.detail.secretName}
        canDecide={
          data.canonical?.canDecide ?? props.detail.canDecide !== false
        }
      />
    );
  }
  if (data.terminalView === null && data.negotiation === "loading") {
    return <LoadingDetail />;
  }
  return (
    <SecretGrantRequestResolveContent
      detail={props.detail}
      environmentId={props.environmentId}
      origin={props.origin}
      data={data}
    />
  );
}

function SecretGrantRequestResolveContent(props: {
  readonly detail: GrantRequestDetail;
  readonly environmentId: string;
  readonly origin: SecretGrantRequestCardOrigin | undefined;
  readonly data: UseGrantRequestCardDataResult;
}): ReactNode {
  const { data, environmentId } = props;
  const resolveActions = useGrantRequestCardResolveActions({
    environmentId,
    requestId: props.detail.requestId,
    userId: data.userId,
    deliveryUncertain: data.shared.deliveryUncertain,
    canonical: data.canonical,
    linkedAccessRevision: data.linkedAccessRevision,
    detailRefetch: () => data.detailQuery.refetch(undefined),
    clearTransient: data.transient.clearTransient,
    setDuplicateServerName: data.transient.setDuplicateServerName,
    remountCreateForm: data.transient.remountCreateForm,
    setStep: data.setStep,
    setChooserError: data.setChooserError,
    setGithubError: data.setGithubError,
    setRefusal: data.setRefusal,
    clearChooserErrors: data.clearChooserErrors,
  });
  const retryDetail = (): void => {
    if (data.negotiation === "unknown") {
      void data.capabilitiesQuery.refetch();
    }
    resolveActions.runCheckStatus();
  };

  return (
    <GrantRequestCardActiveContent
      activeStep={data.activeStep}
      terminalView={data.terminalView}
      deliveryUncertain={data.shared.deliveryUncertain}
      refusal={data.refusal}
      detailFailure={data.detailFailure}
      canonical={data.canonical}
      stepFlags={data.stepFlags}
      permitted={data.permitted}
      detailTeamName={props.detail.teamName}
      destinationLabel={data.destinationLabel}
      sandboxLabel={data.sandboxLabel}
      reasonPreview={data.reasonPreview}
      busy={data.shared.inFlight || resolveActions.busy}
      activeAction={data.shared.activeAction}
      isFetchingDetail={data.detailQuery.isFetching}
      selectedSecretId={data.selectedSecretId}
      chooserError={data.chooserError}
      githubError={data.githubError}
      environmentId={environmentId}
      createFormKey={data.transient.createFormKey}
      duplicateServerName={data.transient.duplicateServerName}
      onOpenTask={props.origin?.onOpenTask ?? null}
      onCheckStatus={resolveActions.runCheckStatus}
      onRetryDetail={retryDetail}
      onDecline={resolveActions.runDecline}
      onAllowLinked={resolveActions.runAllowLinked}
      onSetStep={data.setStep}
      onSelectSecretId={data.setSelectedSecretId}
      onClearTransient={data.transient.clearTransient}
      onSwitchToDuplicate={(candidate: SecretRequestCandidate) => {
        data.setSelectedSecretId(candidate.secretId);
        data.setStep("choose");
      }}
      onSubmitCreateAndLink={resolveActions.runSubmitCreateAndLink}
      onConfirmCandidate={resolveActions.runConfirmCandidate}
      onGitHubAcknowledge={resolveActions.runGitHubAcknowledge}
      onOpenGitHubSetup={data.markGitHubSetupOpened}
    />
  );
}

function UnverifiedOrigin(props: {
  readonly onRetry: () => void;
  readonly loading: boolean;
}): ReactNode {
  return (
    <div
      data-testid="secret-grant-request-card"
      className="flex flex-col gap-2"
    >
      <p className="text-ui-xs text-muted-foreground">
        Can&apos;t verify this request&apos;s environment.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.loading}
        data-testid="secret-grant-request-verify-retry"
        onClick={(event) => {
          event.stopPropagation();
          props.onRetry();
        }}
      >
        Retry
      </Button>
    </div>
  );
}

function LoadingDetail(): ReactNode {
  return (
    <div className="flex items-center gap-2 text-muted-foreground">
      <AgentSpinningDots
        className={undefined}
        testId="secret-grant-request-detail-loading"
        variant={undefined}
      />
      <span>Loading request details…</span>
    </div>
  );
}
