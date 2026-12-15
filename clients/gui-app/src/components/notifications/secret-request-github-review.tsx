import type { MouseEvent, ReactNode } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";
import { SECRET_REQUEST_ACTIONS_ROW_CLASS } from "@/lib/sandboxes/secret-request-grant-copy";
import {
  describeGitHubBlocker,
  type SecretRequestGitHubInspection,
} from "@/lib/sandboxes/secret-request-view-model";

const ACTION_BUTTON_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-center text-center whitespace-normal break-words";

function repositoryVerificationSentence(
  github: SecretRequestGitHubInspection,
): string {
  const verification = github.repositoryVerification;
  switch (verification.status) {
    case "verified":
      return `Verified ${verification.permission} access to ${verification.repository}. Notify the agent without changing access.`;
    case "unreachable":
      return `We couldn’t verify access to ${verification.repository}. Notify the agent without changing access.`;
    case "unknown":
      return verification.repository === null
        ? "We couldn’t verify repository permissions for this request. Notify the agent without changing access."
        : `We couldn’t verify permission in ${verification.repository}. Notify the agent without changing access.`;
  }
}

export function SecretRequestGitHubRepairSummary(props: {
  readonly github: SecretRequestGitHubInspection;
  readonly teamName: string | null;
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
  readonly onCheckAgain: () => void;
  readonly onOpenGitHubSetup: () => void;
}): ReactNode {
  const openLink = useOpenLink();
  const copy = describeGitHubBlocker(props.github, props.teamName);
  const continuationUrl =
    props.github.canOpenSetup && props.github.continuation !== null
      ? props.github.continuation.url
      : null;
  const disclosure =
    props.github.continuation === null
      ? props.github.scopeDisclosure
      : props.github.continuation.scopeDisclosure;

  const handleSignIn = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    if (continuationUrl === null) return;
    props.onOpenGitHubSetup();
    void openLink(continuationUrl, "auth", event);
  };

  return (
    <div
      data-testid="secret-grant-request-github-repair-summary"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <h3 className="text-ui-sm font-semibold text-foreground">
        {copy.heading}
      </h3>
      {props.reasonPreview !== null ? (
        <p className="text-ui-xs break-words text-foreground">
          {props.reasonPreview}
        </p>
      ) : null}
      <p className="text-ui-xs text-foreground">{copy.detail}</p>
      <p className="text-ui-xs text-muted-foreground">{copy.nextStep}</p>
      {continuationUrl !== null && disclosure.length > 0 ? (
        <p
          data-testid="secret-grant-request-github-scope-disclosure"
          className="rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
        >
          {disclosure}
        </p>
      ) : null}
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={props.busy}
          className={ACTION_BUTTON_CLASS}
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
          Decline request
        </Button>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={props.busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-check-again"
          onClick={(event) => {
            event.stopPropagation();
            props.onCheckAgain();
          }}
        >
          Check again
        </Button>
        {continuationUrl !== null ? (
          <Button
            type="button"
            size="default-touch"
            variant="default"
            disabled={props.busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-sign-in-github"
            onClick={handleSignIn}
          >
            Sign in to GitHub
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SecretRequestGitHubSummary(props: {
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly onDecline: () => void;
  readonly onInspect: () => void;
}): ReactNode {
  const { destinationLabel, reasonPreview, busy, activeAction } = props;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <h3 className="text-ui-sm font-semibold text-foreground">
        Check saved GitHub access
      </h3>
      {reasonPreview !== null ? (
        <p className="text-ui-xs break-words text-foreground">
          {reasonPreview}
        </p>
      ) : null}
      <p className="text-ui-xs text-muted-foreground">
        Check the saved GitHub connection for{" "}
        <span className="font-medium text-foreground">
          {destinationLabel ?? "api.github.com"}
        </span>{" "}
        on this sandbox without adding a secret or granting new access.
        Declining answers this request only and keeps existing access unchanged.
      </p>
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-decline"
          onClick={(event) => {
            event.stopPropagation();
            props.onDecline();
          }}
        >
          {busy && activeAction === "decline" ? (
            <AgentSpinningDots
              className={undefined}
              testId="secret-grant-request-decline-spinner"
              variant={undefined}
            />
          ) : null}
          Decline request
        </Button>
        <Button
          type="button"
          size="default-touch"
          variant="default"
          disabled={busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-inspect-github"
          onClick={(event) => {
            event.stopPropagation();
            props.onInspect();
          }}
        >
          Check connection
        </Button>
      </div>
    </div>
  );
}

function CoveredGitHubInspect(props: {
  readonly github: SecretRequestGitHubInspection;
  readonly sandboxLabel: string | null;
  readonly destinationLabel: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly errorMessage: string | null;
  readonly canAcknowledge: boolean;
  readonly onBack: () => void;
  readonly onAcknowledge: () => void;
}): ReactNode {
  const { github, sandboxLabel, destinationLabel, busy, activeAction } = props;
  return (
    <div
      data-testid="secret-grant-request-github-covered"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <div className="flex items-start gap-2">
        <CheckCircle2
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-success-foreground"
        />
        <h3 className="text-ui-sm font-semibold text-foreground">
          Saved GitHub connection found
        </h3>
      </div>
      <p className="text-ui-xs text-foreground">
        <span className="font-semibold">{sandboxLabel ?? "This sandbox"}</span>{" "}
        can reach{" "}
        <span className="font-semibold">
          {destinationLabel ?? "api.github.com"}
        </span>{" "}
        with its saved connection.
      </p>
      <p className="text-ui-xs text-muted-foreground">
        {repositoryVerificationSentence(github)}
      </p>
      {props.errorMessage !== null ? (
        <p
          role="alert"
          data-testid="secret-grant-request-github-error"
          className="text-ui-xs text-destructive"
        >
          {props.errorMessage}
        </p>
      ) : null}
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-back"
          onClick={(event) => {
            event.stopPropagation();
            props.onBack();
          }}
        >
          Back
        </Button>
        {props.canAcknowledge ? (
          <Button
            type="button"
            size="default-touch"
            variant="default"
            disabled={busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-acknowledge-coverage"
            onClick={(event) => {
              event.stopPropagation();
              props.onAcknowledge();
            }}
          >
            {busy && activeAction === "acknowledge-coverage" ? (
              <AgentSpinningDots
                className={undefined}
                testId="secret-grant-request-acknowledge-spinner"
                variant={undefined}
              />
            ) : null}
            Close and notify agent
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function fallbackGitHubInspection(
  teamName: string | null,
): SecretRequestGitHubInspection {
  return {
    environmentKind: teamName === null ? "personal" : "team",
    configured: false,
    covered: false,
    canAcknowledgeCoverage: false,
    canOpenSetup: false,
    secretId: null,
    versionId: null,
    blocker: "broker_unavailable",
    nextOwner: "none",
    scopeDisclosure: "",
    repositoryVerification: {
      status: "unknown",
      repository: null,
      permission: null,
    },
    continuation: null,
  };
}

function IncompleteGitHubInspect(props: {
  readonly github: SecretRequestGitHubInspection;
  readonly isLoadingDetail: boolean;
  readonly teamName: string | null;
  readonly busy: boolean;
  readonly errorMessage: string | null;
  readonly onBack: () => void;
  readonly onRecheck: () => void;
  readonly onOpenGitHubSetup: () => void;
}): ReactNode {
  const openLink = useOpenLink();
  const { github, isLoadingDetail, busy } = props;
  const copy = describeGitHubBlocker(github, props.teamName);
  const continuationUrl =
    github.canOpenSetup && github.continuation !== null
      ? github.continuation.url
      : null;
  const disclosure =
    github.continuation === null
      ? github.scopeDisclosure
      : github.continuation.scopeDisclosure;

  const handleOpenSetup = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    if (continuationUrl === null) return;
    props.onOpenGitHubSetup();
    void openLink(continuationUrl, "auth", event);
  };

  return (
    <div
      data-testid="secret-grant-request-github-incomplete"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-warning-foreground"
        />
        <h3 className="text-ui-sm font-semibold text-foreground">
          {copy.heading}
        </h3>
      </div>
      <p className="text-ui-xs text-foreground">{copy.detail}</p>
      <p className="text-ui-xs text-muted-foreground">{copy.nextStep}</p>
      {continuationUrl !== null && disclosure.length > 0 ? (
        <p
          data-testid="secret-grant-request-github-scope-disclosure"
          className="rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
        >
          {disclosure}
        </p>
      ) : null}
      {props.errorMessage !== null ? (
        <p
          role="alert"
          data-testid="secret-grant-request-github-error"
          className="text-ui-xs text-destructive"
        >
          {props.errorMessage}
        </p>
      ) : null}
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-back"
          onClick={(event) => {
            event.stopPropagation();
            props.onBack();
          }}
        >
          Back
        </Button>
        <Button
          type="button"
          size="default-touch"
          variant={continuationUrl === null ? "default" : "outline"}
          disabled={busy || isLoadingDetail}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-recheck-github"
          onClick={(event) => {
            event.stopPropagation();
            props.onRecheck();
          }}
        >
          {isLoadingDetail ? (
            <AgentSpinningDots
              className={undefined}
              testId="secret-grant-request-recheck-spinner"
              variant={undefined}
            />
          ) : null}
          Check again
        </Button>
        {continuationUrl !== null ? (
          <Button
            type="button"
            size="default-touch"
            variant="default"
            disabled={busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-open-github-setup"
            onClick={handleOpenSetup}
          >
            Open GitHub setup
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SecretRequestGitHubInspect(props: {
  readonly github: SecretRequestGitHubInspection | null;
  readonly isLoadingDetail: boolean;
  readonly teamName: string | null;
  readonly sandboxLabel: string | null;
  readonly destinationLabel: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly errorMessage: string | null;
  readonly canAcknowledge: boolean;
  readonly onBack: () => void;
  readonly onRecheck: () => void;
  readonly onAcknowledge: () => void;
  readonly onOpenGitHubSetup: () => void;
}): ReactNode {
  const { github, isLoadingDetail } = props;

  if (isLoadingDetail && github === null) {
    return (
      <div
        data-testid="secret-grant-request-github-loading"
        className="flex w-full min-w-0 flex-col gap-2"
      >
        <div className="flex items-center gap-2">
          <AgentSpinningDots
            className={undefined}
            testId="secret-grant-request-github-loading-spinner"
            variant={undefined}
          />
          <h3 className="text-ui-sm font-semibold text-foreground">
            Checking saved GitHub connection
          </h3>
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            size="default-touch"
            variant="outline"
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-back"
            onClick={(event) => {
              event.stopPropagation();
              props.onBack();
            }}
          >
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (github !== null && github.covered) {
    return (
      <CoveredGitHubInspect
        github={github}
        sandboxLabel={props.sandboxLabel}
        destinationLabel={props.destinationLabel}
        busy={props.busy}
        activeAction={props.activeAction}
        errorMessage={props.errorMessage}
        canAcknowledge={props.canAcknowledge}
        onBack={props.onBack}
        onAcknowledge={props.onAcknowledge}
      />
    );
  }

  return (
    <IncompleteGitHubInspect
      github={github ?? fallbackGitHubInspection(props.teamName)}
      isLoadingDetail={isLoadingDetail}
      teamName={props.teamName}
      busy={props.busy}
      errorMessage={props.errorMessage}
      onBack={props.onBack}
      onRecheck={props.onRecheck}
      onOpenGitHubSetup={props.onOpenGitHubSetup}
    />
  );
}
