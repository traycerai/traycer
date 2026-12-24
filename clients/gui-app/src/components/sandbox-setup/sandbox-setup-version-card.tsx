import type { ReactNode } from "react";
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
  sandboxSetupFailingLabel,
  sandboxSetupNotRunLabel,
  sandboxSetupRepositoryWords,
} from "./sandbox-setup-card-model";
import { SandboxSetupChecksRow } from "./sandbox-setup-checks-row";
import { SandboxSetupInstallsRow } from "./sandbox-setup-installs-row";
import { SandboxSetupScriptRow } from "./sandbox-setup-script-row";

const pills = {
  decide: { label: "Needs your decision", variant: "warning" },
  waiting: { label: "Waiting for an editor", variant: "warning" },
  changed: { label: "Setup changed", variant: "warning" },
  replaced: { label: "Replaced", variant: "secondary" },
  building: { label: "Building", variant: "secondary" },
  built: { label: "Image ready", variant: "success" },
  failed: { label: "Build failed", variant: "destructive" },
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
  readonly badge: ReactNode;
  /** Said in place of the setup's own summary. */
  readonly note: string | null;
  readonly footer: ReactNode;
}) {
  const { version } = props;
  const environment = useSandboxSetupEnvironment(props.environmentId);
  const title = `Setup for ${sandboxSetupRepositoryWords(props.repositories, version?.content.repositories ?? [])}`;
  const about = [
    environment.name,
    props.note ?? version?.content.card.summary ?? null,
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
        {props.badge}
      </div>
      {about.length === 0 ? null : (
        <p className="text-ui-xs text-muted-foreground wrap-anywhere">
          {about.join(" · ")}
        </p>
      )}
      {version === null ? null : (
        // The chevron says a row opens, so it shows at rest: a finger has no
        // hover to bring it up.
        <div className="-mx-1 flex min-w-0 flex-col [&_[data-row-caret]]:translate-x-0 [&_[data-row-caret]]:opacity-100">
          <SandboxSetupInstallsRow
            environmentId={props.environmentId}
            version={version}
          />
          <SandboxSetupChecksRow content={version.content} />
          <SandboxSetupScriptRow version={version} />
        </div>
      )}
      {props.footer}
    </section>
  );
}
