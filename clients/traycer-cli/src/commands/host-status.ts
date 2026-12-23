import { readFile } from "node:fs/promises";
import { hostVerificationCode } from "@traycer-clients/shared/host-client/host-key-pin";
import { homedir } from "node:os";
import {
  readBootstrapLogTail,
  readBootstrapMarkers,
  type BootstrapLogEntry,
  type BootstrapPhase,
} from "../host/bootstrap-log";
import {
  publishedHostProcessGone,
  readHostPidMetadata,
  type HostPidMetadata,
} from "../host/pid-metadata";
import {
  lifecycleSnapshotRows,
  readHostLifecycleSnapshot,
  type HostLifecycleSnapshot,
} from "../host/lifecycle-snapshot";
import {
  probeAttemptHolder,
  readHostDownloadFailure,
  readHostUpdateLastAttempt,
  readUpdateAttemptRecord,
  type HostUpdateAttemptInitiator,
  type HostUpdateAttemptOutcome,
  type HostUpdateAttemptRecord,
  type HostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import {
  bootstrapLogPath,
  hostHomeDir,
  hostEnrollmentRecordPath,
} from "../store/paths";
import {
  describeNonterminalRecordRecovery,
  parkedActivationRelaunchable,
} from "../host/parked-activation-relaunch";
import { describeUpdateLockHolder } from "../host/update-contender";
import { readWindowsHostHandoffFailure } from "../service/windows-host-stop";
import type { HostHandoffStatus } from "../service/windows-handoff-record";
import { makeColorizer, shouldUseColor, type Colorizer } from "../runner/ansi";
import type { Environment } from "../runner/environment";
import type { CommandFn, CommandResult } from "../runner/runner";
import type { RuntimeContext } from "../runner/runtime";
import {
  readServingState,
  servingStateMessage,
  type ServingState,
} from "../host/serving-state";

const BOOTSTRAP_LOG_TAIL_LINES = 80;
const RECENT_ACTIVITY_ROWS = 6;

interface HostStatusOutput {
  readonly running: boolean;
  readonly servingState: ServingState | null;
  readonly pidMetadata: HostPidMetadata | null;
  readonly bootstrapMarkers: readonly BootstrapLogEntry[];
  readonly bootstrapLogPath: string;
  readonly bootstrapLogTail: string;
  // Always `null`, and kept only so the payload shape does not change for
  // callers that already parse it. See the OBSERVATIONAL note below for why
  // there is no decision left to report; `commands/login.ts` carries the same
  // pinned-null field for the same reason.
  readonly bootstrap: null;
  /**
   * The host lifecycle policy, the desktop presence, and whether the running
   * supervisor enforces the policy - so "why is my host not running after a
   * reboot" has an answer here. Additive: existing
   * parsers of this payload ignore it.
   */
  readonly lifecycle: HostLifecycleSnapshot;
  /**
   * The durable update attempt standing beside the host, when it is not
   * terminal; `null` when there is none (or the record is unreadable - a
   * status read never fails over it). Additive: every field above keeps its
   * shape.
   *
   * Carried because it changes the next move. `service install` refuses over
   * any parked or interrupted record, and `host ensure` / `service start`
   * start the host only over a record the supervisor's own relaunch admits
   * (`supervisorRelaunchDisposition`: a work park, a claimed activation park
   * the install still matches, or an interrupted phase whose next act is that
   * start) and refuse every other one. `host update` is the one command that
   * resumes any of them - so a status that reports "not running" without this
   * cannot point at the command that works.
   */
  readonly updateAttempt: HostStatusUpdateAttempt | null;
  /**
   * How the last `host update` or `host apply` ended, whoever ran it.
   * `updateAttempt` above is only ever one still standing.
   */
  readonly lastUpdateAttempt: HostUpdateLastAttempt | null;
  /** Why the last download failed, until one stages or an update delivers. */
  readonly lastDownloadFailure: HostUpdateLastAttempt | null;
  /**
   * Who holds the update lock right now and what they are doing, or `null`
   * when nobody does. A download holds it and records only how it failed, so
   * this is the only thing here that moves while one runs.
   */
  readonly updateLockHolder: string | null;
  readonly lastHandoffFailure?: HostHandoffStatus;
}

export interface HostStatusUpdateAttempt {
  readonly attemptId: string;
  readonly targetVersion: string;
  readonly phase: HostUpdateAttemptRecord["phase"];
  readonly execution: HostUpdateAttemptRecord["execution"];
  readonly continuation: HostUpdateAttemptRecord["continuation"];
  /**
   * For a claimed `waiting-to-activate` park: whether the installed host is
   * still the one the park's claim names, which is what decides whether `host
   * update` resumes it in one step or retires it as stale. `null` when no
   * comparison applies or could run: a non-parked record, a `waiting-for-work`
   * park (no bytes placed; it always resumes), a claim-less park, or an
   * install record that could not be read - a status read never fails over
   * that, it reports it (the human hint says which).
   */
  readonly parkMatchesInstall: boolean | null;
}

/**
 * The projection for the payload, and the sentence for the human block, from
 * ONE read of the record - so the hint always describes the attempt the
 * payload shows.
 */
interface NonterminalUpdateAttemptRead {
  readonly summary: HostStatusUpdateAttempt;
  readonly recovery: string;
}

async function readNonterminalUpdateAttempt(
  environment: RuntimeContext["environment"],
): Promise<NonterminalUpdateAttemptRead | null> {
  const read = await readUpdateAttemptRecord(hostHomeDir(environment));
  if (read.kind !== "valid" || read.value.execution === "terminal") {
    return null;
  }
  const record = read.value;
  // Only an ACTIVATION park with a claim is compared: `waiting-for-work` has
  // placed no bytes and resumes regardless, and the relaunch predicate answers
  // `false` for it by design (it admits only `waiting-to-activate`), which is
  // not "stale" (traycer#2208 review).
  const parkMatchesInstall =
    record.execution === "parked" &&
    record.phase === "waiting-to-activate" &&
    record.claim !== undefined
      ? await parkedActivationRelaunchable(environment, record)
      : null;
  return {
    summary: {
      attemptId: record.attemptId,
      targetVersion: record.targetVersion,
      phase: record.phase,
      execution: record.execution,
      continuation: record.continuation,
      parkMatchesInstall,
    },
    recovery: describeNonterminalRecordRecovery(record, parkMatchesInstall),
  };
}

// Runner-aware `traycer host status` - reads pid metadata, bootstrap
// markers, and the log tail.
//
// OBSERVATIONAL, AND THAT IS THE CONTRACT. This command used to call
// `maybeAutoBootstrap` first, so asking a clean machine for its status could
// download a host, register an OS service, and start it - none of which the
// help ("Show host status (pid, websocket URL, recent activity)") promised,
// and none of which a reader of a *status* command can be expected to want.
// The audit filed that as CLI-001. Provisioning now lives only in the
// commands that say they provision: `host ensure` (convergent
// install/register/start), `host install`, and `host service install`.
// `traycer login` had already dropped its own auto-bootstrap call for the
// same reason; this removes the last one.
//
// The command body writes nothing; the entry's slot refresh runs before it, as
// it does for every command (`index.ts`). The reads below touch pid.json,
// bootstrap.log, the lifecycle records (`host/lifecycle-snapshot.ts`), the
// update attempt record with the install record it is compared against, the
// last-attempt and download-failure records and the update lock's holder, and
// nothing else, so `host status` is safe to poll, safe in CI, and safe on a
// machine whose host is deliberately uninstalled.
//
// JSON mode emits the runner's NDJSON envelope; the legacy `--json`
// pretty-print is replaced by the runner's `{ type:"result", status:"ok",
// data: ... }` line so Desktop can parse it through `runTraycerCliJson`.
// Free-form human text is never mixed into the JSON stream.
// Only the public registration receipt is suitable for display. The CLI never
// opens the host's private key file or asks the directory for a comparison.
async function verificationCode(
  environment: Environment,
  hostId: string,
): Promise<string | null> {
  try {
    const receipt: unknown = JSON.parse(
      await readFile(hostEnrollmentRecordPath(environment), "utf8"),
    );
    if (
      typeof receipt !== "object" ||
      receipt === null ||
      !("hostId" in receipt) ||
      receipt.hostId !== hostId ||
      !("publicKey" in receipt) ||
      typeof receipt.publicKey !== "string" ||
      !("pqPublicKey" in receipt) ||
      (receipt.pqPublicKey !== null && typeof receipt.pqPublicKey !== "string")
    )
      return null;
    return hostVerificationCode(hostId, receipt.publicKey, receipt.pqPublicKey);
  } catch {
    // Older hosts, incomplete enrollment and unreadable receipts have no code.
    return null;
  }
}

export const hostStatusCommand: CommandFn = async (
  ctx,
): Promise<CommandResult> => {
  const pidMetadata = await readHostPidMetadata(ctx.runtime.environment);
  const markers = await readBootstrapMarkers(ctx.runtime.environment, 20);
  const bootstrapLogTail = await readBootstrapLogTail(
    ctx.runtime.environment,
    BOOTSTRAP_LOG_TAIL_LINES,
  );

  // `running` must reflect process liveness, not merely the presence of a
  // pid.json - a stopped/crashed host can leave a stale record behind, and a
  // recycled pid a live-looking one; `publishedHostProcessGone` reads the
  // record's creation stamp for the second case. (service status reads the
  // same predicate; this keeps host status consistent and makes `host stop`
  // observable.)
  const running =
    pidMetadata !== null && !publishedHostProcessGone(pidMetadata);
  // Lock-free like the other reads: a status projection observes the record
  // and never contends for it.
  const updateAttempt = await readNonterminalUpdateAttempt(
    ctx.runtime.environment,
  );
  const hostHome = hostHomeDir(ctx.runtime.environment);
  const lastHandoffFailure = await readWindowsHostHandoffFailure();
  const output: HostStatusOutput = {
    running,
    servingState: running
      ? await readServingState(ctx.runtime.environment, pidMetadata)
      : null,
    pidMetadata,
    bootstrapMarkers: markers,
    bootstrapLogPath: bootstrapLogPath(ctx.runtime.environment),
    bootstrapLogTail,
    bootstrap: null,
    lifecycle: await readHostLifecycleSnapshot(
      ctx.runtime.environment,
      running,
    ),
    updateAttempt: updateAttempt === null ? null : updateAttempt.summary,
    lastUpdateAttempt: await readHostUpdateLastAttempt(hostHome),
    lastDownloadFailure: await readHostDownloadFailure(hostHome),
    updateLockHolder: await readUpdateLockHolder(ctx.runtime.environment),
    ...(lastHandoffFailure === null ? {} : { lastHandoffFailure }),
  };

  return {
    data: output,
    human: renderHumanStatus(
      output,
      running
        ? await verificationCode(ctx.runtime.environment, pidMetadata.hostId)
        : null,
      updateAttempt === null ? null : updateAttempt.recovery,
      ctx.runtime,
    ),
    exitCode: 0,
  };
};

async function readUpdateLockHolder(
  environment: Environment,
): Promise<string | null> {
  const probe = await probeAttemptHolder({
    hostHomeDir: hostHomeDir(environment),
    nowMs: Date.now(),
    cacheTtlMs: 0,
  });
  return probe.kind === "holder-live"
    ? describeUpdateLockHolder(probe.holder)
    : null;
}

// ---------------------------------------------------------------- formatting

function renderHumanStatus(
  output: HostStatusOutput,
  code: string | null,
  // The recovery sentence for a standing nonterminal update record, `null`
  // when there is none; the not-running hint below is built from it.
  updateRecovery: string | null,
  runtime: RuntimeContext,
): string {
  // The block is printed on stdout, so that is the stream that decides.
  const c = makeColorizer(shouldUseColor(runtime, process.stdout));
  const lines: string[] = [];
  const home = homedir();
  const tildePath = (p: string) =>
    p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;

  if (output.running && output.pidMetadata !== null) {
    const m = output.pidMetadata;
    lines.push(
      `${c.green("●")} ${c.bold(output.servingState?.state === "not_serving" ? "Traycer host is running but not serving" : "Traycer host is running")}`,
    );
    if (output.servingState?.state === "not_serving")
      lines.push(servingStateMessage(output.servingState));
    else if (output.servingState?.state === "unknown")
      lines.push(
        "This computer is running, but whether it is serving is unknown. Run `traycer host doctor`.",
      );
    lines.push("");
    lines.push(
      ...kvBlock(c, [
        ["PID", String(m.pid)],
        ["Version", m.version],
        ["WebSocket", m.websocketUrl],
        ["Started", formatStartedAt(m.startedAt, c)],
        ["Host ID", m.hostId],
        ...(code === null ? [] : [["Verification code", code] as const]),
        ["Log", tildePath(output.bootstrapLogPath)],
      ]),
    );
  } else {
    const last = output.bootstrapMarkers.at(-1);
    lines.push(`${c.gray("○")} ${c.bold("Traycer host is not running")}`);
    lines.push("");
    const rows: [string, string][] = [
      ["Log", tildePath(output.bootstrapLogPath)],
    ];
    // A non-null pidMetadata in this branch means the host exited (e.g.
    // after `host stop` or a crash) and left its pid.json behind, or the pid
    // that record names is live and belongs to an unrelated process the OS
    // handed the recycled number to. Surface it as stale rather than
    // silently reporting "running" off a record that identifies no host.
    if (output.pidMetadata !== null) {
      rows.push([
        "Stale pid",
        `${output.pidMetadata.pid} (gone, or now another process)`,
      ]);
    }
    if (last !== undefined) {
      rows.push(["Last phase", phaseLabel(last, c)]);
      rows.push(["Last seen", formatStartedAt(last.timestamp, c)]);
    }
    lines.push(...kvBlock(c, rows));
  }

  // Lifecycle: the mode, who asked for this run and who owns it. A parked
  // unattended start leaves no marker behind, so on a machine in Linked or
  // Ask mode this block is what explains a host that is down after a reboot.
  lines.push("");
  lines.push(c.bold("Lifecycle"));
  lines.push(...kvBlock(c, lifecycleSnapshotRows(output.lifecycle)));

  if (output.updateLockHolder !== null) {
    lines.push("");
    lines.push(`${output.updateLockHolder}.`);
  }

  if (output.lastUpdateAttempt !== null) {
    lines.push("");
    lines.push(c.bold("Last update"));
    lines.push(...kvBlock(c, lastUpdateRows(c, output.lastUpdateAttempt)));
  }

  if (output.lastHandoffFailure !== undefined) {
    const status = output.lastHandoffFailure;
    if ("command" in status) {
      const { command, kind, message } = status;
      let result = "did not finish";
      if (kind === "no-relaunch") result = "finished without relaunching";
      if (kind === "finished") result = "finished";
      lines.push(
        "",
        kind === "accepted"
          ? `The last \`traycer ${command}\`: ${message}`
          : `The last \`traycer ${command}\` ${result}: ${message}`,
      );
    } else {
      lines.push("", status.message);
    }
  }

  if (output.lastDownloadFailure !== null) {
    lines.push("");
    lines.push(c.bold("Last download"));
    lines.push(...kvBlock(c, lastUpdateRows(c, output.lastDownloadFailure)));
  }

  // Reading a status is no longer what starts a host (CLI-001), so the
  // not-running branch has to SAY what does. Without this the command is
  // observational and unhelpful in the same breath: it reports a stopped host
  // and leaves the reader with no next move, which is precisely the dead end
  // the implicit bootstrap used to paper over.
  //
  // And the move has to be one that WORKS from this state. While a nonterminal
  // update record stands, `service install` refuses, and `host ensure` /
  // `service start` refuse every record the supervisor's relaunch would (a
  // claim-less or stale activation park, most active phases), so pointing at
  // `ensure` can send the reader into the refusal loop the 2026-09-27 staging
  // outage sat in for an hour. The one command that resumes every record is
  // `host update`, so that is the hint when a record stands.
  if (!output.running) {
    lines.push("");
    lines.push(c.dim(nextMoveHint(updateRecovery)));
  }

  const recent = output.bootstrapMarkers.slice(-RECENT_ACTIVITY_ROWS).reverse();
  if (recent.length > 0) {
    lines.push("");
    lines.push(c.bold("Recent activity"));
    for (const entry of recent) {
      lines.push(`  ${formatActivityRow(entry, c)}`);
    }
  }

  lines.push("");
  lines.push(c.dim("Run with --json for the full structured payload."));
  return lines.join("\n");
}

const LAST_UPDATE_OUTCOME_LABELS: Record<HostUpdateAttemptOutcome, string> = {
  complete: "updated",
  applied: "installed, host not confirmed running",
  "no-op": "nothing to do",
  parked: "waiting",
  refused: "did not run",
  failed: "failed",
};

const LAST_UPDATE_INITIATOR_LABELS: Record<HostUpdateAttemptInitiator, string> =
  {
    manual: "a command",
    automatic: "automatic update",
    "support-floor": "required update",
    desktop: "Traycer app",
  };

function lastUpdateRows(
  c: Colorizer,
  attempt: HostUpdateLastAttempt,
): readonly (readonly [string, string])[] {
  const rows: (readonly [string, string])[] = [
    ["Result", LAST_UPDATE_OUTCOME_LABELS[attempt.outcome]],
    ["Version", attempt.targetVersion ?? "unknown"],
    ["Started by", LAST_UPDATE_INITIATOR_LABELS[attempt.initiator]],
    ["When", formatStartedAt(attempt.recordedAt, c)],
  ];
  return attempt.message === null
    ? rows
    : [...rows, ["Detail", attempt.message]];
}

function nextMoveHint(updateRecovery: string | null): string {
  if (updateRecovery === null) {
    return "Run 'traycer host ensure' to install, register, and start the host.";
  }
  // The shared sentence (`describeNonterminalRecordRecovery`), capitalised for
  // a line of its own.
  return `${updateRecovery.charAt(0).toUpperCase()}${updateRecovery.slice(1)}.`;
}

function kvBlock(
  c: Colorizer,
  rows: readonly (readonly [string, string])[],
): string[] {
  const keyWidth = rows.reduce((w, [k]) => Math.max(w, k.length), 0);
  return rows.map(([k, v]) => `  ${c.dim(k.padEnd(keyWidth))}  ${v}`);
}

function formatStartedAt(iso: string, c: Colorizer): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const absolute = parsed.toISOString().replace("T", " ").replace(/\..+$/, "Z");
  const rel = formatRelative(parsed);
  return rel === null ? absolute : `${absolute} ${c.dim(`(${rel})`)}`;
}

function formatRelative(then: Date): string | null {
  const diffMs = Date.now() - then.getTime();
  if (!Number.isFinite(diffMs)) return null;
  const sec = Math.round(diffMs / 1000);
  if (sec < 0) return null;
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const day = Math.round(hr / 24);
  return `${day} d ago`;
}

function formatActivityRow(entry: BootstrapLogEntry, c: Colorizer): string {
  const time = formatShortTime(entry.timestamp);
  const phase = formatPhase(entry.phase, c);
  const detail = formatPhaseDetail(entry);
  const detailPart = detail === "" ? "" : `  ${c.dim(detail)}`;
  return `${c.gray(time)}  ${phase}${detailPart}`;
}

function formatShortTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toISOString().slice(11, 19);
}

function formatPhase(phase: BootstrapPhase, c: Colorizer): string {
  const padded = phase.padEnd(8);
  switch (phase) {
    case "starting":
      return c.cyan(padded);
    case "exited":
      return c.gray(padded);
    case "crashed":
    case "failed-to-spawn":
      return c.red(padded);
    case "killed":
      return c.yellow(padded);
    default:
      return padded;
  }
}

function phaseLabel(entry: BootstrapLogEntry, c: Colorizer): string {
  const phase = formatPhase(entry.phase, c).trim();
  const detail = formatPhaseDetail(entry);
  return detail === "" ? phase : `${phase} (${detail})`;
}

function formatPhaseDetail(entry: BootstrapLogEntry): string {
  const f = entry.fields;
  const parts: string[] = [];
  if (f.code !== undefined && f.code !== "") parts.push(`code=${f.code}`);
  if (f.signal !== undefined && f.signal !== "")
    parts.push(`signal=${f.signal}`);
  if (f.error !== undefined && f.error !== "") parts.push(`error=${f.error}`);
  return parts.join(" ");
}
