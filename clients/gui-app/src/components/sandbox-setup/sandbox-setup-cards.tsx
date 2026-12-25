import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { SandboxSetupRefusal } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import type { SandboxSetupRepository } from "./sandbox-setup-account";
import {
  setupErrorText,
  setupNotDoneText,
  setupRefusalReason,
} from "./sandbox-setup-error-text";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";
import { useReadAgainPress } from "./use-read-again-press";

export function SandboxSetupError(props: {
  readonly operation: keyof typeof setupErrorText;
}) {
  return (
    <p role="alert" className="text-ui-sm text-destructive">
      {setupErrorText[props.operation]}
    </p>
  );
}

export function SandboxSetupRefused(props: SandboxSetupRefusal) {
  return (
    <p role="alert" className="text-ui-xs">
      <span className="text-destructive">{setupNotDoneText[props.action]}</span>{" "}
      {setupRefusalReason(props.code)} Nothing changed.
    </p>
  );
}

/** A setup read that failed with nothing to show, with its Retry. */
export function SandboxSetupReadFailed(props: {
  readonly onRetry: () => Promise<unknown>;
}) {
  const { press, working } = useReadAgainPress(props.onRetry);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SandboxSetupError operation="load" />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={working}
        onClick={press}
      >
        Retry
        {working ? <SandboxSetupWorking /> : null}
      </Button>
    </div>
  );
}

export function SandboxSetupWaitingNotice(props: {
  readonly repository: SandboxSetupRepository;
}) {
  const { owner, repo } = props.repository;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle>
            Setup for {owner}/{repo}
          </CardTitle>
          <SandboxSetupVersionBadge pill="waiting" />
        </div>
      </CardHeader>
    </Card>
  );
}

export function SandboxSetupOfferCard(props: {
  readonly repository: SandboxSetupRepository;
  readonly showDescription: boolean;
  readonly pending: boolean;
  readonly onStart: () => void;
  readonly onDecline: () => void;
}) {
  const { repository, pending, onStart, onDecline } = props;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          Set up {repository.owner}/{repository.repo}
        </CardTitle>
      </CardHeader>
      {props.showDescription ? (
        <CardContent>New sandboxes start with its tools installed.</CardContent>
      ) : null}
      <CardFooter>
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onStart} disabled={pending}>
            Set up
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ms-auto"
            onClick={onDecline}
            disabled={pending}
            aria-busy={pending}
          >
            Not now
            {pending ? <SandboxSetupWorking /> : null}
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}

export function SetupCode(props: { readonly children: ReactNode }) {
  return (
    <pre className="min-w-0 rounded-md border bg-background p-2 font-mono text-ui-xs wrap-anywhere whitespace-pre-wrap">
      {props.children}
    </pre>
  );
}
