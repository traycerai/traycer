import type { ReactNode } from "react";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { COURIER_BOT_BUBBLE } from "@/components/courier/courier-cards";
import { Badge } from "@/components/ui/badge";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useSandboxSetupEnvironment } from "@/hooks/sandbox-setup/use-sandbox-setup-environment";
import { cn } from "@/lib/utils";
import type {
  SandboxSetupRepository,
  SandboxSetupVersion,
} from "./sandbox-setup-account";
import {
  sandboxSetupAbout,
  sandboxSetupFailingLabel,
  sandboxSetupNotRunLabel,
  sandboxSetupRepositoryWords,
  sandboxSetupVersionName,
} from "./sandbox-setup-card-model";
import { SandboxSetupChecksRow } from "./sandbox-setup-checks-row";
import { SandboxSetupInstallsRow } from "./sandbox-setup-installs-row";
import { SandboxSetupScriptRow } from "./sandbox-setup-script-row";

const pills = {
  decide: { label: "Needs your decision", variant: "warning" },
  sendable: { label: "Needs someone who can save", variant: "warning" },
  waiting: { label: "Waiting for an editor", variant: "warning" },
  changed: { label: "Setup changed", variant: "warning" },
  replaced: { label: "Replaced", variant: "secondary" },
  saved: { label: "Saved", variant: "success" },
  unused: { label: "Saved, not in use", variant: "secondary" },
  failed: { label: "Image did not build", variant: "destructive" },
} as const;

export type SandboxSetupVersionPill = keyof typeof pills;

export function SandboxSetupVersionBadge(props: {
  readonly pill: SandboxSetupVersionPill;
}) {
  const { label, variant } = pills[props.pill];
  return <Badge variant={variant}>{label}</Badge>;
}

export function SandboxSetupFailingBadge(props: { readonly count: number }) {
  return (
    <Badge variant="destructive">{sandboxSetupFailingLabel(props.count)}</Badge>
  );
}

export function SandboxSetupNotRunBadge(props: { readonly count: number }) {
  return (
    <Badge variant="warning">{sandboxSetupNotRunLabel(props.count)}</Badge>
  );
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

/**
 * A setup in the chat's own bubble: what it is for, then what it installs, how
 * its checks went and its script, each a row that opens in place.
 */
export function SandboxSetupVersionCard(props: {
  readonly environmentId: string;
  readonly repositories: readonly SandboxSetupRepository[];
  /** `null` where the viewer cannot read what the setup holds. */
  readonly version: SandboxSetupVersion | null;
  /** Absent for a proposal written before versions were counted. */
  readonly versionNumber: number | undefined;
  readonly badge: ReactNode;
  /** Said in place of the setup's own summary; empty to say neither. */
  readonly note: string | null;
  /** A paragraph of its own, above the rows. */
  readonly message: string | null;
  /** It can no longer be decided, so nothing in it calls for attention. */
  readonly past: boolean;
  /** Drawn under the setup's own rows. */
  readonly lastRow: ReactNode;
  readonly footer: ReactNode;
}) {
  const { version, message, lastRow } = props;
  const mac = version?.os === "macos";
  const Rows = mac ? MacRows : VersionRows;
  const name = mac ? null : sandboxSetupVersionName(props.versionNumber);
  const environment = useSandboxSetupEnvironment(props.environmentId, false);
  const title = `Setup for ${sandboxSetupRepositoryWords(props.repositories, version)}`;
  const about = [
    mac ? null : environment.name,
    props.note ?? (version === null || mac ? null : sandboxSetupAbout(version)),
  ].filter((part) => part !== null && part !== "");
  return (
    <section
      aria-label={title}
      // Not `Card`, whose clipped overflow would hold the Script row's header
      // and the footer still while the transcript scrolls.
      className={cn(
        "@container flex w-full min-w-0 scroll-mb-12 flex-col gap-1.5 bg-background text-ui-sm text-foreground",
        COURIER_BOT_BUBBLE,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="me-auto min-w-0 font-medium wrap-anywhere">{title}</div>
        {mac ? <Badge variant="outline">macOS</Badge> : null}
        {name === null ? null : <Badge variant="outline">{name}</Badge>}
        {props.badge}
      </div>
      {about.length === 0 ? null : (
        <p
          className={cn(
            "text-ui-xs text-muted-foreground wrap-anywhere",
            // A note can hold what a person wrote, in their own lines.
            props.note !== null && "whitespace-pre-line",
          )}
        >
          {about.join(" · ")}
        </p>
      )}
      {message === null ? null : <p className="wrap-anywhere">{message}</p>}
      {version === null && lastRow === null ? null : (
        // The chevron says a row opens, so it shows at rest: a finger has no
        // hover to bring it up.
        <div className="-mx-1 flex min-w-0 flex-col [&_[data-row-caret]]:translate-x-0 [&_[data-row-caret]]:opacity-100">
          {version === null ? null : (
            <Rows
              environmentId={props.environmentId}
              version={version}
              past={props.past}
            />
          )}
          {lastRow}
        </div>
      )}
      {props.footer}
    </section>
  );
}

interface RowProps {
  readonly environmentId: string;
  readonly version: SandboxSetupVersion;
  readonly past: boolean;
}

function MacRows(props: RowProps) {
  const sourceId = props.version.sourceHostId;
  const row = useSandboxRow("hostId", sourceId, sourceId !== null);
  const source =
    row?.environmentId === props.environmentId && row.os === "macos"
      ? row.displayName
      : null;
  return <VersionRows {...props} source={source} />;
}
function VersionRows(props: RowProps & { readonly source?: string | null }) {
  const { version } = props;
  const source = props.source ?? null;
  return (
    <>
      <SandboxSetupInstallsRow
        environmentId={props.environmentId}
        version={version}
        source={source}
      />
      <SandboxSetupChecksRow
        mac={version.os === "macos"}
        source={source}
        content={version.content}
        past={props.past}
      />
      <SandboxSetupScriptRow version={version} />
    </>
  );
}
