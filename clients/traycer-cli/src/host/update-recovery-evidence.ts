import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  AttemptRecoveryArtifactEvidence,
  AttemptRecoveryEvidence,
  AttemptRecoveryRunningEvidence,
} from "@traycer-clients/shared/host-update";
import type { HostStampPolicy } from "@traycer-clients/shared/host-update";
import { isValidHostVersion } from "@traycer-clients/shared/host-version/compare-host-versions";
import type { InstallGenerationIdentity } from "@traycer-clients/shared/host-version/install-generation";
import * as rpc from "@traycer/protocol/host-transport/remote/rpc-types";
import { isResponseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import { finalRefusalOf } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { isRefusalAfterRejectedSignIn } from "../internal/sign-in-rejection";
import { readHostInstallRecord } from "../manifest/host-install";
import {
  readHostStagedRecordAt,
  stageCountersignatureEligibility,
} from "../manifest/host-staged";
import { reportBoundedWait } from "../runner/bounded-wait-progress";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError } from "../runner/errors";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
  hostStagedRecordPath,
} from "../store/paths";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadata,
  type HostPidMetadata,
} from "./pid-metadata";

/**
 * Fixed diagnoses distinguish causes such as dead and recycled pids even
 * when they produce the same recovery evidence. Verification also uses
 * refusal diagnoses to decide when to stop polling.
 *
 * Every token is a fixed string chosen here. Nothing read from disk, no pid,
 * no path and no host-reported identity is interpolated into one, so a token
 * is always safe to render and to assert against.
 */
export type RunningEvidenceDiagnosis =
  | "pid-metadata-absent"
  | "pid-metadata-unreadable"
  | "pid-start-stamp-missing"
  /**
   * The record HAS a stamp this build cannot parse - a different thing to fix
   * than a missing one, and deliberately NOT eligible for Q1's version-only
   * fallback: something wrote a stamp, so its unreadability is not evidence
   * that none exists.
   */
  | "pid-start-stamp-unrecognized"
  /** The recorded websocket endpoint is not a valid local host URL. */
  | "pid-endpoint-invalid"
  | "host-process-dead"
  | "host-process-recycled"
  | "pid-identity-indeterminate"
  /** The host did not answer `host.status` at its recorded endpoint. */
  | "host-rpc-unreachable"
  /**
   * The host refused admission, possibly during the handshake. Until the
   * target first passes verification, allow for credential rotation by waiting
   * for two consecutive refusals. After that pass, refusals alone no longer
   * end the wait early. An unreachable host may be restarting.
   */
  | "host-refuses-authenticated-rpc"
  /**
   * The host refused this client's call and the refresh of this client's own
   * stored sign-in was rejected too, so the refusal is about the sign-in, not
   * the host. Durable like the refusal above, and it ends the leg the same way;
   * only the remedy differs.
   */
  | "sign-in-rejected"
  | "host-not-ready"
  | "host-version-disagrees-pid"
  | "host-restarted-during-probe"
  /** The host home this observation was asked for is not this environment's. */
  | "host-home-mismatch"
  /** The leg was classified; the evidence kind beside it is the answer. */
  | "classified";

/**
 * Compare lock-scoped fingerprints before writing recovery evidence.
 * Keep the comparison fingerprint with its paths, pids and hashes local.
 * The install and stage identities also feed the refreshed claim baseline.
 */
export interface AttemptRecoveryEvidenceObservation {
  readonly rpcStep?: string;
  readonly evidence: AttemptRecoveryEvidence;
  readonly fingerprint: string;
  /** Outside the evidence and fingerprint. Verify can report this token. */
  readonly runningDiagnosis: RunningEvidenceDiagnosis;
  /**
   * The host's OWN words for a refusal, when there was one; `null` otherwise.
   *
   * Deliberately not folded into the token above, which is a closed set of
   * fixed strings precisely so it is always safe to render and to assert
   * against. This is host-reported text, so it is carried separately and only
   * ever surfaces in an error's `details` - never in a token, never in the
   * fingerprint, and never in anything a decision reads.
   */
  readonly runningRefusal: string | null;
  /**
   * Report the actual comparison on a classified reading. Callers must copy it
   * rather than infer verification mode from policy. Unclassified readings
   * report false. Exclude this flag from evidence and fingerprints.
   */
  readonly identityCompared: boolean;
  /**
   * The install record's generation inputs exactly as this observation read
   * them, or `null` when no record could be read at all.
   *
   * Deliberately the encoder's OWN input shape rather than a pre-encoded
   * string: `encodeInstallGeneration` is the one producer every other writer
   * calls, and handing it the same four fields here is what makes a claim
   * baseline refreshed from this observation compare byte-equal with the
   * baseline an installer wrote.
   *
   * Populated from the install record as PARSED, independent of whether the
   * placed bytes attested - the same reading `readActivationState` performs.
   * A caller that needs attestation reads `evidence.installed`; the one
   * consumer today (the executor's recovery park) is reachable only behind a
   * `verified` installed leg.
   */
  readonly installIdentity: InstallGenerationIdentity | null;
  /**
   * The staged record's `stageId`, or `null` when nothing is staged (or the
   * stage record could not be read). The same value `resolveUpdatePlan`
   * carries as its plan identity's `stageFingerprint`.
   */
  readonly stageFingerprint: string | null;
}

/**
 * Collect recovery evidence under an already-held attempt capability. This
 * compatibility helper exposes only the pure algebra's facts; executor code
 * must use `observeAttemptRecoveryEvidence` so it can compare the decisive
 * proof again at the final recover-write boundary.
 */
export async function readAttemptRecoveryEvidence(
  environment: Environment,
  canonicalHostHomeDir: string,
): Promise<AttemptRecoveryEvidence> {
  // Always the STRONG rule. This helper exposes the pure algebra's facts and
  // has no target version to gate on, so it cannot make the Q1 decision; a
  // caller that needs the fallback calls `observeAttemptRecoveryEvidence`
  // directly and passes the policy its own target earned.
  return (
    await observeAttemptRecoveryEvidence(
      environment,
      canonicalHostHomeDir,
      "identity-required",
    )
  ).evidence;
}

/**
 * Read an attested install generation/placed-byte proof and an authenticated,
 * healthy exact-version host proof. Any missing attestation or inconsistent
 * snapshot is unreadable—not a weaker version of verified evidence.
 */
export async function observeAttemptRecoveryEvidence(
  environment: Environment,
  canonicalHostHomeDir: string,
  stampPolicy: HostStampPolicy,
): Promise<AttemptRecoveryEvidenceObservation> {
  if (resolve(hostHomeDir(environment)) !== resolve(canonicalHostHomeDir)) {
    return unreadableObservation();
  }
  const installed = await readInstalledObservation(environment);
  const staged = await readStagedObservation(environment);
  // The running leg is typed AGAINST the install record (D9), so the record
  // this observation already read is what classifies it - never a second
  // `install.json` read that could disagree with the installed leg beside it.
  // Report each running observation before its potentially long RPC wait.
  reportBoundedWait("reading the running host's state");
  const runningBefore = await readRunningObservation(
    environment,
    installed.runtime,
    stampPolicy,
  );
  // A host restart while collecting evidence is itself an ambiguity. Re-read
  // the live RPC/metadata proof rather than comparing just the release string.
  reportBoundedWait("reading the running host's state again");
  const runningAfter = await readRunningObservation(
    environment,
    installed.runtime,
    stampPolicy,
  );
  const flapped = runningBefore.fingerprint !== runningAfter.fingerprint;
  const running = flapped
    ? { kind: "unreadable" as const }
    : runningAfter.evidence;
  const evidence = {
    installed: installed.evidence,
    staged: staged.evidence,
    running,
  };
  return {
    evidence,
    rpcStep: runningAfter.rpcStep ?? runningBefore.rpcStep,
    runningDiagnosis: flapped
      ? "host-restarted-during-probe"
      : runningAfter.diagnosis,
    // A changed fingerprint invalidates the refusal and identity proof.
    // Keep refusal text only when it matches the diagnosis.
    runningRefusal: flapped ? null : runningAfter.refusal,
    identityCompared: flapped ? false : runningAfter.identityCompared,
    fingerprint: JSON.stringify({
      installed: installed.fingerprint,
      staged: staged.fingerprint,
      running:
        running.kind === "unreadable" ? "unreadable" : runningAfter.fingerprint,
    }),
    installIdentity: installed.identity,
    stageFingerprint: staged.stageFingerprint,
  };
}

export function sameAttemptRecoveryEvidenceObservation(
  a: AttemptRecoveryEvidenceObservation,
  b: AttemptRecoveryEvidenceObservation,
): boolean {
  return a.fingerprint === b.fingerprint;
}

type ArtifactObservation = {
  readonly evidence: AttemptRecoveryArtifactEvidence;
  readonly fingerprint: string;
};

/**
 * Classify the running host against the installed runtime stamp, falling
 * back to the catalog version if the stamp is absent.
 */
type InstalledRuntimeFacts = {
  readonly version: string;
  readonly runtimeVersion: string | null;
};

type InstalledObservation = ArtifactObservation & {
  readonly identity: InstallGenerationIdentity | null;
  readonly runtime: InstalledRuntimeFacts | null;
};

type StagedObservation = ArtifactObservation & {
  readonly stageFingerprint: string | null;
};

async function readInstalledObservation(
  environment: Environment,
): Promise<InstalledObservation> {
  let record;
  try {
    record = await readHostInstallRecord(environment);
  } catch {
    return withoutInstallIdentity(unreadableArtifact());
  }
  if (record === null) return withoutInstallIdentity(absentArtifact());
  // Read off the record as PARSED, before any attestation arm: these are the
  // identity facts (which archive, which runtime stamp), and every arm below
  // - verified, missing, unreadable - observed the same record.
  const identity: InstallGenerationIdentity = {
    installId: record.installId,
    installedAt: record.installedAt,
    archiveSha256: record.archiveSha256,
    version: record.version,
  };
  const runtime: InstalledRuntimeFacts = {
    version: record.version,
    runtimeVersion: record.runtimeVersion,
  };
  const identified = (
    observation: ArtifactObservation,
  ): InstalledObservation => ({ ...observation, identity, runtime });

  if (!containedPath(hostInstallDir(environment), record.executablePath)) {
    return identified(unreadableArtifact());
  }
  const placed = await placedFileFingerprint(record.executablePath);
  if (placed === null) {
    return identified({
      evidence: { kind: "missing", version: record.version },
      fingerprint: `missing:${record.version}`,
    });
  }
  if (placed === "unreadable") return identified(unreadableArtifact());
  if (
    record.installId === null ||
    record.archiveSha256 === null ||
    typeof record.executableSha256 !== "string" ||
    placed.sha256 !== record.executableSha256
  ) {
    return identified(unreadableArtifact());
  }
  // `install.json` is materialized in the promoted tree with the signed
  // artifact's generation. The executable's stable digest ties that durable
  // generation to exactly the bytes observed for this recovery decision.
  return identified({
    evidence: { kind: "verified", version: record.version },
    fingerprint: JSON.stringify({
      version: record.version,
      // A decision input for the running leg since D9, so a change to it has
      // to break the flap fingerprint even when the placed bytes are
      // untouched: `host stamp-runtime` rewrites exactly this field after a
      // first run, without moving a single byte of the executable.
      runtimeVersion: record.runtimeVersion,
      installId: record.installId,
      installedAt: record.installedAt,
      archiveSha256: record.archiveSha256,
      executableSha256: record.executableSha256,
      signatureVerifiedAt: record.signatureVerifiedAt,
      signatureKeyId: record.signatureKeyId,
      placed,
    }),
  });
}

function withoutInstallIdentity(
  observation: ArtifactObservation,
): InstalledObservation {
  return { ...observation, identity: null, runtime: null };
}

async function readStagedObservation(
  environment: Environment,
): Promise<StagedObservation> {
  let record;
  try {
    record = await readHostStagedRecordAt(hostStagedDir(environment));
  } catch {
    return withoutStageFingerprint(unreadableArtifact());
  }
  if (record === null) {
    const absent = await pathAbsentOrUnreadable(
      hostStagedRecordPath(environment),
    );
    return withoutStageFingerprint(
      absent ? absentArtifact() : unreadableArtifact(),
    );
  }
  const stagedDir = hostStagedDir(environment);
  const countersignature = await stageCountersignatureEligibility(
    stagedDir,
    record,
  );
  // A stage this build knows did not pass the ML-DSA check holds no usable
  // bytes, the reading `resolveUpdatePlan` takes too, so recovery goes on to
  // the installed leg or a fresh transfer instead of refusing on it.
  if (countersignature === "ineligible") {
    return withoutStageFingerprint(absentArtifact());
  }
  // Keep the record's stage id, if present, even when later checks fail.
  const stageFingerprint = record.stageId;
  const identified = (observation: ArtifactObservation): StagedObservation => ({
    ...observation,
    stageFingerprint,
  });
  if (countersignature === "unreadable") {
    return identified(unreadableArtifact());
  }
  const executablePath = join(stagedDir, record.executablePath);
  if (!containedPath(stagedDir, executablePath)) {
    return identified(unreadableArtifact());
  }
  const placed = await placedFileFingerprint(executablePath);
  if (placed === null) {
    return identified({
      evidence: { kind: "missing", version: record.version },
      fingerprint: `missing:${record.version}`,
    });
  }
  if (placed === "unreadable") return identified(unreadableArtifact());
  if (
    record.stageId === null ||
    record.archiveSha256 === null ||
    typeof record.executableSha256 !== "string" ||
    placed.sha256 !== record.executableSha256
  ) {
    return identified(unreadableArtifact());
  }
  return identified({
    evidence: { kind: "verified", version: record.version },
    fingerprint: JSON.stringify({
      version: record.version,
      stageId: record.stageId,
      archiveSha256: record.archiveSha256,
      executableSha256: record.executableSha256,
      signatureVerifiedAt: record.signatureVerifiedAt,
      signatureKeyId: record.signatureKeyId,
      placed,
    }),
  });
}

function withoutStageFingerprint(
  observation: ArtifactObservation,
): StagedObservation {
  return { ...observation, stageFingerprint: null };
}

type RunningObservation = {
  readonly rpcStep?: string;
  readonly evidence: AttemptRecoveryRunningEvidence;
  readonly fingerprint: string;
  readonly diagnosis: RunningEvidenceDiagnosis;
  readonly refusal: string | null;
  /**
   * A below-floor target with a stamp still gets checked. Report true only on
   * a classified read that used the stamp.
   */
  readonly identityCompared: boolean;
};

// No exception text or host-provided code leaves this classification.
function rpcFailureStep(error: unknown): string {
  const e = finalRefusalOf(error);
  if (e instanceof CliError && e.code === CLI_ERROR_CODES.AUTH_NO_CREDENTIALS)
    return "no-credentials";
  if (!(e instanceof rpc.HostRpcError)) return "unknown";
  if (rpc.isTargetAnswer(e) || e.doorRefusal) return "refused";
  const { message } = e;
  const sent = rpc.mayHaveReachedHost(e);
  if (isResponseTimeoutMessage(message))
    return sent ? "response-timeout" : "handshake-timeout";
  if (message.startsWith("WebSocket dial timed out")) return "connect-timeout";
  if (message.startsWith("WebSocket closed before open"))
    return "connect-failed";
  if (message.startsWith("WebSocket closed")) return "closed-after-connect";
  if (message.startsWith("Malformed host frame")) return "unreadable";
  if (!sent) return "transport-error";
  return e instanceof rpc.HostTransportFailureError
    ? "response-lost"
    : "unreadable";
}

async function readRunningObservation(
  environment: Environment,
  installed: InstalledRuntimeFacts | null,
  stampPolicy: HostStampPolicy,
): Promise<RunningObservation> {
  const metadata = await readHostPidMetadata(environment);
  if (metadata === null) {
    const absent = await pathAbsentOrUnreadable(
      hostPidMetadataPath(environment),
    );
    return absent
      ? absentRunning("pid-metadata-absent")
      : unreadableRunning("pid-metadata-unreadable");
  }
  // The Q1 fallback, and note what it is NOT: `version-only` does not turn the
  // identity comparison off, it authorises SKIPPING one that cannot be made.
  // A host that carries the stamp is identity-checked whatever the policy
  // says, so the weakening is exactly as wide as the absence that causes it.
  // That is also why a `0.0.0-local` target - which compares below any pinned
  // floor - keeps full verification in practice: a host built from current
  // source writes the stamp.
  const stamp = metadata.processStartIdentity;
  // Only proven absence permits version-only fallback. The decoder also
  // returns null for an unrecognised stamp. Fail closed for torn, tampered or
  // incompatible platform stamps under either policy.
  const stampProvenAbsent = metadata.processStartIdentityRead === "absent";
  if (
    stamp === null &&
    !(stampPolicy === "version-only" && stampProvenAbsent)
  ) {
    return unreadableRunning(
      metadata.processStartIdentityRead === "unrecognized"
        ? "pid-start-stamp-unrecognized"
        : "pid-start-stamp-missing",
    );
  }
  if (!isValidLocalHostWebsocketUrl(metadata.websocketUrl)) {
    return unreadableRunning("pid-endpoint-invalid");
  }
  if (stamp !== null) {
    const identity = await getPublishedProcessIdentityVerdict(
      metadata.pid,
      stamp,
    );
    // Dead and recycled pids both mean absence. Only the diagnosis differs.
    if (identity === "dead") return absentRunning("host-process-dead");
    if (identity === "mismatch") return absentRunning("host-process-recycled");
    if (identity !== "current") {
      return unreadableRunning("pid-identity-indeterminate");
    }
  }

  const hostRpc = await import("../internal/host-rpc");
  let status;
  try {
    status = await hostRpc.callHostUpdateRpcAtEndpoint(
      "host.status",
      {},
      {
        hostId: metadata.hostId,
        websocketUrl: metadata.websocketUrl,
        hostVersion: metadata.version,
      },
      null,
    );
  } catch (err) {
    // An RPC ERROR FRAME is the discriminator, and it is a strong one: to
    // produce one the host accepted the connection, completed the handshake,
    // decoded the request and chose a refusal. Nothing about that changes on
    // the next poll. Every other failure here - a refused dial, a timeout, a
    // close mid-flight - is consistent with a host that is still coming up,
    // which is what the verify budget is for.
    //
    // `UNAUTHORIZED` and `FORBIDDEN` only. A `WORKTREE_BUSY` or an
    // `E_INVALID_ARGUMENT` from this call would mean something has gone wrong
    // in a way that is not about admission, and shortening the budget is not
    // this arm's answer to that.
    //
    // A call the CLI's own gate ended on a rejected sign-in is no unreachable
    // host: the next poll repeats it. It is read from the gate's typed ending,
    // never from the error's words. Every other ending stays on the arm below.
    const ending = hostRpc.hostRpcGateEndingOf(err);
    if (ending?.kind === "sign-in-rejected")
      return refusedRunning(ending.kind, true);
    const refusal = authenticatedRefusalReason(err);
    return refusal === null
      ? {
          ...unreadableRunning("host-rpc-unreachable"),
          rpcStep: rpcFailureStep(err),
        }
      : refusedRunning(
          refusal,
          isRefusalAfterRejectedSignIn(finalRefusalOf(err)),
        );
  }
  if (!status.ready) return unreadableRunning("host-not-ready");
  if (status.hostVersion !== metadata.version) {
    return unreadableRunning("host-version-disagrees-pid");
  }

  // Bind the successful health response to the same pid-recorded process and
  // endpoint. A restart/recycled pid during the RPC is ambiguity, not proof.
  const after = await readHostPidMetadata(environment);
  if (!sameRunningMetadata(metadata, after)) {
    return unreadableRunning("host-restarted-during-probe");
  }
  if (stamp !== null) {
    const afterIdentity = await getPublishedProcessIdentityVerdict(
      metadata.pid,
      stamp,
    );
    if (afterIdentity !== "current") {
      return unreadableRunning("host-restarted-during-probe");
    }
  }
  // Without a stamp the RPC still checks readiness, endpoint and version, and
  // the home and before/after metadata checks still apply. Two null stamps
  // cannot expose pid reuse or a restart reproducing every recorded field,
  // even when a different host answers at the same endpoint.
  return {
    identityCompared: stamp !== null,
    diagnosis: "classified",
    refusal: null,
    evidence: classifyRunningIdentity(status.hostVersion, installed),
    fingerprint: JSON.stringify({
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      hostId: metadata.hostId,
      websocketUrl: metadata.websocketUrl,
      // The RAW identity the process reports about itself, kept under its
      // original key. Since D9 the evidence's `version` is no longer always
      // this string, so the fingerprint is the only place the raw identity
      // survives - and it must, or a host that swapped identities behind an
      // otherwise identical pid record would compare equal across the flap.
      version: status.hostVersion,
      // The install-record facts `classifyRunningIdentity` consumes. Without
      // them the classification could change between two observations while
      // the fingerprint stayed put, which is precisely what the flap
      // comparison exists to catch.
      installedVersion: installed === null ? null : installed.version,
      installedRuntimeVersion:
        installed === null ? null : installed.runtimeVersion,
    }),
  };
}

/**
 * Type a healthy host's self-reported identity against the install record
 * (plan D9).
 *
 * A process answering `host.status` proves it is running, not WHAT it is
 * running that this install record vouches for. Only two readings are a
 * catalog version:
 *
 *  - the identity equals what the record says its promoted binary reports
 *    (`runtimeVersion`, falling back to the catalog `version` for a record
 *    with no stamp yet) - so the record's own catalog version is running;
 *  - the identity is itself a plain catalog version OTHER than the record's -
 *    a different released build is running, which is today's reading and is
 *    the debt every activation arm already handles.
 *
 * Everything else is `foreign`: a staging identity that matches no record, or
 * the record's catalog version reported by a process while the record names a
 * DIFFERENT runtime stamp (the "C/R collision"). No shared equality accepts
 * `foreign`, so the seal, the commit and the executor's completion gate can
 * never mistake it for the target - and `decideAttemptRecovery` reads it as
 * activation debt, exactly as `readActivationState` already reads the same
 * disagreement.
 *
 * With NO install record there is nothing to vouch for an identity either
 * way, so the release-version policy alone decides - the same rule
 * `readActivationState` applies in its catalog-version domain.
 */
function classifyRunningIdentity(
  hostVersion: string,
  installed: InstalledRuntimeFacts | null,
): AttemptRecoveryRunningEvidence {
  if (installed === null) {
    return isValidHostVersion(hostVersion)
      ? { kind: "verified", version: hostVersion, owner: "host-home-bound" }
      : { kind: "foreign", runtimeIdentity: hostVersion };
  }
  const stamp = installed.runtimeVersion ?? installed.version;
  if (hostVersion === stamp) {
    return {
      kind: "verified",
      version: installed.version,
      owner: "host-home-bound",
    };
  }
  if (isValidHostVersion(hostVersion) && hostVersion !== installed.version) {
    return { kind: "verified", version: hostVersion, owner: "host-home-bound" };
  }
  return { kind: "foreign", runtimeIdentity: hostVersion };
}

function sameRunningMetadata(
  before: HostPidMetadata,
  after: HostPidMetadata | null,
): boolean {
  return (
    after !== null &&
    after.pid === before.pid &&
    after.processStartIdentity === before.processStartIdentity &&
    after.hostId === before.hostId &&
    after.websocketUrl === before.websocketUrl &&
    after.version === before.version
  );
}

async function placedFileFingerprint(
  path: string,
): Promise<
  { readonly bytes: number; readonly sha256: string } | null | "unreadable"
> {
  const noFollow =
    typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const nonBlock =
    typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;
  const noControllingTerminal =
    typeof constants.O_NOCTTY === "number" ? constants.O_NOCTTY : 0;
  // The type check and the read are one operation on one descriptor: no path
  // check comes before the open, so nothing can be swapped in between. A
  // non-regular file is opened but never read. O_NONBLOCK keeps a FIFO open
  // from waiting for a writer, and O_NOCTTY keeps a terminal device from
  // becoming this process's controlling terminal.
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | noFollow | nonBlock | noControllingTerminal,
    );
  } catch (error) {
    if (errorCode(error) !== "ENOENT") return "unreadable";
    // Without O_NOFOLLOW (Windows) the open follows a link, so ENOENT can mean
    // a link to nothing. Only a path with no entry at all is absent.
    return (await pathHasNoEntry(path)) ? null : "unreadable";
  }
  try {
    const before = await handle.stat();
    if (!before.isFile()) return "unreadable";
    const bytes = await handle.readFile();
    const after = await handle.stat();
    const pathStats = await lstat(path);
    if (
      !pathStats.isFile() ||
      !sameRegularFileIdentity(before, after) ||
      !sameRegularFileIdentity(before, pathStats) ||
      before.size !== after.size ||
      before.size !== pathStats.size
    ) {
      return "unreadable";
    }
    return {
      bytes: before.size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return "unreadable";
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function pathHasNoEntry(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
}

/**
 * As with the durable attempt record reader, zero inode/device values are not
 * positive same-object evidence on Windows. Recovery would rather refuse than
 * attest bytes through a descriptor it cannot bind to the canonical pathname.
 *
 * Treat zero ids as unreadable even on filesystems that routinely report them.
 */
function sameRegularFileIdentity(
  a: Pick<Stats, "dev" | "ino">,
  b: Pick<Stats, "dev" | "ino">,
): boolean {
  return (
    a.dev !== 0 &&
    a.ino !== 0 &&
    b.dev !== 0 &&
    b.ino !== 0 &&
    a.dev === b.dev &&
    a.ino === b.ino
  );
}

function absentArtifact(): ArtifactObservation {
  return { evidence: { kind: "absent" }, fingerprint: "absent" };
}

function unreadableArtifact(): ArtifactObservation {
  return { evidence: { kind: "unreadable" }, fingerprint: "unreadable" };
}

/**
 * Return the final UNAUTHORIZED or FORBIDDEN reason. Other HostRpcError codes
 * can describe local failures and do not count as admission refusals.
 */
function authenticatedRefusalReason(caught: unknown): string | null {
  // A refusal that ended a retry episode is still the host's refusal.
  const err = finalRefusalOf(caught);
  if (!(err instanceof rpc.HostRpcError)) return null;
  if (err.code !== "UNAUTHORIZED" && err.code !== "FORBIDDEN") return null;
  // Include the code for matching host logs. Cap host-supplied text here
  // before `writer.fail` persists it and `host.status.operation.error` sends
  // it to clients. Later runs and `host status` read the durable record.
  // Neither decoder limits message size, so the bound matters regardless of
  // what the GUI displays.
  const detail = err.message.slice(0, REFUSAL_REASON_MAX_CHARS);
  const suffix = err.message.length > REFUSAL_REASON_MAX_CHARS ? "..." : "";
  return `${err.code}: ${detail}${suffix}`;
}

/**
 * Allow headroom over typical 60-character refusals while bounding the host's
 * contribution to the durable message.
 */
const REFUSAL_REASON_MAX_CHARS = 200;

function absentRunning(
  diagnosis: RunningEvidenceDiagnosis,
): RunningObservation {
  return {
    evidence: { kind: "absent" },
    fingerprint: "absent",
    diagnosis,
    refusal: null,
    identityCompared: false,
  };
}

function unreadableRunning(
  diagnosis: RunningEvidenceDiagnosis,
): RunningObservation {
  return {
    evidence: { kind: "unreadable" },
    fingerprint: "unreadable",
    diagnosis,
    refusal: null,
    identityCompared: false,
  };
}

/**
 * The one unreadable reading that carries the host's own words with it (Q19).
 *
 * Separate from `unreadableRunning` rather than a parameter on it, so every
 * other refusal site keeps a `null` it cannot forget to pass and this one
 * cannot be reached without a reason to carry.
 */
function refusedRunning(
  reason: string,
  signInRejected: boolean,
): RunningObservation {
  return {
    evidence: { kind: "unreadable" },
    fingerprint: "unreadable",
    rpcStep: "refused",
    diagnosis: signInRejected
      ? "sign-in-rejected"
      : "host-refuses-authenticated-rpc",
    refusal: reason,
    identityCompared: false,
  };
}

function unreadableObservation(): AttemptRecoveryEvidenceObservation {
  return {
    evidence: {
      installed: { kind: "unreadable" },
      staged: { kind: "unreadable" },
      running: { kind: "unreadable" },
    },
    fingerprint: "unreadable",
    // The requested home differs from this environment's canonical home.
    runningDiagnosis: "host-home-mismatch",
    identityCompared: false,
    // Nothing was read, so there is no identity to report. A caller refreshing
    // a claim baseline from this observation carries the record's prior
    // baseline unchanged rather than inventing one.
    installIdentity: null,
    stageFingerprint: null,
    runningRefusal: null,
  };
}

async function pathAbsentOrUnreadable(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
}

function containedPath(directory: string, path: string): boolean {
  const resolvedDirectory = resolve(directory);
  const resolvedPath = resolve(path);
  const nested = relative(resolvedDirectory, resolvedPath);
  return nested.length > 0 && !nested.startsWith("..") && !isAbsolute(nested);
}

function errorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object") return null;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : null;
}
