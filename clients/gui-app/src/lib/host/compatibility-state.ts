import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useRef,
  type Context,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  HostRequestAbortedError,
  HostTransportFailureError,
  RetryableTransportError,
  type HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ClientCompatibilityRequirement } from "@traycer/protocol/framework/index";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useDerivedEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { queryKeys } from "@/lib/query-keys";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";

const HOST_STATUS_PROBE = {};

/**
 * Per-host session IDs share the renderer scope of transportEvidenceRelay.
 *
 * ## Why capture at resolution rather than look up at report time
 *
 * Reports run in a later effect. Using the then-current session would
 * let held data outrank fresh evidence under rankForCompatAnchor.
 *
 * ## Why TWO slots
 *
 * TanStack retains successful data across failed refetches but replaces
 * the error. Record each outcome separately so a rejection cannot change
 * the session of a held success.
 *
 * ## Why the incompatible arm must be anchored at all
 *
 * Null ranks below every session. Anchoring just successes would let
 * an old compatible verdict suppress a fresh incompatibility.
 */
const compatAnchorAtSuccess = new Map<string, string | null>();
const compatAnchorAtFailure = new Map<string, string | null>();

/**
 * The cache slot the compat probe below owns for one host.
 *
 * Exported so a reader that must observe the probe for a SPECIFIC host id
 * reads the same slot the probe writes instead of re-deriving the key.
 * `useHostCompatibility()` answers only for whichever host is active at render
 * time, which cannot distinguish "the new host's verdict" from "the old host's
 * verdict, one render before the query re-keys".
 */
export function hostStatusProbeQueryKey(hostId: string): readonly unknown[] {
  return queryKeys.hostMethod<HostRpcRegistry, "host.status">(
    hostId,
    "host.status",
    HOST_STATUS_PROBE,
  );
}

/**
 * Watch selection changes since HostClient emits no switch event. The
 * incoming cached verdict can be arbitrarily old. Invalidate in place to
 * refresh it without losing held data or showing a startup splash.
 * Two deliberate abstentions:
 *
 * Skip moves from null to avoid duplicate launch probes. A move to null
 * has no incoming host. Keep the old verdict for an immediate return.
 */
export function useHostStatusReprobeOnRepoint(
  effectiveHostId: string | null,
): void {
  const queryClient = useQueryClient();
  const previousHostId = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousHostId.current;
    previousHostId.current = effectiveHostId;
    if (
      previous === null ||
      effectiveHostId === null ||
      previous === effectiveHostId
    ) {
      return;
    }
    // Refresh just the incoming probe, leaving the rest of the scope alone.
    void queryClient.invalidateQueries({
      queryKey: hostStatusProbeQueryKey(effectiveHostId),
      exact: true,
    });
  }, [queryClient, effectiveHostId]);
}

/** Keep busy status with the verdict to distinguish serving from startup. */
export interface HostStatusSnapshot {
  readonly busy: boolean;
  /** host.status@1.0 omits the count. Null means unknown, zero means none. */
  readonly busySessionCount: number | null;
  /**
   * Typed split of {@link busySessionCount}, or `null` when the peer did not
   * say how the total splits (`host.status@1.1` and older). A real zero
   * object is idle-by-kind; `null` is unknown.
   */
  readonly busyBreakdown: HostBusyBreakdown | null;
  readonly hostVersion: string;
}

export type HostCompatibility =
  | {
      readonly status: "checking";
      readonly retry: () => void;
    }
  | {
      readonly status: "compatible";
      readonly retry: () => void;
      /**
       * A refetch failed after success. Stay mounted and show connection
       * degradation instead of a startup failure.
       */
      readonly degraded: boolean;
      /** The answer that produced (or last refreshed) this verdict. */
      readonly hostStatus: HostStatusSnapshot;
    }
  | {
      readonly status: "failed";
      readonly retry: () => void;
      readonly retrying: boolean;
      readonly error: HostRpcError;
      /**
       * The probe never reached the host (no bound client, dial/frame timeout,
       * dropped socket, or a fatal the host itself marked retryable). The
       * failure says nothing about protocol compatibility, so the surface must
       * describe the connection instead of implying a version mismatch.
       */
      readonly unreachable: boolean;
    }
  | {
      readonly status: "incompatible";
      readonly retry: () => void;
      readonly error: HostRpcError;
    };

type HostCompatibilityContextValue = Context<HostCompatibility | null>;

interface HostCompatibilityDevGlobals {
  __TRAYCER_HOST_COMPATIBILITY_CONTEXT__:
    | HostCompatibilityContextValue
    | undefined;
}

function createStableHostCompatibilityContext(): HostCompatibilityContextValue {
  // Only Vite hot reload needs a shared context. Fast Refresh may keep
  // the old provider mounted while consumers use a new module.
  if (import.meta.hot === undefined) {
    return createContext<HostCompatibility | null>(null);
  }

  const devGlobals = globalThis as typeof globalThis &
    HostCompatibilityDevGlobals;
  const existing = devGlobals.__TRAYCER_HOST_COMPATIBILITY_CONTEXT__;
  if (existing !== undefined) {
    return existing;
  }

  const context = createContext<HostCompatibility | null>(null);
  devGlobals.__TRAYCER_HOST_COMPATIBILITY_CONTEXT__ = context;
  return context;
}

export const HostCompatibilityContext = createStableHostCompatibilityContext();

/**
 * Memoize verdicts so lease updates and polls with unchanged verdict
 * fields do not trigger context updates. Terminal errors still take
 * precedence over held data.
 */
export function useHostCompatibility(): HostCompatibility {
  const compatibility = use(HostCompatibilityContext);
  if (compatibility === null) {
    throw new Error(
      "Host compatibility hooks must be used inside a <HostCompatibilityProvider>.",
    );
  }
  return compatibility;
}

export function useHostCompatibilityProbe(): HostCompatibility {
  // Probe the authority's pick even before it serves. The app-wide host
  // follows only the serving computer.
  const client = useHostClientForHostId(useDerivedEffectiveHostId());
  // The same host id the query key is built from, read the same way
  // `useHostQuery` reads it, so the anchor can never be recorded against a
  // different host than the one whose cache slot the answer lands in.
  const probedHostId = useReactiveHostReadiness(client).hostId;
  return useHostCompatibilityProbeForClient(client, probedHostId);
}

/**
 * Incompatible hosts need separate probes to regain eligibility because
 * the app-wide probe follows the effective host.
 */
export function useHostCompatibilityProbeForClient(
  client: HostRequester<HostRpcRegistry> | null,
  probedHostId: string | null,
): HostCompatibility {
  // The completed fetch must notify the authority when the session changes,
  // even if the query reuses the previous response. A retry without held
  // data also needs fetch notifications to show its progress.
  const observed = useRef<{
    sessionId: string | null;
    failedWithoutData: boolean;
  } | null>(null);
  const successSession = () =>
    probedHostId === null
      ? null
      : (compatAnchorAtSuccess.get(probedHostId) ?? null);
  const probe = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "host.status",
    ResponseOfMethod<HostRpcRegistry, "host.status">
  >({
    cacheKeyIdentity: undefined,
    client,
    method: "host.status",
    params: HOST_STATUS_PROBE,
    // Capture the session as the query receives the response. It may change
    // before the effect reports. Keep the cached shape for other readers.
    mapResponse: (args) => {
      if (probedHostId !== null) {
        compatAnchorAtSuccess.set(
          probedHostId,
          transportEvidenceRelay.currentSessionIdFor(probedHostId),
        );
      }
      return args.response;
    },
    options: {
      notifyOnChangeProps: () => {
        const last = observed.current;
        return last?.failedWithoutData || last?.sessionId !== successSession()
          ? ["data", "error", "isError", "isFetching"]
          : ["data", "error", "isError"];
      },
      // Allow up to two retries for transient failures. Retrying a terminal
      // handshake cannot help. RetryableTransportError has exhausted the
      // transport retries, so another attempt would stack dial timeouts.
      retry: (failureCount, error) => {
        // This predicate is our hook at rejection, since use-host-query owns
        // the query function. Capture each retry failure so the last session
        // matches probe.error and incompatibility can outrank held success.
        if (probedHostId !== null) {
          compatAnchorAtFailure.set(
            probedHostId,
            transportEvidenceRelay.currentSessionIdFor(probedHostId),
          );
        }
        return (
          !isTerminalHostCompatibilityError(error) &&
          !(error instanceof RetryableTransportError) &&
          failureCount < 2
        );
      },
      retryDelay: 0,
      // Keep children mounted through connection churn. Explicit invalidation
      // can refresh the host-specific verdict even while it stays fresh.
      staleTime: Infinity,
      // The verdict must also survive being RE-KEYED away. This probe has
      // exactly one observer, so switching hosts leaves the previous host's
      // entry observer-less and the default 5-minute garbage collector starts
      // running: coming back to that host later found an empty slot and put
      // the whole app behind a "checking" splash carrying local-bootstrap copy
      // ("Starting local Traycer Host…") for a host that had been running the
      // entire time. Holding the entry for the session makes A -> B -> A
      // render from the held verdict in the same render.
      //
      // WHAT BACKS THE HELD ANSWER, in three eras, because the middle one is
      // the reason this block is worth reading at all.
      //
      // Originally the held verdict was a bridge across the switch rather than
      // a substitute for a fresh probe: `bind()`'s `refetchActive: true` sweep
      // force-refetched the incoming host's whole scope on every switch,
      // overriding `staleTime: Infinity` (which otherwise means no background
      // refetch at all). P4.2 deleted the active slot and that sweep with it,
      // and for one phase a host becoming effective swept nothing - returning
      // to A re-rendered a held verdict with no re-probe behind it.
      //
      // It is backed again, by `useHostStatusReprobeOnRepoint`: a re-point
      // INVALIDATES this host's probe entry, which refetches in the background
      // while the held `data` keeps rendering. So the contract now is "answer
      // instantly from what this host last said, and go ask again" - never
      // "answer instantly and never ask". The narrower sweep is deliberate:
      // one entry, this host's, rather than the whole scope the old bind()
      // path took with it.
      //
      // Safety is unchanged and never rested on any of this: a terminal
      // INCOMPATIBLE answer is checked before held data below.
      gcTime: Infinity,
    },
  });
  const { data, error, isError, refetch } = probe;
  // Observe the full answer but keep the verdict stable for consumers
  // when only unrelated host counters change.
  const busy = data?.busy;
  const busySessionCount = data?.busySessionCount;
  const busyBreakdown = data?.busyBreakdown;
  const hostVersion = data?.hostVersion;
  const hostStatus = useMemo(
    () =>
      hostStatusSnapshot(busy, busySessionCount, busyBreakdown, hostVersion),
    [busy, busySessionCount, busyBreakdown, hostVersion],
  );
  const failedWithoutData = data === undefined && isError;
  useEffect(() => {
    observed.current = { sessionId: successSession(), failedWithoutData };
  });
  const retrying = failedWithoutData && probe.isFetching;
  return useMemo(
    () =>
      compatibilityVerdict({
        hostStatus,
        error,
        isError,
        retrying,
        retry: () => void refetch(),
      }),
    [hostStatus, error, isError, retrying, refetch],
  );
}

/** The four answer fields a compatible verdict carries; `null` with no answer. */
function hostStatusSnapshot(
  busy: boolean | undefined,
  busySessionCount: number | null | undefined,
  busyBreakdown: HostBusyBreakdown | null | undefined,
  hostVersion: string | undefined,
): HostStatusSnapshot | null {
  if (
    busy === undefined ||
    busySessionCount === undefined ||
    busyBreakdown === undefined ||
    hostVersion === undefined
  )
    return null;
  return { busy, busySessionCount, busyBreakdown, hostVersion };
}

interface ProbeAnswer {
  readonly hostStatus: HostStatusSnapshot | null;
  readonly error: HostRpcError | null;
  readonly isError: boolean;
  readonly retrying: boolean;
  readonly retry: () => void;
}

function compatibilityVerdict(answer: ProbeAnswer): HostCompatibility {
  // A replaced or updated host can reject the handshake under the same
  // key. Terminal incompatibility must override held data.
  if (answer.error !== null && isTerminalHostCompatibilityError(answer.error)) {
    return {
      status: "incompatible",
      retry: answer.retry,
      error: answer.error,
    };
  }
  // Stream recovery can invalidate even infinitely fresh data. A failed
  // refetch clears isSuccess but retains the last handshake alongside
  // the error. Keep the workspace mounted and mark it degraded. Changing
  // host IDs selects a separate cache entry.
  if (answer.hostStatus !== null) {
    return {
      status: "compatible",
      retry: answer.retry,
      degraded: answer.isError,
      hostStatus: answer.hostStatus,
    };
  }
  if (answer.isError && answer.error !== null) {
    // A pending request has no verdict. Showing failure could block the
    // readiness needed to recover. Let retry or availability settle it.
    if (isPendingHostProbeError(answer.error)) {
      return { status: "checking", retry: answer.retry };
    }
    return {
      status: "failed",
      retry: answer.retry,
      retrying: answer.retrying,
      error: answer.error,
      unreachable: isHostUnreachableError(answer.error),
    };
  }
  return { status: "checking", retry: answer.retry };
}

/**
 * A blocking mismatch excludes a host from failover and prompts an update
 * even if Settings can still install one over the live socket.
 * Report in an effect after each render. React may repeat renders and
 * identical answers can carry new sessions. Deduplicate by session too so
 * the authority can rank results by session recency despite late arrivals,
 * downgrades or same-version restarts. Without an announced session, null
 * ranks lowest and arrival order breaks ties among null anchors.
 */
export function useHostCompatibilityAuthorityReport(
  compatibility: HostCompatibility,
  hostId: string | null,
): void {
  const reportedRef = useRef<string | null>(null);
  useEffect(() => {
    if (hostId === null) {
      return;
    }
    const verdict = describeCompatVerdictForAuthority(compatibility);
    if (verdict === null) {
      // Transport owns liveness. Reporting checking or failure as a mismatch
      // could block selection even after reconnect.
      return;
    }
    // Use the slot that produced this verdict, even across failed refetches.
    const probedOnSessionId =
      (verdict.anchoredAt === "success"
        ? compatAnchorAtSuccess.get(hostId)
        : compatAnchorAtFailure.get(hostId)) ?? null;
    // A JSON array distinguishes null from empty strings and keeps separators
    // in peer-supplied text inside their fields. A joined key could collide
    // and silently suppress a newer verdict.
    const key = JSON.stringify([
      hostId,
      verdict.code,
      verdict.hostVersion,
      probedOnSessionId,
      // Epoch rejections can share a null version and INCOMPATIBLE code.
      // Include the requirement so a higher floor or successful reparse can
      // reach leaseEquals even within one session or without an anchor.
      clientCompatibilityKey(verdict.clientCompatibility),
    ]);
    if (reportedRef.current === key) {
      return;
    }
    reportedRef.current = key;
    transportEvidenceRelay.reportCompatVerdict({
      hostId,
      probedOnSessionId,
      hostVersion: verdict.hostVersion,
      incompatibility:
        verdict.code === null
          ? null
          : {
              code: verdict.code,
              hostVersion: verdict.hostVersion,
              minSupportedVersion: verdict.minSupportedVersion,
              clientCompatibility: verdict.clientCompatibility,
            },
    });
  });
}

/**
 * An incompatible host cannot become effective. A change between known
 * directory versions signals an update. Invalidate just its probe to
 * refresh in the background while keeping the previous answer.
 */
export function useHostStatusReprobeOnRowVersionChange(
  hostId: string,
  version: string | null,
): void {
  const queryClient = useQueryClient();
  const previousVersion = useRef<string | null>(version);
  useEffect(() => {
    const previous = previousVersion.current;
    previousVersion.current = version;
    if (previous === null || version === null || previous === version) {
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: hostStatusProbeQueryKey(hostId),
      exact: true,
    });
  }, [queryClient, hostId, version]);
}

/**
 * Match clientCompatibilityEquals in selection-authority-contract.ts,
 * including deprecated remedy fields. Either deduplication step can lose
 * a change such as hostReleaseChannel switching RC versus manual recovery.
 * Keep a nested array so the outer JSON encoding preserves nulls, empty
 * strings and separators in peer-supplied client kind and app version.
 */
function clientCompatibilityKey(
  requirement: ClientCompatibilityRequirement | null,
): readonly (string | number | null)[] | null {
  if (requirement === null) return null;
  const legacyRemedy = legacyRemedySegments(requirement);
  return [
    requirement.minimumCompatibilityEpoch,
    requirement.observedCompatibilityEpoch,
    requirement.failure,
    requirement.observedClientKind,
    requirement.observedClientAppVersion,
    requirement.observedClientAppVersionStatus,
    ...legacyRemedy,
    // Older hosts omit this optional field. Reserve its slot with null so
    // absence remains distinct from an empty string.
    requirement.hostReleaseChannel ?? null,
  ];
}

interface LegacyRemedySegmentsSource {
  readonly minimumKnownClientAppVersion: string | null;
  readonly upgradeChannel: "stable" | "rc" | null;
}

function legacyRemedySegments(
  requirement: LegacyRemedySegmentsSource,
): readonly [string | null, string | null] {
  return [requirement.minimumKnownClientAppVersion, requirement.upgradeChannel];
}

/** Null means no verdict. A verdict with a null code means compatible. */
function describeCompatVerdictForAuthority(compatibility: HostCompatibility): {
  readonly code: string | null;
  readonly hostVersion: string | null;
  readonly minSupportedVersion: string | null;
  /** Keep epoch requirements distinct from manifest failures for recovery. */
  readonly clientCompatibility: ClientCompatibilityRequirement | null;
  /** Select the session slot here so it stays paired with the verdict. */
  readonly anchoredAt: "success" | "failure";
} | null {
  if (compatibility.status === "incompatible") {
    const blocking =
      compatibility.error.fatalDetails?.incompatibleMethods?.[0]?.blocking ??
      null;
    return {
      // Settings and the update prompt use the blocking reason when available.
      code:
        blocking === null
          ? compatibility.error.code
          : `${compatibility.error.code}:${blocking}`,
      // Method canonicals cannot supply release versions. These fields are
      // descriptive and must never determine ordering.
      hostVersion: null,
      minSupportedVersion: null,
      // Preserve the host's structured requirement verbatim.
      clientCompatibility:
        compatibility.error.fatalDetails?.clientCompatibilityRequirement ??
        null,
      // Rides `probe.error`, so its anchor was captured at rejection.
      anchoredAt: "failure",
    };
  }
  if (compatibility.status === "compatible") {
    return {
      code: null,
      hostVersion: compatibility.hostStatus.hostVersion,
      minSupportedVersion: null,
      clientCompatibility: null,
      // Held data keeps its original success session across failed refetches.
      anchoredAt: "success",
    };
  }
  return null;
}

/**
 * A retryable transport failure guarantees no send. An abort during a
 * binding change says nothing about the incoming host. These and the
 * minimum-version gate leave the probe pending. Ordinary connection
 * failures settle it. Accept unknown for cache-level error readers.
 */
function isPendingHostProbeError(error: unknown): boolean {
  return (
    error instanceof RetryableTransportError ||
    error instanceof HostRequestAbortedError ||
    error instanceof HostBelowMinimumError
  );
}

/**
 * After pending errors are filtered, a transport failure means no reply
 * or a retryable fatal (such as a sign-in service outage). Describe the
 * connection in copy and telemetry. This classification never gates UI.
 */
function isHostUnreachableError(error: HostRpcError): boolean {
  return error instanceof HostTransportFailureError;
}

export function isTerminalHostCompatibilityError(error: HostRpcError): boolean {
  return (
    error.code === "INCOMPATIBLE" || error.code === "DOWNGRADE_UNSUPPORTED"
  );
}

export function describeHostCompatibilityError(error: HostRpcError): string {
  const reason = error.fatalDetails?.reason ?? error.message;
  return reason.trim().length > 0
    ? reason
    : "The host RPC protocol is incompatible with this app.";
}
