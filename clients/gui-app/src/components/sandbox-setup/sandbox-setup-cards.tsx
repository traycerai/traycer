import type { ReactNode } from "react";
import type {
  SandboxSetupPanel,
  SandboxSetupTaskCard,
  SandboxSetupToolSwitch,
} from "@traycer/protocol/host/sandbox-setup";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

type Repository = SandboxSetupTaskCard["repository"];
type RunningCard = Extract<SandboxSetupTaskCard, { kind: "running" }>;
type Progress = RunningCard["progress"];

const setupErrorText = {
  load: "Could not load setup.",
  start: "Could not set up this sandbox.",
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

export function SandboxSetupQuestionCard(props: {
  readonly title: string;
  readonly prompt: string | null;
  readonly actions: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
      </CardHeader>
      {props.prompt === null ? null : <CardContent>{props.prompt}</CardContent>}
      <CardFooter>
        <div className="flex flex-wrap items-center gap-2">{props.actions}</div>
      </CardFooter>
    </Card>
  );
}

export function SandboxSetupWaitingNotice(props: {
  readonly repository: Repository;
}) {
  const { owner, repo } = props.repository;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle>
            Setup for {owner}/{repo}
          </CardTitle>
          <Badge variant="warning">Waiting for an editor</Badge>
        </div>
      </CardHeader>
    </Card>
  );
}

interface OfferCardProps {
  readonly repository: Repository;
  readonly picker: ReactNode;
  readonly showDescription: boolean;
  readonly continuing: boolean;
  readonly busy: boolean;
  readonly pending: boolean;
  readonly onStart: () => void;
  readonly onDecline: () => void;
}

export function SandboxSetupOfferCard(props: OfferCardProps) {
  const { repository, picker, continuing, busy, pending, onStart, onDecline } =
    props;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle>
            Set up {repository.owner}/{repository.repo}
          </CardTitle>
          {busy ? (
            <Badge variant="warning">Setup running in this sandbox</Badge>
          ) : null}
        </div>
      </CardHeader>
      {props.showDescription ? (
        <CardContent>New sandboxes start with its tools installed.</CardContent>
      ) : null}
      <CardFooter>
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onStart} disabled={pending}>
            {continuing ? "Continue" : "Set up"}
            {pending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
          {picker}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ms-auto"
            onClick={onDecline}
            disabled={pending}
          >
            Not now
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}

function progressText(progress: Progress): string | null {
  if (progress.phase === "install" && progress.tool !== null) {
    return `Installing ${progress.tool.tool} ${progress.tool.version}`;
  }
  return null;
}

export function SandboxSetupProgressCard(props: {
  readonly card: RunningCard;
  readonly onOpen: () => void;
}) {
  const { repository, progress } = props.card;
  const step = progressText(progress);
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle>
            Setting up {repository.owner}/{repository.repo}
          </CardTitle>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={props.onOpen}
          >
            Open setup
          </Button>
        </div>
      </CardHeader>
      {step !== null || progress.question !== null ? (
        <CardContent>
          {step !== null ? (
            <p className="text-muted-foreground">{step}</p>
          ) : null}
          {progress.question !== null ? (
            <p>{progress.question.question.question}</p>
          ) : null}
        </CardContent>
      ) : null}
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

export function SandboxSetupPanels(props: {
  readonly panel: SandboxSetupPanel;
  readonly save: ReactNode;
}) {
  const { panel, save } = props;
  return (
    <div className="grid min-w-0 gap-2">
      <SetupPanel title="Tools">
        {panel.tools.map(({ tool, version, source }) => (
          <div
            key={`${tool}:${version}`}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>
              {tool} {version}
            </span>
            <span className="text-muted-foreground">
              {source.kind === "repository"
                ? `from ${source.file}`
                : "Always the newest"}
            </span>
          </div>
        ))}
      </SetupPanel>
      {panel.repositoryScript !== null ? (
        <SetupPanel title="Repository script">
          <SetupCode>{panel.repositoryScript}</SetupCode>
        </SetupPanel>
      ) : null}
      <SetupPanel title="Secrets">
        {panel.secrets.map(({ name, set }) => (
          <div key={name} className="flex flex-wrap justify-between gap-x-3">
            <code>{name}</code>
            <span
              className={
                set ? "text-success-foreground" : "text-muted-foreground"
              }
            >
              {set ? "set" : "not set"}
            </span>
          </div>
        ))}
      </SetupPanel>
      <SetupPanel title="Checked">
        {panel.checks.map(({ command, result }) => (
          <div key={command} className="flex flex-wrap justify-between gap-x-3">
            <code>{command}</code>
            <span
              className={
                result === "passed"
                  ? "text-success-foreground"
                  : "text-muted-foreground"
              }
            >
              {result}
            </span>
          </div>
        ))}
      </SetupPanel>
      {save}
    </div>
  );
}

function SetupPanel(props: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  );
}

export function SetupCode(props: { readonly children: string }) {
  return (
    <pre className="min-w-0 rounded-md border bg-background p-2 font-mono text-ui-xs wrap-anywhere whitespace-pre-wrap">
      {props.children}
    </pre>
  );
}
