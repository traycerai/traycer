import { previousAccountHoldMayBePresent } from "../host/previous-account-probe";
import { managedAccountNote } from "../internal/managed-host-auth";
import {
  rethrowTeamInstallError,
  withStagedTeamToken,
  withTeamTokenInstall,
  TEAM_INSTALL_RECEIPT_WAIT_MS,
  waitForTeamTokenInstall,
  teamUseCommand,
  type PreparedTeamTokenInstall,
} from "../host/team-install-token";
import { readInstallToken } from "./host-join-token";
import { resolveAttemptAdoptionFromNonce } from "../host/update-adoption";
import { probeHostReachable } from "@traycer-clients/shared/host-client/host-activity-probe";
import { hostHomeDir } from "../store/paths";
import { readHostPidMetadata } from "../host/pid-metadata";
import { ensureHost, type HostEnsureResult } from "../host/ensure";
import { assertWindowsEnsureCanMutate } from "../host/windows-host-stop-handoff";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import type { CommandFn, CommandResult } from "../runner/runner";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { probeHostHealth } from "../service/health-probe";
import { formatServiceLifecycleWarning } from "../service";
import {
  PREVIOUS_ACCOUNT_STILL_HERE,
  readPreviousAccount,
  REMOVE_PREVIOUS_COMMAND,
} from "../host/previous-account";
import {
  formatCredentialProvisionNote,
  maybeProvisionCredential,
  runSignInPreflight,
  beginAttendedTeamInstall,
  completeTeamInstall,
  GIVE_PENDING_PROVISION,
  TeamGivePending,
  teamEnrolmentConfirmation,
  warnIfTeamInstallSignInRemains,
  type AttendedTeamInstall,
  type HostInstallAuthPreflight,
} from "../host/install-auth";
import type { HostCredentialProvisionOutcome } from "../host/credential-provisioning";

// `traycer host ensure [--release <v> | --from <path>]` - idempotent
// "make the host installed + registered + running" command. This is
// the single host-lifecycle call the desktop shell makes after the
// user signs in; the desktop never registers services or calls launchctl
// itself. See host/ensure.ts for the source-resolution order and the
// state machine.
export interface HostEnsureArgs {
  readonly team: string | null;
  readonly versionRequest: string | null;
  readonly fromPath: string | null;
  readonly bundledPath?: string | null;
  readonly enableLinger: boolean;
  readonly allowSelfInvocation: boolean;
  // Install the host bytes only; leave OS-service registration to the
  // host. The desktop passes this because it registers the macOS login
  // item via SMAppService (only the .app can attribute the row).
  readonly noServiceRegister: boolean;
  // Skip the busy check and restart a running host unconditionally
  // (desktop "Force restart" path). Surfaced as `--force`.
  readonly force: boolean;
  /**
   * Provision even when a chat store on this machine is stamped in a format
   * the target build cannot read, losing access to those chats. Never implied
   * by `--force` - see `host/store-format-floor.ts`.
   */
  readonly acceptStoreFormatLoss: boolean;
  // Liveness-only convergence: keep any installed, non-yanked host rather than
  // reinstalling this build's pin over it. The desktop passes it for its
  // background intent. Surfaced as `--keep-installed`. See `EnsureHostOptions`.
  readonly keepInstalled: boolean | "preserve";
  /** See `HostApplyArgs.attemptAdoption`. `null` for an ordinary invocation. */
  readonly attemptAdoption: string | null;
  /**
   * `--lifecycle-origin`: `desktop` from the desktop's converge, `terminal`
   * (the default) from anything else. Recorded in the adoption proof every
   * start here publishes (`host/lifecycle-origin.ts`); a grant runs whatever
   * it says.
   */
  readonly lifecycleOrigin: HostStartOrigin;
}

export function buildHostEnsureCommand(args: HostEnsureArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    if (args.team !== null && args.noServiceRegister) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "--team needs the host running; leave out --no-service-register.",
        details: null,
        exitCode: 1,
      });
    }
    const ensure = async (
      preparedTeamToken: PreparedTeamTokenInstall | null,
      attended: AttendedTeamInstall | null,
      // Called as the commit begins; see `withStagedTeamToken`.
      beginCommit: () => void,
    ): Promise<CommandResult> => {
      const teamSession = attended?.kind === "give" ? attended.session : null;
      try {
        // This command can install + register + START a host (three of its four
        // actions), so it owns the same sign-in pre-flight and post-start
        // credential provisioning as `host install` and `host service install` -
        // see install-auth.ts for the start-capable command inventory.
        //
        // Unlike those two, ensure is idempotent and its FOURTH action is a
        // no-op, so the pre-flight cannot run unconditionally: the desktop calls
        // ensure on every launch, and a signed-out operator whose host is
        // already healthy would be prompted to sign in for a command that then
        // does nothing. `beforeMutate` fires only once provisionHost has
        // committed to installing/registering/starting - still outside the
        // cli-lock and ahead of the staging download, so the inline sign-in
        // neither extends the lock's critical section nor waits out a transfer.
        //
        // A no-op therefore leaves this at `not-checked`, which is the honest
        // report: we never looked, so we make no claim either way about a host
        // this run did not touch. Bytes-only mirrors host-install -
        // `--no-service-register` starts nothing itself.
        let authPreflight: HostInstallAuthPreflight = attended?.session
          .preflight ?? {
          state: "not-checked",
          reason:
            preparedTeamToken === null
              ? "nothing-to-start"
              : "team-install-token",
        };
        const adoption = await resolveAttemptAdoptionFromNonce(
          hostHomeDir(ctx.runtime.environment),
          args.attemptAdoption,
          Date.now(),
        );
        const result = await ensureHost({
          adoption,
          lifecycleOrigin: args.lifecycleOrigin,
          runtime: ctx.runtime,
          versionRequest: args.versionRequest,
          fromPath: args.fromPath,
          bundledPath: args.bundledPath ?? null,
          enableLinger: args.enableLinger,
          allowSelfInvocation: args.allowSelfInvocation,
          noServiceRegister: args.noServiceRegister,
          force: args.force,
          acceptStoreFormatLoss: args.acceptStoreFormatLoss,
          // The real lookup: this is the command, not a test.
          yankLookup: null,
          keepInstalled: args.keepInstalled,
          onProgress: (info) => ctx.progress(info),
          beforeMutate: async () => {
            assertWindowsEnsureCanMutate();
            if (attended === null && preparedTeamToken === null) {
              authPreflight = await runSignInPreflight(
                ctx,
                args.noServiceRegister,
              );
            }
          },
          beforeLifecycleMutation: beginCommit,
        });
        // A no-op has no lifecycle mutation. End its pre-commit signal
        // handling here before the receipt wait takes over.
        beginCommit();
        // (A deliberate downgrade through `host ensure --release X` records its
        // version hold inside `provisionHost`, at the committed-install boundary
        // under the CLI lock - see `holdExplicitDowngrade` in `host/ensure.ts` and
        // `host/provision.ts`. Nothing to reconcile here.)
        // After ensureHost returns - and with it the cli-lock it took - exactly
        // like host-install's post-lock probe. `serviceLifecycle` is non-null on
        // every branch that started or cycled the service, so the two `"none"`
        // cases below are both deliberate:
        //   - `serviceLifecycle === null` is the noop branch: already installed,
        //     possibly stopped. This command started nothing (and, per
        //     `beforeMutate` above, never even ran the pre-flight). The host
        //     keeps whatever provisioning state the command that installed it
        //     left behind. Probing a host we did not start would re-run the mint
        //     on every idempotent desktop call; an already-unprovisioned one
        //     self-heals on the next minting client, the same argument that
        //     keeps `host restart` unwired (install-auth.ts).
        //   - `postSwapError !== null` means the post-swap start itself failed -
        //     there is nothing listening to dial.
        // Read off the result rather than `serviceLifecycle.postSwapError`: both
        // carry the same value on every branch provision.ts constructs, and the
        // top-level field is what this file's human line already reads.
        const responsiveness = await readNoopHostResponsiveness(
          result,
          ctx.runtime.environment,
        );
        // A service can acknowledge the spawn before the host publishes its
        // pid. A transfer needs a reachable endpoint. A staged install instead
        // waits below for the host's receipt, including across its restart.
        const transferring =
          args.team !== null &&
          teamSession !== null &&
          result.postSwapError === null;
        if (transferring && !result.running) {
          const health = await probeHostHealth({
            environment: ctx.runtime.environment,
            checkProcessAlive: null,
            checkTcpReachable: null,
            checkReadiness: null,
            totalBudgetMs: null,
            retryDelayMs: null,
          });
          if (!health.healthy) {
            throw cliError({
              code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
              message: `The host didn't start in time. Run \`traycer host status\`. Once it's running, run \`${teamUseCommand(args.team)}\`.`,
              details: null,
              exitCode: 1,
            });
          }
        }
        const credentialProvision =
          preparedTeamToken === null
            ? await maybeProvisionCredential(
                ctx,
                result.serviceLifecycle !== null &&
                  result.postSwapError === null
                  ? result.serviceLifecycle.postSwapAction
                  : "none",
                authPreflight,
              )
            : null;
        const teamResult = transferring
          ? await completeTeamInstall(
              args.team,
              teamSession,
              ctx.progress,
            ).then(
              (binding) => ({ binding, pending: null }),
              (error: unknown) => {
                if (!(error instanceof TeamGivePending)) throw error;
                return { binding: null, pending: error };
              },
            )
          : null;
        const teamBinding = teamResult?.binding ?? null;
        const teamPending = teamResult?.pending ?? null;
        const waitingForTeamInstall =
          args.team !== null &&
          preparedTeamToken !== null &&
          result.postSwapError === null;
        // Arm cancellation before announcing the wait. A caller can interrupt
        // as soon as the progress line appears.
        const receiptWait = waitingForTeamInstall
          ? waitForTeamTokenInstall(
              ctx.runtime.environment,
              preparedTeamToken,
              TEAM_INSTALL_RECEIPT_WAIT_MS,
              args.team,
            )
          : null;
        if (receiptWait !== null) {
          ctx.progress({
            stage: "host-team",
            message: "Waiting for this computer to join the team…",
            percent: null,
            bytes: null,
            totalBytes: null,
            workUnits: null,
          });
        }
        const teamInstallReceipt = await receiptWait;
        const running =
          result.running || teamInstallReceipt !== null || teamResult !== null;
        const held =
          args.lifecycleOrigin === "terminal" &&
          running &&
          result.postSwapError === null &&
          (await previousAccountHoldMayBePresent(ctx.runtime.environment)) &&
          (await readPreviousAccount().catch(() => null))?.held === true;
        // The note that the computer is authorized is about the person's own
        // sign-in, which a give that is pending has ended.
        const shownProvision =
          teamPending !== null && credentialProvision?.kind === "active"
            ? null
            : credentialProvision;
        let human = buildHuman(
          { ...result, running },
          responsiveness,
          authPreflight,
          shownProvision,
        );
        if (authPreflight.state === "managed" && !ctx.runtime.json) {
          human = `${human}\n${await managedAccountNote()}`;
        }
        return {
          data: {
            teamBinding,
            teamRecoveryPending: teamPending !== null,
            teamInstallReceipt,
            installed: result.installed,
            registered: result.registered,
            running,
            version: result.version,
            runtimeVersion: result.runtimeVersion,
            action: result.action,
            serviceLifecycle: result.serviceLifecycle,
            postSwapError: result.postSwapError,
            installGeneration: result.installGeneration,
            // `null` unless this run touched nothing and a host is running: then
            // whether that host answered. Nothing is killed either way.
            hostResponsive: responsiveness?.responsive ?? null,
            authPreflight,
            credentialProvision:
              teamPending !== null
                ? GIVE_PENDING_PROVISION
                : credentialProvision,
          },
          human: held
            ? `✗ ${PREVIOUS_ACCOUNT_STILL_HERE}.\n  Remove them: ${REMOVE_PREVIOUS_COMMAND}`
            : teamPending !== null
              ? responsiveness !== null && !responsiveness.responsive
                ? // The not-responding line advises a forced restart of a
                  // process this give is already replacing.
                  `${teamEnrolmentConfirmation(teamPending.label)}\n${teamPending.message}`
                : // The credential probe may already have appended the same note.
                  formatCredentialProvisionNote(shownProvision) ===
                    teamPending.message
                  ? `${human}; belongs to ${teamPending.label}`
                  : `${human}; belongs to ${teamPending.label}\n${teamPending.message}`
              : teamBinding !== null
                ? `${human}; belongs to ${teamBinding.environment.label}`
                : teamInstallReceipt !== null && attended?.kind === "enrol"
                  ? `${human}\n${teamEnrolmentConfirmation(attended.slug)}`
                  : teamInstallReceipt !== null
                    ? `${human}; this computer joined the team`
                    : args.team !== null
                      ? `${human}; the computer was not added to the team`
                      : human,
          // An ensure whose post-swap start failed did not ensure anything is
          // running, so it exits non-zero - the same rule as `host install`. The
          // payload is unchanged: Desktop trusts a terminal `ok` line over a
          // non-zero exit and already maps `postSwapError` to a failed converge.
          exitCode:
            held ||
            result.postSwapError !== null ||
            (args.team !== null &&
              teamBinding === null &&
              teamPending === null &&
              teamInstallReceipt === null)
              ? 1
              : 0,
        };
      } finally {
        await warnIfTeamInstallSignInRemains(ctx, teamSession);
      }
    };
    // A pipe authorizes this install without signing in a person. An attended
    // team request must authenticate before ensure can stage any bytes.
    return withTeamTokenInstall(
      ctx.runtime.environment,
      args.team,
      process.stdin.isTTY !== true,
      (canPrompt) => readInstallToken(process.stdin, process.stderr, canPrompt),
      async (pipedTeamToken, beginCommit): Promise<CommandResult> => {
        if (args.team === null || pipedTeamToken !== null) {
          return ensure(pipedTeamToken, null, beginCommit);
        }
        const attended = await beginAttendedTeamInstall(ctx, args.team);
        if (attended.kind === "give")
          return ensure(null, attended, beginCommit);
        // Staged before ensure installs or starts anything, so the host's first
        // start enrols it as the team's and no personal credential is made.
        let succeeded = false;
        try {
          const result = await withStagedTeamToken(
            ctx.runtime.environment,
            attended.token,
            attended.environmentId,
            (prepared, beginStagedCommit) =>
              ensure(prepared, attended, beginStagedCommit),
          );
          succeeded = result.exitCode === 0;
          return result;
        } finally {
          if (!succeeded)
            await warnIfTeamInstallSignInRemains(ctx, attended.session);
        }
      },
    ).catch((error: unknown) => rethrowTeamInstallError(error, ctx.output));
  };
}

interface NoopHostResponsiveness {
  readonly pid: number;
  readonly responsive: boolean;
}

// A run that changed nothing found a host registered and running, and used
// to print "host already ready" on that alone: the pid record and the process
// table. A host whose main thread is blocked passes both, so a reinstall over
// one reported success while every client failed to connect. Ask the host
// itself, the same unauthenticated loopback probe the supervisor's incumbent
// check uses. `null` when there is nothing to ask (something was started,
// nothing runs, or no endpoint is published).
async function readNoopHostResponsiveness(
  result: HostEnsureResult,
  environment: Environment,
): Promise<NoopHostResponsiveness | null> {
  if (result.action !== "noop" || !result.running) return null;
  const metadata = await readHostPidMetadata(environment);
  if (metadata === null) return null;
  return {
    pid: metadata.pid,
    responsive: await probeHostReachable(metadata.websocketUrl),
  };
}

function buildHuman(
  result: HostEnsureResult,
  responsiveness: NoopHostResponsiveness | null,
  authPreflight: HostInstallAuthPreflight,
  credentialProvision: HostCredentialProvisionOutcome | null,
): string {
  let base =
    responsiveness !== null && !responsiveness.responsive
      ? `host is installed and running (pid=${String(responsiveness.pid)}) but not responding - run 'traycer host restart --force' to restart it (running terminal sessions and in-flight agent work will be killed)`
      : describeAction(result);
  if (result.postSwapError !== null && result.serviceLifecycle !== null) {
    base = `${base}; ${formatServiceLifecycleWarning(result.serviceLifecycle.postSwapAction, result.postSwapError)}`;
  }
  // Restate the unauthenticated warning on the terminal line - the
  // pre-flight's copy printed before a potentially long download and may
  // have scrolled away.
  if (authPreflight.state === "unauthenticated") {
    base = `${base}; not signed in - the host is unprovisioned until you run \`traycer login\``;
  }
  const provisionNote = formatCredentialProvisionNote(credentialProvision);
  if (provisionNote !== null) {
    base = `${base}; ${provisionNote}`;
  }
  return base;
}

function describeAction(result: HostEnsureResult): string {
  // Prefer the archive's own build stamp: `version` is the caller's
  // idempotency identity and can lag the installed bytes when an older CLI
  // installs a newer archive (the echo then names a build that isn't the
  // one that just started).
  const version = result.runtimeVersion ?? result.version ?? "unknown";
  switch (result.action) {
    case "noop":
      return result.running
        ? `host already ready (version=${version})`
        : `host already installed (version=${version})`;
    case "installed":
      return result.running
        ? `installed and started host ${version}`
        : `installed host ${version}`;
    case "service-registered":
      return `registered and started the OS service for installed host ${version}`;
    case "started":
      return `started the registered host service (version=${version})`;
  }
}
