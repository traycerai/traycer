import { constants as fsConstants } from "node:fs";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, stat } from "node:fs/promises";
import { join } from "node:path";
import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { hostStopIntentPath as sharedHostStopIntentPath } from "@traycer/protocol/config/host-stop-intent";
import {
  cliInvocationLifecyclePath as sharedCliInvocationLifecyclePath,
  cliInvocationRecordPath as sharedCliInvocationRecordPath,
  cliInvocationRecordStaleMarkerPath as sharedCliInvocationRecordStaleMarkerPath,
  cliInvocationStateDir as sharedCliInvocationStateDir,
  cliInvocationStateDirIdentityFromStats,
  type CliInvocationStateDirIdentity,
} from "@traycer/protocol/config/cli-invocation-record";
import {
  cliInstallHomeDir as sharedCliInstallHomeDir,
  cliManifestPath as sharedCliManifestPath,
  hostInstallDir as sharedHostInstallDir,
  hostInstallRecordPath as sharedHostInstallRecordPath,
  hostStagedDir as sharedHostStagedDir,
  hostStagedRecordPath as sharedHostStagedRecordPath,
} from "@traycer/protocol/config/installation";
import type { Environment } from "../runner/environment";
import { devDesktopSlotForEnvironment } from "./dev-desktop-slot";

// The data root (`~/.traycer/` unless `~/.traycer-bootstrap/location.json`
// selects another, see `@traycer/protocol/config/data-root`) is the single
// Traycer root. Per the Native Packaging
// tech plan, prod and dev *components* are siblings inside it rather
// than under sibling root dirs like ~/.traycer-dev - that way a user
// sees the full install surface in one tree.
//
//   ~/.traycer/cli/                            - shared CLI surface + prod
//   ~/.traycer/cli/config.json                 - shared CLI config
//   ~/.traycer/cli/credentials                 - shared auth
//   ~/.traycer/cli/manifest.json               - prod install manifest
//   ~/.traycer/cli/.lock                       - prod mutation lock
//   ~/.traycer/cli/post-finalize.<id>.json     - prod CLI finalization receipt
//   ~/.traycer/cli/dev/                        - shared dev CLI home/config scope
//   ~/.traycer/cli/dev/manifest.json           - legacy/no-slot dev install manifest
//   ~/.traycer/cli/dev-runs/<slot>/manifest.json      - multi-run dev install manifest
//   ~/.traycer/cli/dev-runs/<slot>/.lock              - multi-run dev mutation lock
//   ~/.traycer/cli/dev-runs/<slot>/post-finalize.<id>.json - multi-run dev receipt
//   ~/.traycer/host/                         - prod host runtime root
//   ~/.traycer/host/host.log               - prod host stdout + bootstrap markers
//   ~/.traycer/host/pid.json                 - prod host pid metadata
//   ~/.traycer/host/cli-invocation/          - private invocation authority dir
//   ~/.traycer/host/cli-invocation/cli-invocation.json - structured CLI invocation cache
//   ~/.traycer/host/update-progress.json     - prod cross-process `host update` outcome marker
//   ~/.traycer/host/install/                 - prod host install dir (atomic-swap target)
//   ~/.traycer/host/install/install.json     - prod host install record
//   ~/.traycer/host/staging/                 - prod host staging root (verify-before-replace)
//   ~/.traycer/host/download-cache/          - prod resumable archive partials (cross-invocation)
//   ~/.traycer/host/dev/                     - legacy/no-slot dev host runtime root
//   ~/.traycer/host/dev-runs/<slot>/         - multi-run dev host runtime root
//   ~/.traycer/host/dev-runs/<slot>/install/install.json - multi-run dev install record
//   ~/.traycer/host/dev-runs/<slot>/install-staging/     - multi-run dev staging root
//
// Resolved at every call, never captured at module load: the location record
// must be read before any path is derived, and an import alone must never
// throw on an unreadable record (recovery commands still have to load).
const cliHome = (): string => join(traycerDataRoot(), "cli");
const hostHome = (): string => join(traycerDataRoot(), "host");
// The host install temp/extract area (verify-before-replace), kept distinct
// from the host root. Named "install-staging" for clarity. Also the root
// under which `host download`'s owner-tokened download/extract temp dirs
// live (see `installer/stage-reconcile.ts`'s temp-sweep step) - both are
// transient, verify-before-replace scratch space for the same install
// tree, so they share one root.
const HOST_STAGING_SUBDIR = "install-staging";
// The single-slot staged-download area: a fully extracted, verified host
// tree ready to promote into `install/` (Host Update Layer Redesign Tech
// Plan, "CLI: two-phase split with a staged store"). Distinct from
// `install-staging/`, which is scratch space that never itself becomes the
// final install dir.
// Where a registry archive is streamed to disk while it downloads. Unlike
// `install-staging/`, this area is deliberately NOT per-invocation: the
// archive path is derived from the version + sha256 so a re-spawned CLI
// finds the previous invocation's partial file and resumes it with a Range
// request instead of starting from zero (traycer#585/#588 - a 700MB host
// archive over a throttled link never survives a single process). Contents
// are owner-tokened and swept by `registry/download-cache.ts`, not by the
// `install-staging/` temp sweep.
// Exported so `registry/download-cache.ts` can recognize its own private
// slot directories structurally (`<...>/download-cache/private-*/`) rather
// than by directory name alone - see `claimedPathFor` there.
export const HOST_DOWNLOAD_CACHE_SUBDIR = "download-cache";
const CLI_LOG_FILENAME = "cli.log";
const HOST_LOG_FILENAME = "host.log";
// The two retained generations of the host log. They are the same two files
// the host's own in-process rotator writes (`traycer-host/src/bootstrap/
// host-logger.ts`: `host.log` -> `host.log.1` -> `host.log.2`, oldest
// deleted), so the CLI's start-time and purge rotations shift the same set
// instead of overwriting the host's `.1` and leaving its `.2` stale (see
// `host-log-rotation.ts`). Two is the whole design - a trail across the
// previous sessions, not an archive.
const HOST_LOG_BACKUP_FILENAME = "host.log.1";
const HOST_LOG_OLDEST_BACKUP_FILENAME = "host.log.2";
const HOST_PID_FILENAME = "pid.json";
const HOST_DOCTOR_LEASE_FILENAME = "doctor.lock";
// The host's delegated-credential store, under the host runtime root. Spelled
// out here rather than imported: the host owns these names, and this repo has
// no import path to it - the same arrangement as every other host-written
// contract read below.
//
// The shared subdir is a FACT, not a coincidence: the host declares the same
// two names under the same directory in one file
// (`traycer-host/src/auth/host-credential-store.ts:28-29`, `:195`, with
// `hostNeedsReauthPath` at `:221` joining them exactly as below). Splitting
// them here would let the CLI's two halves drift from a host that keeps them
// together. Verified 2026-09-07 against the host source, after Q21 proposed
// the opposite and was withdrawn - see the credential docblock.
const HOST_CREDENTIAL_SUBDIR = "auth";
const HOST_CREDENTIAL_FILENAME = "credentials.json";
const HOST_NEEDS_REAUTH_FILENAME = "needs-reauth.json";
// The host's IDENTITY subtree - a different plane from `auth/` above, holding
// the coordination keypair, the enrollment record, and its own sticky
// needs-reauth marker, which happens to share the auth marker's filename.
// Spelled out here for the same reason: host-owned names, no import path.
const HOST_IDENTITY_SUBDIR = "identity";
// The host's enrollment record and a team computer's one-time install token
// (`traycer-host/src/coordination/host-identity.ts`, `team-install-token.ts`).
const HOST_ENROLLMENT_FILENAME = "enrollment.json";
const HOST_TEAM_INSTALL_TOKEN_FILENAME = "team-install-token";
// The dev identity pool's root (`~/.traycer/host/dev/identities/<name>`), the
// ONLY thing that can make a host's identity home differ from its host home.
const HOST_DEV_SUBDIR = "dev";
const HOST_DEV_IDENTITIES_SUBDIR = "identities";
const HOST_UPDATE_PROGRESS_FILENAME = "update-progress.json";
const HOST_SUBSTRATE_FILENAME = "substrate.json";
const HOST_TRANSITION_FILENAME = "transition.json";
const HOST_TRANSITION_PROBE_FILENAME = "transition-probe.json";
const HOST_ACTIVATION_FILENAME = "activation.json";
const HOST_PENDING_ACTIVATION_FILENAME = "pending-activation.json";

function environmentSubdir(base: string, environment: Environment): string {
  // production → base; dev → base/dev (the slot dir name is the environment
  // value itself).
  return environment === "production" ? base : join(base, environment);
}

const DEV_RUNS_SUBDIR = "dev-runs";

function devRunSubdir(base: string, slot: string): string {
  return join(base, DEV_RUNS_SUBDIR, slot);
}

export const traycerHomeDir = (): string => traycerDataRoot();
// Shared (non-environment) config surface. `cliConfigPath`
// (~/.traycer/cli/config.json) holds machine-local shell/env config that is
// genuinely environment-agnostic, so it stays at the shared root and is owned
// by `@traycer/protocol/config` (the CLI and the host resolve the exact same
// file); re-exported here for the CLI's existing callers.
export { cliConfigPath } from "@traycer/protocol/config/paths";
export const cliSharedHomeDir = (): string => cliHome();

// Credentials are environment-scoped (production → shared root, dev/staging →
// the slot subdir, matching `cliHomeDir`). The path now lives in
// `@traycer/protocol/config` so the host resolves the exact same file when it
// reads `user.id` to pin its owner (the owner-binding gate); re-exported here
// for the CLI's existing callers.
export { cliCredentialsPath } from "@traycer/protocol/config/paths";

// Environment-aware shared CLI paths.
export function cliHomeDir(environment: Environment | undefined): string {
  // Existing non-environment callers (config-store, credentials) treat the
  // CLI home as a shared root. Environment-aware callers (manifest, lock,
  // log, post-finalize marker) use `cliInstallHomeDir` below so multi-run dev
  // can isolate install surfaces without moving shared auth/config state.
  if (environment === undefined) return cliHome();
  return environmentSubdir(cliHome(), environment);
}

export function cliInstallHomeDir(environment: Environment): string {
  return sharedCliInstallHomeDir(environment);
}

/**
 * Content-addressed store for published chat parts.
 *
 * Under the SHARED CLI home rather than the per-install one, and that is the
 * point of it: an entry is named by the sha256 of its own bytes, so it cannot
 * be stale for a newer CLI, a different environment, or a different signed-in
 * user - only absent. Scoping it per install would throw the cache away on
 * every upgrade for no property gained.
 *
 * Nothing here is authoritative and nothing needs backing up: every entry is a
 * copy of bytes the cloud still holds, and losing the directory costs one cold
 * read. See `chat-part-cache.ts` for why deleting it is always safe.
 */
export function cliChatPartCacheDir(): string {
  return join(cliHome(), "chat-parts");
}

/**
 * `traycer task create --idempotency-key` records, one file per signed-in
 * person and key (`store/task-create-keys.ts`). Per environment, because a
 * key names a create on that environment's host.
 */
export function cliTaskCreateKeysDir(environment: Environment): string {
  return join(cliHomeDir(environment), "task-create-keys");
}

/** What each `traycer notifications follow` has shown (`store/notification-cursors.ts`). */
export function cliNotificationCursorsDir(environment: Environment): string {
  return join(cliHomeDir(environment), "notification-cursors");
}

export function cliManifestPath(environment: Environment): string {
  return sharedCliManifestPath(environment);
}
export function cliLockPath(environment: Environment): string {
  return join(cliInstallHomeDir(environment), ".lock");
}
export function cliLogPath(environment: Environment): string {
  return join(cliInstallHomeDir(environment), CLI_LOG_FILENAME);
}
// What the host-crash report throttle remembers between supervisor processes
// (see `host/crash-telemetry.ts`): per crash kind, how many full reports were
// sent and how many were held back. Per environment, beside the CLI log.
export function hostCrashThrottlePath(environment: Environment): string {
  return join(cliInstallHomeDir(environment), "host-crash-throttle.json");
}
// Marker the detached pending-CLI-upgrade finalize helper writes after
// it attempts the live-binary swap. The next CLI invocation (Doctor,
// host restart, etc.) reconciles this marker against the CLI install
// manifest and clears `pendingUpgrade` on swap success - see
// upgrade/finalize-helper.ts.
export function cliPostFinalizeMarkerPath(environment: Environment): string {
  return join(cliInstallHomeDir(environment), "post-finalize.json");
}

export function newCliPostFinalizeReceiptPath(
  environment: Environment,
): string {
  return join(
    cliInstallHomeDir(environment),
    `post-finalize.${randomUUID()}.json`,
  );
}

// Environment-aware host paths. All environments are rooted under
// ~/.traycer/host/; non-production environments nest one level deeper.
// Non-environment callers (bootstrap-log, pid-metadata, host-status) pass
// `undefined` and resolve to the production root - host bootstrap is
// production-only, so environment is not threaded through that flow.
export function hostHomeDir(environment: Environment | undefined): string {
  if (environment === undefined) return hostHome();
  const devSlot = devDesktopSlotForEnvironment(environment, process.env);
  if (devSlot !== null) return devRunSubdir(hostHome(), devSlot);
  return environmentSubdir(hostHome(), environment);
}

// On-disk contracts written by the host and read here by string path -
// no host-package import. Shape verified at the host writer site
// (the host is the external Traycer Host).
// Bootstrap markers and host stdout share `host.log` - the supervisor
// redirects the host's stdio fd to the same file the markers are
// appended to, so the renderer's failure-card tail is one cohesive log.
export function hostPidMetadataPath(
  environment: Environment | undefined,
): string {
  return hostPidMetadataPathIn(hostHomeDir(environment));
}
/**
 * The pid record inside an EXPLICIT host home - for a reader that has to
 * account for a run slot other than its own (`host/swap-quiescence.ts`, which
 * walks every dev slot's record before a swap). Everything else resolves its
 * own home through {@link hostPidMetadataPath}.
 */
export function hostPidMetadataPathIn(hostHome: string): string {
  return join(hostHome, HOST_PID_FILENAME);
}
/**
 * Held by `traycer host doctor` only while it asks the running host for its
 * verdict. Beside `pid.json`, so it is scoped to the same environment and run
 * slot as the host it guards.
 */
export function hostDoctorLeasePath(environment: Environment): string {
  return join(hostHomeDir(environment), HOST_DOCTOR_LEASE_FILENAME);
}
export function hostLogPath(environment: Environment | undefined): string {
  return join(hostHomeDir(environment), HOST_LOG_FILENAME);
}
export function hostLogBackupPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_LOG_BACKUP_FILENAME);
}
export function hostLogOldestBackupPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_LOG_OLDEST_BACKUP_FILENAME);
}
/**
 * The host's OWN delegated credential - the one a connected owner client mints
 * FOR the host so it can keep working after that client disconnects. Not the
 * signed-in human's credentials (`~/.traycer/cli/credentials`), which the CLI
 * owns and this one is deliberately separate from.
 *
 * Read here by string path, like every other host-written on-disk contract in
 * this module: the host is an external component, and its store module is not
 * importable from this repo at all.
 *
 * THE HOST HAS TWO CREDENTIAL LINEAGES AND THIS IS THE SECOND ONE. Naming the
 * other explicitly, because the omission cost a round: `host-enroll`'s
 * registration-time, device-bound credential lives at
 * `identity/device-credentials.json`
 * (`traycer-host/src/coordination/on-box-credentials.ts:38-50`) and serves the
 * coordination CONTROL plane - heartbeat, relay attach grants, update
 * reconciliation, self-deprovision. It is a separate refresh family in a
 * separate file with its own loop, and the CLI deliberately does not read it.
 * This function resolves the `host-delegate` credential above, for the DATA
 * plane. Q21 was filed against this path on a filename match with that other
 * lineage and withdrawn once the host source was read.
 *
 * Note also what an ABSENT file means here, since that is the other half of
 * the same mistake: a box whose `auth/` holds only `jwks.json` has simply
 * never had a connected owner client provision a delegated credential - which
 * is the expected state for an unprovisioned host. Absence is not evidence of
 * a wrong path.
 */
export function hostCredentialPath(
  environment: Environment | undefined,
): string {
  return join(
    hostHomeDir(environment),
    HOST_CREDENTIAL_SUBDIR,
    HOST_CREDENTIAL_FILENAME,
  );
}
/**
 * The host's sticky "this credential family is dead and refreshing cannot fix
 * it - ask the next connected owner" marker.
 *
 * Written when the host burns a credential and removed by the next successful
 * adopt/refresh, so its PRESENCE is the whole verdict; the contents are
 * diagnostics. Doctor reads only whether it is there and, when it is, the
 * `reason`/`recordedAt` it carries.
 *
 * ABSENCE IS A REAL VERDICT HERE, and that is now proven rather than assumed
 * (Q25, dc84fa8b's host-writer column at
 * `epics/9f080b75-0fa7-426c-a3ae-eba2c891662f/artifacts/host-rc2-update-rca/host-update-executor-cutover-plan/q25-cli-path-ownership/host-writer-column/index.md`,
 * read at internal `2f7b56435d`).
 * The host's AUTH plane is slot-scoped - it resolves this marker under its own
 * host home - and the string that host home is built from is the one THIS
 * MODULE computed: `commands/host-start.ts` spawns the host with
 * `--host-data-dir <hostHomeDir(environment)>`.
 *
 * NOT taken verbatim, and the difference is the premise of the verdict rather
 * than a detail (cold review B). `main-bootstrap.ts`'s
 * `applyHostDataDirOverride` receives that string, `resolve()`s it, and
 * validates it before any `setHostHomeDirOverride`: it can throw
 * (`aliasesCanonicalTree`) or - the branch that matters here - fail
 * `lexicallyWithinHostRoot`, log to `console.error` and SILENTLY fall back to
 * the baked env home. Take that branch and this row inverts with nothing red:
 * the CLI probes a directory the host never wrote to, finds no marker, and
 * reports a clean auth plane. Exactly the false-clean that
 * {@link hostIdentityNeedsReauthPath} refuses to produce on the other plane.
 *
 * So the verdict rests on the guard being unreachable from here, not on the
 * value surviving untouched, and it is unreachable for a reason worth stating
 * as one resolver. `hostHome()` above is `<data root>/host`, the data root is
 * `traycerDataRoot()` (the persisted location record, never an environment
 * variable), and every arm of this module's `hostHomeDir` roots there -
 * `dev-runs/<slot>` included. The host computes its `hostRoot` as
 * `hostHomeDir("production")` over its own `traycerHomeDir()`, which is the
 * same `traycerDataRoot()`. Both sides therefore root at the same record, and
 * a path this module produced cannot fail the host's lexical containment
 * check.
 *
 * WHAT WOULD BREAK IT, named so the dependency is visible to whoever makes the
 * change: giving `hostHome()` an environment override, or moving either side's
 * root off `traycerDataRoot()`. Either makes the two roots independently
 * configurable, at which point the silent-fallback branch becomes reachable
 * and this row's absence stops being evidence of anything.
 *
 * Note also WHY the two agree at all, because it is not the reassuring reason.
 * The host's own `hostHomeDir` has no concept of a dev-run slot; they agree
 * because of the flag, not because anyone keeps them in step. See
 * {@link hostIdentityNeedsReauthPath} for the plane where that stops holding.
 */
export function hostNeedsReauthPath(
  environment: Environment | undefined,
): string {
  return join(
    hostHomeDir(environment),
    HOST_CREDENTIAL_SUBDIR,
    HOST_NEEDS_REAUTH_FILENAME,
  );
}
/**
 * The host's IDENTITY-plane sticky re-auth marker, in the DEFAULT identity
 * home - and the qualifier is the whole point of this function's existence.
 *
 * The host resolves its identity home as `devIdentityHomeOverride ?? <host
 * home>`. That override is installed IN THE HOST PROCESS by the dev identity
 * pool walk and roots under {@link hostDevIdentityPoolRoot}; nothing the CLI
 * can read says which identity a given host acquired, or whether it acquired
 * one at all. So this path is right for every host that is not a pool
 * participant and simply looks elsewhere for one that is - which is why the
 * probe reading it is never allowed to report the identity plane "clean", and
 * defers to the host's own `host.doctor` (see `doctor/engine.ts`).
 *
 * THE ASYMMETRY WITH {@link hostNeedsReauthPath} IS PROVEN, not cautious, and
 * the comment used to understate it as something the CLI "cannot verify". Read
 * at the host source (Q25, dc84fa8b's host-writer column at
 * `epics/9f080b75-0fa7-426c-a3ae-eba2c891662f/artifacts/host-rc2-update-rca/host-update-executor-cutover-plan/q25-cli-path-ownership/host-writer-column/index.md`,
 * read at internal `2f7b56435d`):
 * the host's AUTH plane is SLOT-scoped and its IDENTITY plane is
 * IDENTITY-scoped. For a dev-pool participant those are two different
 * directories on disk. So clean-on-absence for the auth marker and
 * never-clean for this one is not a pair of conservative choices that could
 * be tightened later - it is the only correct pair, and matching the two
 * planes' treatment in either direction would be a defect.
 *
 * Distinct from {@link hostNeedsReauthPath}, which is the AUTH plane's marker
 * of the same filename under `auth/`. Different plane, different recovery.
 */
export function hostIdentityNeedsReauthPath(
  environment: Environment | undefined,
): string {
  return join(
    hostHomeDir(environment),
    HOST_IDENTITY_SUBDIR,
    HOST_NEEDS_REAUTH_FILENAME,
  );
}
/**
 * The host's enrollment record, in the default identity home: present once
 * the host has registered with Traycer, as a person's host or a team's.
 */
export function hostEnrollmentRecordPath(
  environment: Environment | undefined,
): string {
  return join(
    hostHomeDir(environment),
    HOST_IDENTITY_SUBDIR,
    HOST_ENROLLMENT_FILENAME,
  );
}
/**
 * The enrollment record of one identity in the dev pool
 * ({@link hostDevIdentityPoolRoot}), named by its subdirectory there.
 */
export function hostDevIdentityEnrollmentRecordPath(identity: string): string {
  return join(
    hostDevIdentityPoolRoot(),
    identity,
    HOST_IDENTITY_SUBDIR,
    HOST_ENROLLMENT_FILENAME,
  );
}
/**
 * Where `traycer host install --team` leaves a team computer's one-time install token
 * for the host to enroll with; the host deletes it once spent.
 */
export function hostTeamInstallTokenPath(
  environment: Environment | undefined,
): string {
  return join(
    hostHomeDir(environment),
    HOST_IDENTITY_SUBDIR,
    HOST_TEAM_INSTALL_TOKEN_FILENAME,
  );
}
/**
 * Root of the dev identity pool (`~/.traycer/host/dev/identities`), whose
 * per-identity subdirectories are the identity homes a dev host can acquire in
 * place of its own host home.
 *
 * Deliberately NOT `hostHomeDir("dev")`-derived: that resolves a dev-desktop
 * RUN slot (`host/dev-runs/<slot>`) when one is configured, while the pool is
 * one per machine and always sits at the plain `dev` home. Reading it through
 * the slot-aware helper would look for the pool inside a single run's tree and
 * conclude there is none - the failure direction that turns "cannot verify"
 * back into a false "clean".
 *
 * The other half, which is why this is worth a paragraph rather than a line:
 * THE HOST'S OWN `hostHomeDir` IS NOT SLOT-AWARE - it has no `dev-runs`
 * concept at all - and the host's `identityPoolRoot()` depends on exactly
 * that. So the same literal expression is correct on the host for the reason
 * it is WRONG here, and the two comments arrive at the same path from opposite
 * premises. The host side now says so too (`3d68c298c5` on
 * `traycer/q18-rollback-provisioning`), so the pair is symmetric.
 *
 * The exposure this closes is a plausible edit, not a hypothetical: the host's
 * module docblock describes itself as mirroring this file. Anyone who acts on
 * that sentence and teaches the host about `dev-runs` moves its
 * `identityPoolRoot()` to `~/.traycer/host/dev-runs/<slot>/identities` with no
 * other change, and the pool silently becomes per-slot. Q25, dc84fa8b's
 * host-writer column at
 * `epics/9f080b75-0fa7-426c-a3ae-eba2c891662f/artifacts/host-rc2-update-rca/host-update-executor-cutover-plan/q25-cli-path-ownership/host-writer-column/index.md`,
 * read at internal `2f7b56435d`.
 *
 * Read for EXISTENCE only. What it can establish is narrow and negative: with
 * no pool on this machine, no host here can have an overridden identity home,
 * so the default one is the only one and silence is honest. Its contents are
 * never attributed to a host - which identity a running host holds is
 * knowledge that exists only inside that process.
 */
export function hostDevIdentityPoolRoot(): string {
  return join(hostHome(), HOST_DEV_SUBDIR, HOST_DEV_IDENTITIES_SUBDIR);
}
/**
 * The UNSLOTTED dev home (`~/.traycer/host/dev`).
 *
 * Deliberately not `hostHomeDir("dev")`, which resolves a `dev-runs/<slot>`
 * when one is configured. This is the root a dev host uses when the CLI did
 * not hand it a `--host-data-dir` - the same premise as
 * {@link hostDevIdentityPoolRoot}, which sits inside it - and the chat-store
 * survey covers both because a slot's emptiness says nothing about it.
 */
export function hostDevHomeDir(): string {
  return join(hostHome(), HOST_DEV_SUBDIR);
}
/**
 * Root of the dev run slots (`~/.traycer/host/dev-runs`), one `<slot>`
 * subdirectory per concurrently running dev desktop, each a full host home
 * (`pid.json`, logs, `install/`). Read for ENUMERATION only, by the swap
 * quiescence check: a dev host publishes its pid into the slot it was started
 * in, so the records under here plus the unslotted {@link hostDevHomeDir} are
 * every dev writer this machine can have. Which slot holds which pooled
 * identity is never derived from here - see {@link hostDevIdentityPoolRoot}.
 */
export function hostDevRunsRoot(): string {
  return join(hostHome(), DEV_RUNS_SUBDIR);
}
/** Durable lifecycle-layer substrate selection (v1, temp+rename writes). */
export function hostSubstratePath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_SUBSTRATE_FILENAME);
}
/** Durable lifecycle transition journal, including the governor snapshot. */
export function hostTransitionJournalPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_TRANSITION_FILENAME);
}
/** Dedicated correlated probe marker; intentionally not appended to host.log. */
export function hostTransitionProbeMarkerPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_TRANSITION_PROBE_FILENAME);
}
/** Durable activation journal; distinct from the substrate transition journal. */
export function hostActivationJournalPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_ACTIVATION_FILENAME);
}
/** Busy activation intent, retained until activation reaches a terminal journal. */
export function hostPendingActivationPath(
  environment: Environment | undefined,
): string {
  return join(hostHomeDir(environment), HOST_PENDING_ACTIVATION_FILENAME);
}
/**
 * Deliberate-stop intent, written by whoever is about to stop the host and read
 * by the supervisor before it relaunches a dead child. Cross-process by
 * necessity: the stopper (`traycer host stop`, an installer, Desktop's
 * `host restart`) is never the supervisor process itself, and on Windows the
 * supervisor survives the stop it is being asked not to fight.
 */
// Single-sourced with the host: the filename lives in
// `@traycer/protocol/config/host-stop-intent` because the host reads this exact
// record at SIGTERM (to tell a deliberate restart from death), and it resolves
// its own home through the `--host-data-dir` override rather than through this
// module's slot rules. Same file, one spelling.
export function hostStopIntentPath(
  environment: Environment | undefined,
): string {
  return sharedHostStopIntentPath(hostHomeDir(environment));
}

// Structured CLI invocation cache: same host-home parameterization as
// stop-intent, because the host reads these files through `--host-data-dir`
// rather than this module's slot rules. Authority files live under
// `<hostHome>/cli-invocation/` via the protocol helpers.
export function hostCliInvocationStateDir(
  environment: Environment | undefined,
): string {
  return sharedCliInvocationStateDir(hostHomeDir(environment));
}
export function hostCliInvocationRecordPath(
  environment: Environment | undefined,
): string {
  return sharedCliInvocationRecordPath(hostHomeDir(environment));
}
export function hostCliInvocationRecordStaleMarkerPath(
  environment: Environment | undefined,
): string {
  return sharedCliInvocationRecordStaleMarkerPath(hostHomeDir(environment));
}
export function hostCliInvocationLifecyclePath(
  environment: Environment | undefined,
): string {
  return sharedCliInvocationLifecyclePath(hostHomeDir(environment));
}
export function bootstrapLogPath(environment: Environment | undefined): string {
  return hostLogPath(environment);
}

// Host install/staging surface - the installer stages a new host
// archive under `hostStagingRoot(environment)/stage-*`, verifies it, and
// then atomically renames into `hostInstallDir(environment)`. The single
// install record is written at `hostInstallRecordPath(environment)` after
// the swap. Both environments stay isolated under the single ~/.traycer/
// root per the Tech Plan; there is no cross-environment sharing.
export function hostInstallDir(environment: Environment): string {
  return sharedHostInstallDir(environment);
}
export function hostStagingRoot(environment: Environment): string {
  return join(hostHomeDir(environment), HOST_STAGING_SUBDIR);
}
export function hostInstallRecordPath(environment: Environment): string {
  return sharedHostInstallRecordPath(environment);
}
// Cross-process handoff marker `traycer host update` writes before it
// touches anything and clears/rewrites on outcome - see
// `host/update-progress-marker.ts`. Deliberately mirrored (by contract, not
// by import) at `traycer-host/src/domain/update/update-progress-marker.ts:14`,
// where the host's reader and its copy of the filename both live, so the
// daemon polls the exact same path this CLI writes. The host is a pure READER
// here - it never writes this file (Q25, dc84fa8b's host-writer column).
//
// The pointer used to name `traycer-host/src/paths.ts::hostHomeDir`, which is
// the wrong file: that is where the host resolves the DIRECTORY, not this
// filename. Worth a line because this is the last cross-process filename in
// this module still hand-mirrored - stop-intent and cli-invocation, above,
// both went through `@traycer/protocol` instead. Single-sourcing this one is
// deliberately NOT being done at freeze.
export function hostUpdateProgressMarkerPath(environment: Environment): string {
  return join(hostHomeDir(environment), HOST_UPDATE_PROGRESS_FILENAME);
}
// The short cross-process lock `host update` holds around each conditional
// write of the marker above (`host/update-progress-marker.ts`), beside the
// file it guards. Named here so `host doctor` reads the same path the writer
// locks.
export function hostUpdateProgressMarkerLockPath(
  environment: Environment,
): string {
  return `${hostUpdateProgressMarkerPath(environment)}.lock`;
}

export function hostDownloadCacheDir(environment: Environment): string {
  return join(hostHomeDir(environment), HOST_DOWNLOAD_CACHE_SUBDIR);
}

// Single-slot staged store - see the installation-layout comment above.
export function hostStagedDir(environment: Environment): string {
  return sharedHostStagedDir(environment);
}
export function hostStagedRecordPath(environment: Environment): string {
  return sharedHostStagedRecordPath(environment);
}

export async function ensureTraycerHomeDir(): Promise<void> {
  await mkdir(traycerDataRoot(), { recursive: true });
}

// Environment-aware host home mkdir. Non-environment callers pass undefined to
// get the prod root; environment-aware callers (installer/uninstaller) pass
// the runtime environment.
export async function ensureHostHomeDir(
  environment: Environment | undefined,
): Promise<void> {
  await mkdir(hostHomeDir(environment), { recursive: true });
}

export async function ensureHostInstallDir(
  environment: Environment,
): Promise<void> {
  await mkdir(hostInstallDir(environment), { recursive: true });
}

export async function ensureHostStagingRoot(
  environment: Environment,
): Promise<void> {
  await mkdir(hostStagingRoot(environment), { recursive: true });
}

export async function ensureHostDownloadCacheDir(
  environment: Environment,
): Promise<void> {
  // 0o700: the cache holds a partially-written archive at a PREDICTABLE
  // path (that predictability is the whole point - it is what lets the next
  // invocation resume it). Under ~/.traycer it is already user-owned, and
  // an explicit private mode keeps it that way even if the parent's mode is
  // later relaxed, so no other local account can pre-create or swap the
  // file we are about to append to.
  await mkdir(hostDownloadCacheDir(environment), {
    recursive: true,
    mode: 0o700,
  });
}

export async function ensureHostHomeDirForStaged(
  environment: Environment,
): Promise<void> {
  // The staged dir's PARENT (hostHomeDir) must exist before an atomic
  // rename can place `staged/` there - mirrors `atomicSwap`'s
  // `mkdir(hostHomeDir(...))` call for `install/`. Deliberately does not
  // create `staged/` itself: the promote step renames a temp dir into
  // that exact path, so a pre-created empty dir would collide with the
  // rename.
  await ensureHostHomeDir(environment);
}

// Create a directory at 0700, and REPAIR one that already exists.
//
// The repair is the point. `mkdir`'s `mode` applies only to directories it
// actually creates, so an existing directory silently keeps whatever mode it
// was first made with - and on any install predating the 0700 default, or one
// whose home was first created by a sibling writer at the process umask, that
// is 0755. Without a repair the hardening below only ever reaches machines
// with no Traycer install yet, which is close to the opposite of the
// population that needs it: these directories hold the credentials file.
//
// Narrowed to directories that are actually too open, so the common path
// costs a `stat` and no write, and best-effort throughout - a home owned by
// another user must not turn every CLI command into a hard failure.
//
// POSIX only. Windows has no mode bits worth setting (`chmod` there toggles
// the read-only flag and nothing else); access is governed by an ACL
// inherited from the user profile directory, which is already user-scoped.
export async function ensurePrivateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") return;
  try {
    const current = await stat(path);
    if ((current.mode & 0o077) !== 0) await chmod(path, 0o700);
  } catch {
    return;
  }
}

function openFlagsForStateDir(): number {
  return (
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW
  );
}

/**
 * Private `<hostHome>/cli-invocation/` child. The parent host home is
 * created if missing and never chmod'd. The child is created 0700;
 * an existing unsafe or symlinked child is rejected, not repaired.
 * Identity and the 0700 chmod come from an `O_DIRECTORY|O_NOFOLLOW`
 * handle so a post-mkdir pathname swap cannot redirect chmod.
 */
export async function ensureCliInvocationStateDir(
  hostHomeDir: string,
): Promise<CliInvocationStateDirIdentity> {
  await mkdir(hostHomeDir, { recursive: true });
  const dir = sharedCliInvocationStateDir(hostHomeDir);
  // Create-or-observe in one syscall: a stat-then-mkdir pair would let two
  // concurrent `service install` runs both see ENOENT, and the loser would
  // fail with EEXIST before ever reaching the transaction lock that lives
  // inside this directory. EEXIST simply means "validate what is there".
  let created = true;
  try {
    await mkdir(dir, { recursive: false, mode: 0o700 });
  } catch (cause: unknown) {
    const code =
      typeof cause === "object" && cause !== null && "code" in cause
        ? cause.code
        : undefined;
    if (code !== "EEXIST") throw cause;
    created = false;
  }
  return inspectCliInvocationStateDir(hostHomeDir, created);
}

/**
 * Inspect the child without following a symlink.
 *
 * Windows cannot open a directory as a descriptor (`fs.open` on a
 * directory path fails), so the entry is inspected by `lstat` there:
 * reject a reparse point or non-directory, skip POSIX uid/mode/chmod,
 * and take identity from that lstat. POSIX keeps the descriptor path
 * (`O_RDONLY|O_DIRECTORY|O_NOFOLLOW`, `fstat`, `fchmod` only when we
 * created the directory).
 */
export async function inspectCliInvocationStateDir(
  hostHomeDir: string,
  chmodCreated: boolean,
): Promise<CliInvocationStateDirIdentity> {
  const dir = sharedCliInvocationStateDir(hostHomeDir);
  if (process.platform === "win32") {
    const current = await lstat(dir);
    if (current.isSymbolicLink()) {
      throw Object.assign(
        new Error("CLI invocation state directory must not be a symlink"),
        { code: "ELOOP" },
      );
    }
    if (!current.isDirectory()) {
      throw Object.assign(
        new Error("CLI invocation state directory is not a directory"),
        { code: "ENOTDIR" },
      );
    }
    return verifiableStateDirIdentity(current);
  }
  const handle = await open(dir, openFlagsForStateDir());
  try {
    if (chmodCreated) {
      await handle.chmod(0o700);
    }
    const current = await handle.stat();
    if (!current.isDirectory()) {
      throw Object.assign(
        new Error("CLI invocation state directory is not a directory"),
        { code: "ENOTDIR" },
      );
    }
    const uid = process.getuid?.();
    if (uid !== undefined && current.uid !== uid) {
      throw Object.assign(
        new Error("CLI invocation state directory is not owned by this user"),
        { code: "EACCES" },
      );
    }
    if ((current.mode & 0o077) !== 0) {
      throw Object.assign(
        new Error("CLI invocation state directory is not private"),
        { code: "EACCES" },
      );
    }
    return verifiableStateDirIdentity(current);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * The directory's identity, or a rejection when the platform reports none.
 *
 * A zero `dev` or `ino` (Windows on a volume without file indexes) would make
 * every directory on that volume compare equal to every other, which turns
 * the pre-write identity re-check into a check that cannot fail. The protocol
 * helper refuses to build an identity from it; this refuses to hold a record
 * behind one.
 */
function verifiableStateDirIdentity(stats: {
  readonly dev: number;
  readonly ino: number;
}): CliInvocationStateDirIdentity {
  const identity = cliInvocationStateDirIdentityFromStats(stats);
  if (identity === null) {
    throw Object.assign(
      new Error(
        "CLI invocation state directory has no verifiable filesystem identity",
      ),
      { code: "EINVAL" },
    );
  }
  return identity;
}

// Environment-aware CLI home mkdir. Non-environment callers pass undefined to
// get the shared root; environment-aware callers pass the runtime environment.
export async function ensureCliHomeDir(
  environment: Environment | undefined,
): Promise<void> {
  // 0o700 keeps the credentials file readable only by the current user
  // even if the file's own mode is later relaxed. Environment subdir
  // inherits these permissions.
  await ensurePrivateDir(cliHomeDir(environment));
}

export async function ensureCliInstallHomeDir(
  environment: Environment,
): Promise<void> {
  await ensurePrivateDir(cliInstallHomeDir(environment));
}
