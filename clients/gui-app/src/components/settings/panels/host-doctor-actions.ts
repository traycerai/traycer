import { toast } from "sonner";
import type {
  HostDoctorIssue,
  FreePortAndRestartInput,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import {
  HOST_FOREGROUND_REGISTER_SERVICE_REASON,
  HOST_FOREGROUND_RESTART_REASON,
} from "@/lib/host/host-lifecycle-copy";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

export function copyTerminalCommand(command: string): void {
  void navigator.clipboard.writeText(command).then(
    () => {
      toast.success("Command copied to clipboard");
    },
    () => {
      reportableErrorToast("Could not copy command", undefined, {
        title: "Could not copy command",
        message: null,
        code: null,
        source: "Host Doctor",
      });
    },
  );
}

export function describeFreePortPrompt(
  prompt: FreePortAndRestartInput | null,
): string {
  if (prompt === null) {
    return "The conflicting process will be asked to exit before the host is restarted.";
  }
  const processName = prompt.processName ?? "(unknown)";
  const pidLabel = prompt.pid !== null ? ` (pid ${prompt.pid})` : "";
  return `Port ${prompt.port} is held by ${processName}${pidLabel}. The process will be asked to exit before the host is restarted, which will end any running terminal sessions and cancel in-flight requests.`;
}

/**
 * Why registering THIS machine's OS service is withheld while its host was
 * started in a terminal, or `null`. A registration over that run leaves it
 * alone but cannot succeed (the CLI refuses it), so the control says what
 * unblocks it instead.
 */
export function serviceRegisterForegroundReason(
  foregroundRun: boolean,
): string | null {
  return foregroundRun ? HOST_FOREGROUND_REGISTER_SERVICE_REASON : null;
}

/**
 * Why a Doctor fix is withheld while THIS machine's host was started in a
 * terminal, or `null`. The fixes that restart the host are: the app never
 * restarts a run it did not start (the CLI refuses one with
 * `E_HOST_NOT_SERVICE_RUN`). So is Register service, by the register rule
 * above.
 */
export function doctorFixForegroundReason(
  fixAction: string,
  foregroundRun: boolean,
): string | null {
  if (fixAction === "service-install") {
    return serviceRegisterForegroundReason(foregroundRun);
  }
  if (!foregroundRun) return null;
  return fixAction === "host-restart" ||
    fixAction === "host-free-port-and-restart"
    ? HOST_FOREGROUND_RESTART_REASON
    : null;
}

export function fixActionLabel(fixAction: string): string {
  switch (fixAction) {
    // `host-install` and `host-install-latest` are two ways to be missing an
    // installed host, not two different repairs. Linux systemd emits the
    // former when `ConditionFileIsExecutable` fails because the service's CLI
    // binary is gone (`traycer-cli/src/doctor/systemd-health.ts`); the
    // converge that fixes one fixes the other.
    case "host-install":
    case "host-install-latest":
      return "Install host";
    case "service-install":
      return "Register service";
    case "service-refresh":
      return "Update service";
    case "host-start":
      return "Start host";
    case "host-restart":
      return "Restart host";
    case "host-logs":
      return "Show logs";
    case "host-free-port-and-restart":
      return "Free port + restart";
    default:
      return "Fix";
  }
}

// `declined` mirrors `HostRestartRequestResult`: the restart fix resolved
// without restarting because the host deliberately refused (busy with
// in-progress work, removed-by-user, lock contention). The card must not
// announce "Fix applied" for it - and must not route it through the
// reportable error toast either, since the condition clears on its own.
export type FixActionResult =
  | { readonly kind: "applied" }
  | { readonly kind: "declined"; readonly message: string };

export async function runFixAction(
  management: IHostManagement,
  issue: HostDoctorIssue,
  /**
   * Pass the local host id on every repair so a long-lived console cannot
   * affect a replacement host. Down-host recovery queues behind a busy lane.
   * The watched sheet uses `*IfIdle` to refuse on contention where available.
   */
  expectedHostId: string,
): Promise<FixActionResult> {
  switch (issue.fixAction) {
    case "host-install":
    case "host-install-latest":
      // Version-seeking `converge-latest`, not `converge-ready` (which keeps
      // whatever is installed to protect deliberate downgrades, and would
      // report "applied" on a too-old host having changed nothing).
      return management.runDoctorRepairQueued({
        repair: "converge-latest",
        expectedHostId,
      });
    case "service-install":
      return management.runDoctorRepairQueued({
        repair: "register-service",
        expectedHostId,
      });
    case "host-start":
    case "host-restart":
      return management.runDoctorRepairQueued({
        repair: "restart",
        expectedHostId,
      });
    // Both surfaces can queue refresh because it reads the definition at
    // execution time and rewrites it without starting or stopping anything.
    case "service-refresh":
      return management.runDoctorRepairQueued({
        repair: "refresh-service",
        expectedHostId,
      });
    case "host-free-port-and-restart": {
      const input = parseFreePortInput(issue);
      if (input === null) {
        throw new Error("Doctor issue is missing a valid conflicting port.");
      }
      // A refusal (a host started in a terminal, this app committed `none`)
      // resolves `declined` and restarted nothing: this function's own
      // declined arm, never "applied".
      const result = await management.freePortAndRestart({
        ...input,
        expectedHostId,
      });
      return result.kind === "declined"
        ? { kind: "declined", message: result.message }
        : { kind: "applied" };
    }
    default:
      throw new Error(`Unknown fix action: ${issue.fixAction}`);
  }
}

/**
 * How a doctor fix action can be carried out for the host being shown:
 *   - `rpc`: `host-restart` / `host-start` (`host.restart`, unless negotiated
 *     away) and `host-logs` (`diagnostics.logs.tail`), local or remote.
 *   - `local-bridge`: down-host repairs, `service-refresh`, or respawn fallback
 *     on THIS computer via the CLI bridge.
 *   - `copy-command`: repairs with no usable RPC or bridge route, including
 *     remote service and port repairs that a local bridge cannot perform.
 */
export type DoctorFixRoute = "rpc" | "local-bridge" | "copy-command";

export function doctorFixRoute(input: {
  readonly fixAction: string;
  readonly isLocalMachine: boolean;
  readonly hasLocalBridge: boolean;
  /**
   * Handshake `host.restart` capability alone (`false` when refused, remote
   * hosts included); never derived from whether a bridge fallback exists.
   */
  readonly rpcRestartSupported: boolean;
  /**
   * Page-owned bridge respawn availability (`restartViaForceFallback`), which
   * also requires a runner bridge; not re-derived here so readings cannot tear.
   */
  readonly bridgeRestartRoute: boolean;
}): DoctorFixRoute {
  if (input.fixAction === "host-restart" || input.fixAction === "host-start") {
    if (input.rpcRestartSupported) return "rpc";
    return input.bridgeRestartRoute ? "local-bridge" : "copy-command";
  }
  if (input.fixAction === "host-logs") return "rpc";
  return input.isLocalMachine && input.hasLocalBridge
    ? "local-bridge"
    : "copy-command";
}

/**
 * Whether an open "Free port and restart?" dialog went stale because another
 * lifecycle write armed the page gate after the dialog opened (except this
 * repair's own dispatch, which keeps the dialog and spinner up until settled).
 * Renderer-side only: `freePortAndRestartIfIdle` still checks admission
 * atomically in main for writes arming after the last render.
 */
export function freePortConfirmWentStale(input: {
  /**
   * The open dialog's issue, or `null` when no dialog is open. Structural on
   * `code` alone so the two `HostDoctorIssue` declarations (protocol and
   * bridge) both satisfy it without this module picking one.
   */
  readonly issue: { readonly code: string } | null;
  readonly lifecycleArmed: boolean;
  readonly ownDispatchCode: string | null;
}): boolean {
  if (input.issue === null) return false;
  if (!input.lifecycleArmed) return false;
  return input.ownDispatchCode !== input.issue.code;
}

export function parseFreePortInput(
  issue: HostDoctorIssue,
): FreePortAndRestartInput | null {
  const details = issue.details ?? {};
  const port = typeof details.port === "number" ? details.port : 0;
  if (port <= 0) return null;
  return {
    port,
    pid:
      typeof details.conflictingPid === "number"
        ? details.conflictingPid
        : null,
    processName:
      typeof details.conflictingProcess === "string"
        ? details.conflictingProcess
        : null,
  };
}

export function severityBorderClass(
  severity: HostDoctorIssue["severity"],
): string {
  if (severity === "error" || severity === "fatal")
    return "border-destructive/40";
  if (severity === "warning") return "border-warning/40";
  return "border-border/60";
}

export function severityBadgeClass(
  severity: HostDoctorIssue["severity"],
): string {
  if (severity === "error" || severity === "fatal") return "bg-destructive";
  if (severity === "warning") return "bg-warning";
  return "bg-info";
}
