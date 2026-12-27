import { createCliLogger } from "../../logger";
import type { RestartStop } from "../index";
import type { ServiceLabel } from "../label";
import {
  verifyServiceMutationAuthority,
  isServiceMutationAuthorityError,
} from "../mutation-authority";
import { ProcessTimeoutError, type runCommand } from "../process-runner";
import { atServiceSpawnEdge } from "../spawn-edge";
import { runAtStopTargetEdge } from "../stop-target";

const RESTART_PROPERTIES = [
  "Id",
  "ActiveState",
  "SubState",
  "InvocationID",
  "Job",
  "Restart",
  "RestartUSec",
  "ExecMainCode",
  "ExecMainStatus",
  "ExecMainStartTimestampMonotonic",
  "ExecMainExitTimestampMonotonic",
].join(",");
const REQUEST_OPTIONS = {
  env: undefined,
  cwd: undefined,
  timeoutMs: 1_000,
  killSignal: "SIGKILL",
  tolerateNonZeroExit: false,
} as const;

type Witness = NonNullable<RestartStop["linuxRestart"]>;

function nowUs(): number {
  // On Linux both libuv hrtime and systemd use CLOCK_MONOTONIC.
  return Number(process.hrtime.bigint() / 1_000n);
}

function restartDeadline(
  fields: ReadonlyMap<string, string>,
  previous: Witness,
) {
  const active = fields.get("ActiveState");
  if (active === "deactivating" || active === "inactive") return "stopped";
  if (fields.get("Job") && fields.get("SubState") !== "auto-restart-queued")
    return "job pending";
  if (active !== "activating" || fields.get("SubState") !== "auto-restart")
    return "not waiting";
  if (
    fields.get("Id") !== previous.unit ||
    fields.get("InvocationID") !== previous.invocationId
  )
    return "different run";
  if (
    fields.get("ExecMainCode") !== "1" ||
    fields.get("ExecMainStatus") !== "77" // supervisor RESTART_OWED_EXIT_CODE, distinct from child exit 87
  )
    return "not a planned exit";
  if (
    fields.get("Job") !== "" ||
    fields.get("Restart") !== "on-failure" ||
    fields.get("RestartUSec") !== "5s"
  )
    return "unknown timer";
  const started = Number(fields.get("ExecMainStartTimestampMonotonic"));
  const ended = Number(fields.get("ExecMainExitTimestampMonotonic"));
  if (
    !Number.isSafeInteger(started) ||
    started <= 0 ||
    !Number.isSafeInteger(ended) ||
    ended > nowUs()
  )
    return "unknown uptime";
  if (ended - started < 30_000_000) return "short run";
  // Leave at least three of the five seconds for a one-second request.
  return ended + 2_000_000;
}

/** Called only by the relaunch leg, after the caller's swap or rollback.
 * A try-restart on an ACTIVE unit would tear down its replacement. Publish
 * first, then sample the original timer and check its age again at dispatch.
 * systemd has no atomic restart-if-invocation: a bus stall after dispatch
 * can still deliver the request late. Never send a second job in that case.
 */
export async function relaunchLinuxRun(
  label: ServiceLabel,
  previous: Witness,
  run: typeof runCommand,
  dispatch: typeof runCommand,
  start: () => Promise<void>,
): Promise<void> {
  const report = (route: string, reason: string): void => {
    createCliLogger(label.environment).info("Linux host restart", {
      route,
      reason,
    });
  };
  const fields = new Map<string, string>();
  try {
    const result = await run(
      "systemctl",
      [
        "--user",
        "show",
        "--all",
        "--property=" + RESTART_PROPERTIES,
        previous.unit,
      ],
      REQUEST_OPTIONS,
    );
    for (const line of result.stdout.split("\n")) {
      const separator = line.indexOf("=");
      if (separator > 0)
        fields.set(line.slice(0, separator), line.slice(separator + 1).trim());
    }
  } catch (error) {
    if (isServiceMutationAuthorityError(error)) throw error;
    report("start", "state unavailable");
    return start();
  }
  const deadline = restartDeadline(fields, previous);
  if (deadline === "stopped" || deadline === "job pending") {
    report("cancelled", deadline);
    throw new Error("The unit is stopping or has another job pending.");
  }
  if (typeof deadline === "string") {
    report("start", deadline);
    return start();
  }
  await atServiceSpawnEdge();
  await verifyServiceMutationAuthority();
  await runAtStopTargetEdge(async () => {
    // Whether the timer or the job wins, wait for the same grant's ACK.
    // A missing ACK can mean a stop intervened.
    previous.noRetry = true;
    if (nowUs() > deadline) {
      report("timer", "too late");
      return;
    }
    try {
      await dispatch(
        "systemctl",
        ["--user", "--job-mode=fail", "try-restart", previous.unit],
        REQUEST_OPTIONS,
      );
      report("direct", "planned exit");
    } catch (error) {
      report(
        "unconfirmed",
        error instanceof ProcessTimeoutError ? "timeout" : "refused",
      );
      throw error;
    }
  });
}
