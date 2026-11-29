import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { SandboxSetupRepository } from "./sandbox-setup-account";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

const setupErrorText = {
  load: "Could not load setup.",
  save: "Could not save setup.",
} as const;

export function SandboxSetupError(props: {
  readonly operation: keyof typeof setupErrorText;
}) {
  return (
    <p role="alert" className="text-ui-sm text-destructive">
      {setupErrorText[props.operation]}
    </p>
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
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-y py-2 text-ui-xs">
      <span className="font-medium">Tools updated</span>
      <ul className="flex flex-wrap gap-x-2 gap-y-1 text-muted-foreground">
        {props.update.changes.map(({ tool, previous, current }) => (
          <li key={tool}>
            {tool} {previous} → {current}
          </li>
        ))}
      </ul>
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
