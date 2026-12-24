import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";
import { ChevronDown, ChevronRight, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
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

/** A failed setup read, with its Retry. */
export function SandboxSetupReadFailed(props: {
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SandboxSetupError operation="load" />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={props.retrying}
        onClick={props.onRetry}
      >
        Retry
        {props.retrying ? <SandboxSetupWorking /> : null}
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

export function SandboxSetupToolsUpdated(props: {
  readonly update: SandboxSetupToolSwitch;
}) {
  const [expanded, setExpanded] = useState(false);
  const { changes } = props.update;
  const hasChanges = changes.length > 0;
  const summary = changes
    .map(({ tool, current }) => `${tool} ${current}`)
    .join(" · ");
  const ChevronIcon = expanded ? ChevronDown : ChevronRight;
  const labelInner = (
    <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
      <Wrench className="size-3.5 shrink-0" aria-hidden />
      <span className="shrink-0 text-foreground/85">Tools updated</span>
      {hasChanges ? (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span className="min-w-0 truncate text-muted-foreground/80">
            {summary}
          </span>
          <ChevronIcon className="size-3 shrink-0" aria-hidden />
        </>
      ) : null}
    </div>
  );
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        {hasChanges ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="min-w-0 rounded-sm outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          >
            {labelInner}
          </button>
        ) : (
          labelInner
        )}
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {hasChanges && expanded ? (
        // muted-fill-ok: renders on the chat canvas inside a transcript row
        <div className="mx-auto w-full rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs">
          <ul className="m-0 flex flex-col gap-1 text-muted-foreground">
            {changes.map(({ tool, previous, current }) => (
              <li key={tool} className="flex gap-2">
                <span className="shrink-0 font-medium text-muted-foreground">
                  {tool}
                </span>
                <span className="text-foreground/85">
                  {previous} → {current}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function SetupCode(props: { readonly children: ReactNode }) {
  return (
    <pre className="min-w-0 rounded-md border bg-background p-2 font-mono text-ui-xs wrap-anywhere whitespace-pre-wrap">
      {props.children}
    </pre>
  );
}
