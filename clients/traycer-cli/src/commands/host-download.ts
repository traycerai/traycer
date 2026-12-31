import {
  clearHostDownloadFailure,
  writeHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import { runByDesktop } from "../host/update-contender";
import { errorFacts, outcomeOfThrow } from "../host/update-last-attempt";
import {
  downloadAndStageHost,
  type HostDownloadOutcome,
} from "../installer/download-stage";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import { hostHomeDir } from "../store/paths";

// `traycer host download [version] [--automatic]` - stages a host version
// without touching the running host: download + verify + extract happen
// with NO `cli-lock` held and no busy check (Host Update Layer Redesign
// Tech Plan, "CLI: two-phase split with a staged store"). Only the brief
// eligibility-check and promote sections take the lock - see
// `installer/download-stage.ts`.
//
// `--automatic` is hidden: it's the controller's contract (desktop main's
// `stageLatest`), not a user-facing switch - it additionally refuses to
// stage when the installed version is incomparable (a `local-*` pin).
export interface HostDownloadArgs {
  readonly versionRequest: string | null;
  readonly automatic: boolean;
  readonly checkReplacement?: boolean;
}

// A private exchange with the bundled Desktop. No locks are held while
// Desktop checks its account. Losing the parent or the reply means yield.
function askDesktop(ctx: CommandContext, generation: string): Promise<boolean> {
  return new Promise((resolve) => {
    const input = process.stdin;
    const finish = (allowed: boolean) => {
      clearTimeout(timer);
      input.off("end", deny);
      input.off("error", deny);
      input.off("data", reply);
      input.pause();
      resolve(allowed);
    };
    const deny = () => finish(false);
    const reply = (chunk: Buffer) => finish(chunk.toString() === "1");
    const timer = setTimeout(deny, 5000);
    input.once("end", deny);
    input.once("error", deny);
    input.once("data", reply);
    input.resume();
    ctx.progress({
      stage: "desktop-check-replacement",
      message: generation,
      bytes: null,
      totalBytes: null,
      percent: null,
      workUnits: null,
    });
  });
}

export function buildHostDownloadCommand(args: HostDownloadArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    ctx.runtime.logger.info("Host download command started", {
      environment: ctx.runtime.environment,
      versionRequest: args.versionRequest ?? "latest",
      automatic: args.automatic,
    });
    const home = hostHomeDir(ctx.runtime.environment);
    const target = { version: args.versionRequest, transferring: false };
    let outcome: HostDownloadOutcome;
    try {
      outcome = await downloadAndStageHost({
        environment: ctx.runtime.environment,
        versionRequest: args.versionRequest,
        automatic: args.automatic,
        onProgress: (info) => ctx.progress(info),
        ...(args.checkReplacement
          ? {
              authorizeParkReplacement: (generation: string) =>
                askDesktop(ctx, generation),
            }
          : {}),
        registryClient: null,
        // No marker to publish from here: `host download` never touches the
        // running host, so there is no in-flight update for a remote client to
        // be told about. It only says when a throw stopped being a refusal.
        onWillDownload: async (targetVersion) => {
          target.version = targetVersion;
          target.transferring = true;
        },
        // Same reason: no attempt record to advance across the verified-bytes
        // barrier, and no attempt of this run's own for the promotion guard to
        // exempt - every nonterminal record it meets is someone else's.
        beforeExtract: async () => {},
        ownAttempt: null,
      });
    } catch (err) {
      const failure = errorFacts(err);
      // The winner may still hold the attempt lock when promotion times
      // out. A lost capability uses the same code but carries a verdict.
      const attemptLockBusy =
        err instanceof CliError &&
        err.code === CLI_ERROR_CODES.CLI_LOCK_BUSY &&
        err.details?.reason === "host-download" &&
        "holder" in err.details;
      const lostRace =
        attemptLockBusy ||
        failure.code === CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE;
      await writeHostUpdateLastAttempt(
        home,
        {
          command: "host download",
          initiator: runByDesktop() ? "desktop" : "manual",
          outcome: outcomeOfThrow(err, target.transferring && !lostRace),
          targetVersion: target.version,
          attemptId: null,
          ...failure,
        },
        ctx.runtime.logger,
      );
      throw err;
    }
    // Only a stage answers the failure. Finding the host up to date or a stage
    // already there, or a download discarded or refused, delivered nothing.
    if (outcome.outcome === "promoted") {
      await clearHostDownloadFailure(home);
    }
    ctx.runtime.logger.info("Host download command completed", {
      environment: ctx.runtime.environment,
      outcome: outcome.outcome,
    });
    return {
      data: outcome,
      human: humanSummary(outcome),
      exitCode: 0,
    };
  };
}

function humanSummary(outcome: HostDownloadOutcome): string {
  if (outcome.outcome === "short-circuit") {
    if (outcome.reason === "installed-up-to-date") {
      return `host already at ${outcome.installedVersion} (no-op)`;
    }
    if (outcome.reason === "already-staged") {
      return `host ${outcome.stagedVersion} already staged (no-op)`;
    }
    return `automatic download refused: installed version ${outcome.installedVersion} is not comparable to the registry`;
  }
  if (outcome.outcome === "discarded") {
    if (outcome.reason === "install-record-vanished") {
      return `discarded download ${outcome.targetVersion}: host was uninstalled during download`;
    }
    return `discarded download ${outcome.targetVersion}: no longer newer than the current install/stage`;
  }
  return `staged host ${outcome.stagedVersion} (installed: ${outcome.installedVersion})`;
}
