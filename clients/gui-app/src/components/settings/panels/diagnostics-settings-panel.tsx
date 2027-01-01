import { useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { DiagnosticsLogTarget } from "@traycer/protocol/host/diagnostics/index";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  HostConfigUnsupportedNotice,
  LocalConfigFallbackNotice,
} from "@/components/settings/host-scope/host-config-notices";
import {
  HostReadFailure,
  HostScopeConnecting,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  localConfigFallbackReason,
  type LocalConfigFallbackReason,
} from "@/components/settings/host-scope/host-scope-model";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import {
  useHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { LogDetailGroup } from "@/components/settings/panels/diagnostics-log-detail-group";
import { HOST_DIAGNOSTICS } from "@/components/settings/panels/diagnostics-settings.definitions";
import {
  BridgeLogEntry,
  DiagnosticsLogEntryFrame,
  LogInfoLine,
  RecentLogsFrame,
} from "@/components/settings/panels/diagnostics-log-entries";
import {
  LOG_TAIL_LINES,
  useSupportSnapshotQuery,
  type LogTailView,
} from "@/components/settings/panels/diagnostics-log-tail";
import {
  useBridgeHostLogLevelControls,
  useHostLogLevelControls,
} from "@/components/settings/panels/log-level-controls";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { CopyTextButton } from "@/components/copy-text-button";
import {
  useHostBinding,
  HostRuntimeContext,
  type HostRpcRegistry,
} from "@/lib/host";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { cn } from "@/lib/utils";
import { resolveDesktopSupportBridge } from "@/lib/windows/desktop-capabilities";
import type { DesktopSupportBridge } from "@/lib/windows/types";

const PANEL_DESCRIPTION =
  "Log verbosity and recent log output for the host selected above. Both levels default to Info - raise one to Debug when capturing a problem for support, then set it back. This app's own log and memory capture live under Application - Diagnostics.";
/** The `cli`/`host` rows' method; the whole config family ships in one release. */
const LOG_LEVELS_GATE_METHOD = "config.logLevels.get";
/** Recent logs' method, asked separately so each region states its own truth. */
const HOST_LOGS_GATE_METHOD = "diagnostics.logs.list";

/**
 * Diagnostics for the SELECTED host, over that host's own RPC.
 *
 * Keep app-wide controls in Application → Diagnostics so each host
 * does not repeat them. Gate both host regions with HostScopeGate
 * to avoid empty cards when a host cannot answer.
 *
 * The one exception is `localConfigFallbackReason`: this computer's host, when
 * its process cannot answer — stopped, or a version predating these methods —
 * still has to be readable, because those are exactly the moments someone is
 * trying to find out what is wrong with it. There the local bridge answers, as
 * it always did, under a notice naming which of the two it is. A remote host in
 * either state gets the capability notice: no local truth describes it.
 */
export function DiagnosticsSettingsPanel() {
  const scope = useHostScope();
  const scopedBinding = useScopedHostBinding(scope);
  const shell = (
    <SettingsPanelShell
      title="Diagnostics"
      description={PANEL_DESCRIPTION}
      fillHeight
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <HostDiagnosticsTab scope={scope} />
    </SettingsPanelShell>
  );
  if (scopedBinding === null) return shell;
  return (
    <HostRuntimeContext.Provider value={scopedBinding}>
      {shell}
    </HostRuntimeContext.Provider>
  );
}

/**
 * Hosts ▸ Diagnostics tab body: log verbosity and recent log files for `scope`,
 * without the standalone page's outer `SettingsPanelShell`.
 */
export function HostDiagnosticsTab(props: {
  readonly scope: HostScope;
}): ReactNode {
  const { scope } = props;
  const levelsSupported = useHostMethodSupport(
    scope.hostId,
    LOG_LEVELS_GATE_METHOD,
  );
  const logsSupported = useHostMethodSupport(
    scope.hostId,
    HOST_LOGS_GATE_METHOD,
  );
  const fallbackReason = localConfigFallbackReason(scope.host, levelsSupported);
  useHostCapabilityProbe({
    client: scope.client,
    stale: levelsSupported === false || logsSupported === false,
    incarnation: [
      scope.host?.version ?? null,
      scope.host?.connectable ?? false,
    ],
  });

  if (fallbackReason !== null) {
    return (
      <DiagnosticsPanelOverLocalStore
        hostName={scope.hostLabel}
        reason={fallbackReason}
      />
    );
  }

  return (
    <DiagnosticsPanelOverRpc
      scope={scope}
      levelsSupported={levelsSupported}
      logsSupported={logsSupported}
    />
  );
}

function DiagnosticsPanelOverRpc(props: {
  readonly scope: HostScope;
  /** Both resolved by the panel above, which branches on the first. */
  readonly levelsSupported: boolean | null;
  readonly logsSupported: boolean | null;
}) {
  const { scope, levelsSupported, logsSupported } = props;
  const compact = useSettingsDensity() === "compact";
  // MOUNTING, not rendering: a query hook mounted under a non-ready scope still
  // fires against the ambient host and caches its answer, however well the gate
  // hides the result.
  const usable = isHostScopeUsable(scope.status);

  // The BINDING rather than `useHostClient()`: same context, re-provided by the
  // panel above for an explicit pick, but `null` instead of a throw when there
  // is no host runtime at all. Every host-scoped read below is null-gated.
  const client = useHostBinding()?.hostClient ?? null;
  const hostControls = useHostLogLevelControls({
    client,
    enabled: usable && levelsSupported !== false,
  });

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col",
        compact ? "gap-2.5" : "gap-3",
      )}
    >
      <HostScopeGate
        scope={scope}
        skeleton={<HostScopeConnecting hostName={scope.hostLabel} />}
      >
        <LogDetailGroup
          group={HOST_DIAGNOSTICS.definitions.logDetail}
          controls={hostControls}
          // CALLED, not rendered as `<HostLogDetailEmptyReason />`. An
          // element is truthy however it renders, so as JSX this prop could
          // never be the `null` that suppresses the whole card — the group
          // would title an empty "Log detail" over a component returning
          // nothing.
          emptyState={hostLogDetailEmptyReason({
            hostName: scope.hostLabel,
            levelsSupported,
            logsSupported,
          })}
        />
        {logsSupported === false ? (
          <HostConfigUnsupportedNotice
            hostName={scope.hostLabel}
            subject="logs and log levels"
          />
        ) : (
          <HostRecentLogsSection
            client={client}
            hostName={scope.hostLabel}
            scope={scope}
          />
        )}
      </HostScopeGate>
    </div>
  );
}

/**
 * Why this host has no verbosity rows.
 *
 * Returns `null` — and so renders no Log detail card at all — when the logs
 * region below is already stating the same version fact for the same host. Its
 * subject is literally "logs and log levels", so a second copy here would say
 * it twice on one screen.
 *
 * The residual arm is defensive rather than routine: inside `HostScopeGate` a
 * usable scope has a client, so `useHostLogLevelControls` returns its two rows
 * (loading, but present). Show an explicit fallback if neither is available.
 *
 * A plain function rather than a component, and named like one, because its
 * caller needs the RESULT: `LogDetailGroup` decides whether to render a card at
 * all by testing this for `null`, which an element wrapper would defeat.
 */
function hostLogDetailEmptyReason(props: {
  readonly hostName: string;
  readonly levelsSupported: boolean | null;
  readonly logsSupported: boolean | null;
}): ReactNode {
  if (props.levelsSupported === false) {
    if (props.logsSupported === false) return null;
    return (
      <HostConfigUnsupportedNotice
        hostName={props.hostName}
        subject="log levels"
      />
    );
  }
  return (
    <LogInfoLine>
      Log levels for {props.hostName} aren&apos;t readable right now.
    </LogInfoLine>
  );
}

/**
 * This computer's host, unable to answer for itself: the bridge reads the same
 * config store and the same log files that host uses.
 */
function DiagnosticsPanelOverLocalStore(props: {
  readonly hostName: string;
  readonly reason: LocalConfigFallbackReason;
}) {
  const compact = useSettingsDensity() === "compact";
  const hostControls = useBridgeHostLogLevelControls();
  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col",
        compact ? "gap-2.5" : "gap-3",
      )}
    >
      <LocalConfigFallbackNotice
        hostName={props.hostName}
        reason={props.reason}
      />
      <LogDetailGroup
        group={HOST_DIAGNOSTICS.definitions.logDetail}
        controls={hostControls}
        emptyState={
          <LogInfoLine>
            Log level controls are only available on the desktop app.
          </LogInfoLine>
        }
      />
      <BridgeRecentLogsSection />
    </div>
  );
}

/**
 * Recent logs for a host that can be dialled: its OWN log files, read over
 * `diagnostics.logs.*`.
 *
 * Application → Diagnostics owns the app log.
 */
function HostRecentLogsSection(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostName: string;
  readonly scope: HostScope;
}): ReactNode {
  const { client } = props;
  const listQuery = useHostQuery<HostRpcRegistry, "diagnostics.logs.list">({
    cacheKeyIdentity: undefined,
    client,
    method: "diagnostics.logs.list",
    params: {},
    options: { enabled: client !== null, staleTime: 60_000 },
  });

  if (client === null) {
    return (
      <RecentLogsFrame>
        <LogInfoLine>
          There&apos;s no connection to {props.hostName}, so its log files
          can&apos;t be read from here.
        </LogInfoLine>
      </RecentLogsFrame>
    );
  }
  const hostLogs = listQuery.data?.logs ?? [];
  return (
    <RecentLogsFrame>
      {listQuery.isPending ? <LogInfoLine>Loading logs…</LogInfoLine> : null}
      {/* A failed listing needs the same issue reporting as a failed tail. */}
      {listQuery.isError ? (
        <div className="flex items-start gap-2">
          <LogInfoLine>
            <HostReadFailure
              scope={props.scope}
              error={listQuery.error}
              form="line"
            >
              Couldn&apos;t load log details.
            </HostReadFailure>
          </LogInfoLine>
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Couldn't load log details",
              message: null,
              code: null,
              source: "Diagnostics",
            })}
            presentation="icon"
            className={undefined}
          />
        </div>
      ) : null}
      {listQuery.isSuccess && hostLogs.length === 0 ? (
        <LogInfoLine>No log files on {props.hostName}.</LogInfoLine>
      ) : null}
      {hostLogs.map((entry) => (
        <HostLogEntry
          key={entry.target}
          client={client}
          target={entry.target}
          label={entry.label}
          path={entry.path}
        />
      ))}
    </RecentLogsFrame>
  );
}

/** Recent logs through the desktop support bridge — the stopped-local path. */
function BridgeRecentLogsSection(): ReactNode {
  const runnerHost = useRunnerHost();
  const support = useMemo(
    () => resolveDesktopSupportBridge(runnerHost),
    [runnerHost],
  );

  return (
    <RecentLogsFrame>
      {support === null ? (
        <LogInfoLine>
          Recent logs are only available on the desktop app.
        </LogInfoLine>
      ) : (
        <BridgeLogList support={support} />
      )}
    </RecentLogsFrame>
  );
}

function BridgeLogList(props: {
  readonly support: DesktopSupportBridge;
}): ReactNode {
  const { support } = props;
  const listQuery = useSupportSnapshotQuery(support);
  // Both pages read one snapshot. Leave desktop logs to app diagnostics.
  const logs = (listQuery.data?.logs ?? []).filter(
    (entry) => entry.target !== "desktop",
  );

  if (listQuery.isPending) {
    return <LogInfoLine>Loading logs…</LogInfoLine>;
  }
  if (listQuery.isError) {
    return <LogInfoLine>Couldn&apos;t load log details.</LogInfoLine>;
  }
  if (logs.length === 0) {
    return <LogInfoLine>No log files found.</LogInfoLine>;
  }
  return (
    <>
      {logs.map((entry) => (
        <BridgeLogEntry key={entry.target} entry={entry} support={support} />
      ))}
    </>
  );
}

/**
 * One of the scoped host's own log files.
 *
 * Reveal is deliberately NOT offered here. `shell.showItemInFolder` opens a
 * path on THIS machine, so it is meaningless for a remote host — and even for a
 * local one it would resolve the path itself rather than the one the host just
 * named, which is a different file the moment two host slots share a machine.
 * Show the host path and offer to copy it.
 */
function HostLogEntry(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly target: DiagnosticsLogTarget;
  readonly label: string;
  readonly path: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const tailQuery = useHostQuery<HostRpcRegistry, "diagnostics.logs.tail">({
    cacheKeyIdentity: undefined,
    client: props.client,
    method: "diagnostics.logs.tail",
    params: { target: props.target, tailLines: LOG_TAIL_LINES },
    options: { enabled: open, staleTime: 5_000 },
  });

  let tail: LogTailView = { status: "loading" };
  if (tailQuery.isError) {
    tail = { status: "error" };
  } else if (tailQuery.isSuccess) {
    tail =
      tailQuery.data.status === "available"
        ? { status: "ready", lines: tailQuery.data.lines }
        : { status: "missing" };
  }

  return (
    <DiagnosticsLogEntryFrame
      target={props.target}
      label={props.label}
      open={open}
      onToggle={() => setOpen((value) => !value)}
      tail={tail}
      action={
        <CopyTextButton
          value={props.path}
          label="Copy path"
          ariaLabel={`Copy ${props.label} path`}
          disabled={false}
        />
      }
    />
  );
}
