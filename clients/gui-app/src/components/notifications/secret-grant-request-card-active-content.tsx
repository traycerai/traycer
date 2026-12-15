import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type {
  GrantRequestDetailFailure,
  GrantRequestResolveRefusal,
} from "@/components/notifications/grant-request-card-body-model";
import type { GrantRequestCardStepFlags } from "@/components/notifications/grant-request-card-step-flags";
import {
  grantRequestSupportsCreateAndLink,
  isGrantRequestDetailLoading,
  resolveLinkedGrantRequestCanonical,
  resolveMissingSummaryCanonical,
  type LinkedGrantRequestCanonical,
} from "@/components/notifications/grant-request-card-canonical";
import {
  SecretRequestChooserView,
  SecretRequestCreateAndLinkView,
  SecretRequestMissingSummary,
} from "@/components/notifications/secret-request-choose-and-add";
import {
  SecretRequestGitHubInspect,
  SecretRequestGitHubRepairSummary,
  SecretRequestGitHubSummary,
} from "@/components/notifications/secret-request-github-review";
import { SecretRequestLinkedReview } from "@/components/notifications/secret-request-linked-review";
import type {
  SecretRequestCandidate,
  SecretRequestCanonicalDetail,
  SecretRequestTerminalView,
} from "@/lib/sandboxes/secret-request-view-model";

type CardStep =
  | "summary"
  | "choose"
  | "create"
  | "github-inspect"
  | "linked-review";

interface GrantRequestCardActiveContentProps {
  readonly activeStep: CardStep;
  readonly terminalView: SecretRequestTerminalView | null;
  readonly deliveryUncertain: boolean;
  readonly refusal: GrantRequestResolveRefusal | null;
  readonly detailFailure: GrantRequestDetailFailure | null;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly permitted: readonly string[];
  readonly detailTeamName: string | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly selectedSecretId: string | null;
  readonly chooserError: string | null;
  readonly githubError: string | null;
  readonly environmentId: string;
  readonly createFormKey: string;
  readonly duplicateServerName: string | null;
  readonly onOpenTask: (() => void) | null | undefined;
  readonly onCheckStatus: () => void;
  readonly onRetryDetail: () => void;
  readonly onDecline: () => void;
  readonly onAllowLinked: () => void;
  readonly onSetStep: (step: CardStep) => void;
  readonly onSelectSecretId: (secretId: string) => void;
  readonly onClearTransient: () => void;
  readonly onSwitchToDuplicate: (candidate: SecretRequestCandidate) => void;
  readonly onSubmitCreateAndLink: (
    name: string,
    value: string,
    patterns: readonly string[],
  ) => void;
  readonly onConfirmCandidate: (candidate: SecretRequestCandidate) => void;
  readonly onGitHubAcknowledge: () => void;
  readonly onOpenGitHubSetup: () => void;
}

type GrantRequestCardRenderer = (
  props: GrantRequestCardActiveContentProps,
) => ReactNode | null;

/**
 * The card's body: the first view that applies wins, and when none does the
 * card still says why it offers no answer instead of rendering nothing.
 */
export function GrantRequestCardActiveContent(
  props: GrantRequestCardActiveContentProps,
): ReactNode {
  for (const render of GRANT_REQUEST_CARD_RENDERERS) {
    const node = render(props);
    if (node !== null) {
      return node;
    }
  }
  return renderGrantRequestNoAnswer(props);
}

function renderGrantRequestTerminal(props: {
  readonly terminalView: SecretRequestTerminalView | null;
  readonly onOpenTask: (() => void) | null | undefined;
}): ReactNode | null {
  if (props.terminalView === null) {
    return null;
  }
  const view = props.terminalView;
  return (
    <div
      data-testid="secret-grant-request-terminal"
      className="flex flex-col gap-1"
    >
      <p
        data-testid="secret-grant-request-terminal-heading"
        className="text-ui-sm font-semibold text-foreground"
      >
        {view.heading}
      </p>
      <p
        data-testid="secret-grant-request-terminal-body"
        className="text-ui-xs text-muted-foreground"
      >
        {view.body}
      </p>
      {view.domainReachLine !== null ? (
        <p
          data-testid="secret-grant-request-terminal-domain-reach"
          className="text-ui-xs text-muted-foreground"
        >
          {view.domainReachLine}
        </p>
      ) : null}
      {view.decidedByLine !== null ? (
        <p
          data-testid="secret-grant-request-decided-by-line"
          className="text-ui-xs text-muted-foreground"
        >
          {view.decidedByLine}
        </p>
      ) : null}
      {view.showOpenTask && (props.onOpenTask ?? null) !== null ? (
        <div className="pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="secret-grant-request-open-task"
            onClick={(event) => {
              event.stopPropagation();
              props.onOpenTask?.();
            }}
          >
            Open task
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function renderGrantRequestRecovery(props: {
  readonly deliveryUncertain: boolean;
  readonly busy: boolean;
  readonly onCheckStatus: () => void;
}): ReactNode | null {
  if (!props.deliveryUncertain) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui-xs text-muted-foreground">
        The connection dropped before we could confirm your answer.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.busy}
        data-testid="secret-grant-request-check-status"
        onClick={(event) => {
          event.stopPropagation();
          props.onCheckStatus();
        }}
      >
        Check status
      </Button>
    </div>
  );
}

function GrantRequestRetryNotice(props: {
  readonly testId: string;
  readonly kind: string;
  readonly heading: string;
  readonly body: string;
  readonly retryTestId: string;
  readonly retryLabel: string;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div
      role="alert"
      data-testid={props.testId}
      data-kind={props.kind}
      className="flex w-full min-w-0 flex-col gap-1.5"
    >
      <p
        data-testid={`${props.testId}-heading`}
        className="text-ui-sm font-semibold text-foreground"
      >
        {props.heading}
      </p>
      <p
        data-testid={`${props.testId}-body`}
        className="text-ui-xs text-muted-foreground"
      >
        {props.body}
      </p>
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.retrying}
          data-testid={props.retryTestId}
          onClick={(event) => {
            event.stopPropagation();
            props.onRetry();
          }}
        >
          {props.retrying ? (
            <AgentSpinningDots
              className={undefined}
              testId={`${props.retryTestId}-spinner`}
              variant={undefined}
            />
          ) : null}
          {props.retryLabel}
        </Button>
      </div>
    </div>
  );
}

const RESOLVE_REFUSAL_COPY: Readonly<
  Record<
    GrantRequestResolveRefusal,
    { readonly heading: string; readonly body: string }
  >
> = {
  gone: {
    heading: "Request not found",
    body: "Traycer couldn't find this request for your account, so your answer wasn't recorded.",
  },
  unauthorized: {
    heading: "Answer not accepted",
    body: "Your account can't answer this request, so your answer wasn't recorded.",
  },
};

function renderGrantRequestRefusal(props: {
  readonly refusal: GrantRequestResolveRefusal | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly onCheckStatus: () => void;
}): ReactNode | null {
  if (props.refusal === null) {
    return null;
  }
  const copy = RESOLVE_REFUSAL_COPY[props.refusal];
  return (
    <GrantRequestRetryNotice
      testId="secret-grant-request-refusal"
      kind={props.refusal}
      heading={copy.heading}
      body={copy.body}
      retryTestId="secret-grant-request-refusal-retry"
      retryLabel="Check status"
      retrying={props.isFetchingDetail === true}
      onRetry={props.onCheckStatus}
    />
  );
}

const DETAIL_FAILURE_COPY: Readonly<
  Record<
    GrantRequestDetailFailure,
    { readonly heading: string; readonly body: string }
  >
> = {
  unauthorized: {
    heading: "Can't open this request",
    body: "Your account doesn't have access to this request.",
  },
  "not-found": {
    heading: "Request not found",
    body: "Traycer couldn't find this request for your account.",
  },
  "network-error": {
    heading: "Couldn't load this request",
    body: "Check your connection, then retry.",
  },
};

function renderGrantRequestDetailFailure(props: {
  readonly detailFailure: GrantRequestDetailFailure | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly onRetryDetail: () => void;
}): ReactNode | null {
  if (props.detailFailure === null) {
    return null;
  }
  const copy = DETAIL_FAILURE_COPY[props.detailFailure];
  return (
    <GrantRequestRetryNotice
      testId="secret-grant-request-detail-failure"
      kind={props.detailFailure}
      heading={copy.heading}
      body={copy.body}
      retryTestId="secret-grant-request-detail-retry"
      retryLabel="Retry"
      retrying={props.isFetchingDetail === true}
      onRetry={props.onRetryDetail}
    />
  );
}

function renderLinkedGrantRequestReview(
  linked: LinkedGrantRequestCanonical,
  props: {
    readonly destinationLabel: string | null;
    readonly sandboxLabel: string | null;
    readonly reasonPreview: string | null;
    readonly busy: boolean;
    readonly activeAction: string | null;
    readonly permitted: readonly string[];
    readonly onDecline: () => void;
    readonly onAllowLinked: () => void;
  },
): ReactNode {
  return (
    <SecretRequestLinkedReview
      secretName={linked.secretName}
      destinationLabel={props.destinationLabel}
      sandboxLabel={props.sandboxLabel}
      scopeNote={linked.linkedScopeMismatch}
      reasonPreview={props.reasonPreview}
      busy={props.busy}
      activeAction={props.activeAction}
      canAllow={props.permitted.includes("allow-linked")}
      onDecline={props.onDecline}
      onAllowLinked={props.onAllowLinked}
    />
  );
}

function renderGrantRequestLinkedActiveStep(props: {
  readonly activeStep: CardStep;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly permitted: readonly string[];
  readonly onDecline: () => void;
  readonly onAllowLinked: () => void;
}): ReactNode | null {
  if (props.activeStep !== "linked-review") {
    return null;
  }
  const linked = resolveLinkedGrantRequestCanonical(
    props.stepFlags.canLinked,
    props.canonical,
  );
  if (linked === null) {
    return null;
  }
  return renderLinkedGrantRequestReview(linked, props);
}

function renderGrantRequestGitHubInspectStep(props: {
  readonly activeStep: CardStep;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly detailTeamName: string | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly githubError: string | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly onSetStep: (step: CardStep) => void;
  readonly onCheckStatus: () => void;
  readonly onGitHubAcknowledge: () => void;
  readonly onOpenGitHubSetup: () => void;
}): ReactNode | null {
  if (props.activeStep !== "github-inspect") {
    return null;
  }
  return (
    <SecretRequestGitHubInspect
      github={props.canonical?.github ?? null}
      isLoadingDetail={isGrantRequestDetailLoading(
        props.isFetchingDetail,
        props.canonical,
      )}
      teamName={props.detailTeamName}
      sandboxLabel={props.sandboxLabel}
      destinationLabel={props.destinationLabel}
      busy={props.busy}
      activeAction={props.activeAction}
      errorMessage={props.githubError}
      canAcknowledge={props.stepFlags.githubCoverageInspection !== null}
      onBack={() => props.onSetStep("summary")}
      onRecheck={props.onCheckStatus}
      onAcknowledge={props.onGitHubAcknowledge}
      onOpenGitHubSetup={props.onOpenGitHubSetup}
    />
  );
}

function renderGrantRequestCreateStep(props: {
  readonly activeStep: CardStep;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly environmentId: string;
  readonly detailTeamName: string | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly chooserError: string | null;
  readonly createFormKey: string;
  readonly duplicateServerName: string | null;
  readonly onSetStep: (step: CardStep) => void;
  readonly onClearTransient: () => void;
  readonly onSwitchToDuplicate: (candidate: SecretRequestCandidate) => void;
  readonly onSubmitCreateAndLink: (
    name: string,
    value: string,
    patterns: readonly string[],
  ) => void;
}): ReactNode | null {
  if (props.activeStep !== "create") {
    return null;
  }
  return (
    <SecretRequestCreateAndLinkView
      key={props.createFormKey}
      environmentId={props.environmentId}
      environmentKind={props.stepFlags.environmentKind}
      teamName={props.detailTeamName}
      initialSecretName={props.stepFlags.requestedSecretName}
      candidates={props.canonical?.candidates ?? []}
      sandboxLabel={props.sandboxLabel}
      destinationLabel={props.destinationLabel}
      reasonPreview={props.reasonPreview}
      busy={props.busy}
      serverError={props.chooserError}
      duplicateServerName={props.duplicateServerName}
      onClearTransient={props.onClearTransient}
      onSwitchToDuplicate={props.onSwitchToDuplicate}
      onBack={() =>
        props.onSetStep(props.stepFlags.canChooseMissing ? "choose" : "summary")
      }
      onSubmitCreateAndLink={props.onSubmitCreateAndLink}
    />
  );
}

function renderGrantRequestChooseStep(props: {
  readonly activeStep: CardStep;
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly chooserError: string | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly selectedSecretId: string | null;
  readonly onSetStep: (step: CardStep) => void;
  readonly onSelectSecretId: (secretId: string) => void;
  readonly onConfirmCandidate: (candidate: SecretRequestCandidate) => void;
}): ReactNode | null {
  if (props.activeStep !== "choose") {
    return null;
  }
  return (
    <SecretRequestChooserView
      candidates={props.canonical?.candidates ?? []}
      selectedSecretId={props.selectedSecretId}
      isLoadingDetail={isGrantRequestDetailLoading(
        props.isFetchingDetail,
        props.canonical,
      )}
      canCreateAndLink={grantRequestSupportsCreateAndLink(props.canonical)}
      sandboxLabel={props.sandboxLabel}
      destinationLabel={props.destinationLabel}
      busy={props.busy}
      activeAction={props.activeAction}
      errorMessage={props.chooserError}
      onSelectSecretId={props.onSelectSecretId}
      onOpenCreate={() => props.onSetStep("create")}
      onBack={() => props.onSetStep("summary")}
      onConfirmCandidate={props.onConfirmCandidate}
    />
  );
}

function renderGrantRequestGitHubRepairStep(props: {
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly detailTeamName: string | null;
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
  readonly onCheckStatus: () => void;
  readonly onOpenGitHubSetup: () => void;
}): ReactNode | null {
  const github = props.stepFlags.githubRepairInspection;
  if (github === null) {
    return null;
  }
  return (
    <SecretRequestGitHubRepairSummary
      github={github}
      teamName={props.detailTeamName}
      destinationLabel={props.destinationLabel}
      reasonPreview={props.reasonPreview}
      busy={props.busy}
      activeAction={props.activeAction}
      onDecline={props.onDecline}
      onCheckAgain={props.onCheckStatus}
      onOpenGitHubSetup={props.onOpenGitHubSetup}
    />
  );
}

function renderGrantRequestGitHubSummaryStep(props: {
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
  readonly onSetStep: (step: CardStep) => void;
}): ReactNode | null {
  const { canGitHub, githubCoverageInspection } = props.stepFlags;
  if (!canGitHub && githubCoverageInspection === null) {
    return null;
  }
  return (
    <SecretRequestGitHubSummary
      destinationLabel={props.destinationLabel}
      reasonPreview={props.reasonPreview}
      busy={props.busy}
      activeAction={props.activeAction}
      onDecline={props.onDecline}
      onInspect={() => props.onSetStep("github-inspect")}
    />
  );
}

function renderGrantRequestLinkedSummaryStep(props: {
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly destinationLabel: string | null;
  readonly sandboxLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly permitted: readonly string[];
  readonly onDecline: () => void;
  readonly onAllowLinked: () => void;
}): ReactNode | null {
  const linked = resolveLinkedGrantRequestCanonical(
    props.stepFlags.canLinked,
    props.canonical,
  );
  if (linked === null) {
    return null;
  }
  return renderLinkedGrantRequestReview(linked, props);
}

function renderGrantRequestMissingStep(props: {
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly destinationLabel: string | null;
  readonly detailTeamName: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
  readonly onCheckStatus: () => void;
  readonly onSetStep: (step: CardStep) => void;
}): ReactNode | null {
  const canonical = resolveMissingSummaryCanonical(
    props.stepFlags.canAddNamedMissing,
    props.stepFlags.canChooseMissing,
    props.canonical,
  );
  if (canonical === null) {
    return null;
  }
  return (
    <SecretRequestMissingSummary
      secretName={props.stepFlags.requestedSecretName}
      destinationLabel={props.destinationLabel}
      environmentKind={props.stepFlags.environmentKind}
      teamName={props.detailTeamName}
      reasonPreview={props.reasonPreview}
      busy={props.busy}
      activeAction={props.activeAction}
      canChooseOrCreate={canonical.supportsCreateAndLink}
      onDecline={props.onDecline}
      onCheckAgain={props.onCheckStatus}
      onAddSecret={() => props.onSetStep("create")}
      onOpenChoose={() => props.onSetStep("choose")}
    />
  );
}

function renderGrantRequestDeclineStep(props: {
  readonly stepFlags: GrantRequestCardStepFlags;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
}): ReactNode | null {
  if (!props.stepFlags.canDecline) {
    return null;
  }
  return (
    <div className="flex justify-end">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.busy}
        data-testid="secret-grant-request-decline"
        onClick={(event) => {
          event.stopPropagation();
          props.onDecline();
        }}
      >
        {props.busy && props.activeAction === "decline" ? (
          <AgentSpinningDots
            className={undefined}
            testId="secret-grant-request-decline-spinner"
            variant={undefined}
          />
        ) : null}
        Decline
      </Button>
    </div>
  );
}

function renderGrantRequestFetching(props: {
  readonly isFetchingDetail: boolean | undefined;
}): ReactNode | null {
  if (props.isFetchingDetail !== true) {
    return null;
  }
  return <GrantRequestDetailLoading />;
}

function renderGrantRequestNoAnswer(props: {
  readonly canonical: SecretRequestCanonicalDetail | null;
  readonly isFetchingDetail: boolean | undefined;
  readonly onRetryDetail: () => void;
}): ReactNode {
  if (props.canonical !== null && !props.canonical.canDecide) {
    return (
      <p
        data-testid="secret-grant-request-read-only"
        className="text-ui-xs text-muted-foreground"
      >
        Only someone who can change secrets in this environment can answer this
        request.
      </p>
    );
  }
  return (
    <GrantRequestRetryNotice
      testId="secret-grant-request-no-answer"
      kind="no-actions"
      heading="No answer available"
      body="This request can't be answered here right now."
      retryTestId="secret-grant-request-detail-retry"
      retryLabel="Retry"
      retrying={props.isFetchingDetail === true}
      onRetry={props.onRetryDetail}
    />
  );
}

const GRANT_REQUEST_CARD_RENDERERS: readonly GrantRequestCardRenderer[] = [
  renderGrantRequestTerminal,
  renderGrantRequestRecovery,
  renderGrantRequestRefusal,
  renderGrantRequestDetailFailure,
  renderGrantRequestLinkedActiveStep,
  renderGrantRequestGitHubInspectStep,
  renderGrantRequestCreateStep,
  renderGrantRequestChooseStep,
  renderGrantRequestGitHubRepairStep,
  renderGrantRequestGitHubSummaryStep,
  renderGrantRequestLinkedSummaryStep,
  renderGrantRequestMissingStep,
  renderGrantRequestDeclineStep,
  renderGrantRequestFetching,
];

function GrantRequestDetailLoading(): ReactNode {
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
