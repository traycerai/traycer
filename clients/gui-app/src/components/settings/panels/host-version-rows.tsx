import {
  hostVersionNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import type { ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { formatInstallDate } from "@/components/settings/panels/host-settings-panel-model";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/**
 * One installable host version, reduced to what a row shows.
 *
 * The two surfaces that list versions read from genuinely different places —
 * the recovery console asks the LOCAL CLI bridge (`host available --json` on
 * this box, via `IHostManagement`), and the Overview asks the SCOPED HOST over
 * `host.update.check`, which is the only way to answer the question for a
 * machine in a datacenter. Their payloads differ in shape and in what they can
 * know: the bridge snapshot carries a `platformKey` and the manifest URL it
 * read, the RPC manifest carries neither, because the host's CLI already
 * projected the entry to its own platform before emitting it.
 *
 * What a person reads off a row is identical either way, so this is the shared
 * half: each caller projects its own payload to these fields, and neither has
 * to pretend to be the other to reuse the markup. An earlier pass tried the
 * other direction — synthesising a bridge-shaped snapshot from the RPC manifest
 * — which meant inventing a `platformKey` and a `manifestUrl` the host never
 * sent, on a page whose whole premise is that it does not make facts up.
 */
export interface HostVersionRow {
  readonly version: string;
  readonly releasedAt: string;
  readonly yanked: boolean;
  readonly isLatest: boolean;
  readonly isInstalled: boolean;
  /**
   * Why this version cannot be installed HERE, or `null` when it can. Carries
   * the reason rather than a boolean so the disabled button can say what a
   * person would otherwise have to guess: no asset for this platform, an
   * unavailable one, or a publisher's own note.
   */
  readonly unavailableReason: string | null;
  /** Longer explanation for the disabled action; the inline row stays terse. */
  readonly unavailableDetail: string | null;
  readonly newerData: boolean;
  /** Non-null only when this refusal can be overridden with explicit consent. */
  readonly storeFormatConfirmation: string | null;
}

/**
 * The version list itself: rows, per-row Install, and the preview/full toggle.
 *
 * Deliberately presentational. Which versions exist, which one is installed and
 * what "install" means are all the caller's business — this decides only how a
 * row looks and when its button is dead.
 */
export function HostVersionRows(props: {
  readonly rows: readonly HostVersionRow[];
  /** Rows beyond the preview slice, so the toggle can say whether it is worth it. */
  readonly totalCount: number;
  readonly showAll: boolean;
  readonly onToggleShowAll: () => void;
  /** The version whose install is in flight, or `null`. */
  readonly installingVersion: string | null;
  /** Something else holds the surface (another mutation, a degraded host). */
  readonly disabled: boolean;
  /**
   * The id of the sentence saying why every install is withheld, or `null`.
   * The rows are disabled by `disabled`; this only points each button at the
   * reason.
   */
  readonly describedBy: string | null;
  /** Flush inside a parent bordered card (e.g. VersionPicker) without adding a second border. */
  readonly embedded?: boolean;
  readonly onInstall: (version: string) => void;
  readonly onInstallAnyway: (version: string) => void;
}): ReactNode {
  const { rows } = props;
  const embedded = props.embedded === true;
  const compact = useSettingsDensity() === "compact";
  const padX = embedded && !compact ? "px-5" : "px-4";
  if (rows.length === 0) {
    return (
      <div
        className={cn(
          "text-ui-sm text-muted-foreground",
          embedded && padX,
          embedded && "py-3",
        )}
      >
        No versions available.
      </div>
    );
  }
  return (
    <>
      <ul
        className={cn(
          "flex flex-col divide-y divide-border/40",
          !embedded && "overflow-hidden rounded-lg border border-border/60",
        )}
        data-testid="host-version-rows"
      >
        {rows.map((row) => (
          <VersionRow
            key={row.version}
            row={row}
            padX={padX}
            installing={props.installingVersion === row.version}
            // Any install in flight freezes every row, not just its own. These
            // all drive one detached swap on one host, and a second request
            // mid-swap retargets an update already running.
            disabled={props.disabled || props.installingVersion !== null}
            describedBy={props.describedBy}
            onInstall={props.onInstall}
            onInstallAnyway={props.onInstallAnyway}
          />
        ))}
      </ul>
      {props.totalCount > rows.length || props.showAll ? (
        <div
          data-version-rows-toggle-band=""
          className={cn(
            embedded && "border-t border-border/40 py-2",
            embedded && padX,
          )}
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={props.onToggleShowAll}
            data-testid="host-version-rows-toggle"
          >
            {props.showAll ? "Show recent" : "Show all"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function VersionRow(props: {
  readonly row: HostVersionRow;
  readonly padX: string;
  readonly installing: boolean;
  readonly disabled: boolean;
  readonly describedBy: string | null;
  readonly onInstall: (version: string) => void;
  readonly onInstallAnyway: (version: string) => void;
}): ReactNode {
  const { row } = props;
  const canInstallAnyway = row.storeFormatConfirmation !== null;
  const blocked =
    row.isInstalled ||
    row.yanked ||
    (row.unavailableReason !== null && !canInstallAnyway);
  return (
    <li
      className={cn(
        "flex flex-col gap-2 py-2.5 text-ui-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4",
        props.padX,
      )}
    >
      <VersionRowSummary row={row} />
      <TooltipWrapper
        label={row.unavailableDetail ?? row.unavailableReason ?? undefined}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex shrink-0 self-end sm:self-center">
          <Button
            variant={canInstallAnyway ? "outline" : "secondary"}
            size="sm"
            disabled={props.disabled || blocked}
            // The version lives in a SIBLING element, so every row's button
            // otherwise reads as the same bare "Install" to a screen reader.
            aria-label={`Install ${row.version}${canInstallAnyway ? " anyway" : ""}`}
            aria-describedby={props.describedBy ?? undefined}
            onClick={() =>
              canInstallAnyway
                ? props.onInstallAnyway(row.version)
                : props.onInstall(row.version)
            }
          >
            {props.installing ? (
              <AgentSpinningDots
                className="mr-2 size-3"
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {canInstallAnyway ? "Install anyway" : "Install"}
          </Button>
        </span>
      </TooltipWrapper>
    </li>
  );
}

/** The row's leading half: version, pills & date on line 1, optional reason beneath. */
function VersionRowSummary(props: { readonly row: HostVersionRow }): ReactNode {
  const { row } = props;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-code-xs wrap-anywhere text-foreground">
          v{row.version}
        </span>
        {row.isLatest &&
        !hostVersionNeedsUpdate(row.version, MINIMUM_HOST_VERSION) ? (
          <VersionPill className="bg-success/40 text-success-foreground">
            latest
          </VersionPill>
        ) : null}
        {row.isInstalled ? (
          <VersionPill className="bg-info/40 text-info-foreground">
            installed
          </VersionPill>
        ) : null}
        {row.yanked ? (
          <VersionPill className="bg-destructive/40 text-destructive">
            yanked
          </VersionPill>
        ) : null}
        {row.newerData ? (
          <VersionPill className="bg-destructive/40 text-destructive">
            newer data
          </VersionPill>
        ) : null}
        <span className="text-ui-xs text-muted-foreground tabular-nums">
          {formatInstallDate(row.releasedAt)}
        </span>
      </div>
      {row.unavailableReason === null ? null : (
        <span className="text-ui-xs text-muted-foreground">
          {row.unavailableReason}
        </span>
      )}
    </div>
  );
}

function VersionPill(props: {
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className={cn("rounded px-2 py-0.5 text-ui-xs", props.className)}>
      {props.children}
    </span>
  );
}
