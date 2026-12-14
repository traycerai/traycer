import { managedAccountNote } from "../internal/managed-host-auth";
import type { Environment } from "../runner/environment";
import {
  withStagedTeamToken,
  withTeamTokenInstall,
  TEAM_INSTALL_RECEIPT_WAIT_MS,
  waitForTeamTokenInstall,
  type PreparedTeamTokenInstall,
} from "../host/team-install-token";
import { readInstallToken } from "./host-join-token";
import {
  currentInstallPlatform,
  discardStagedHostInstallSource,
  NO_INSTALL_PHASE_HOOKS,
  stageHostInstallSource,
  type InstallSourceArg,
} from "../installer";
import { assertHostNotBusy } from "../host/busy-check";
import { resolveBundledInstallSource } from "../installer/bundled-host";
import { installSourceLogFields } from "../host/install-source-log-fields";
import { refuseDesktopDisruptionOfForegroundRun } from "../host/foreground-host-run";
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
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import {
  createServiceController,
  formatServiceLifecycleWarning,
  serviceLabelFor,
} from "../service";
import {
  createBytesOnlyInstallLifecycle,
  createServiceInstallLifecycle,
  type ServiceInstallLifecycleHandle,
} from "../service/install-lifecycle";
import {
  requireCliUpdateMutationCapability,
  withCliAttemptMutation,
} from "../host/update-contender";
import { runHostInstallWithAttempt } from "../host/update-run";
import { resolveAttemptAdoptionFromNonce } from "../host/update-adoption";
import { hostHomeDir } from "../store/paths";
import { resolveChatStoreSurveyRoots } from "../host/chat-store-survey-roots";
import { commitHostInstallSourceWithAttempt } from "../host/update-mutation";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import {
  gateStoreFormatFloor,
  ungatedStoreFormatFloorEvidence,
  type StoreFormatFloorEvidence,
} from "../host/store-format-floor";
import { readInstalledFloorOperands } from "../host/installed-store-formats";
import { holdVersionOnSwapCommitted } from "../host/held-host-version";
import { assertFreshWindowsInstallSlot } from "../installer/fresh-windows-slot";

// `traycer host install [--release <version>]` - registry path (NP-4) /
// `--from <path>` local-file path (NP-2). There is NO positional argument:
// bare `install` means latest, and a pin is spelled `--release <version>`
// (the root `--version` collision is why it isn't `--version`). Recovery
// text elsewhere in the CLI must use those two spellings - `host install
// latest` is rejected by Commander as an excess argument.
//
// Lifecycle ordering (Tech Plan, Decision 3): stage + verify + extract
// happen before we touch the OS service. Only once the new bytes are
// proven good do we stop the running host, swap the install dir, and
// start/restart the service. If the post-swap start fails the new
// host stays installed (no rollback) - Doctor surfaces the
// non-readiness to the operator.
//
// `cli-lock` scope (Tech Plan, "Lock-scope restructure"): download,
// verify, and extract happen into an owner-tokened temp dir OUTSIDE the
// lock (`stageHostInstallSource`), so a parallel Desktop window or
// terminal can't be blocked behind a potentially-long download. Only
// the commit (reconcile -> stop -> swap -> start -> re-reconcile,
// `commitHostInstallSource`) runs inside the lock.
//
// Clean-machine bootstrap (Core Flow 1 / Flow 7): when no OS service is
// registered yet (`priorState === "not-installed"`), the lifecycle
// registers + starts the service post-swap so a single
// `traycer host install` end-to-end stands up the host without
// needing Desktop or a separate `traycer host service install` step. The
// `--allow-self-invocation` flag is forwarded to
// `resolveServiceCliInvocation` so dev / local-file installs that pre-
// date the packaged CLI (NP-3) can still register a working service.
//
// Sign-in pre-flight (client/host token split): the started host reads its
// owner from the shared credentials file, so installing while signed out
// stands up a host that denies every connection ("unprovisioned"). Before
// staging anything, a signed-out interactive run is offered the device-flow
// sign-in inline; a run that cannot prompt (JSON mode - every Desktop/Doctor
// shellout - CI, or a non-TTY stdout) warns and continues instead, and so
// does a declined or failed sign-in. Install-now-login-later stays legal
// throughout: the host picks up a later `traycer login` within one
// connection, no reinstall needed, which is why the guard never hard-fails.
// `--no-service-register` skips the pre-flight entirely - bytes-only,
// nothing is started, and the actor that later starts the service owns the
// sign-in question.
//
// Post-install credential provisioning: a signed-in install that started a
// host follows up with a short-lived stream connection carrying the CLI mint
// flow (`provisionInstalledHostCredential`), so the host comes up holding its
// own `aud: "host"` credential instead of waiting for the first minting
// client. Best-effort and deadline-bounded; failures warn.
export interface HostInstallArgs {
  readonly team: string | null;
  // Always a concrete version token - "latest" or a semver. A local
  // file is signalled by a non-null `fromPath` and supersedes
  // `versionRequest`. The entrypoint resolves "" / null at the
  // registration site so command body callers never see ambiguity.
  // A bundle also supplies its own version, so it ignores the token.
  readonly versionRequest: string;
  readonly fromPath: string | null;
  readonly bundledPath: string | null;
  readonly enableLinger: boolean;
  readonly allowSelfInvocation: boolean;
  // Install the host bytes only; leave OS-service registration to the
  // host (mirrors `host ensure`'s flag) - the packaged-macOS pin path,
  // where Desktop owns registration via SMAppService. A null-runtime
  // archive simply lands as `activationUnknown` debt. Truly bytes-only:
  // no stop, no register/rewrite, no start, even when a service is
  // already registered on POSIX. Windows requires a fresh slot.
  // `createServiceInstallLifecycle`'s `bootstrap:
  // null` still rewrites and re-loads an EXISTING registration post-
  // swap, which is not what this flag promises.
  readonly noServiceRegister: boolean;
  // Hidden, internal - the CLI-owned pin gate. After acquiring the
  // lock (download/extract already done outside it), immediately
  // before the service stop, probe `assertHostNotBusy`; busy ->
  // `E_HOST_BUSY` with the extracted temp scrubbed. A pin is an
  // explicit one-shot: Defer abandons it, retry re-downloads - there
  // is no durable deferred-pin state the way there is for a staged
  // update.
  readonly ifIdle: boolean;
  // Install even when the host has work in progress: threaded into the
  // service lifecycle so the pre-swap stop skips the cooperative
  // shutdown claim and kills the host process, exactly like
  // `host stop --force`. Without it a busy host denies the claim and
  // the install aborts with `E_HOST_BUSY` - which used to have no
  // supported escape short of `host stop --force` + reinstall.
  // Mutually exclusive with `ifIdle` (one refuses on busy work, the
  // other kills it). Inert on the bytes-only path (`noServiceRegister`):
  // that path performs no stop for force to escalate.
  readonly force: boolean;
  /**
   * Install even when a chat store on this machine is stamped in a format the
   * target build cannot read, losing access to those chats.
   *
   * NOT implied by `--force`, which skips only the busy probe. See
   * `host/store-format-floor.ts` for why the two are separate flags.
   */
  readonly acceptStoreFormatLoss: boolean;
  /** See `HostApplyArgs.attemptAdoption`. `null` for an ordinary invocation. */
  readonly attemptAdoption: string | null;
  /**
   * `--lifecycle-origin`, recorded in the adoption proof the post-swap start
   * publishes (`host/lifecycle-origin.ts`). `desktop` also refuses to replace
   * a host started in a terminal (`refuseDesktopDisruptionOfForegroundRun`).
   */
  readonly lifecycleOrigin: HostStartOrigin;
  readonly desktopReplacePark?: boolean;
}

/**
 * The store-format floor, BEFORE staging.
 *
 * This command is the arm the reported live downgrade took, and it has no
 * verify leg at all (`admission: "legacy-update-shadow"`, no attempt record),
 * so nothing downstream of the swap can notice that the landed host cannot
 * open this machine's chat stores. It reports `ok` over a host that then
 * crash-loops.
 *
 * Only an explicit `--release <semver>` can be gated here. `--from` and an
 * implicit `latest` have no version until the archive is staged or the
 * manifest resolves, so they carry ungated evidence and are checked by
 * `commitInstallFromSource` against the version that actually materialised.
 * For `--from` that version is the extracted archive's own `version.json`
 * stamp and NOT this command's `local-<basename>-<stamp>` record version - a
 * released archive installed from a file is judged as the release it is (see
 * `storeFormatFloorBuildVersion`).
 *
 * Bundles take their store-format evidence from the signed descriptor at commit.
 *
 * A function rather than a conditional expression at the call site so the
 * install record is read only on the branch that consults it: the ungated
 * branches have nothing to compare it against.
 */
async function gateInstallStoreFormatFloor(
  ctx: CommandContext,
  source: InstallSourceArg,
  acceptStoreFormatLoss: boolean,
): Promise<StoreFormatFloorEvidence> {
  if (source.kind !== "registry" || source.versionRequest === "latest") {
    return ungatedStoreFormatFloorEvidence(
      "host install",
      acceptStoreFormatLoss,
    );
  }
  const installed = await readInstalledFloorOperands(
    ctx.runtime.environment,
    ctx.runtime.logger,
  );
  return await gateStoreFormatFloor({
    environment: ctx.runtime.environment,
    surveyRoots: await resolveChatStoreSurveyRoots(ctx.runtime.environment),
    targetVersion: source.versionRequest,
    installedVersion: installed.version,
    installedStoreFormats: installed.storeFormats,
    installedProvenance: installed.provenance,
    consultRegistry: true,
    acceptStoreFormatLoss,
    site: "host install",
    logger: ctx.runtime.logger,
  });
}

export function buildHostInstallCommand(args: HostInstallArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    if (
      args.desktopReplacePark === true &&
      (args.lifecycleOrigin !== "desktop" ||
        args.versionRequest === "latest" ||
        args.fromPath !== null ||
        args.bundledPath !== null ||
        args.team !== null ||
        args.attemptAdoption !== null)
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "host install: replacing an update park requires an explicit Desktop version pick",
        details: null,
        exitCode: 1,
      });
    }
    if (args.team !== null && args.noServiceRegister) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "--team needs the host running; leave out --no-service-register.",
        details: null,
        exitCode: 1,
      });
    }
    const windowsFreshInstall =
      args.noServiceRegister && currentInstallPlatform() === "win32";
    if (args.force && args.ifIdle) {
      throw cliError({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
        message:
          "host install: --force and --if-idle are mutually exclusive; one refuses to disturb in-flight work, the other kills it",
        details: { environment: ctx.runtime.environment },
        exitCode: 1,
      });
    }
    // Contender acquisition itself can create the host home.
    if (windowsFreshInstall) {
      await assertFreshWindowsInstallSlot(ctx.runtime.environment);
    }
    let source: InstallSourceArg = {
      kind: "registry",
      versionRequest: args.versionRequest,
    };
    if (args.fromPath !== null) {
      source = { kind: "local-file", path: args.fromPath };
    } else if (args.bundledPath !== null) {
      source = await resolveBundledInstallSource(args.bundledPath);
    }
    ctx.runtime.logger.info("Host install command started", {
      environment: ctx.runtime.environment,
      ...installSourceLogFields(source),
      ...(source.kind === "local-file" ? { versionRequest: "local-file" } : {}),
      enableLinger: args.enableLinger,
      allowSelfInvocation: args.allowSelfInvocation,
      noServiceRegister: args.noServiceRegister,
      ifIdle: args.ifIdle,
      force: args.force,
    });
    const install = async (
      preparedTeamToken: PreparedTeamTokenInstall | null,
      attended: AttendedTeamInstall | null,
      // Called as the commit begins; see `withStagedTeamToken`.
      beginCommit: () => void,
    ): Promise<CommandResult> => {
      const teamSession = attended?.kind === "give" ? attended.session : null;
      try {
        const authPreflight: HostInstallAuthPreflight =
          attended !== null
            ? attended.session.preflight
            : preparedTeamToken !== null
              ? { state: "not-checked", reason: "team-install-token" }
              : await runSignInPreflight(ctx, args.noServiceRegister);
        ctx.runtime.logger.info("Host install sign-in pre-flight resolved", {
          environment: ctx.runtime.environment,
          state: authPreflight.state,
          reason: authPreflight.reason,
        });
        const storeFormatFloor = await gateInstallStoreFormatFloor(
          ctx,
          source,
          args.acceptStoreFormatLoss,
        );

        // `--no-service-register` must be truly bytes-only: no stop, no
        // register/rewrite, no start - even when a service is already
        // registered. `createServiceInstallLifecycle`'s `bootstrap: null`
        // does not satisfy that (it still rewrites and re-loads an EXISTING
        // registration post-swap), so this skips the service lifecycle
        // entirely and uses the same bytes-only shape `host ensure` uses
        // for `registerService: false`.
        const handle: ServiceInstallLifecycleHandle | null =
          args.noServiceRegister
            ? null
            : createServiceInstallLifecycle({
                stagedUpdate: false,
                environment: ctx.runtime.environment,
                command: "host install",
                bootstrap: {
                  enableLinger: args.enableLinger,
                  allowSelfInvocation: args.allowSelfInvocation,
                },
                force: args.force,
                onWillStopHost: null,
                // `host install` advances no attempt record - it is not an
                // update - so it observes neither swap barrier.
                hooks: NO_INSTALL_PHASE_HOOKS,
              });
        const lifecycle =
          handle !== null
            ? handle.lifecycle
            : windowsFreshInstall
              ? {
                  ...NO_INSTALL_PHASE_HOOKS,
                  swapLockRecovery: null,
                  // Recheck slot evidence after verification and before placing bytes.
                  beforeSwap: () =>
                    assertFreshWindowsInstallSlot(ctx.runtime.environment),
                  restartAfterAbortedSwap: NO_INSTALL_PHASE_HOOKS.afterSwap,
                }
              : createBytesOnlyInstallLifecycle(
                  createServiceController(),
                  serviceLabelFor(ctx.runtime.environment),
                  args.force,
                  NO_INSTALL_PHASE_HOOKS,
                );
        ctx.runtime.logger.debug("Host install command lifecycle created", {
          environment: ctx.runtime.environment,
          bytesOnly: handle === null,
        });

        const contenderOptions = {
          environment: ctx.runtime.environment,
          reason: "host-install",
          waitMs: 30_000,
          pollIntervalMs: 100,
          admission: "legacy-update-shadow" as const,
          adoption: await resolveAttemptAdoptionFromNonce(
            hostHomeDir(ctx.runtime.environment),
            args.attemptAdoption,
            Date.now(),
          ),
        };
        const result = await runHostInstallWithAttempt(
          contenderOptions,
          args.desktopReplacePark === true,
          async (capability, admissionOptions, parkReplacement) => {
            const verify = (): Promise<void> =>
              requireCliUpdateMutationCapability(capability, admissionOptions);
            // The outer attempt capability intentionally spans staging. This
            // preserves the existing no-download-under-cli-lock rule while
            // refusing active/corrupt attempt state before the first byte.
            const staged = await stageHostInstallSource({
              environment: ctx.runtime.environment,
              source,
              onProgress: (info) => ctx.progress(info),
              recordVersionOverride: null,
              verifyMutationCapability: verify,
              // No attempt record to advance; see `hooks` above.
              beforeExtract: async () => {},
            });
            try {
              return await withCliAttemptMutation(
                capability,
                admissionOptions,
                async () => {
                  await parkReplacement?.verifyInstall();
                  if (windowsFreshInstall) {
                    await assertFreshWindowsInstallSlot(
                      ctx.runtime.environment,
                    );
                  }
                  // A desktop install never replaces a host a person started in a
                  // terminal: refused before the busy probe and the commit's stop,
                  // and the catch below scrubs the staged download. Bytes-only
                  // (`--no-service-register`) stops nothing and is not refused.
                  if (!args.noServiceRegister) {
                    await refuseDesktopDisruptionOfForegroundRun(
                      "host install",
                      ctx.runtime.environment,
                      args.lifecycleOrigin,
                    );
                  }
                  if (args.ifIdle) {
                    await assertHostNotBusy(ctx.runtime.environment);
                  }
                  beginCommit();
                  // Version hold recorded via the committer's post-swap observer,
                  // at the true successful-swap boundary under this mutation lock
                  // and keyed on the ACTUAL committed vs previous records: a `host
                  // install --release X` below the prior install (the desktop's
                  // rollback UI drives exactly this, ordinary AND bytes-only) is
                  // held, bound to the committed `installId`. A forward/equal
                  // install writes nothing.
                  return commitHostInstallSourceWithAttempt(
                    capability,
                    admissionOptions,
                    args.lifecycleOrigin,
                    {
                      environment: ctx.runtime.environment,
                      staged,
                      freshWindowsSlot: windowsFreshInstall,
                      onProgress: (info) => ctx.progress(info),
                      lifecycle:
                        parkReplacement === null
                          ? lifecycle
                          : {
                              ...lifecycle,
                              get swapLockRecovery() {
                                return lifecycle.swapLockRecovery;
                              },
                              // A busy stop must leave the first ask parked.
                              // A failed withdrawal must leave its bytes in place.
                              confirmSwap: () => parkReplacement.retire(),
                            },
                      onWillSwap: null,
                      storeFormatFloor,
                      onSwapCommitted: holdVersionOnSwapCommitted(
                        ctx.runtime.environment,
                      ),
                    },
                  );
                },
              );
            } catch (err) {
              // A failed final mutation leaves the pre-staged temp owned by this
              // execution segment. Scrub it before capability release.
              await discardStagedHostInstallSource(
                ctx.runtime.environment,
                staged,
                verify,
              );
              throw err;
            }
          },
        );

        ctx.runtime.logger.info("Host install command completed", {
          environment: ctx.runtime.environment,
          version: result.record.version,
          previousVersion: result.previous?.version ?? null,
          postSwapAction:
            handle !== null ? handle.state.postSwapAction : "none",
          hasPostSwapError:
            handle !== null && handle.state.postSwapError !== null,
        });

        // Post-install credential provisioning: leave the just-started host
        // holding its own `aud: "host"` credential rather than waiting for the
        // first minting client to happen to connect. Only where it can help:
        //   - the service lifecycle actually started/restarted a host
        //     (`postSwapAction`), cleanly - a host that failed its post-swap
        //     start has nothing to dial;
        //   - the pre-flight left us signed in (the mint spends the bearer).
        // Deliberately NOT gated on output mode - `--json` is the automation
        // surface that most needs a credentialed host, and a Desktop shellout
        // racing the GUI's own mint resolves inside the probe (a superseded mint
        // verifies the winner's credential rather than failing).
        // Best-effort throughout: any failure is a warning, never a failed
        // install - an unprovisioned host self-heals on the next minting client.
        // A registration refused or kept disabled started no host, so there is
        // nothing for the credential probe to dial.
        const credentialProvision =
          preparedTeamToken === null
            ? await maybeProvisionCredential(
                ctx,
                handle !== null &&
                  handle.state.postSwapError === null &&
                  handle.state.postSwapWarning === null
                  ? handle.state.postSwapAction
                  : "none",
                authPreflight,
              )
            : null;
        const teamResult =
          args.team !== null &&
          teamSession !== null &&
          handle !== null &&
          handle.state.postSwapError === null &&
          handle.state.postSwapWarning === null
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
          handle !== null &&
          handle.state.postSwapError === null &&
          handle.state.postSwapWarning === null;
        if (waitingForTeamInstall) {
          ctx.progress({
            stage: "host-team",
            message: "Waiting for this computer to join the team…",
            percent: null,
            bytes: null,
            totalBytes: null,
            workUnits: null,
          });
        }
        const teamInstallReceipt = waitingForTeamInstall
          ? await waitForTeamTokenInstall(
              ctx.runtime.environment,
              preparedTeamToken,
              TEAM_INSTALL_RECEIPT_WAIT_MS,
              args.team,
            )
          : null;
        const lifecycleData =
          handle !== null
            ? {
                priorServiceState: handle.state.priorState,
                stoppedBeforeSwap: handle.state.stoppedBeforeSwap,
                postSwapAction: handle.state.postSwapAction,
                postSwapError: handle.state.postSwapError,
                // Additive: a reader built before it sees the install succeed,
                // as it did.
                serviceWarning: handle.state.postSwapWarning,
              }
            : null;
        let human = `installed host ${result.record.version} (executable=${result.record.executablePath})`;
        if (handle !== null && handle.state.postSwapError !== null) {
          human = `${human}; ${formatServiceLifecycleWarning(handle.state.postSwapAction, handle.state.postSwapError)}`;
        }
        if (handle !== null && handle.state.postSwapWarning !== null) {
          human = `${human}; ${handle.state.postSwapWarning.message}`;
        }
        // Restate the unauthenticated warning on the terminal line - the
        // pre-flight's copy printed before a potentially long download and
        // may have scrolled away.
        if (authPreflight.state === "managed" && !ctx.runtime.json) {
          human = `${human}\n${await managedAccountNote()}`;
        }
        if (authPreflight.state === "unauthenticated") {
          human = `${human}; not signed in - the host is unprovisioned until you run \`traycer login\``;
        }
        // The note that the computer is authorized is about the person's own
        // sign-in, which a give that is pending has ended.
        const provisionNote =
          teamPending !== null && credentialProvision?.kind === "active"
            ? null
            : formatCredentialProvisionNote(credentialProvision);
        if (provisionNote !== null) {
          human = `${human}; ${provisionNote}`;
        }
        if (teamPending !== null) {
          human = `${human}; belongs to ${teamPending.label}`;
          // The credential probe may already have appended the same note.
          if (provisionNote !== teamPending.message)
            human = `${human}\n${teamPending.message}`;
        } else if (teamBinding !== null) {
          human = `${human}; belongs to ${teamBinding.environment.label}`;
        } else if (teamInstallReceipt !== null && attended?.kind === "enrol") {
          human = `${human}\n${teamEnrolmentConfirmation(attended.slug)}`;
        } else if (teamInstallReceipt !== null) {
          human = `${human}; this computer joined the team`;
        } else if (args.team !== null) {
          human = `${human}; the computer was not added to the team`;
        }
        return {
          data: {
            teamBinding,
            teamInstallReceipt,
            version: result.record.version,
            runtimeVersion: result.record.runtimeVersion,
            installedAt: result.record.installedAt,
            executablePath: result.record.executablePath,
            source: result.record.source,
            archiveSha256: result.record.archiveSha256,
            signatureKeyId: result.record.signatureKeyId,
            sizeBytes: result.record.sizeBytes,
            previousVersion: result.previous?.version ?? null,
            serviceLifecycle: lifecycleData,
            installGeneration: result.installGeneration,
            authPreflight,
            // A pending give replaced the process the probe judged.
            credentialProvision:
              teamPending !== null
                ? GIVE_PENDING_PROVISION
                : credentialProvision,
            teamRecoveryPending: teamPending !== null,
          },
          human,
          // A post-swap start that failed is a failed install to a shell: the
          // bytes are committed but nothing is serving them, and a script that
          // gates on the exit status (the dev-desktop loops) used to go on to
          // report "service registered". The payload is unchanged - Desktop
          // trusts a terminal `ok` line over a non-zero exit on both of its
          // runners and reads `serviceLifecycle.postSwapError` exactly as before.
          // Not `host apply`'s contract: that primitive's exit 0 answers "did the
          // swap commit?" by design (see host-apply.ts).
          exitCode:
            (handle !== null && handle.state.postSwapError !== null) ||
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
    return withTeamTokenInstall(
      ctx.runtime.environment,
      args.team,
      process.stdin.isTTY !== true,
      (canPrompt) => readInstallToken(process.stdin, process.stderr, canPrompt),
      async (pipedTeamToken, beginCommit): Promise<CommandResult> => {
        if (args.team === null || pipedTeamToken !== null) {
          return install(pipedTeamToken, null, beginCommit);
        }
        const attended = await beginAttendedTeamInstall(ctx, args.team);
        if (attended.kind === "give")
          return install(null, attended, beginCommit);
        // Staged before anything is downloaded or started, so the host's first
        // start enrols it as the team's and no personal credential is made.
        let succeeded = false;
        try {
          const result = await withStagedTeamToken(
            ctx.runtime.environment,
            attended.token,
            attended.environmentId,
            (prepared, beginStagedCommit) =>
              install(prepared, attended, beginStagedCommit),
          );
          succeeded = result.exitCode === 0;
          return result;
        } finally {
          if (!succeeded)
            await warnIfTeamInstallSignInRemains(ctx, attended.session);
        }
      },
    );
  };
}
