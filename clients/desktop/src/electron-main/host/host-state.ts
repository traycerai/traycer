import { readFile } from "node:fs/promises";
import {
  compareHostVersions,
  isStrictlyNewerHostVersion,
} from "@traycer-clients/shared/host-version/compare-host-versions";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  probeHostActivity,
  probeHostActivityBusy,
  type HostActivityProbe,
} from "@traycer-clients/shared/host-client/host-activity-probe";
import { verifyProcessIdentityAsync } from "@traycer-clients/shared/host-lock/process-identity";
import {
  isProcessStartIdentity,
  type ProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle";
import type { Layer0UnavailableCause } from "@traycer/protocol/host/lifecycle/layer0-frame";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import type { HostFsLayout } from "./host-paths";
import { readPidMetadataState } from "./host-lifecycle";
import {
  isPublishedHostEndpointReachable,
  readPublishedHostPresence,
  type HostEndpointReachabilityProbe,
} from "./host-endpoint-reachability";

export type { HostEndpointReachabilityProbe } from "./host-endpoint-reachability";

// Observed on-disk state readers + derived readiness/activation logic for
// `HostController` (Host Update Layer Redesign Tech Plan, "Desktop main:
// HostController" > "State model"). Desktop cannot import the CLI's
// `HostInstallRecord`/`HostStagedRecord` types (they live in
// `clients/traycer-cli`, not `clients/shared`, and this ticket must not
// modify that workspace) - these are desktop-local mirrors of the on-disk
// JSON shapes the CLI writes, read directly rather than duplicating the
// CLI's own reader/writer logic.

export type HostInstallPlatform = "darwin" | "win32" | "linux";
export type HostInstallArch = "arm64" | "x64";

export interface DesktopHostInstallRecord {
  readonly installId: string | null;
  readonly version: string;
  readonly runtimeVersion: string | null;
  readonly installedAt: string;
  readonly archiveSha256: string | null;
  readonly platform: HostInstallPlatform | null;
  readonly arch: HostInstallArch | null;
}

export interface DesktopHostStagedRecord {
  readonly stageId: string | null;
  readonly version: string;
  readonly runtimeVersion: string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readHostActivationTarget(
  raw: unknown,
): Extract<HostActivationDeferTarget, { readonly kind: "host" }> | null {
  if (
    !isPlainObject(raw) ||
    raw.kind !== "host" ||
    typeof raw.attemptId !== "string" ||
    typeof raw.installGeneration !== "string" ||
    typeof raw.generation !== "number" ||
    !Number.isSafeInteger(raw.generation) ||
    raw.generation <= 0 ||
    typeof raw.sequence !== "number" ||
    !Number.isSafeInteger(raw.sequence) ||
    raw.sequence <= 0
  )
    return null;
  return {
    kind: "host",
    attemptId: raw.attemptId,
    installGeneration: raw.installGeneration,
    generation: raw.generation,
    sequence: raw.sequence,
  };
}

async function readJsonFile(
  path: string,
  onReadError: ((error: unknown) => void) | null,
): Promise<unknown | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    onReadError?.(error);
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Reads `install.json` directly. Tolerant (returns `null` on any structural
 * defect, mirroring the CLI's own reconcile-oriented tolerant readers) - a
 * missing/malformed install record just means "not installed" for the
 * controller's derivation, not a hard failure.
 */
export async function readDesktopHostInstallRecord(
  layout: HostFsLayout,
  onReadError: ((error: unknown) => void) | null,
): Promise<DesktopHostInstallRecord | null> {
  const parsed = await readJsonFile(layout.installRecordFile, onReadError);
  if (!isPlainObject(parsed)) return null;
  if (typeof parsed.version !== "string") return null;
  if (typeof parsed.installedAt !== "string") return null;
  return {
    installId: typeof parsed.installId === "string" ? parsed.installId : null,
    version: parsed.version,
    runtimeVersion:
      typeof parsed.runtimeVersion === "string" ? parsed.runtimeVersion : null,
    installedAt: parsed.installedAt,
    archiveSha256:
      typeof parsed.archiveSha256 === "string" ? parsed.archiveSha256 : null,
    platform:
      parsed.platform === "darwin" ||
      parsed.platform === "win32" ||
      parsed.platform === "linux"
        ? parsed.platform
        : null,
    arch: parsed.arch === "arm64" || parsed.arch === "x64" ? parsed.arch : null,
  };
}

/** Reads `staged.json` directly. Tolerant, same rationale as above. */
export async function readDesktopHostStagedRecord(
  layout: HostFsLayout,
  onReadError: ((error: unknown) => void) | null,
): Promise<DesktopHostStagedRecord | null> {
  const parsed = await readJsonFile(layout.stagedRecordFile, onReadError);
  if (!isPlainObject(parsed)) return null;
  if (typeof parsed.version !== "string") return null;
  return {
    stageId: typeof parsed.stageId === "string" ? parsed.stageId : null,
    version: parsed.version,
    runtimeVersion:
      typeof parsed.runtimeVersion === "string" ? parsed.runtimeVersion : null,
  };
}

/**
 * Desktop interpretation of the host's Layer 0 single-writer (I1) verdict
 * from `pid.json`. The known degraded cause is owned by `@traycer/protocol`;
 * `unrecognized` exists so a desktop build older than its host reports "I
 * cannot confirm the guarantee" rather than dropping a newer record and
 * reporting nothing, which is the same silence this type exists to remove.
 */
export type DesktopHostLayer0Record =
  | { readonly status: "acquired"; readonly attemptId: string }
  | {
      readonly status: "degraded";
      readonly attemptId: string;
      readonly cause: Layer0UnavailableCause;
      readonly evidence: string;
    }
  | { readonly status: "unrecognized"; readonly raw: string };

/**
 * Fail-open decoder for the host's record. A malformed record, including a
 * degraded record carrying a cause this desktop does not know yet, decodes to
 * `unrecognized` with its raw JSON intact rather than `null`. That keeps
 * "could not interpret" distinct from "this host predates the field".
 */
export function decodeHostLayer0Record(
  value: unknown,
): DesktopHostLayer0Record | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!isPlainObject(value)) {
    return { status: "unrecognized", raw: JSON.stringify(value) };
  }
  const record = value;
  const attemptId =
    typeof record.attemptId === "string" ? record.attemptId : "";
  if (record.status === "acquired" && attemptId.length > 0) {
    return { status: "acquired", attemptId };
  }
  if (
    record.status === "degraded" &&
    attemptId.length > 0 &&
    isLayer0UnavailableCause(record.cause)
  ) {
    return {
      status: "degraded",
      attemptId,
      cause: record.cause,
      evidence: typeof record.evidence === "string" ? record.evidence : "",
    };
  }
  return { status: "unrecognized", raw: JSON.stringify(record) };
}

// Extra cases violate the constraint. A missing case makes the guard's
// literal checks below fail to satisfy the type.
type ExhaustiveCases<All, Covered extends All> = [All] extends [Covered]
  ? Covered
  : never;

type Layer0UnavailableStringCause = ExhaustiveCases<
  Extract<Layer0UnavailableCause, string>,
  | "addon-load-failed"
  | "fs-unsupported"
  | "lock-path-invalid"
  | "sharing-violation-unattested"
>;
type Layer0UnavailableObjectKind = ExhaustiveCases<
  Exclude<Layer0UnavailableCause, string>["kind"],
  "os-error"
>;

function isLayer0UnavailableCause(
  value: unknown,
): value is Layer0UnavailableCause {
  if (
    value === ("addon-load-failed" satisfies Layer0UnavailableStringCause) ||
    value === ("fs-unsupported" satisfies Layer0UnavailableStringCause) ||
    value === ("lock-path-invalid" satisfies Layer0UnavailableStringCause) ||
    value ===
      ("sharing-violation-unattested" satisfies Layer0UnavailableStringCause)
  ) {
    return true;
  }
  return (
    isPlainObject(value) &&
    value.kind === ("os-error" satisfies Layer0UnavailableObjectKind) &&
    typeof value.syscall === "string" &&
    typeof value.code === "string" &&
    (typeof value.fsType === "string" || value.fsType === null)
  );
}

/**
 * The host's Layer 0 verdict straight off `pid.json`, read independently of
 * `HostLifecycle`'s renderer-facing snapshot (`DesktopLocalHostSnapshot`),
 * which deliberately drops it - same rationale as `RunningHostIdentity`
 * above. `null` covers both "no host running" (no `pid.json`) and "this
 * host predates the field" (a `pid.json` with no `layer0` key); the support
 * report must render both as explicitly unknown, never as the healthy
 * `acquired` case.
 */
export async function readHostLayer0Record(
  layout: HostFsLayout,
): Promise<DesktopHostLayer0Record | null> {
  const parsed = await readJsonFile(layout.pidMetadataFile, null);
  if (!isPlainObject(parsed)) return null;
  return decodeHostLayer0Record(parsed.layer0);
}

/**
 * The runtime identity the live host is currently publishing, or `null`
 * when there is no reachable running host. Fixup A3: `readPidMetadataState`
 * is a STRUCTURAL parse only (pid.json well-formed) - it says nothing about
 * whether the process it names is still alive. A crash/OOM/Task-Manager
 * kill leaves a stale-but-well-formed `pid.json` behind, which a
 * structural-only read reports as "running" - the exact bug that made
 * `recoverIfDown` skip restarting a genuinely dead host (it read this same
 * function and short-circuited to `ok`). Every "is the host running"
 * decision in `HostController` (`getStatus`, `recoverIfDown`,
 * `convergeReadyPackagedMac`, `applyPendingLoginItemRevisionIfIdle`) goes
 * through this one function, so a real liveness probe here fixes all of
 * them at once: the pid must belong to a live OS process AND the websocket
 * endpoint must actually accept a connection, matching the same two checks
 * `HostLifecycle.reloadSnapshot`'s `toReachableSnapshot` already applies to
 * the renderer-facing snapshot. `reachabilityProbe` is threaded in (not
 * imported directly) so tests can substitute a deterministic stub instead
 * of depending on a real TCP listener bound to the fixture's `websocketUrl`
 * - production callers pass `canReachHostWebsocketUrl` from `./host-lifecycle`.
 */
export async function readRunningRuntimeVersion(
  layout: HostFsLayout,
  reachabilityProbe: HostEndpointReachabilityProbe,
  onIndeterminate: (() => void) | null,
): Promise<string | null> {
  return (
    (
      await readReachableHostIdentity(
        layout,
        reachabilityProbe,
        onIndeterminate,
      )
    )?.version ?? null
  );
}

/**
 * The reachable host's `{ pid, version }`, or `null` when none is reachable.
 *
 * Same two checks as {@link readRunningRuntimeVersion} — this is its
 * implementation — but it keeps the pid, which callers need whenever "a host
 * is reachable" is not a strong enough question. After a bootout-and-register
 * cycle, for instance, a reachable host might be the OUTGOING one that
 * outlived its eviction, and treating that as proof the cycle worked would
 * report an activation that never happened. The pid is what distinguishes
 * them.
 *
 * Distinct from {@link readRunningHostIdentity}, which is a STRUCTURAL read of
 * `pid.json` for `host stamp-runtime`'s CAS and deliberately proves no
 * liveness at all. This one answers "is a host serving right now".
 */
export async function readReachableHostIdentity(
  layout: HostFsLayout,
  reachabilityProbe: HostEndpointReachabilityProbe,
  onIndeterminate: (() => void) | null,
): Promise<{ readonly pid: number; readonly version: string | null } | null> {
  return (
    await readRunningHostEvidence(
      layout,
      reachabilityProbe,
      onIndeterminate,
      false,
    )
  ).reachable;
}

/** What one read of `pid.json` proves about the host it names. */
export interface RunningHostEvidence {
  /** The reachable host, as {@link readReachableHostIdentity} answers. */
  readonly reachable: {
    readonly pid: number;
    readonly version: string | null;
  } | null;
  /**
   * The committed local endpoint of a process no identity evidence refutes:
   * one that answered, or, when the read was asked to verify silence, one
   * whose publisher is not dead or recycled. `null` for anything else.
   */
  readonly endpoint: string | null;
}

/**
 * {@link readReachableHostIdentity}'s read, keeping the endpoint it validated.
 * `verifySilent` also reads the identity of an endpoint that did not answer
 * (a child process), a cost only a caller with no other evidence of where the
 * host is should pay.
 */
export async function readRunningHostEvidence(
  layout: HostFsLayout,
  reachabilityProbe: HostEndpointReachabilityProbe,
  onIndeterminate: (() => void) | null,
  verifySilent: boolean,
): Promise<RunningHostEvidence> {
  const state = await readPidMetadataState(layout.pidMetadataFile);
  if (state.kind === "indeterminate") onIndeterminate?.();
  if (state.kind !== "parsed") return { reachable: null, endpoint: null };
  const { snapshot, startIdentity } = state;
  const reachable = { pid: snapshot.pid, version: snapshot.version };
  if (!verifySilent) {
    return (await isPublishedHostEndpointReachable(
      snapshot.websocketUrl,
      snapshot.pid,
      startIdentity,
      reachabilityProbe,
    ))
      ? { reachable, endpoint: snapshot.websocketUrl }
      : { reachable: null, endpoint: null };
  }
  const presence = await readPublishedHostPresence(
    snapshot.websocketUrl,
    snapshot.pid,
    startIdentity,
    reachabilityProbe,
    undefined,
  );
  return {
    reachable: presence === "available" ? reachable : null,
    endpoint: presence === "absent" ? null : snapshot.websocketUrl,
  };
}

/**
 * Registry-domain readiness: comparable `staged > installed`. Incomparable
 * versions (e.g. `local-*` builds) never advertise as ready - the same
 * comparator both the CLI and this controller consume, so update/apply
 * decisions never diverge (Tech Plan, "Version identity").
 */
export function deriveUpdateReady(
  installedVersion: string | null,
  stagedVersion: string | null,
): boolean {
  if (installedVersion === null || stagedVersion === null) return false;
  return isStrictlyNewerHostVersion(stagedVersion, installedVersion);
}

export type HostActivationState =
  | "activated"
  | "pendingActivation"
  | "activationUnknown"
  | "unavailable";

/**
 * Runtime-domain activation state, equality-only (Tech Plan, "Version
 * identity" > "Unknown runtime identity"). Never SemVer-orders runtime
 * stamps. `unavailable` (no live running identity) is `convergeReady`'s
 * domain - every surface gates activation-debt UI on the other three
 * reachable values.
 */
export function deriveActivationState(
  installedRuntimeVersion: string | null,
  runningRuntimeVersion: string | null,
): HostActivationState {
  if (runningRuntimeVersion === null) return "unavailable";
  if (installedRuntimeVersion === null) return "activationUnknown";
  return installedRuntimeVersion === runningRuntimeVersion
    ? "activated"
    : "pendingActivation";
}

/**
 * The install-generation fingerprint for a pre-existing record read from
 * disk. Desktop uses it to match a parked activation, request an idle
 * restart, or bind runtime stamping to the install it observed. When an
 * apply, install, or ensure creates the install being activated, use the
 * generation returned by that command to bind the activation to its swap.
 */
export function attestedInstallGenerationFromDisk(
  record: DesktopHostInstallRecord,
): string {
  // The RECORD, never a rebuilt `{installId, installedAt, archiveSha256,
  // version}` literal (cold review of the Q3 supervisor-admission patch, F1;
  // the CLI's five sites were migrated in `bafc226ec`). Any value carrying the
  // four fields satisfies `InstallGenerationIdentity`, so a per-site mapping
  // buys nothing and can drift with no type error - point `installedAt` at a
  // different field here and nothing catches it.
  //
  // That matters HERE specifically because this string is compared against one
  // the CLI computes: desktop main captures the fingerprint from disk and
  // forwards it to `host stamp-runtime`'s CAS, which recomputes it on the
  // other side of a process boundary. Byte-identical construction is the whole
  // basis of that comparison, and a drift would fail closed and silently - the
  // CAS simply stops matching.
  return encodeInstallGeneration(record);
}

/** Re-exported so callers of this module don't need a second import for the
 * registry-domain comparator (used directly by a couple of ordering edges
 * outside plain "is X ready" checks, e.g. the yank-vs-apply guard). */
export { compareHostVersions, isStrictlyNewerHostVersion };

/**
 * The running host's identity straight off `pid.json`, including `startedAt`
 * and the publisher's creation stamp - `HostLifecycle`'s
 * `DesktopLocalHostSnapshot` (the renderer-facing projection) deliberately
 * drops both, but `host stamp-runtime`'s CAS needs `startedAt` verbatim as
 * `--observed-started-at` (paired with the observed pid/runtime-version) to
 * attest the fresh process it is backfilling against. Read directly here
 * rather than widening the renderer-facing snapshot type for main's own
 * callers.
 */
export interface RunningHostIdentity {
  readonly pid: number;
  readonly version: string;
  readonly startedAt: string;
  /**
   * The kernel's creation stamp for the process that published this record,
   * or `null` when there is none to compare against. Carried for
   * {@link probeHostBusyVerdict}'s liveness gate, which needs it to tell a
   * live host from one whose pid the OS has since handed to an unrelated
   * process.
   */
  readonly processStartIdentity: ProcessStartIdentity | null;
}

export async function readRunningHostIdentity(
  layout: HostFsLayout,
): Promise<RunningHostIdentity | null> {
  const parsed = await readJsonFile(layout.pidMetadataFile, null);
  if (!isPlainObject(parsed)) return null;
  if (
    typeof parsed.pid !== "number" ||
    typeof parsed.version !== "string" ||
    typeof parsed.startedAt !== "string"
  ) {
    return null;
  }
  return {
    pid: parsed.pid,
    version: parsed.version,
    startedAt: parsed.startedAt,
    // A record written before the field existed carries nothing here, and
    // anything present but unrecognized reads the same way: "no identity to
    // compare", never a mismatch. The CLI's own reader
    // (`traycer-cli/src/host/pid-metadata.ts`) makes the identical reading,
    // and the gate below depends on it - a record read as mismatched would be
    // positive evidence a live host is gone.
    processStartIdentity: isProcessStartIdentity(parsed.processStartIdentity)
      ? parsed.processStartIdentity
      : null,
  };
}

export type HostBusyVerdict = "no-host" | "idle" | "busy";

/**
 * Desktop-side mirror of the CLI's `assertHostNotBusy` restart-verdict probe
 * (`host/busy-check.ts`) - deliberately duplicated rather than imported: the
 * CLI's gate throws `E_HOST_BUSY` with CLI-worded messages, where the desktop
 * needs the verdict itself to route its own outcomes. The HTTP check
 * (`probeHostActivityBusy`) lives in `clients/shared`, so both sides ask the
 * host the same question; only the "is there a live host to protect at all"
 * liveness gate is repeated here. Used by the desktop-held lock sections
 * (packaged-macOS activation/removal) immediately before a disruptive
 * SMAppService cycle, mirroring the CLI's in-lock busy probe on CLI-owned
 * platforms.
 *
 * The record's mere PRESENCE is not a live host, which is why the publisher's
 * liveness is settled before the endpoint is dialed: a `pid.json` a
 * force-killed host left behind names a dead pid, the dead endpoint refuses
 * the connection, and `probeHostActivityBusy` folds a refused connection into
 * `busy` by design - it documents that its callers must already know the host
 * is live. Every answer was therefore "busy", so the packaged-macOS
 * activation cycle returned at this gate before it ever registered the
 * SMAppService agent and the host could not be started again.
 *
 * `busy` and `idle` are otherwise unchanged. Only a publisher PROVABLY gone
 * answers `no-host`; a live pid, a probe that could not answer, and a record
 * with no identity stamp all still dial the endpoint and keep the fail-safe.
 * The RECORD read keeps the polarity it always had - a `pid.json` that is
 * absent, torn or malformed reads as `no-host`, where the CLI's gate holds
 * that case apart as `unverifiable` and refuses. That asymmetry is older than
 * this gate and untouched here.
 *
 * Not `readPublishedHostPresence` (`./host-endpoint-reachability`), which
 * answers a question of the same shape and is the one desktop reachability
 * authority: it needs an endpoint-reachability probe this gate is not given,
 * and its `absent` rests on `getPublishedProcessIdentityVerdict`, which never
 * compares the stamp under an indeterminate liveness read. The verdict here
 * has to be the CLI's, because the two gates guard the same teardown on
 * different platforms and a host neither of them would restart must not
 * depend on which one asked.
 */
export async function probeHostBusyVerdict(
  layout: HostFsLayout,
): Promise<HostBusyVerdict> {
  const identity = await readRunningHostIdentity(layout);
  if (identity === null) return "no-host";
  if (await publishedHostProcessIsGone(identity)) return "no-host";
  const websocketUrl = await readWebsocketUrl(layout);
  if (websocketUrl === null) return "no-host";
  return (await probeHostActivityBusy(websocketUrl)) ? "busy" : "idle";
}

/**
 * Has the process that published this record positively exited, or does its
 * pid now belong to an unrelated process? Those two readings only - a live
 * pid, a probe that established nothing, and a record carrying no stamp to
 * compare are all "not proven gone", never "proven alive", so an
 * indeterminate reading leaves the host in play.
 *
 * The ASYNCHRONOUS verdict, like every identity read Electron main makes: the
 * synchronous form shells out to `ps` and would block main's event loop for
 * as long as the spawn takes.
 */
export async function publishedHostProcessIsGone(
  identity: RunningHostIdentity,
): Promise<boolean> {
  const verdict = await verifyProcessIdentityAsync({
    pid: identity.pid,
    // Not read by any verdict in that module - the creation stamp is the
    // operand - and the CLI's own `publishedHostProcessGoneAsync` passes it
    // the same way.
    startedAtMs: null,
    startIdentity: identity.processStartIdentity,
  });
  return verdict === "dead" || verdict === "alive-different";
}

/**
 * The local host's `GET /activity` answer for a quit under "Stop if idle":
 * busy, and how many terminals are in use. `unreachable` when there is no
 * host endpoint on disk to ask, as when nothing answers - either way the quit
 * has no count to ask on and takes the path it took before the count existed.
 *
 * Not {@link probeHostBusyVerdict}: that one answers "may this host be torn
 * down" with the busy boolean alone, and nothing that gates a teardown may
 * read the terminals-in-use count.
 */
export async function probeLocalHostActivity(
  layout: HostFsLayout,
): Promise<HostActivityProbe> {
  const websocketUrl = await readWebsocketUrl(layout);
  if (websocketUrl === null) return { kind: "unreachable" };
  return await probeHostActivity(websocketUrl);
}

async function readWebsocketUrl(layout: HostFsLayout): Promise<string | null> {
  const parsed = await readJsonFile(layout.pidMetadataFile, null);
  if (!isPlainObject(parsed)) return null;
  return typeof parsed.websocketUrl === "string" ? parsed.websocketUrl : null;
}
