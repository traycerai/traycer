import { type ReactNode } from "react";
import { describeHostBusy } from "@/components/host/host-restart-copy";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import {
  presentsLocalHostLifecycle,
  type DefaultHostReadinessPresentation,
} from "@/components/layout/host-readiness-controller-context";
import { createReportIssueContext } from "@/lib/report-issue-context";

/**
 * The provisioning-error action identifies the failure family by title and
 * code. The `source` names the failure phase for triage. The title and
 * source identify startup here. Keep the health snapshot free of paths,
 * error text or details the user would need to redact.
 */
export function hostFailureReportIssueAction(args: {
  readonly title: string;
  readonly message: string;
  readonly code: string;
  readonly source: string;
  readonly presentation: DefaultHostReadinessPresentation;
  /**
   * Whether this report is the one the retained install stage EXPLAINS - i.e.
   * the provisioning-error card, which by construction only renders while a
   * converge error is live (`readinessFor...`: `provisioningError !== null`).
   * Every other failure family passes false: the retained stage outlives its
   * attempt (it is cleared only by a new attempt or a successful settle), so a
   * host that failed to install, came up by some other route, and later went
   * incompatible would otherwise append a dead install stage to a report that
   * has nothing to do with provisioning - the same wrong-path triage that the
   * `source` split above exists to prevent.
   */
  readonly includeRetainedProgress: boolean;
}): ReactNode {
  return (
    <ReportIssueAction
      context={createReportIssueContext({
        title: args.title,
        message: `${args.message} ${describeHostHealth(
          args.presentation,
          args.includeRetainedProgress,
        )}`,
        code: args.code,
        source: args.source,
      })}
      presentation="text"
      className={undefined}
    />
  );
}

/**
 * One line of triage state for the pre-filled report: what the desktop shell
 * believed about the host at the moment the user filed. Everything here is a
 * fixed vocabulary the renderer already holds - no new plumbing, and nothing
 * that can carry a filesystem path or a user's own data.
 */
function describeHostHealth(
  presentation: DefaultHostReadinessPresentation,
  includeRetainedProgress: boolean,
): string {
  const parts: string[] = [
    // A non-local target has no local host state to report, and it must say
    // WHICH non-local it is: "unknown" (the app could not resolve the target
    // entry) is a materially different triage story from a resolved remote.
    // A local BOOT reports its local state even while the entry is
    // unresolved - that window is the first-install failure this line is
    // most often filed from.
    `host ${
      presentsLocalHostLifecycle(presentation)
        ? presentation.localHostState
        : presentation.targetKind
    }`,
    `compat ${describeCompatHealth(presentation)}`,
  ];
  if (presentation.provisioning) parts.push("provisioning");
  if (presentation.removed) parts.push("removed");
  if (presentation.hostBusy) parts.push("busy");
  if (presentation.stage === "slow") parts.push("slow start");
  // Fall back to the retained last event once the mutation has settled: a
  // failed install's live progress clears on settle. Include the last stage
  // only in the report for that failure.
  const progress =
    presentation.progress ??
    (includeRetainedProgress ? presentation.lastProgress : null);
  if (progress !== null) {
    const percent =
      progress.percent === null ? "" : ` ${Math.round(progress.percent)}%`;
    parts.push(`last progress ${progress.stage ?? "unknown"}${percent}`);
  }
  return `Host health: ${parts.join(", ")}.`;
}

function describeCompatHealth(
  presentation: DefaultHostReadinessPresentation,
): string {
  const compatibility = presentation.compatibility;
  const verdict = compatVerdict(compatibility);
  // The host's own last answer, not the desktop's converge outcome (that is
  // the separate `hostBusy` part): a host that reported itself busy serving
  // turns was up and working, whatever else this report says.
  const hostStatus = compatibility.hostStatus;
  if (hostStatus === null || !hostStatus.busy) return verdict;
  // A shell or one-off can block an update before the host has any counted
  // work to name. The diagnostic can still report the host's busy verdict.
  const copy = describeHostBusy({
    breakdown: hostStatus.busyBreakdown,
    busySessionCount: hostStatus.busySessionCount,
    busy: hostStatus.busy,
  });
  if (copy.kind === "named") {
    return `${verdict}, busy ${copy.label}`;
  }
  const count = hostStatus.busySessionCount;
  if (count === null || count === 0) return `${verdict}, busy`;
  return `${verdict}, busy ${count} ${count === 1 ? "session" : "sessions"}`;
}

function compatVerdict(
  compatibility: DefaultHostReadinessPresentation["compatibility"],
): string {
  if (compatibility.status === "failed") {
    return compatibility.unreachable ? "unreachable" : "rejected";
  }
  if (compatibility.status === "compatible" && compatibility.degraded) {
    return "compatible (degraded)";
  }
  return compatibility.status;
}
