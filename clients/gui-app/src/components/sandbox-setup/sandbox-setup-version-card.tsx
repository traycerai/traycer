import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DiffContentPrimitive } from "@/components/diff/diff-content-primitive";
import type {
  SandboxSetupRepository,
  SandboxSetupVersion,
} from "./sandbox-setup-account";

interface VersionCardProps {
  readonly repositories: readonly SandboxSetupRepository[];
  readonly version: SandboxSetupVersion;
  readonly view: "ready" | "waiting" | "changed";
  readonly fromReadyCard: boolean;
  readonly patch: string | undefined;
  readonly pending: boolean;
  readonly onSave: (() => void) | undefined;
  readonly onUpdate: (() => void) | undefined;
  readonly onOpen: (() => void) | undefined;
  readonly onDiscard: (() => void) | undefined;
}

export function SandboxSetupVersionCard(props: VersionCardProps) {
  const { repositories, version, view, fromReadyCard, patch } = props;
  const { summary, checks } = version.content.card;
  const readyLayout = view === "ready" || fromReadyCard;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <div className="me-auto flex items-center gap-2">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-success"
            />
            <CardTitle>
              {readyLayout
                ? `Setup for ${repositories.map(({ owner, repo }) => `${owner}/${repo}`).join(", ")}`
                : summary}
            </CardTitle>
          </div>
          {view === "waiting" ? (
            <Badge variant="warning">Waiting for an editor</Badge>
          ) : null}
          {view === "changed" ? (
            <Badge variant="warning">The setup changed</Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex min-w-0 flex-col gap-2">
          {readyLayout ? (
            <ReadyVersionEvidence card={version.content.card} />
          ) : (
            <div>
              <p>Installed in this sandbox.</p>
              <VersionChecks checks={checks} />
            </div>
          )}
          {patch === undefined || patch === "" ? null : (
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
      <VersionCardActions {...props} />
    </Card>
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

function VersionCardActions(
  props: Pick<
    VersionCardProps,
    "pending" | "onUpdate" | "onSave" | "onOpen" | "onDiscard"
  >,
) {
  const { pending } = props;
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
          >
            Save
          </Button>
        )}
        {props.onOpen === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={props.onOpen}
          >
            Open setup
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
          >
            Discard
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
