import type { ReactNode } from "react";
import { HOST_SANDBOX_UPDATING_WORD } from "@traycer/protocol/host/host-status";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import {
  describeHostBusy,
  type HostBusyCopy,
} from "@/components/host/host-restart-copy";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import {
  hostOptionKindLabel,
  sandboxStateWord,
  hostFrozenWord,
  sandboxWordYieldsToHealth,
} from "@/components/settings/host-scope/host-option-model";
import {
  formatArchitecture,
  formatHostVersion,
  formatPlatform,
  type HostScopeOption,
  type HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/**
 * One host header, followed by its sections. From `md` up it is always one
 * name line and one fact line, so what is under it stays put when the list
 * beside it moves to another host. A long name or detail is cut, and
 * its tooltip has the whole of it.
 */
export function HostIdentityCard(props: {
  readonly host: HostScopeOption;
  readonly displayName: string;
  readonly duplicateShortId?: string | null | undefined;
  readonly nameExtra?: ReactNode;
  /**
   * What this host says it is running: the process answer when it has one,
   * otherwise the account's last report. The caller passes
   * `view.hostVersion ?? host.version`.
   */
  readonly version: string | null;
  readonly nameAction: ReactNode;
  readonly nameInput: ReactNode | null;
  readonly busy: boolean;
  readonly busySessionCount: number | null;
  readonly busyBreakdown: HostBusyBreakdown | null;
  readonly actions: ReactNode;
  readonly healthAction: ReactNode;
  /** True when mounted inside a two-pane shell that already draws the outer card border. */
  readonly embedded?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { host } = props;
  return (
    <section
      className={cn(
        "flex min-h-0 flex-col",
        props.embedded === true
          ? "flex-1"
          : "rounded-xl border border-border/60 bg-card/40",
      )}
      data-testid="host-identity-card"
      aria-label={`${props.displayName} overview`}
    >
      <div className="flex min-w-0 shrink-0 items-start gap-3 px-5 py-4">
        <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/6 text-muted-foreground">
          <HostGlyph host={host} className="size-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:justify-between md:h-8 md:flex-nowrap md:items-center">
            <div
              className="flex min-w-0 w-full flex-1 items-start gap-x-2 gap-y-1 sm:w-auto sm:flex-wrap sm:items-center md:flex-nowrap"
              data-testid="host-identity-name-row"
            >
              {props.nameInput ?? (
                <h2 className="min-w-0 wrap-anywhere font-semibold text-foreground text-title-sm">
                  <TruncatedTextWithTooltip
                    text={props.displayName}
                    className="md:block md:truncate"
                  />
                </h2>
              )}
              {props.duplicateShortId === null ||
              props.duplicateShortId === undefined ? null : (
                <span
                  data-testid="host-identity-short-id"
                  className="shrink-0 font-mono text-ui-xs font-medium text-muted-foreground"
                >
                  {props.duplicateShortId}
                </span>
              )}
              {props.nameInput === null ? props.nameAction : null}
              <HostTag label={hostOptionKindLabel(host)} tone={undefined} />
              {props.nameExtra ?? null}
            </div>
            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5 empty:hidden md:flex-nowrap">
              {hostHealthDetailShown(host) ? props.healthAction : null}
              {props.actions}
            </div>
          </div>
          <HostIdentityFactLine
            host={host}
            version={props.version}
            busy={props.busy}
            busySessionCount={props.busySessionCount}
            busyBreakdown={props.busyBreakdown}
          />
        </div>
      </div>
      {props.children}
    </section>
  );
}

function HostIdentityFactLine(props: {
  readonly host: HostScopeOption;
  readonly version: string | null;
  readonly busy: boolean;
  readonly busySessionCount: number | null;
  readonly busyBreakdown: HostBusyBreakdown | null;
}): ReactNode {
  const { host } = props;
  const frozenWord = hostFrozenWord(host);
  return (
    <div
      className="mt-1.5 flex min-w-0 flex-wrap md:flex-nowrap md:whitespace-nowrap items-center gap-x-1 gap-y-1 text-ui-xs text-muted-foreground"
      data-testid="host-identity-fact-line"
    >
      <HostIdentityState host={host} />
      {frozenWord === null ? null : (
        <span className="text-warning-foreground">{frozenWord}</span>
      )}
      <HostProvenanceFacts
        platform={formatPlatform(host.platform)}
        architecture={formatArchitecture(host.platform)}
        version={formatHostVersion(props.version)}
      />
      <HostWorkFact
        busy={props.busy}
        busySessionCount={props.busySessionCount}
        busyBreakdown={props.busyBreakdown}
      />
      <HostHealthDetail host={host} />
    </div>
  );
}

function HostIdentityState(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  const { host } = props;
  if (host.sandbox !== null && sandboxCardUpdating(host.sandbox)) {
    return (
      <span
        className="font-medium text-foreground"
        data-testid="host-identity-sandbox-state"
      >
        {HOST_SANDBOX_UPDATING_WORD}
      </span>
    );
  }
  if (host.sandbox === null || sandboxWordYieldsToHealth(host)) {
    return <HostIdentityHealth host={host} />;
  }
  return (
    <span
      className="font-medium text-foreground"
      data-testid="host-identity-sandbox-state"
    >
      {sandboxStateWord(host.sandbox)}
    </span>
  );
}

/**
 * Whether the card reads Updating: the control plane's row is stopping or
 * starting to move an Automations pod to the newest image. Read from the row,
 * not the card's state, which keeps the registry's `released` while the pod
 * stops and starts again, and ahead of the health word. The computer list and
 * the picker keep the shared `sandboxStateWord`.
 */
function sandboxCardUpdating(sandbox: HostScopeSandbox): boolean {
  const summary = sandbox.summary;
  return (
    summary !== null &&
    summary.updating &&
    (summary.state === "stopping" || summary.state === "starting")
  );
}

function HostProvenanceFacts(props: {
  readonly platform: string | null;
  readonly architecture: string | null;
  readonly version: string | null;
}): ReactNode {
  const parts = [props.platform, props.architecture, props.version].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  if (parts.length === 0) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <TruncatedTextWithTooltip
        text={parts.join(" · ")}
        className="min-w-0 md:truncate"
      />
    </>
  );
}

/** The breakdown without the trailing "working"; the tooltip keeps the full sentence. */
function hostWorkVisibleLabel(copy: HostBusyCopy): string | null {
  if (copy.label === null) return null;
  if (copy.kind === "named" && copy.label.endsWith(" working")) {
    return copy.label.slice(0, -" working".length);
  }
  return copy.label;
}

function HostWorkFact(props: {
  readonly busy: boolean;
  readonly busySessionCount: number | null;
  readonly busyBreakdown: HostBusyBreakdown | null;
}): ReactNode {
  const copy = describeHostBusy({
    breakdown: props.busyBreakdown,
    busySessionCount: props.busySessionCount,
    busy: props.busy,
  });
  const visible = hostWorkVisibleLabel(copy);
  if (visible === null || copy.label === null) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <TooltipWrapper
        label={copy.label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          className="cursor-default rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="host-active-sessions"
          data-count={props.busySessionCount ?? ""}
          data-live={props.busy ? "true" : "false"}
        >
          {visible}
        </button>
      </TooltipWrapper>
    </>
  );
}

function hostHealthDetailShown(host: HostScopeOption): boolean {
  if (host.health.state === "update-required") return true;
  if (host.health.tone === "live") return false;
  return (host.health.detail ?? "").length > 0;
}

function HostHealthDetail(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  if (!hostHealthDetailShown(props.host)) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <TruncatedTextWithTooltip
        text={props.host.health.detail ?? ""}
        className="min-w-0 wrap-anywhere md:truncate"
      />
    </>
  );
}

export function HostTag(props: {
  readonly label: string;
  readonly tone: "muted" | "accent" | undefined;
}): ReactNode {
  const accent = props.tone === "accent";
  return (
    <span
      className={cn(
        "shrink-0 rounded-sm px-1 py-px text-[0.625rem] font-medium tracking-wide uppercase",
        accent
          ? "bg-primary/15 text-primary"
          : "bg-foreground/6 text-muted-foreground",
      )}
    >
      {props.label}
    </span>
  );
}

function HostIdentityHealth(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  const { host } = props;
  return (
    <span
      className={cn(
        "font-medium",
        host.health.tone === "warn"
          ? "text-warning-foreground"
          : "text-foreground",
      )}
      data-testid="host-identity-health"
    >
      {host.health.label}
    </span>
  );
}
