import { readFile, rm } from "node:fs/promises";
import {
  isProcessStartIdentity,
  type ProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle";
import type { Environment } from "../runner/environment";
import { config } from "../config";
import { createCliLogger, errorFromUnknown } from "../logger";
import { isProcessAlive } from "../store/cli-lock";
import { hostPidMetadataPath } from "../store/paths";
import {
  matchLiveProcessStartIdentity,
  verifyProcessIdentityAsync,
} from "../store/process-identity";
import { isReadablePid } from "./pid-value";

// Mirror of the writer contract owned by the host (the external
// Traycer Host). Read by string path so
// the CLI keeps zero imports on the host package. Tolerate unknown legacy
// keys (e.g. the removed `httpUrl` field) by parsing as a wider record and
// projecting only the keys we need.
export interface HostPidMetadata {
  readonly pid: number;
  readonly hostId: string;
  readonly version: string;
  readonly websocketUrl: string;
  readonly startedAt: string;
  /**
   * The publishing process's kernel-recorded creation stamp, `null` when this
   * pid.json predates the field. Absence is "cannot compare identity" and
   * must never be read as a mismatch.
   */
  readonly processStartIdentity: ProcessStartIdentity | null;
  /**
   * WHY {@link processStartIdentity} is what it is - three states where that
   * field has two (cold review C, V1).
   *
   * The stamp collapses "the key was absent" and "the key was present and did
   * not parse" into one `null`. That was harmless while `null` had a single
   * consequence: both failed closed as `pid-start-stamp-missing`. Q1 gave
   * `null` a SECOND meaning - "this run may skip the identity comparison" -
   * and the collapse became load-bearing, because a TAMPERED or torn stamp
   * would then earn the fallback exactly as a genuinely old host does.
   *
   * So the reason is recorded beside the value rather than replacing it. A
   * three-valued `processStartIdentity` would say this more directly and is
   * the better shape in the abstract, but that field has ~60 readers across
   * the CLI, the shared lock and Desktop, none of which need the distinction;
   * this is additive and every existing reader keeps its two-valued view.
   *
   * `unrecognized` is also the state a PLATFORM disagreement produces - the
   * stamp is platform-tagged, so a token this build does not recognize reads
   * identically to no token at all - which is the case the fleet's floor
   * derivation has to be able to see in the field.
   *
   * Mirrors {@link decodeLayer0Record}'s three-valued contract in this same
   * file, and for the same reason: present-and-unexpected must never read as
   * healthy.
   */
  readonly processStartIdentityRead: "present" | "absent" | "unrecognized";
  /**
   * The host's Layer 0 single-writer (I1) verdict, `null` when this pid.json
   * carries none. Absence is "not recorded" - every file written before the
   * field shipped lacks it - and must never be read as "guaranteed".
   */
  readonly layer0: HostLayer0Record | null;
  /**
   * The SLOT home's Layer 0 verdict, present only on a dev identity-pool
   * host, which takes TWO locks - slot home and identity home - where every
   * other host takes one.
   *
   * `null` on every ordinary host and on every pid.json written before the
   * field shipped. Absence is "there was no second lock, or it was not
   * recorded" and, exactly like {@link layer0}, must never be read as
   * "guaranteed": until the host started writing this, a slot lock that
   * degraded WITHOUT holding was discarded before any record existed, so
   * {@link layer0}'s clean `acquired` was the only thing published and it
   * described the other home.
   */
  readonly layer0Slot: HostLayer0Record | null;
}

/**
 * Mirror of the host's `HostLayer0Record`. A host that could not take the
 * single-writer lock starts anyway (refusing would trade a rare corruption for
 * a routine outage) and records why, because nothing else it writes survives:
 * the framed status pipe usually has no reader, and the stderr line falls out
 * of the log tail the support attachment captures.
 *
 * `unrecognized` exists so a CLI older than its host reports "I cannot confirm
 * the guarantee" rather than dropping the record and reporting nothing, which
 * is the same silence the field was added to remove.
 */
export type HostLayer0Record =
  | { readonly status: "acquired"; readonly attemptId: string }
  | {
      readonly status: "degraded";
      readonly attemptId: string;
      /**
       * Display form of the host's cause. String causes pass through verbatim;
       * the structured `os-error` cause is JSON-rendered rather than dropped,
       * so an unfamiliar shape still reaches the report.
       */
      readonly cause: string;
      readonly evidence: string;
    }
  | { readonly status: "unrecognized"; readonly raw: string };

/**
 * The pid.json read with absence kept apart from failure. `readHostPidMetadata`
 * folds both into `null`, which is right for discovery ("no host to talk to
 * either way") and wrong for a gate that must fail closed: a torn or
 * momentarily unreadable record is not evidence that no host is running.
 */
export type HostPidMetadataEvidence =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "read"; readonly metadata: HostPidMetadata };

export function samePublishedHostProcess(
  expected: HostPidMetadata,
  current: HostPidMetadata,
): boolean {
  return (
    current.pid === expected.pid &&
    current.processStartIdentity === expected.processStartIdentity &&
    current.startedAt === expected.startedAt &&
    current.hostId === expected.hostId &&
    current.websocketUrl === expected.websocketUrl
  );
}

export async function readHostPidMetadata(
  environment: Environment | undefined,
): Promise<HostPidMetadata | null> {
  const evidence = await readHostPidMetadataEvidence(environment);
  return evidence.kind === "read" ? evidence.metadata : null;
}

/**
 * Whether the process `pid.json` names is PROVABLY not the host that
 * published it: the pid no longer runs, or it runs another process than the
 * one whose creation stamp the record carries (a crashed host's pid recycled
 * onto an unrelated process). The plain liveness check alone answered
 * "running" for that impostor at every reader - `host status`, doctor's
 * stale-pid verdict, every platform's `service status`, the restart busy
 * check, RPC endpoint resolution, the cooperative shutdown and the log
 * rotation guard - and each then acted on a dead host's endpoint as if it
 * were live.
 *
 * Positive evidence only, the same reading `readActivationState` takes:
 * a record without a stamp (written before the field), a stamp this
 * platform cannot read back, and a probe that could not answer all keep the
 * record - `false` here means "not proven gone", never "proven alive".
 * `EPERM` is alive (only an existing process refuses a signal). The stamp is
 * compared only for a live pid with a stamp on record, so an old record
 * costs exactly the liveness syscall it always did; a stamped one adds the
 * platform's creation-stamp read (a `ps` / PowerShell spawn on macOS and
 * Windows), synchronous like the liveness check it extends - fine for a
 * one-shot CLI command. A caller that lives on - the host supervisor, whose
 * lifecycle teardown and per-spawn log-rotation guard both ask this - takes
 * {@link publishedHostProcessGoneAsync}.
 */
export function publishedHostProcessGone(metadata: HostPidMetadata): boolean {
  if (!isProcessAlive(metadata.pid)) return true;
  if (!isProcessStartIdentity(metadata.processStartIdentity)) return false;
  return (
    matchLiveProcessStartIdentity(
      metadata.pid,
      metadata.processStartIdentity,
    ) === "different"
  );
}

/**
 * {@link publishedHostProcessGone} without blocking the event loop: the same
 * verdict - gone when the pid is dead, or runs another process than the
 * recorded creation stamp names - from the async liveness and stamp reads.
 * For a caller that lives on, where the synchronous form's `tasklist` and
 * PowerShell spawns (seconds each on a loaded Windows machine) would freeze
 * every timer and child-process event the process owns: the host
 * supervisor asks this of its own host, from its lifecycle teardown and
 * from the log-rotation guard on every spawn.
 */
export async function publishedHostProcessGoneAsync(
  metadata: HostPidMetadata,
): Promise<boolean> {
  const verdict = await verifyProcessIdentityAsync({
    pid: metadata.pid,
    startedAtMs: null,
    startIdentity: isProcessStartIdentity(metadata.processStartIdentity)
      ? metadata.processStartIdentity
      : null,
  });
  return verdict === "dead" || verdict === "alive-different";
}

export async function readHostPidMetadataEvidence(
  environment: Environment | undefined,
): Promise<HostPidMetadataEvidence> {
  return readHostPidMetadataEvidenceAt(
    hostPidMetadataPath(environment),
    environment ?? config.environment,
  );
}

/**
 * The same read against an EXPLICIT record path, for the one reader that has
 * to account for a host home other than its own: the swap quiescence check
 * walks every dev run slot's record before a swap (`swap-quiescence.ts`).
 * `logEnvironment` only names the environment in the log lines; it resolves
 * no path.
 */
export async function readHostPidMetadataEvidenceAt(
  path: string,
  logEnvironment: Environment,
): Promise<HostPidMetadataEvidence> {
  const logger = createCliLogger(logEnvironment);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    const code = readErrorCode(err);
    if (code === "ENOENT") return { kind: "absent" };
    logger.debug("Host pid metadata read failed", {
      environment: logEnvironment,
      errorName: errorFromUnknown(err).name,
      errorCode: code,
    });
    return { kind: "unreadable", cause: `read failed (${code ?? "unknown"})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn("Host pid metadata JSON parse failed", { kind: "error" });
    logger.debug("Host pid metadata JSON parse failed", {
      environment: logEnvironment,
      errorName: errorFromUnknown(err).name,
      errorMessage: errorFromUnknown(err).message,
    });
    return { kind: "unreadable", cause: "not valid JSON" };
  }
  if (parsed === null || typeof parsed !== "object") {
    logger.warn("Host pid metadata rejected non-object payload", {
      environment: logEnvironment,
    });
    return { kind: "unreadable", cause: "not a JSON object" };
  }
  const obj = parsed as Record<string, unknown>;
  if (!hasHostPidCore(obj)) {
    logger.warn("Host pid metadata rejected malformed payload", {
      environment: logEnvironment,
      hasPid: isReadablePid(obj.pid),
      hasHostId: typeof obj.hostId === "string",
      hasVersion: typeof obj.version === "string",
      hasWebsocketUrl: typeof obj.websocketUrl === "string",
      hasStartedAt: typeof obj.startedAt === "string",
    });
    return {
      kind: "unreadable",
      cause: "malformed record (required fields missing)",
    };
  }
  logger.debug("Host pid metadata read completed", {
    environment: logEnvironment,
    hostId: obj.hostId,
    pid: obj.pid,
    version: obj.version,
  });
  return {
    kind: "read",
    metadata: {
      pid: obj.pid,
      hostId: obj.hostId,
      version: obj.version,
      websocketUrl: obj.websocketUrl,
      startedAt: obj.startedAt,
      processStartIdentity: isProcessStartIdentity(obj.processStartIdentity)
        ? obj.processStartIdentity
        : null,
      // Derived in the same breath as the value above, deliberately: two
      // expressions that could disagree about one field is the drift this
      // field exists to prevent, not to create.
      processStartIdentityRead: isProcessStartIdentity(obj.processStartIdentity)
        ? "present"
        : obj.processStartIdentity === undefined ||
            obj.processStartIdentity === null
          ? "absent"
          : "unrecognized",
      layer0: decodeLayer0Record(obj.layer0),
      // Same decoder, same fail-open-on-shape contract. An old record simply
      // has no such key and decodes to `null`.
      layer0Slot: decodeLayer0Record(obj.layer0Slot),
    },
  };
}

function hasHostPidCore(
  obj: Record<string, unknown>,
): obj is Record<string, unknown> &
  Pick<
    HostPidMetadata,
    "pid" | "hostId" | "version" | "websocketUrl" | "startedAt"
  > {
  return (
    isReadablePid(obj.pid) &&
    typeof obj.hostId === "string" &&
    typeof obj.version === "string" &&
    typeof obj.websocketUrl === "string" &&
    typeof obj.startedAt === "string"
  );
}

export function parseHostPidIdentity(
  value: unknown,
): { pid: number; identity: ProcessStartIdentity | null } | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return !hasHostPidCore(record)
    ? null
    : {
        pid: record.pid,
        identity: isProcessStartIdentity(record.processStartIdentity)
          ? record.processStartIdentity
          : null,
      };
}

/**
 * Additive and fail-open on shape: a malformed record must not make the whole
 * pid.json unreadable (that would cost the user host discovery over a
 * diagnostic field), but it must not read as healthy either - hence
 * `unrecognized` rather than `null` for anything present and unexpected.
 */
export function decodeLayer0Record(value: unknown): HostLayer0Record | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return { status: "unrecognized", raw: JSON.stringify(value) };
  }
  const record = value as Record<string, unknown>;
  const attemptId =
    typeof record.attemptId === "string" ? record.attemptId : "";
  if (record.status === "acquired" && attemptId.length > 0) {
    return { status: "acquired", attemptId };
  }
  if (record.status === "degraded" && attemptId.length > 0) {
    return {
      status: "degraded",
      attemptId,
      cause:
        typeof record.cause === "string"
          ? record.cause
          : JSON.stringify(record.cause ?? null),
      evidence: typeof record.evidence === "string" ? record.evidence : "",
    };
  }
  return { status: "unrecognized", raw: JSON.stringify(record) };
}

/**
 * Purge the published pid metadata on the host's behalf.
 *
 * The writer contract says the HOST removes pid.json on graceful shutdown -
 * but a Windows stop is a forced `TerminateProcess`, which never lets the
 * host's shutdown handler run, so the file survives every deliberate stop there.
 * That matters because "pid.json present but endpoint dead" is the signal
 * clients read as *the host died unexpectedly* (the desktop's health
 * watchdog auto-respawns on it); a deliberately stopped host must leave no
 * metadata behind or it gets resurrected against the user's intent.
 */
export async function removeHostPidMetadata(
  environment: Environment | undefined,
): Promise<void> {
  await rm(hostPidMetadataPath(environment), { force: true });
}

export function isValidLocalHostWebsocketUrl(websocketUrl: string): boolean {
  if (!URL.canParse(websocketUrl)) {
    return false;
  }
  const parsed = new URL(websocketUrl);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return false;
  }
  if (parsed.hostname !== "127.0.0.1") {
    return false;
  }
  if (parsed.pathname !== "/rpc") {
    return false;
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  if (parsed.port.length === 0) {
    return false;
  }
  const port = Number.parseInt(parsed.port, 10);
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

function readErrorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object") return null;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : null;
}
