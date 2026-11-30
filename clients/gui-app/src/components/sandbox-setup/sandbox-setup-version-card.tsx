import { useMemo, type ReactNode } from "react";
import { createTwoFilesPatch } from "diff";
import { Badge } from "@/components/ui/badge";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DiffContentPrimitive } from "@/components/diff/diff-content-primitive";
import { cn } from "@/lib/utils";
import type { SandboxSetupVersionIntent } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import type {
  SandboxSetupRepository,
  SandboxSetupVersion,
} from "./sandbox-setup-account";

const pills = {
  waiting: {
    label: "Waiting for an editor",
    variant: "warning",
    dot: "bg-warning",
  },
  changed: {
    label: "The setup changed",
    variant: "warning",
    dot: "bg-warning",
  },
  discarded: {
    label: "Discarded",
    variant: "secondary",
    dot: "bg-muted-foreground",
  },
  replaced: {
    label: "Replaced",
    variant: "secondary",
    dot: "bg-muted-foreground",
  },
  building: {
    label: "Building",
    variant: "secondary",
    dot: "bg-muted-foreground",
  },
  built: { label: "Image ready", variant: "success", dot: "bg-success" },
  failed: {
    label: "Build failed",
    variant: "destructive",
    dot: "bg-destructive",
  },
} as const;

export type SandboxSetupVersionPill = keyof typeof pills;

export function SandboxSetupVersionBadge(props: {
  readonly pill: SandboxSetupVersionPill;
}) {
  const { label, variant } = pills[props.pill];
  return <Badge variant={variant}>{label}</Badge>;
}

export function SandboxSetupWorking() {
  return (
    <AgentSpinningDots
      className={undefined}
      variant={undefined}
      testId={undefined}
    />
  );
}

interface VersionCardProps {
  readonly repositories: readonly SandboxSetupRepository[];
  readonly version: SandboxSetupVersion | null;
  readonly pill: SandboxSetupVersionPill | null;
  readonly actions: VersionCardActionProps | null;
  readonly buildControls?: ReactNode;
}

interface VersionCardActionProps {
  readonly pending: boolean;
  readonly pendingAction: SandboxSetupVersionIntent | undefined;
  readonly onSave: (() => void) | undefined;
  readonly onSend: (() => void) | undefined;
  readonly onUpdate: (() => void) | undefined;
  readonly onDiscard: (() => void) | undefined;
}

export function SandboxSetupVersionCard(props: VersionCardProps) {
  const { repositories, version, pill, actions } = props;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <div className="me-auto flex min-w-0 items-center gap-2">
            {pill === null && version === null ? null : (
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  pill === null ? "bg-success" : pills[pill].dot,
                )}
              />
            )}
            <CardTitle className="wrap-anywhere">
              Setup for{" "}
              {repositories
                .map(({ owner, repo }) => `${owner}/${repo}`)
                .join(", ")}
            </CardTitle>
          </div>
          {pill === null ? null : <SandboxSetupVersionBadge pill={pill} />}
        </div>
      </CardHeader>
      {version === null ? null : <VersionEvidenceContent version={version} />}
      {actions === null ? null : <VersionCardActions {...actions} />}
      {props.buildControls === undefined ? null : (
        <CardFooter>
          <div className="flex w-full flex-wrap items-center gap-2">
            {props.buildControls}
          </div>
        </CardFooter>
      )}
    </Card>
  );
}

function VersionEvidenceContent(props: {
  readonly version: SandboxSetupVersion;
}) {
  const { version } = props;
  const baseScript = version.baseScript ?? "";
  const { script } = version.content;
  const patch = useMemo(
    () =>
      baseScript === script
        ? null
        : createTwoFilesPatch("setup", "setup", baseScript, script, "", "", {
            context: 0,
          }),
    [baseScript, script],
  );
  return (
    <CardContent>
      <div className="flex min-w-0 flex-col gap-2">
        <ReadyVersionEvidence card={version.content.card} />
        {patch === null ? null : (
          <DiffContentPrimitive
            cacheScope={version.versionId}
            patch={patch}
            mode="unified"
            wordWrap
            backgrounds={false}
            lineNumbers={false}
            indicatorStyle="classic"
            fileHeaders={false}
            isEmptyFile={false}
          />
        )}
      </div>
    </CardContent>
  );
}

function ReadyVersionEvidence(props: {
  readonly card: SandboxSetupVersion["content"]["card"];
}) {
  const { installed, checks, toCommit, updates } = props.card;
  return (
    <dl className="divide-y">
      <VersionEvidence label="Installed">
        {installed.map(({ tool, version }) => `${tool} ${version}`).join(", ")}
      </VersionEvidence>
      <VersionEvidence label="Checked">
        <VersionChecks checks={checks} />
      </VersionEvidence>
      {toCommit.length > 0 ? (
        <VersionEvidence label="To commit">
          {toCommit.map((path) => (
            <code key={path} className="block wrap-anywhere">
              {path}
            </code>
          ))}
        </VersionEvidence>
      ) : null}
      {updates.length > 0 ? (
        <VersionEvidence label="Updates">{updates.join(" ")}</VersionEvidence>
      ) : null}
    </dl>
  );
}

function VersionCardActions(props: VersionCardActionProps) {
  const { pending, pendingAction, onUpdate, onSave, onSend, onDiscard } = props;
  if (
    onUpdate === undefined &&
    onSave === undefined &&
    onSend === undefined &&
    onDiscard === undefined
  )
    return null;
  return (
    <CardFooter>
      <div className="flex w-full flex-wrap items-center gap-2">
        {props.onUpdate === undefined ? null : (
          <Button
            type="button"
            size="sm"
            onClick={props.onUpdate}
            disabled={pending}
          >
            Update
          </Button>
        )}
        {props.onSave === undefined ? null : (
          <Button
            type="button"
            size="sm"
            onClick={props.onSave}
            disabled={pending}
            aria-busy={pendingAction === "approve"}
          >
            Save
            {pendingAction === "approve" ? <SandboxSetupWorking /> : null}
          </Button>
        )}
        {onSend === undefined ? null : (
          <Button
            type="button"
            size="sm"
            onClick={onSend}
            disabled={pending}
            aria-busy={pendingAction === "send"}
          >
            Send
            {pendingAction === "send" ? <SandboxSetupWorking /> : null}
          </Button>
        )}
        {props.onDiscard === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ms-auto"
            onClick={props.onDiscard}
            disabled={pending}
            aria-busy={pendingAction === "discard"}
          >
            Discard
            {pendingAction === "discard" ? <SandboxSetupWorking /> : null}
          </Button>
        )}
      </div>
    </CardFooter>
  );
}

function VersionEvidence(props: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-1.5">
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

function VersionChecks(props: {
  readonly checks: SandboxSetupVersion["content"]["card"]["checks"];
}) {
  return (
    <ul>
      {props.checks.map(({ name, outcome }) => (
        <li key={name}>
          <code className="wrap-anywhere">{name}</code> {outcome}
        </li>
      ))}
    </ul>
  );
}
