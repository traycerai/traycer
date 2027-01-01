import { matchLiveProcessStartIdentity } from "../store/process-identity";
import { probeTeamRecovery } from "../../../shared/host-client/host-activity-probe";
import {
  currentCliAuthMode,
  isManagedSignIn,
  managedSignInRefusal,
} from "../internal/managed-host-auth";
import {
  TEAM_TRANSFER_DISCLOSURE,
  TEAM_TRANSFER_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { access } from "node:fs/promises";
import {
  generationsAgree,
  readClaimableHostOwnershipViaHttp,
  readHostOwnershipViaHttp,
  readHostOwnershipWithin,
  type HostOwnershipResult,
} from "@traycer-clients/shared/host-client/host-ownership";
import { mintTeamComputerInstallTokenViaHttp } from "@traycer-clients/shared/host-client/team-computer-install";
import { readOwnTeamSeatRoleViaHttp } from "@traycer-clients/shared/host-client/team-seat-role";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import {
  runEnvironmentMove,
  type EnvironmentMoveHost,
} from "@traycer-clients/shared/environment/environment-move-flow";
import type {
  EnvironmentMoveOutcomeAnswer,
  EnvironmentOperationTarget,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  createCliEnvironmentCloud,
  storedSignIn,
} from "../internal/cli-environment-cloud";
import type {
  EnvironmentHostBinding,
  EnvironmentHostReadResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import {
  mayHaveReachedHost,
  type HostTransportEndpoint,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  callHostRpcAtResolvedEndpoint,
  PLAIN_DISPATCH,
  resolveEndpoint,
  hostRpcToCliError,
  toAgentCliError,
} from "../internal/host-rpc";
import {
  readCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { cliCredentialsPath, hostEnrollmentRecordPath } from "../store/paths";
import type { Environment } from "../runner/environment";
import {
  AUTHN_UNREACHABLE_MESSAGE,
  ownershipUnconfirmedCliError,
  signedOutCliError,
  storedCredentialRejectedCliError,
  UNWORDED_MINT_REFUSAL_MESSAGE,
} from "../internal/host-door-words";
import { runWithCliStore, withCommitRetry } from "../store/credentials-store";
import { runDeviceAuthFlow } from "../auth/login-flow";
import {
  provisionInstalledHostCredential,
  type ClaimedHostHandoff,
  type HostCredentialProvisionOutcome,
} from "./credential-provisioning";
import {
  isValidLocalHostWebsocketUrl,
  publishedHostProcessGone,
  readHostPidMetadata,
  samePublishedHostProcess,
  type HostPidMetadata,
} from "./pid-metadata";
import { resolveHostAuth, type HostAuth } from "../internal/host-auth";
import { enrolledHostId } from "../internal/config-env-direct";
import {
  forgetCliTeamHostToken,
  openCliHostSession,
} from "../internal/cli-host-tokens";
import { readRunningChatCount, runningChatsLine } from "./running-chat-count";
import { readStopIntent } from "./stop-intent";
import {
  adviceForRefusedSend,
  askWithStoredSignIn,
  readSignInEnvironments,
  sendAs,
  type SignInEnvironment,
} from "../internal/sign-in-environments";
import { errorFromUnknown } from "../logger";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  toCliError,
} from "../runner/errors";
import type { CommandContext } from "../runner/runner";
import { config } from "../config";
import { probeHostHealth } from "../service/health-probe";
import { HOST_UPDATE_COMPATIBILITY_HINT } from "./compat-recovery";
import {
  isWindowsHostStopWorker,
  windowsHostStopInputRequired,
} from "./windows-host-stop-handoff";

// Install, ensure and service-install share the sign-in pre-flight and the post-start credential
// probe, run only when a host was started. Explicit starts and service cycles probe on the stored
// sign-in alone, without prompting. The host receives only its delegated credential; one already
// active is not reminted. An attended team install signs in before staging: with no host identity
// the sign-in mints the team's install token, staged before the first start; with a registered host
// it authorizes the give. A piped token reads no CLI sign-in.
//
// Without --team, a signed-out interactive run is offered the device-flow
// sign-in inline; a run that cannot prompt (JSON mode, CI, non-TTY stdout)
// warns and continues, and so does a declined or failed sign-in. A later
// `traycer login` can authorize the installed host without a reinstall.
//
// Provisioning: a signed-in run that started a host follows up with a
// short-lived stream connection carrying the CLI mint flow
// (`provisionInstalledHostCredential`), so the host comes up holding its own
// `aud: "host"` credential instead of waiting for the first minting client.
// Best-effort and deadline-bounded; failures warn.
//
// `traycer login` runs the same probe against a host that is ALREADY
// running on this machine (`provisionRunningHostCredential`), and nothing
// else: it never installs, downloads or starts one. That is the only CLI
// path that credentials a host left unprovisioned by an earlier run - a
// failed post-start probe, a host started while signed out, a sign-in that
// expired - without restarting it.

// Outcome of the sign-in pre-flight, surfaced verbatim as `authPreflight`
// in the result payload so NDJSON consumers can tell an authorized run
// from one whose host will boot unprovisioned. The desktop's `result.data`
// parsers are tolerant of added fields.
export type HostInstallAuthPreflight =
  | { readonly state: "managed"; readonly reason: null }
  | { readonly state: "signed-in"; readonly reason: null }
  | { readonly state: "signed-in-inline"; readonly reason: null }
  | {
      readonly state: "unauthenticated";
      // Deliberately NOT split into declined-vs-failed: the device flow raises
      // `AUTH_REJECTED` for a user denial, an expired device code, a rejected
      // request, AND a post-auth token rejection alike (see `login-flow.ts`),
      // so any such split would report "declined" for four different outcomes.
      // The distinguishing detail lives where it is accurate - the human
      // warning line and the structured log below both carry the flow's own
      // message.
      readonly reason: "noninteractive-cannot-prompt" | "sign-in-incomplete";
    }
  // The pre-flight never ran, so this run asserts NOTHING about the
  // operator's auth state - distinct from `unauthenticated`, which is a
  // verified negative. `"nothing-to-start"` is `host ensure`'s no-op: it
  // started no host, so it has no standing to call one unprovisioned (an
  // already-running host can hold a live delegated credential long after a
  // local logout, since the host's `aud: "host"` credential lives in the
  // host's own store, not the CLI credentials file).
  | {
      readonly state: "not-checked";
      readonly reason:
        | "bytes-only"
        | "nothing-to-start"
        | "team-install-token"
        | "account-unconfirmed";
    };

export const SIGN_IN_LATER_HINT =
  "Run `traycer login` to authorize it - no reinstall needed.";

/**
 * `resolveHostAuth` returns `null` for "not signed in", but the credentials
 * read underneath it only maps ENOENT to `null` and rethrows every other fs
 * error - an unreadable file (EACCES on a foreign-owned credentials file,
 * EISDIR, EIO) throws.
 *
 * An unreadable file is treated as no usable auth. Ordinary installs warn
 * and continue; a team install must sign in or refuse before staging.
 * The post-start probe runs after the bytes are swapped and the service
 * started, so its credential read cannot fail the completed install.
 */
export async function resolveHostAuthOrNull(
  ctx: CommandContext,
  stage: "preflight" | "provision",
): Promise<HostAuth | null> {
  try {
    return await resolveHostAuth("optional");
  } catch (err) {
    const error = errorFromUnknown(err);
    ctx.runtime.logger.warn(
      "Host install could not read the stored credentials; treating as signed out",
      {
        environment: ctx.runtime.environment,
        stage,
        kind: "error",
      },
    );
    ctx.runtime.logger.debug(
      "Host install could not read the stored credentials; treating as signed out",
      { errorName: error.name, errorMessage: error.message },
    );
    return null;
  }
}

export async function runSignInPreflight(
  ctx: CommandContext,
  // Bytes-only installs start nothing, so there is no unauthenticated host
  // to prevent - the actor that later starts the service owns the sign-in
  // question (and calls this with false). A team transfer instead requires
  // sign-in here: a later login does not finish giving the computer to a team.
  policy:
    | boolean
    | {
        readonly requireSignIn: true;
        readonly onInlineSignIn?: (signIn: InlineSignIn) => void;
      },
): Promise<HostInstallAuthPreflight> {
  if (policy === true) {
    return { state: "not-checked", reason: "bytes-only" };
  }
  if (typeof policy === "object") {
    if (isManagedSignIn()) throw managedSignInRefusal();
  } else {
    const mode = currentCliAuthMode();
    if (mode === "managed") return { state: "managed", reason: null };
    if (mode === "unreadable") {
      if (isWindowsHostStopWorker()) throw windowsHostStopInputRequired();
      return { state: "not-checked", reason: "account-unconfirmed" };
    }
  }
  const auth = await resolveHostAuthOrNull(ctx, "preflight");
  if (auth !== null) {
    return { state: "signed-in", reason: null };
  }
  if (isWindowsHostStopWorker()) throw windowsHostStopInputRequired();
  // Prompting is only possible where a human can see the device-flow code
  // and act on it: human output mode, on a TTY, outside CI. The device-flow
  // instructions print via `humanRequired`, which is a no-op in JSON mode -
  // prompting there would silently block on a code nobody can read.
  const canPrompt =
    !ctx.runtime.nonInteractive &&
    !ctx.runtime.json &&
    process.stdout.isTTY === true;
  if (!canPrompt) {
    if (typeof policy === "object") {
      throw cliError({
        code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
        message:
          "Sign in with `traycer login`, then run the command with --team again. No host files were installed.",
        details: null,
        exitCode: 1,
      });
    }
    ctx.runtime.logger.warn(
      "Host install proceeding unauthenticated; cannot prompt for sign-in",
      {
        environment: ctx.runtime.environment,
        nonInteractive: ctx.runtime.nonInteractive,
        json: ctx.runtime.json,
      },
    );
    ctx.output.humanRequired(
      `warning: not signed in - the host this command starts will run unprovisioned and serve no work until you sign in. ${SIGN_IN_LATER_HINT}`,
    );
    return { state: "unauthenticated", reason: "noninteractive-cannot-prompt" };
  }
  ctx.output.humanRequired(
    typeof policy === "object"
      ? "Sign in to add this computer to the team. Ctrl+C cancels."
      : "You are not signed in. The host this command starts runs unprovisioned\n" +
          "and serves no work until you sign in, so let's sign in first\n" +
          "(Ctrl+C cancels; a declined sign-in continues unauthenticated).",
  );
  try {
    const login = await runDeviceAuthFlow(ctx, "install");
    if (typeof policy === "object")
      policy.onInlineSignIn?.({ token: login.token, userId: login.user.id });
    const identity = login.user.email || login.user.name;
    ctx.output.humanRequired(
      identity ? `Signed in as ${identity}.` : "Signed in.",
    );
    return { state: "signed-in-inline", reason: null };
  } catch (err) {
    const cliErr = toCliError(err);
    if (typeof policy === "object") throw cliErr;
    ctx.runtime.logger.warn(
      "Host install inline sign-in did not complete; continuing unauthenticated",
      {
        environment: ctx.runtime.environment,
        code: cliErr.code,
        message: cliErr.message,
      },
    );
    ctx.output.humanRequired(
      `warning: sign-in did not complete (${cliErr.message})\n` +
        `Continuing - the host will start unprovisioned. ${SIGN_IN_LATER_HINT}`,
    );
    return { state: "unauthenticated", reason: "sign-in-incomplete" };
  }
}

// Overall budget for the post-start provisioning probe: host boot, mint,
// and adoption verification together. Typical success is a few seconds; the
// ceiling only binds when the host never comes up - where the command has a
// bigger problem than its credential.
const CREDENTIAL_PROVISION_DEADLINE_MS = 30_000;
// The claim's last discard follows that budget, so it waits only briefly.
const DISCARD_LOCK_WAIT_MS = 2_000;

export async function maybeProvisionCredential(
  ctx: CommandContext,
  postSwapAction: "start" | "install" | "none",
  authPreflight: HostInstallAuthPreflight | null,
): Promise<HostCredentialProvisionOutcome | null> {
  // Nothing was started, so there is nothing to dial - the one gate that
  // does not depend on the operator's auth state at all. Bytes-only lands
  // here too: its caller passes `"none"` because it deliberately skips the
  // whole service lifecycle.
  if (
    postSwapAction === "none" ||
    authPreflight?.state === "managed" ||
    (authPreflight?.state === "not-checked" &&
      authPreflight.reason === "account-unconfirmed") ||
    currentCliAuthMode() !== "interactive"
  ) {
    return null;
  }
  const preflightSawSignIn =
    authPreflight?.state === "signed-in" ||
    authPreflight?.state === "signed-in-inline";
  // Re-read rather than trusting the pre-flight's verdict in EITHER
  // direction. It was taken before a stage + install that can run for
  // minutes, and the credentials file moves both ways across that window:
  // an inline sign-in or a concurrent `traycer login` in another terminal
  // makes an `unauthenticated` pre-flight stale exactly as a concurrent
  // sign-out makes a `signed-in` one stale.
  //
  // Deliberately NOT gated on output mode - `--json` is the automation
  // surface that most needs a credentialed host, and a Desktop shellout
  // racing the GUI's own mint resolves inside the probe (a superseded mint
  // verifies the winner's credential rather than failing).
  const outcome = await provisionWithStoredAuth(
    ctx,
    "authorizing the installed host (waiting for it to come up)...",
    undefined,
  );
  if (outcome === "signed-out") {
    // Still nothing to mint with. What that MEANS depends on what the
    // pre-flight saw: a sign-in that has since disappeared (concurrent
    // sign-out, corrupted file) must not be reported as a silent no-op -
    // the summary would claim a signed-in user with no provisioning attempt
    // while the just-started host cannot serve work, so it gets the one
    // outcome whose human line says the only thing that helps. A run that
    // was never signed in has already warned in the pre-flight and needs no
    // second verdict here.
    return preflightSawSignIn ? { kind: "unauthorized" } : null;
  }
  return outcome;
}

/**
 * `traycer login`'s follow-up: hands a host that is ALREADY running on this
 * machine its credential, using the sign-in the login just stored. `null`
 * when there is no such host - no pid record, an endpoint that is not a
 * local host's, or a recorded process that is provably gone - and then
 * nothing is dialed, installed or started.
 *
 * The probe itself decides whether a mint is needed: a host that already
 * holds a credential acks `active` on the first connection and nothing is
 * minted.
 */
export async function provisionRunningHostCredential(
  ctx: CommandContext,
): Promise<HostCredentialProvisionOutcome | "team-recovery" | null> {
  const environment = ctx.runtime.environment;
  const metadata = await readHostPidMetadata(environment);
  if (
    metadata === null ||
    !isValidLocalHostWebsocketUrl(metadata.websocketUrl) ||
    publishedHostProcessGone(metadata)
  ) {
    ctx.runtime.logger.info(
      "Login found no running host to provision a credential for",
      { environment, hasPidMetadata: metadata !== null },
    );
    return null;
  }
  if (await probeTeamRecovery(metadata.websocketUrl)) {
    // A reused PID and port can still answer the probe. Only the original
    // publisher can ask login to skip both follow-ups.
    const now = await readHostPidMetadata(environment);
    if (
      now &&
      samePublishedHostProcess(metadata, now) &&
      matchLiveProcessStartIdentity(now.pid, now.processStartIdentity) ===
        "same"
    )
      return "team-recovery";
  }
  const outcome = await provisionWithStoredAuth(
    ctx,
    "authorizing the running host...",
    undefined,
  );
  // The login that just returned stored this sign-in, so losing it here is a
  // concurrent sign-out or an unreadable file - either way the host was not
  // given a credential, and signing in again is the remedy.
  return outcome === "signed-out" ? { kind: "unauthorized" } : outcome;
}

export async function confirmClaimedHostCredential(
  ctx: CommandContext,
  handoff: ClaimedHostHandoff,
): Promise<HostCredentialProvisionOutcome> {
  // The computer refuses the token saved while the team owned it, whether or
  // not the confirmation succeeds. A busy token file delays neither.
  const discarding = discardTeamHostToken(ctx, handoff);
  let outcome: HostCredentialProvisionOutcome | "signed-out";
  try {
    outcome = await provisionWithStoredAuth(
      ctx,
      "authorizing the running host...",
      handoff,
    );
  } finally {
    await discarding;
    // A purchase another process sent before the release can be saved after
    // the discard above.
    await discardTeamHostToken(ctx, handoff);
  }
  return outcome === "signed-out" ? { kind: "unauthorized" } : outcome;
}

/**
 * Drops the passes saved for this computer while the team owned it: the
 * computer refuses them once it is the claimant's, confirmed or not.
 */
export async function discardTeamHostToken(
  ctx: CommandContext,
  handoff: ClaimedHostHandoff,
): Promise<void> {
  if (handoff.allowCurrentProcess && handoff.endedGeneration === null) return;
  try {
    await forgetCliTeamHostToken(
      handoff.claimantUserId,
      handoff.endpoint.hostId,
      handoff.endedGeneration,
      DISCARD_LOCK_WAIT_MS,
    );
  } catch (error) {
    ctx.runtime.logger.debug("Claim could not discard the saved host token", {
      errorName: errorFromUnknown(error).name,
    });
  }
}

async function provisionWithStoredAuth(
  ctx: CommandContext,
  progressMessage: string,
  afterClaim: ClaimedHostHandoff | undefined,
): Promise<HostCredentialProvisionOutcome | "signed-out"> {
  const auth = await resolveHostAuthOrNull(ctx, "provision");
  if (
    auth === null ||
    (afterClaim !== undefined && auth.userId !== afterClaim.claimantUserId)
  ) {
    return "signed-out";
  }
  const progress = (message: string): void => {
    ctx.progress({
      stage: "host-credential",
      message,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
  };
  progress(progressMessage);
  const deadlineAt = Date.now() + CREDENTIAL_PROVISION_DEADLINE_MS;
  // Belt and braces on the advisory contract. The probe maps its own failures
  // to an outcome and should never throw - but it runs AFTER the command's
  // own work is done (bytes swapped and the service started, or the sign-in
  // stored), so "should never" is not good enough here: an escape would
  // report a completed command as a failed one.
  let outcome: HostCredentialProvisionOutcome;
  try {
    outcome = await provisionInstalledHostCredential({
      environment: ctx.runtime.environment,
      auth,
      deadlineMs: CREDENTIAL_PROVISION_DEADLINE_MS,
      progress,
      logger: ctx.runtime.logger,
      ...(afterClaim === undefined ? {} : { afterClaim }),
    });
  } catch (err) {
    const error = errorFromUnknown(err);
    ctx.runtime.logger.warn(
      "Host credential provisioning threw; the command itself was unaffected",
      {
        kind: "error",
      },
    );
    ctx.runtime.logger.debug(
      "Host credential provisioning threw; the command itself was unaffected",
      { errorName: error.name, errorMessage: error.message },
    );
    outcome = { kind: "error", message: error.message };
  }
  if (
    afterClaim !== undefined &&
    (outcome.kind === "unreachable" ||
      outcome.kind === "not-adopted" ||
      outcome.kind === "mint-unavailable" ||
      outcome.kind === "team-unavailable")
  )
    outcome = { kind: "recovery-pending" };
  if (afterClaim !== undefined && outcome.kind === "active") {
    // The probe observed the replacement process. A mint started on its
    // predecessor can lose the right to write the shared token file.
    await cacheClaimHostGrant(
      ctx,
      auth,
      afterClaim.endpoint.hostId,
      deadlineAt,
    );
  }
  ctx.runtime.logger.info("Host credential provisioning settled", {
    environment: ctx.runtime.environment,
    outcome: outcome.kind,
  });
  return outcome;
}

async function cacheClaimHostGrant(
  ctx: CommandContext,
  auth: HostAuth,
  hostId: string,
  deadlineAt: number,
): Promise<void> {
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) return;
  const budget = composeRequestAbort(null, remainingMs);
  try {
    const storing = openCliHostSession(auth, hostId, true, budget.signal).then(
      (grant) => {
        if (grant.kind === "ok") {
          grant.session.dispose();
        } else {
          ctx.runtime.logger.debug(
            "Claim host-only grant could not be cached",
            {
              failure: grant.failure.kind,
            },
          );
        }
      },
    );
    await untilAborted(storing, budget.signal);
  } catch (error) {
    ctx.runtime.logger.debug("Claim host-only grant could not be cached", {
      errorName: errorFromUnknown(error).name,
    });
  } finally {
    budget.clear();
  }
}

interface HostCredentialProvisionSummary {
  readonly kind: HostCredentialProvisionOutcome["kind"];
}

/** Only a fixed outcome kind crosses the new command-result boundary. */
export function credentialProvisionForResult(
  outcome: HostCredentialProvisionOutcome | null,
): HostCredentialProvisionSummary | null {
  return outcome === null ? null : { kind: outcome.kind };
}

// Terminal-line rendering of the provisioning outcome. `null` (not attempted)
// and "already credentialed" stay quiet; a fresh mint is confirmed; every
// failure is a warning, because none of them makes the command itself less
// successful. No failure outcome observed the host reporting `active` - and
// most never observed its state at all - so they say the authorization is
// not confirmed rather than asserting the host lacks one. They point at
// `traycer host doctor` rather than promising that a later client will fix
// it: on a machine without Desktop no client connects on its own, and the
// doctor reports a host left without its credential.
const HOST_RECOVERY_PENDING_NOTE =
  "host authorization not confirmed (the host is still recovering) - run `traycer host doctor` to see how to fix it";

/** What a command's result says of the computer's credential while its give is pending. */
export const GIVE_PENDING_PROVISION: HostCredentialProvisionOutcome = {
  kind: "recovery-pending",
};

/** Cloud ownership changed, but the local host has not confirmed readiness. */
export class TeamGivePending extends Error {
  constructor(readonly label: string) {
    super(HOST_RECOVERY_PENDING_NOTE);
  }
}

async function giveStoppedSince(startedAt: number): Promise<boolean> {
  const intent = await readStopIntent(config.environment);
  return (
    (intent?.reason === "stop" || intent?.reason === "uninstall") &&
    Date.parse(intent.requestedAt) >= startedAt
  );
}

export function formatCredentialProvisionNote(
  outcome: HostCredentialProvisionOutcome | null,
): string | null {
  if (outcome === null) {
    return null;
  }
  const nextStep = "run `traycer host doctor` to see how to fix it";
  switch (outcome.kind) {
    case "active":
      return outcome.minted ? "host authorized" : null;
    case "registration-superseded":
      return "Sign in again";
    case "team-unavailable":
      return "the team's computer is waiting to reconnect; no personal sign-in is needed";
    case "unreachable":
      return HOST_RECOVERY_PENDING_NOTE;
    case "unsupported":
      return "host authorization not confirmed - update the Traycer CLI using your install method, run `traycer host update`, then `traycer login`";
    case "host-update-required":
      return HOST_UPDATE_COMPATIBILITY_HINT;
    case "recovery-pending":
      return HOST_RECOVERY_PENDING_NOTE;
    case "mint-unavailable":
      return `host authorization not confirmed (the authorization did not complete) - ${nextStep}`;
    case "not-adopted":
      return `host authorization not confirmed (the host did not confirm it in time) - ${nextStep}`;
    // A dead sign-in stops every client from minting, so the one thing that
    // helps is signing in again - say that directly.
    case "unauthorized":
      return `host authorization not confirmed - your sign-in is no longer valid. ${SIGN_IN_LATER_HINT}`;
    // `traycer login` ends on the membership sentence itself; a host command's
    // summary line points at the doctor, which shows it.
    case "not-a-member":
    case "error":
      return `host authorization not confirmed - ${nextStep}`;
  }
}

/** The sign-in a command made itself, and the person it signed in. */
interface InlineSignIn {
  readonly token: string;
  readonly userId: string;
}

export interface TeamInstallAuthSession {
  readonly preflight: HostInstallAuthPreflight;
  /** Kept only in the command; never included in its result or logs. */
  readonly inlineSignIn: InlineSignIn | null;
}

async function runTeamInstallAuthPreflight(
  ctx: CommandContext,
): Promise<TeamInstallAuthSession> {
  let inlineSignIn: InlineSignIn | null = null;
  const preflight = await runSignInPreflight(ctx, {
    requireSignIn: true,
    onInlineSignIn: (signIn) => {
      inlineSignIn = signIn;
    },
  });
  return { preflight, inlineSignIn };
}

/** Failed setup retains the command-created sign-in until transfer is confirmed. */
export async function warnIfTeamInstallSignInRemains(
  ctx: CommandContext,
  session: TeamInstallAuthSession | null,
): Promise<void> {
  if (session === null || session.inlineSignIn === null) return;
  let credentials: StoredCredentials | null;
  try {
    credentials = await readCredentialsFile(
      cliCredentialsPath(ctx.runtime.environment),
    );
  } catch {
    ctx.output.humanRequired(
      "Your sign-in could still be on this computer. Run `traycer logout` to remove it.",
    );
    return;
  }
  if (credentials === null) return;
  // A refresh can supersede the token this command created. Exact-token
  // deletion must preserve a replacement, but its presence still needs the
  // manual sign-out warning.
  if (credentials.token !== session.inlineSignIn.token) {
    ctx.output.humanRequired(
      "Your sign-in could still be on this computer. Run `traycer logout` to remove it.",
    );
    return;
  }
  ctx.output.humanRequired(
    "Your sign-in stays on this computer. Run `traycer logout` to remove it.",
  );
}

/** A team is named by its slug; `team/<slug>` is accepted as typed elsewhere. */
function teamSlugFromSelector(team: string): string {
  return team.startsWith("team/") ? team.slice(5) : team;
}

const NOT_A_TEAM_YOU_BELONG_TO =
  "Enter the slug of a team you belong to, as shown in its dashboard address.";

export function teamEnrolmentConfirmation(slug: string): string {
  return `This computer belongs to ${slug}.`;
}

/**
 * No host identity yet: enrol with a token this run mints. A registered host takes
 * the give: authn refuses a token for a host it knows, and the token path asks no consent.
 */
export type AttendedTeamInstall =
  | {
      readonly kind: "enrol";
      readonly session: TeamInstallAuthSession;
      readonly slug: string;
      /** Kept only in the command; never included in its result or logs. */
      readonly token: string;
      readonly environmentId: string;
    }
  | { readonly kind: "give"; readonly session: TeamInstallAuthSession };

export async function beginAttendedTeamInstall(
  ctx: CommandContext,
  team: string,
): Promise<AttendedTeamInstall> {
  const session = await runTeamInstallAuthPreflight(ctx);
  try {
    return await attendedTeamInstallAfterSignIn(ctx, team, session);
  } catch (error) {
    // Stopped before anything was installed: a sign-in this command made is
    // still on the computer.
    await warnIfTeamInstallSignInRemains(ctx, session);
    throw error;
  }
}

async function attendedTeamInstallAfterSignIn(
  ctx: CommandContext,
  team: string,
  session: TeamInstallAuthSession,
): Promise<AttendedTeamInstall> {
  // Checked against the sign-in's own teams before anything is staged, on
  // either road: a slug that names none of them installs nothing.
  const { userId, team: target } = await resolveSignInTeam(
    team,
    unwordedMintRefusalCliError,
  );
  // After this command made a sign-in, that sign-in is the one sent; a stored
  // one is read only when the command found it stored.
  const inline = session.inlineSignIn;
  const auth: HostAuth | null =
    inline === null
      ? await resolveHostAuthOrNull(ctx, "preflight")
      : {
          token: inline.token,
          authnBaseUrl: config.authnBaseUrl,
          userId: inline.userId,
        };
  if (await hostIdentityMayExist(ctx.runtime.environment)) {
    if (
      auth !== null &&
      (await viewerWouldGiveOwnComputer(userId, auth, target))
    )
      throw viewerCannotAddComputer();
    return { kind: "give", session };
  }
  const slug = target.label;
  if (auth === null) throw signedOutCliError();
  // No identity: the computer is not the team's, and the token would add it.
  if (await seatIsViewers(userId, auth, target))
    throw viewerCannotAddComputer();
  // Minted for the environment the sign-in's own list resolved: the shared
  // client refuses an answer for any other, and that id is what is staged.
  const mint = async (token: string) => {
    const answer = await mintTeamComputerInstallTokenViaHttp(
      auth.authnBaseUrl,
      token,
      target.environmentId,
    );
    ctx.runtime.logger.info("Team install token request settled", {
      environment: ctx.runtime.environment,
      outcome: answer.kind,
      code: answer.kind === "refused" ? answer.code : null,
    });
    return answer;
  };
  // A sign-in this command found stored may be past its access token's end:
  // a refusal of it is asked once more with the stored sign-in as authn takes
  // it, and sign-in advice comes only from that judgment. After this command
  // made a sign-in, the mint is asked once with that sign-in, checked against
  // the person whose teams were read, and nothing is refreshed; a mint that
  // refuses a sign-in authn has just taken is refused as any other refused
  // mint is.
  const minted =
    inline === null
      ? await askWithStoredSignIn(userId, auth, mint, {
          refusedAgain: unwordedMintRefusalCliError,
          notConfirmed: unwordedMintRefusalCliError,
        })
      : await sendAs(userId, auth, mint, unwordedMintRefusalCliError);
  switch (minted.kind) {
    case "ok":
      return {
        kind: "enrol",
        session,
        slug,
        token: minted.token,
        environmentId: minted.environmentId,
      };
    // The sign-in this command made, refused as it was sent: sign-in advice
    // only while it is still the one stored.
    case "unauthorized":
      throw await adviceForRefusedSend(
        storedCredentialRejectedCliError(),
        auth.token,
        unwordedMintRefusalCliError,
      );
    case "refused":
      if (minted.status >= 500 && minted.status < 600)
        throw cliError({
          code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
          message: AUTHN_UNREACHABLE_MESSAGE,
          details: null,
          exitCode: 1,
        });
      throw unwordedMintRefusalCliError();
    case "network-error":
      throw cliError({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: AUTHN_UNREACHABLE_MESSAGE,
        details: null,
        exitCode: 1,
      });
  }
}

/**
 * The one sentence for a seat that reads the team and adds no computer to it,
 * under the code a computer answers when the team refuses that seat's add.
 */
function viewerCannotAddComputer(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.ENVIRONMENT_SEAT_WITHOUT_WRITE,
    message: "Only admins and editors of this team can add a computer.",
    details: null,
    exitCode: 1,
  });
}

/**
 * Whether authn names this person's seat on the team as a Viewer's. False
 * whenever the role is not read (no answer, a refusal, a role this command
 * line does not know, a sign-in that is not this person's): the command then
 * goes on and authn decides it.
 */
async function seatIsViewers(
  userId: string,
  auth: HostAuth,
  target: SignInEnvironment,
): Promise<boolean> {
  if (auth.userId !== userId) return false;
  const role = await readOwnTeamSeatRoleViaHttp(
    auth.authnBaseUrl,
    auth.token,
    target.environmentId,
  );
  return role === "viewer";
}

/**
 * Before an install that ends in a give: whether a Viewer's own computer
 * would be given. Only a directory answer naming this computer as a person's
 * says so. A computer already a team's is installed as before, and one whose
 * owner is not read is decided at the give.
 */
async function viewerWouldGiveOwnComputer(
  userId: string,
  auth: HostAuth,
  target: SignInEnvironment,
): Promise<boolean> {
  if (!(await seatIsViewers(userId, auth, target))) return false;
  const hostId = await enrolledHostId().catch(() => null);
  if (hostId === null) return false;
  const directory = await readHostOwnershipViaHttp(
    auth.authnBaseUrl,
    auth.token,
    hostId,
  );
  return (
    directory.kind === "ok" &&
    directory.host.kind !== "sandbox" &&
    directory.host.owner.kind === "user"
  );
}

/** authn refused the team install-token mint; nothing it sent is printed. */
function unwordedMintRefusalCliError(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.FORBIDDEN,
    message: UNWORDED_MINT_REFUSAL_MESSAGE,
    details: null,
    exitCode: 1,
  });
}

/**
 * Only the record's proven absence picks the token path: an unreadable record takes
 * the give, which asks consent, not a token authn would refuse for a known host.
 */
async function hostIdentityMayExist(
  environment: Environment,
): Promise<boolean> {
  try {
    await access(hostEnrollmentRecordPath(environment));
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

/**
 * By environment id, else by slug with or without `team/`, and exactly one. Reads
 * the sign-in at authn only, so it runs before anything is installed.
 * `notConfirmed` is the caller's line when the sign-in cannot be judged as
 * its person's.
 */
export async function resolveSignInTeam(
  team: string,
  notConfirmed: () => CliError,
): Promise<{
  /** The person the command acts as: the user whose list names the team. */
  readonly userId: string;
  readonly team: SignInEnvironment;
}> {
  const selector = teamSlugFromSelector(team);
  const signedIn = await readSignInEnvironments(notConfirmed);
  const teams = signedIn.environments.filter(
    (environment) => environment.ownerKind === "organization",
  );
  const exactMatches = teams.filter(
    (environment) => environment.environmentId === selector,
  );
  const matches =
    exactMatches.length > 0
      ? exactMatches
      : teams.filter((environment) => environment.label === selector);
  if (matches.length !== 1) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message: NOT_A_TEAM_YOU_BELONG_TO,
      details: null,
      exitCode: 1,
    });
  }
  return { userId: signedIn.userId, team: matches[0] };
}

function teamTransferNotConfirmed(): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message:
      "The team transfer could not be confirmed. Check this computer in the app before trying again.",
    details: null,
    exitCode: 1,
  });
}

function teamNotGiven(team: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_NOT_GIVEN,
    message: `This computer was not given to ${team}. Run the command again.`,
    details: null,
    exitCode: 1,
  });
}

/** How long a give keeps re-reading an owner directory that does not answer. */
const GIVE_OWNER_READ_BUDGET_MS = 30_000;

/** The give reads its plan at `@2.0`; a host below it is refused at its first call. */
const MOVE_PLAN_FLOOR = {
  method: "environment.move.plan",
  version: { major: 2, minor: 0 },
} as const;

/** The one team transfer used by host use, install --team and ensure --team. */
export async function useInstalledHostTeam(
  team: string,
  progress: CommandContext["progress"],
): Promise<EnvironmentHostBinding> {
  const startedAt = Date.now();
  const dispatch = {
    ...PLAIN_DISPATCH,
    requiredHostMethodVersion: MOVE_PLAN_FLOOR,
  };
  const { userId, team: target } = await resolveSignInTeam(
    team,
    ownershipUnconfirmedCliError,
  );
  // Every line about this give names the team as the sign-in does, by the
  // slug the person typed. The server labels the team's environment with the
  // same slug, so a computer answering from an older saved copy cannot make
  // the served line and the still-recovering line differ.
  const named = (binding: EnvironmentHostBinding): EnvironmentHostBinding => ({
    ...binding,
    environment: { ...binding.environment, label: target.label },
  });
  const endpoint = await resolveEndpoint();
  const auth = await resolveHostAuth("required");
  if (auth === null) {
    throw cliError({
      code: CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
      message: "Sign in with `traycer login`, then run the command again.",
      details: null,
      exitCode: 1,
    });
  }
  // Only the person whose list named the team acts here.
  const directory = await sendAs(
    userId,
    auth,
    (token) =>
      readHostOwnershipViaHttp(auth.authnBaseUrl, token, endpoint.hostId),
    ownershipUnconfirmedCliError,
  );
  if (directory.kind === "not-found") {
    // Only a read that names the computer finds a team's computer for the
    // account that gave it once that team has removed the account.
    const claimable = await sendAs(
      userId,
      auth,
      (token) =>
        readClaimableHostOwnershipViaHttp(
          auth.authnBaseUrl,
          token,
          endpoint.hostId,
        ),
      ownershipUnconfirmedCliError,
    );
    if (
      claimable.kind === "ok" &&
      claimable.host.owner.kind === "team" &&
      claimable.host.owner.id !== target.ownerId
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_IN_ANOTHER_TEAM,
        message:
          "This computer belongs to another team. Run `traycer host claim` to take it back, then give it again.",
        details: null,
        exitCode: 1,
      });
    }
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "This computer is not registered to you. Run `traycer login` as its owner.",
      details: null,
      exitCode: 1,
    });
  }
  const host = directory.kind === "ok" ? directory.host : undefined;
  if (host === undefined) throw ownershipUnconfirmedCliError();
  if (host.kind === "sandbox") {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_IS_SANDBOX,
      message:
        "Run this command on the computer you want to add, rather than a sandbox.",
      details: null,
      exitCode: 1,
    });
  }
  if (host.owner.kind === "team") {
    if (host.owner.id === target.ownerId) {
      const give: GiveInFlight = {
        hostId: endpoint.hostId,
        auth,
        target,
        generation: host.sharingGeneration,
        startedAt,
        // The read above named the team; with a generation it named this give.
        cloudConfirmed: host.sharingGeneration !== null,
        refused: false,
      };
      // No answer obtained after the sign-in changed counts, that read's too.
      if (giveSignInToken(give) === null) throw ownershipUnconfirmedCliError();
      let current: EnvironmentHostReadResponseV11 | null = null;
      try {
        current = await callHostRpcAtResolvedEndpoint(
          "environment.host.read",
          {},
          endpoint,
          auth,
          dispatch,
        );
      } catch {
        // The owner has moved, but its process may still be restarting.
      }
      if (giveSignInToken(give) === null)
        return named(await settleGive(give, null));
      // The computer already at a later tenure than the row named.
      if (
        current !== null &&
        isLater(current.sharingGeneration, give.generation)
      )
        throw teamTransferNotConfirmed();
      if (
        current?.explicit &&
        current.environment.environmentId === target.environmentId &&
        generationsAgree(current.sharingGeneration, give.generation)
      )
        return named(await settleGive(give, current));
      return named(
        await settleGive(give, await awaitGivenBinding(give, null, null)),
      );
    }
    throw cliError({
      code: CLI_ERROR_CODES.HOST_IN_ANOTHER_TEAM,
      message:
        "Claim this computer from its current team before adding it to another.",
      details: null,
      exitCode: 1,
    });
  }
  // The computer is the person's own: the give is what would add it.
  if (await seatIsViewers(userId, auth, target))
    throw viewerCannotAddComputer();
  const moveTarget: EnvironmentOperationTarget = {
    kind: "team",
    environmentId: target.environmentId,
    teamId: target.ownerId,
  };
  // Read only for its hash and its disclosure, before anything is printed.
  const plan = await toAgentCliError(
    callHostRpcAtResolvedEndpoint(
      "environment.move.plan",
      { target: moveTarget, personal: null },
      endpoint,
      auth,
      dispatch,
    ),
  );
  // Lines this CLI does not print are never accepted. Unreachable today: a
  // host that serves `plan@2.0` stages disclosure version 2 for a team.
  if (plan.disclosureVersion !== TEAM_TRANSFER_DISCLOSURE_VERSION) {
    throw teamTransferNotConfirmed();
  }
  // The computer counts its own owner's chats; the environment named is the
  // team the give is into.
  const runningChats = runningChatsLine(
    await readRunningChatCount(endpoint, auth, target.environmentId),
  );
  const disclosure =
    runningChats === null
      ? TEAM_TRANSFER_DISCLOSURE
      : [...TEAM_TRANSFER_DISCLOSURE, runningChats];
  for (const message of disclosure) {
    progress({
      stage: "host-team",
      message,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
  }
  // A Local computer has no environment binding to read before its transfer.
  progress({
    stage: "host-team",
    message: `Restarting Traycer on this computer to run as ${target.label}…`,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  });
  return named(
    await giveInstalledHostToTeam(
      endpoint,
      auth,
      target,
      moveTarget,
      plan.planHash,
      startedAt,
    ),
  );
}

/** A give once the computer was asked to move, or was found already moved. */
interface GiveInFlight {
  readonly hostId: string;
  /** The sign-in the give began with. */
  readonly auth: HostAuth;
  readonly target: SignInEnvironment;
  /** The generation this give is at, once the computer or the directory named it. */
  generation: number | null;
  readonly startedAt: number;
  /** Whether a directory answer named the team at exactly `generation`. */
  cloudConfirmed: boolean;
  /** Whether the computer answered that this give needs a person or is gone. */
  refused: boolean;
}

function isLater(seen: number | null, own: number | null): boolean {
  return seen !== null && own !== null && seen > own;
}

function notPast(seen: number | null, own: number | null): boolean {
  return seen !== null && own !== null && seen <= own;
}

/**
 * The stored token of the person the give began as; null once another
 * account's sign-in, or none, is stored. A token that person's sign-in was
 * refreshed to is still theirs.
 */
function giveSignInToken(give: GiveInFlight): string | null {
  const stored = storedSignIn();
  return stored !== null && stored.userId === give.auth.userId
    ? stored.token
    : null;
}

/** The team at exactly this give's generation: a later give is never taken for it. */
function namesTheGive(
  give: GiveInFlight,
  answer: HostOwnershipResult,
): boolean {
  return (
    answer.kind === "ok" &&
    answer.host.owner.kind === "team" &&
    answer.host.owner.id === give.target.ownerId &&
    give.generation !== null &&
    answer.host.sharingGeneration === give.generation
  );
}

/**
 * A give the computer refused, and a directory that answered with an owner
 * other than the team at a named generation not past this give's: the give
 * did not land. None of these says this give's outcome: a row past the give's
 * generation has changed hands since (a give that landed and a claim that
 * returned it leave one), a row with no generation cannot be told from that
 * one, a row naming the team at another generation is the team's by another
 * give, and a directory that does not list the computer names no owner.
 */
function refusedAndNotTheTeams(
  give: GiveInFlight,
  answer: HostOwnershipResult,
): boolean {
  return (
    give.refused &&
    answer.kind === "ok" &&
    !(
      answer.host.owner.kind === "team" &&
      answer.host.owner.id === give.target.ownerId
    ) &&
    notPast(answer.host.sharingGeneration, give.generation)
  );
}

/** No one read outlasts the shared read's own wait. */
const GIVE_OWNER_READ_TIMEOUT_MS = 10_000;

/**
 * One unreachable directory read does not fail a give the cloud may have
 * taken: it is read again until it answers, the sign-in changes, a stop or
 * uninstall ends a confirmed give's re-reads, or the budget runs out. No
 * read is started after the budget, and none is given longer than is left.
 */
async function readGiveOwner(
  give: GiveInFlight,
  token: string,
): Promise<HostOwnershipResult> {
  const deadlineAt = Date.now() + GIVE_OWNER_READ_BUDGET_MS;
  const read = (bearer: string): Promise<HostOwnershipResult> =>
    readHostOwnershipWithin(
      give.auth.authnBaseUrl,
      bearer,
      give.hostId,
      Math.max(
        1,
        Math.min(GIVE_OWNER_READ_TIMEOUT_MS, deadlineAt - Date.now()),
      ),
    );
  let answer = await read(token);
  while (answer.kind === "network-error") {
    if (give.cloudConfirmed && (await giveStoppedSince(give.startedAt))) break;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) break;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(250, remainingMs)),
    );
    const current = giveSignInToken(give);
    if (current === null || Date.now() >= deadlineAt) break;
    answer = await read(current);
  }
  return answer;
}

/**
 * How a give ends on what its answers established, with no directory answer
 * about this computer to go on. Served: the computer answered as the team's,
 * and either it named this give's exact generation or the cloud did. Still
 * recovering: only the cloud named this give. Otherwise the transfer line.
 */
function endOnEstablished(
  give: GiveInFlight,
  binding: EnvironmentHostReadResponseV11 | null,
): EnvironmentHostReadResponseV11 {
  if (
    binding !== null &&
    (give.cloudConfirmed ||
      (give.generation !== null &&
        binding.sharingGeneration === give.generation))
  )
    return binding;
  // The cloud took this give and the computer is not back within the wait.
  if (give.cloudConfirmed) throw new TeamGivePending(give.target.label);
  throw teamTransferNotConfirmed();
}

/**
 * How a give ends once the wait for its computer is over: `binding` is the
 * computer answering as the team's, null when it did not within the wait.
 */
async function settleGive(
  give: GiveInFlight,
  binding: EnvironmentHostReadResponseV11 | null,
): Promise<EnvironmentHostReadResponseV11> {
  const token = giveSignInToken(give);
  const answer = token === null ? null : await readGiveOwner(give, token);
  // A sign-in change ends the give's waiting and no read made after it
  // counts. A directory that does not answer, or refuses the sign-in, says
  // nothing about this computer either.
  if (
    answer === null ||
    giveSignInToken(give) === null ||
    answer.kind === "network-error" ||
    answer.kind === "unauthorized"
  )
    return endOnEstablished(give, binding);
  if (binding === null) {
    give.cloudConfirmed = namesTheGive(give, answer);
    if (refusedAndNotTheTeams(give, answer))
      throw teamNotGiven(give.target.label);
    return endOnEstablished(give, null);
  }
  if (
    answer.kind !== "ok" ||
    answer.host.owner.kind !== "team" ||
    answer.host.owner.id !== give.target.ownerId ||
    !generationsAgree(answer.host.sharingGeneration, give.generation) ||
    !generationsAgree(answer.host.sharingGeneration, binding.sharingGeneration)
  )
    throw teamTransferNotConfirmed();
  return binding;
}

/**
 * The typed command is the person's acceptance: the computer stages the give, the
 * acceptance is recorded at authn on this sign-in, and the computer moves and restarts.
 */
async function giveInstalledHostToTeam(
  endpoint: HostTransportEndpoint,
  auth: HostAuth,
  target: SignInEnvironment,
  moveTarget: EnvironmentOperationTarget,
  planHash: string,
  startedAt: number,
): Promise<EnvironmentHostBinding> {
  const { cloud, signInRefusal } = createCliEnvironmentCloud(auth, false);
  const give: GiveInFlight = {
    hostId: endpoint.hostId,
    auth,
    target,
    generation: null,
    startedAt,
    cloudConfirmed: false,
    refused: false,
  };
  // Read before anything is sent: the computer restarts as soon as it has
  // taken the give.
  const givenTo = await readHostPidMetadata(config.environment);
  // The computer can start the move and restart before `start`'s reply is
  // sent; the staged attempt is then followed on the status instead.
  const sent: {
    attemptId: string | null;
    /** `none`: not sent, or failed in a way that is not a lost reply. */
    start:
      | { readonly kind: "none" | "lost" }
      | {
          readonly kind: "answered";
          readonly outcome: EnvironmentMoveOutcomeAnswer;
        };
  } = { attemptId: null, start: { kind: "none" } };
  const host: EnvironmentMoveHost = {
    stage: async (request) => {
      const staged = await callHostRpcAtResolvedEndpoint(
        "environment.move.stage",
        request,
        endpoint,
        auth,
        PLAIN_DISPATCH,
      );
      sent.attemptId = staged.evidence.attemptId;
      give.generation = staged.evidence.sharingGeneration + 1;
      return staged;
    },
    start: async (request) => {
      try {
        const outcome = await callHostRpcAtResolvedEndpoint(
          "environment.move.start",
          request,
          endpoint,
          auth,
          PLAIN_DISPATCH,
        );
        sent.start = { kind: "answered", outcome };
        return outcome;
      } catch (error) {
        sent.start = { kind: mayHaveReachedHost(error) ? "lost" : "none" };
        throw error;
      }
    },
  };
  let attemptId: string | null;
  try {
    // A give saves nothing of this computer's into the team before it is accepted.
    const result = await runEnvironmentMove(
      host,
      cloud,
      {
        hostId: endpoint.hostId,
        target: moveTarget,
        planHash,
        keyChoices: [],
        personal: null,
        savesExecutables: false,
      },
      async () => undefined,
    );
    // The move flow reports a refreshed token as a changed sign-in. For the
    // same person it is not one: what the start did stands.
    const refreshedOnly =
      result.kind === "sign_in_changed" && giveSignInToken(give) !== null;
    if (refreshedOnly && sent.start.kind === "lost")
      throw new Error("environment.move.start: reply lost");
    const outcome =
      result.kind === "started"
        ? result.outcome
        : refreshedOnly && sent.start.kind === "answered"
          ? sent.start.outcome
          : null;
    if (outcome === null) throw teamTransferNotConfirmed();
    if (outcome.state === "needs_person" || outcome.state === "not_found") {
      give.refused = true;
      // The line of a directory that does not answer; one that answers
      // decides below.
      throw teamTransferNotConfirmed();
    }
    attemptId = outcome.attemptId;
  } catch (error) {
    if (sent.attemptId === null) {
      if (error instanceof CliError) throw error;
      if (error instanceof EnvironmentCloudError)
        throw acceptanceFailure(error, signInRefusal() === "rejected");
      throw hostRpcToCliError(error);
    }
    const token = giveSignInToken(give);
    // A start the computer answered ends the command on this read, so an
    // unreachable directory is read through its budget. After a lost reply
    // the read that follows the wait decides.
    const answer =
      token === null
        ? null
        : sent.start.kind === "answered"
          ? await readGiveOwner(give, token)
          : await readHostOwnershipViaHttp(
              auth.authnBaseUrl,
              token,
              endpoint.hostId,
            );
    // No answer obtained after the sign-in changed counts.
    const checked = giveSignInToken(give) === null ? null : answer;
    give.cloudConfirmed = checked !== null && namesTheGive(give, checked);
    if (!give.cloudConfirmed) {
      if (checked !== null && refusedAndNotTheTeams(give, checked))
        throw teamNotGiven(target.label);
      if (error instanceof CliError) throw error;
      if (error instanceof EnvironmentCloudError)
        throw acceptanceFailure(error, signInRefusal() === "rejected");
      if (sent.start.kind !== "lost") throw hostRpcToCliError(error);
      // A row already at a later tenure: the wait cannot confirm this give.
      if (
        checked?.kind === "ok" &&
        isLater(checked.host.sharingGeneration, give.generation)
      )
        throw teamTransferNotConfirmed();
    }
    attemptId = sent.attemptId;
  }
  return settleGive(give, await awaitGivenBinding(give, attemptId, givenTo));
}

/** A sign-in rejected after the one refresh is the rejected-credential line; any other failure the transfer line. */
function acceptanceFailure(
  error: EnvironmentCloudError,
  signInRejected: boolean,
): CliError {
  if (error.kind === "unauthorized" && signInRejected)
    return storedCredentialRejectedCliError();
  return teamTransferNotConfirmed();
}

/**
 * Across the restart, on the health probe's budget (each try rereads the pid record),
 * until the computer is in the team's environment. `move` ends the wait early
 * when the attempt needs a person, and a sign-in change ends it: no answer
 * obtained after one counts. Null then, or when the budget runs out.
 *
 * `givenTo` is the process record read before a new give was sent, null for a
 * give found already made. The computer never changes owner in place, so the
 * process that record names is not the team's: what it answers about its
 * binding is what it held before the give, and it is not asked. Every other
 * process is. With no record read, or one naming another computer, nothing
 * tells the process the give was sent to from the one that replaces it (a
 * computer on a fixed port keeps its address across the restart), so
 * whichever process is published is asked.
 */
async function awaitGivenBinding(
  give: GiveInFlight,
  attemptId: string | null,
  givenTo: HostPidMetadata | null,
): Promise<EnvironmentHostReadResponseV11 | null> {
  const { hostId, auth, target } = give;
  const settled: {
    binding: EnvironmentHostReadResponseV11 | null;
    ended: boolean;
    superseded: boolean;
  } = { binding: null, ended: false, superseded: false };
  const health = await probeHostHealth({
    environment: config.environment,
    checkProcessAlive: null,
    checkTcpReachable: null,
    checkReadiness: async (metadata, remainingMs) => {
      if (giveSignInToken(give) === null) {
        settled.ended = true;
        return true;
      }
      if (metadata.hostId !== hostId || remainingMs <= 0) return false;
      const restarted = { hostId, websocketUrl: metadata.websocketUrl };
      const bounded = {
        ...PLAIN_DISPATCH,
        signal: AbortSignal.timeout(remainingMs),
        responseTimeoutMs: Math.min(2_000, remainingMs),
      };
      try {
        if (attemptId !== null) {
          const { move } = await callHostRpcAtResolvedEndpoint(
            "environment.status",
            {},
            restarted,
            auth,
            bounded,
          );
          if (move?.attemptId === attemptId && move.state === "needs_person") {
            give.refused = true;
            settled.ended = true;
            return true;
          }
        }
        if (givenTo !== null && samePublishedHostProcess(givenTo, metadata))
          return false;
        const current = await callHostRpcAtResolvedEndpoint(
          "environment.host.read",
          {},
          restarted,
          auth,
          bounded,
        );
        if (giveSignInToken(give) === null) {
          settled.ended = true;
          return true;
        }
        if (isLater(current.sharingGeneration, give.generation)) {
          settled.superseded = true;
          return true;
        }
        if (
          !current.explicit ||
          current.environment.environmentId !== target.environmentId ||
          !generationsAgree(current.sharingGeneration, give.generation)
        )
          return false;
        settled.binding = current;
        return true;
      } catch {
        return false;
      }
    },
    totalBudgetMs: null,
    retryDelayMs: null,
  });
  if (settled.superseded) throw teamTransferNotConfirmed();
  if (!health.healthy || settled.ended) return null;
  return settled.binding;
}

export async function completeTeamInstall(
  team: string,
  session: TeamInstallAuthSession,
  progress: CommandContext["progress"],
): Promise<EnvironmentHostBinding> {
  // A give that is still recovering clears the temporary sign-in as a served
  // one does, and is rethrown after it.
  const give = await useInstalledHostTeam(team, progress).then(
    (binding) => ({ binding, pending: null }),
    (error: unknown) => {
      if (!(error instanceof TeamGivePending)) throw error;
      return { binding: null, pending: error };
    },
  );
  if (session.inlineSignIn !== null) {
    const { token } = session.inlineSignIn;
    const outcome = await runWithCliStore((store) =>
      withCommitRetry(() => store.signOutIfToken(token, null), null),
    );
    if (outcome.outcome !== "deleted" && outcome.outcome !== "superseded") {
      throw cliError({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message:
          "The computer was added to the team, but its temporary sign-in could not be cleared. Run `traycer logout` on this computer.",
        details: null,
        exitCode: 1,
      });
    }
  }
  if (give.pending !== null) throw give.pending;
  return give.binding;
}
