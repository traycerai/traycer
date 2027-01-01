import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ConvergeReadyOk,
  HostControllerStatus,
  HostEnsureFailure,
  HostRemovalState,
  IRunnerHost,
  LocalHostSnapshot,
  MutationOutcome,
  MutationProgress,
} from "@traycer-clients/shared/platform/runner-host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useRunnerConvergeReady } from "@/hooks/runner/use-runner-converge-ready-mutation";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useRunnerHostRemovalStateQuery } from "@/hooks/runner/use-runner-host-removal-state-query";
import { settledEnsureFailure } from "@/lib/host/host-ensure-failure";
import { runnerQueryKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import {
  Analytics,
  AnalyticsEvent,
  analyticsBlockerFromError,
} from "@/lib/analytics";

/**
 * THE LOCAL HOST'S LIFECYCLE STATE - the one owner of this machine's
 * host-startup facts and its user-initiated recovery gestures.
 *
 * WHAT IT IS NOT: it does not draw anything, and it does not decide when a
 * user sees a surface. The window narrator (`WindowHostModalHost`) draws the
 * bootstrap surface and derives WHETHER to speak from the selection
 * authority's leases; the readiness gate decides whether the app may mount.
 * This projects the facts both of them read.
 *
 * The modal cannot own this lifecycle, so the
 * mount stays in `HostReadinessControllerProvider`, above the router:
 *
 *  - the readiness projection CONSUMES this lifecycle (`provisioning` ->
 *    `provisioning-host`, `removed` -> `removed-host`, `provisioningError` ->
 *    `provisioning-error`, `localHostState`+`slowStartStage` -> the slow
 *    promotion), while this controller's own `enabled`/`isReady` inputs are
 *    that provider's derived facts. Mounting it below the projection closes
 *    the loop;
 *  - the modal is CONDITIONALLY rendered - it is silent for a healthy window.
 *    The busy-keep and removed latches are state in `useHostProvisioning`, and
 *    `run()`'s per-`mutate` callbacks (`markBusyKeep`, `captureFailedProgress`,
 *    the setup analytics) are dropped by TanStack when their component
 *    unmounts. Hanging this lifecycle off a surface that comes and goes would
 *    silently lose the busy verdict and the "where the install died" stage
 *    exactly when a wait resolves.
 */

/** The press a surface keeps naming until the attempt it began has settled. */
export type HostRecoveryAction = "start" | "retry" | "reinstall";

type HostSetupReason = "launch" | "recovery" | "reinstall" | "update";

// Best-effort setup telemetry around the `convergeReady` mutation. Emitted
// from mutation events, never renders. The mutation hook already rejects
// non-"ok"/"busy" outcomes (see `useRunnerConvergeReady`), so `onSuccess`
// here only ever sees those two kinds - a `"busy"` outcome, or an `"ok"`
// outcome with `running: false` (removed-by-user short-circuit), is neither
// success nor failure; the user resolves it through its own surface.
function hostSetupAnalyticsCallbacks(
  reason: HostSetupReason,
  onSuccess: (result: MutationOutcome<ConvergeReadyOk>) => void,
  onFailure: () => void,
): {
  readonly onSuccess: (result: MutationOutcome<ConvergeReadyOk>) => void;
  readonly onError: (error: unknown) => void;
} {
  Analytics.getInstance().track(AnalyticsEvent.HostSetupStarted, { reason });
  return {
    onSuccess: (result) => {
      onSuccess(result);
      if (result.kind === "ok" && result.value.running) {
        Analytics.getInstance().track(AnalyticsEvent.HostSetupSucceeded, {
          reason,
        });
      }
    },
    onError: (error) => {
      onFailure();
      Analytics.getInstance().track(AnalyticsEvent.HostSetupFailed, {
        source: "direct_ui",
        blocker: analyticsBlockerFromError(error),
      });
    },
  };
}

type LocalHostState =
  | { readonly kind: "ready"; readonly snapshot: LocalHostSnapshot }
  | { readonly kind: "unavailable" };

type LocalHostStartupStage = "loading" | "slow";

/**
 * Threshold before the staged wait promotes from Stage 1 ("loading", no Retry)
 * to Stage 2 ("slow", the unavailable surface with Retry).
 *
 * It measures TIME WITHOUT PROGRESS, not time since the wait began - see
 * {@link laneProgressAdvanceKey}. That distinction is the whole contract:
 * `slow` means STALLED, not merely long.
 *
 * The number is chosen in the 8-15s band so a healthy bundled-host boot
 * (typically well under a second) never flashes the Retry UI, while a genuinely
 * stalled launch surfaces the escape hatch before the user suspects the app is
 * broken.
 *
 * A healthy first install can exceed ten seconds even though a bundled host
 * usually boots in under a second. Reset on progress to avoid a false
 * alarm during downloads without delaying Retry for a stalled boot.
 */
export const LOCAL_HOST_SLOW_START_THRESHOLD_MS = 10_000;

/**
 * A comparable fingerprint of how far the host controller's lane has got, or
 * `null` when it offers no evidence of having moved.
 *
 * The staged wait restarts whenever this CHANGES, which is what makes the
 * threshold mean "time without progress".
 *
 * KEYED ON ADVANCEMENT, NOT ON ARRIVAL, and the difference is a real failure
 * mode rather than a nicety: a download that is stuck but chatty re-emits the
 * same percent indefinitely, and a timer reset by the arrival of any event would
 * never promote - so the escape hatch would vanish for precisely the user who
 * needs it. An identical event produces an identical key and does not reset
 * anything.
 *
 * Bundled installs skip download. Verify and extract can each take minutes, so
 * stage changes alone would expose Retry during healthy work. Verify reports
 * hashed bytes and extract counts archive entries in `workUnits`. The parser
 * supplies nulls for older CLIs that omit those positions.
 *
 * `null` FOR AN EVENTLESS LANE IS DELIBERATE. `useHostProvisioningProgress` is
 * explicit that a null `progress` on a running lane means "accepted but has not
 * pushed an event", not "no progress yet" - so an install that was accepted and
 * then went quiet for the whole threshold is exactly the stall this stage exists
 * to surface. Same for an event carrying only a message: a line of prose is not
 * evidence of movement. When there is nothing comparable to compare, the wait
 * runs, which fails toward keeping the escape hatch.
 */
// Deliberately NOT exported: nothing outside this file imports it, and a
// non-component export here costs the whole module its fast refresh
// (`react-refresh/only-export-components`, which the package lints at
// `--max-warnings 0`). Its behaviour is reached through the controller in
// `host-provisioning-controller.test.tsx`; if it ever needs a direct unit
// test, move it to its own module rather than re-exporting it from here.
function laneProgressAdvanceKey(
  progress: MutationProgress | null,
): string | null {
  if (progress === null) return null;
  const { stage, percent, bytes, workUnits } = progress;
  // `totalBytes` is excluded on purpose: it is the SIZE of the work, not the
  // position in it, so a total arriving late would read as advancement while
  // nothing had moved. `message` is excluded for the same reason.
  //
  // A message alone must leave the timer running or a chatty stall can hide
  // Retry and Report issue indefinitely. The controller tests do not catch a
  // change to this branch. See
  // `__tests__/host-provisioning-controller.test.tsx` before changing it and
  // verify at integration level.
  if (
    stage === null &&
    percent === null &&
    bytes === null &&
    workUnits === null
  ) {
    return null;
  }
  return `${stage ?? ""}|${percent ?? ""}|${bytes ?? ""}|${workUnits ?? ""}`;
}

export interface HostProvisioning {
  readonly isProvisioning: boolean;
  readonly error: Error | null;
  // The last failed ensure's message and code, from main's controller status,
  // while no ensure is in flight - including the launch ensures this renderer
  // never started (`settledEnsureFailure`).
  readonly ensureFailure: HostEnsureFailure | null;
  readonly progress: MutationProgress | null;
  // Last `progress` event observed during the current provisioning attempt,
  // non-null ONLY once that attempt has failed (when live `progress` has
  // already nulled out). Only report surfaces read it - a settled install
  // failure must still say where it died. Live surfaces keep
  // rendering `progress`, and an attempt that succeeds leaves nothing behind.
  readonly lastProgress: MutationProgress | null;
  // True once `convergeReady` returned a `"busy"` outcome: the CLI kept a
  // running host that has work in progress, and the desktop surfaced it for
  // the renderer's compat probe.
  readonly hostBusy: boolean;
  // True once `convergeReady` returned `{kind: "ok", value: {running: false}}`
  // (the removed-by-user short-circuit): the user removed Traycer's
  // background components on this device, so the desktop refused to
  // reinstall. The removed surface is shown instead of spinning.
  readonly removed: boolean;
  // True once this machine's removal sentinel has answered: until then
  // `removed: false` is not yet a finding about the machine.
  readonly removalChecked: boolean;
  /** The first removal read is in flight. A read that failed is not pending. */
  readonly removalPending: boolean;
  readonly canManageHost: boolean;
  /**
   * The pressed recovery, from the press until its attempt settles. Unlike
   * `isProvisioning` it covers Reinstall clearing the saved removal first.
   */
  readonly recoveryInFlight: HostRecoveryAction | null;
  readonly retry: () => void;
  // Forced update: re-run convergeReady with `force`, skipping the busy
  // check, to reinstall + restart onto this build (can end in-progress work).
  readonly force: () => void;
  // Reinstall escape hatch from the removed surface: clear the removal
  // sentinel, then re-run convergeReady to provision the host again.
  readonly reinstall: () => void;
}

/**
 * The CLI's stages that fetch and unpack a host (`installer/install.ts`).
 * They take as long as the network and the disk do, unlike a plain start.
 */
const INSTALL_STAGES: ReadonlySet<string> = new Set([
  "resolve",
  "download",
  "verify",
  "extract",
]);

export interface HostProvisioningLifecycle {
  readonly localHostState: "unknown" | "ready" | "unavailable";
  readonly slowStartStage: LocalHostStartupStage;
  /** Whether this machine's host is being downloaded or unpacked right now. */
  readonly installing: boolean;
  readonly provisioning: HostProvisioning;
}

// Surfaces share manual recovery, progress and settled outcomes.
function useHostProvisioning(args: {
  readonly enabled: boolean;
  readonly isReady: boolean;
  readonly resetOnTransitionRef: RefObject<(() => void) | null>;
}): HostProvisioning {
  const { resetOnTransitionRef } = args;
  const runnerHost = useRunnerHost();
  const queryClient = useQueryClient();
  const convergeReady = useRunnerConvergeReady();
  // Live boot-time progress is sourced from the shared two-lane status push
  // (`HostControllerStatusListener`), not a per-call callback - the mutation
  // lane's `kind` tags which intent is in flight, so this stays indifferent
  // to any concurrent download-lane activity by construction (it only ever
  // reads `mutation`, never `download`).
  const statusQuery = useRunnerHostControllerStatusQuery();
  const attemptedRef = useRef(false);
  const [inBusyKeepFlow, setInBusyKeepFlow] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [recoveryInFlight, setRecoveryInFlight] =
    useState<HostRecoveryAction | null>(null);
  const canProvision = args.enabled && runnerHost.hostManagement !== null;
  const hasManagement = runnerHost.hostManagement !== null;
  const { mutate, reset } = convergeReady;

  // Keep the callbacks stable while letting them read the current management
  // instance at invocation and settlement.
  const hostManagementRef = useRef(runnerHost.hostManagement);
  useEffect(() => {
    hostManagementRef.current = runnerHost.hostManagement;
  }, [runnerHost.hostManagement]);

  // The failed attempt's last progress event, captured ONCE at failure
  // settlement (see `captureFailedProgress`) - never per progress push, so
  // the per-chunk progress stream drives no extra renders and no ref is read
  // during render. Cleared on every new attempt (`run`) and on a successful
  // settle (`markBusyKeep`), so a report filed later against an unrelated
  // failure can never carry a stale stage from an attempt that succeeded.
  const [failedProgress, setFailedProgress] = useState<MutationProgress | null>(
    null,
  );
  // `startedAt` of whatever mutation lane was visible when the CURRENT
  // attempt began: a lane still carrying that identity at failure time is
  // leftover from a PREVIOUS attempt and must not be reported. Written and
  // read only in event handlers/mutation callbacks, never during render.
  const attemptBaselineRef = useRef<string | null>(null);

  // Failure settlement: snapshot the freshest ensure-lane progress straight
  // from the status query cache. An event-time cache read on purpose - the
  // render-observed value can miss a progress push that coalesces into the
  // same render as the settlement (the desktop broadcast collapses bursts to
  // the latest status), and effect-ordering arguments are exactly what the
  // hooks rules forbid relying on. The baseline guard drops a lane a
  // previous attempt left behind, so a retry that fails before its first
  // event reports nothing rather than the old stage.
  //
  // Known limit: the lane carries no requester identity, so this is
  // best-effort attribution - if ANOTHER window's distinct ensure is already
  // mid-flight on the shared FIFO lane when this attempt's failure settles,
  // its stage can be snapshotted here (same ambiguity the live `progress`
  // display accepts while pending). Positive binding needs the attempt's
  // identity returned with the converge outcome itself - a
  // MutationOutcome/IHostManagement contract change, out of scope for this
  // renderer-only report enrichment. The line is a triage hint beside
  // auto-attached logs, not a source of truth.
  const captureFailedProgress = useCallback((): void => {
    const management = hostManagementRef.current;
    if (management === null) return;
    const status = queryClient.getQueryData<HostControllerStatus>(
      runnerQueryKeys.hostControllerStatus(management),
    );
    const lane = status?.mutation ?? null;
    if (lane === null || lane.kind !== "ensure" || lane.progress === null) {
      return;
    }
    if (lane.startedAt === attemptBaselineRef.current) return;
    setFailedProgress(lane.progress);
  }, [queryClient]);

  // Latch the busy-keep flow from the settled mutation RESULT (a mutation
  // event, not a render effect or a ref read), so it survives the surfaced
  // host flipping `isReady` true and survives Retry/forced update `reset()`
  // (which clears `convergeReady.data`). A `"busy"` outcome enters the flow;
  // any other success exits it. An ERROR deliberately leaves the latch
  // untouched: a failed Retry/forced update must keep us in the busy flow (so
  // we never fall through to serving an app against the still-unprobed
  // busy host), and a failed initial provision leaves the latch at its
  // `false` default (normal error path).
  const markBusyKeep = useCallback(
    (result: MutationOutcome<ConvergeReadyOk>): void => {
      setInBusyKeepFlow(result.kind === "busy");
      setRecoveryInFlight(null);
      // Any non-error settle means the attempt did not fail: nothing to
      // report, and nothing to leak into a later unrelated failure's report.
      setFailedProgress(null);
      // The desktop refused to reinstall a user-removed host; latch the
      // removed surface. Any other settled result (an `"ok"` outcome with
      // `running: true`, after a reinstall) clears it.
      const isRemovedOutcome = result.kind === "ok" && !result.value.running;
      setRemoved(isRemovedOutcome);
      // `convergeReady`'s own removal check is the freshest possible truth,
      // so write it straight into the removal-state query cache too - a
      // response-equals-state cache write (not a guess) that keeps the
      // direct removal-sentinel query (below) from re-asserting a stale
      // `true` it fetched before this settle.
      const management = hostManagementRef.current;
      if (management !== null) {
        const removalKey = runnerQueryKeys.hostRemovalState(management);
        queryClient.setQueryData(removalKey, {
          removedByUser: isRemovedOutcome,
        });
        // The outcome doesn't say whether that removal finished.
        if (isRemovedOutcome)
          void queryClient.invalidateQueries({ queryKey: removalKey });
      }
    },
    [queryClient],
  );

  // Retry/forced update: clear any prior error, then re-run convergeReady.
  // Only `onSuccess` transitions the busy-keep latch; an error leaves it
  // untouched (see markBusyKeep).
  const run = useCallback(
    (
      force: boolean,
      reason: HostSetupReason,
      recovery: HostRecoveryAction | null,
    ): void => {
      // New attempt: drop the previous attempt's failure snapshot, and record
      // which lane identity belongs to the past so this attempt's failure can
      // only ever report progress the new attempt actually produced.
      const management = hostManagementRef.current;
      attemptBaselineRef.current =
        management === null
          ? null
          : (queryClient.getQueryData<HostControllerStatus>(
              runnerQueryKeys.hostControllerStatus(management),
            )?.mutation?.startedAt ?? null);
      setFailedProgress(null);
      setRecoveryInFlight(recovery);
      resetOnTransitionRef.current = null;
      reset();
      mutate(
        { force },
        hostSetupAnalyticsCallbacks(reason, markBusyKeep, () => {
          resetOnTransitionRef.current = reset;
          setRecoveryInFlight(null);
          captureFailedProgress();
        }),
      );
    },
    [
      captureFailedProgress,
      markBusyKeep,
      mutate,
      queryClient,
      reset,
      resetOnTransitionRef,
    ],
  );

  // Reinstall from the removed surface: clear the persisted removal sentinel
  // (so the desktop's convergeReady stops short-circuiting to the removed
  // outcome), then re-run a normal convergeReady.
  const reinstall = useCallback((): void => {
    const management = runnerHost.hostManagement;
    if (management === null) return;
    // Optimistically drop the removed latch so the surface flips to the
    // provisioning spinner immediately. Also mirror it into the removal-state
    // query cache - otherwise a `true` it fetched before this click would
    // still OR back in below and hold the surface on `removed`.
    const removalKey = runnerQueryKeys.hostRemovalState(management);
    const previous = queryClient.getQueryData<HostRemovalState>(removalKey);
    setRemoved(false);
    setRecoveryInFlight("reinstall");
    // A read begun before this press would put the removal back.
    void queryClient.cancelQueries({ queryKey: removalKey });
    queryClient.setQueryData(removalKey, { removedByUser: false });
    void management.clearRemoval().then(
      () => {
        queryClient.setQueryData(
          runnerQueryKeys.traycerRemoved(management),
          null,
        );
        run(false, "reinstall", "reinstall");
      },
      (error: unknown) => {
        // The sentinel couldn't be cleared, so convergeReady would just
        // short-circuit back to the removed outcome. Restore the removed
        // surface instead of flashing a spinner through a wasted round-trip;
        // the user can retry Reinstall.
        setRemoved(true);
        setRecoveryInFlight(null);
        queryClient.setQueryData(
          removalKey,
          previous ?? { removedByUser: true },
        );
        // The restore alone was the entire feedback, and it is ambiguous: the
        // Reinstall button reappearing looks identical to a click that never
        // registered. Say the request failed, through the shared runner
        // handler so a typed bridge error keeps its own message.
        toastFromRunnerError(error, "Couldn't reinstall the host. Try again.");
      },
    );
  }, [queryClient, run, runnerHost.hostManagement]);

  // Keep automatic startup out of this hook. Before enrollment or PID
  // metadata supplies a host ID, the selection authority cannot ask for a
  // host. Desktop's `armLocalHostBootOnSignIn` handles first boot, checking
  // sign-in and removal and retrying with backoff.
  //
  // Once a host exists, the selection authority requests steady-state recovery
  // via `LocalHostEnsurePort` regardless of the window selection. A second
  // automatic caller can duplicate startup or mask ensure failure. The
  // authority needs the outcome to tell when no usable lease remains and
  // ensure is unavailable or failed. The registry never starts processes.
  void attemptedRef;

  // To catch later removals while provisioning is enabled, the query
  // re-activates on every not-ready transition (see its `enabled`), and its
  // result is read directly below (derived, not synced into state) so it
  // short-circuits straight to the removed surface per `getRemovalState`'s
  // contract instead of falling through to the generic unavailable/Retry card.
  const removalState = useRunnerHostRemovalStateQuery({
    enabled: canProvision && !args.isReady,
  });
  const isRemoved = removed || removalState.data?.removedByUser === true;

  const mutationLane = statusQuery.data?.mutation ?? null;
  const progress =
    convergeReady.isPending && mutationLane?.kind === "ensure"
      ? mutationLane.progress
      : null;

  const ensureFailure = hasManagement
    ? settledEnsureFailure(statusQuery.data, convergeReady.isPending)
    : null;
  const failed = ensureFailure !== null || convergeReady.error !== null;
  const retry = useCallback(
    () => run(false, "recovery", failed ? "retry" : "start"),
    [failed, run],
  );
  const force = useCallback(() => run(true, "update", null), [run]);

  // Stable identity: this object is threaded through `HostProvisioningLifecycle`
  // into the readiness controller's memos. Returning a fresh literal (with
  // fresh `retry`/`force` arrows) invalidated every one of them on each render,
  // so the readiness context value churned and re-ran all its consumers.
  return useMemo(
    () => ({
      // Removal reads stop once ready. Keep showing manual Retry and
      // forced update progress and errors while management is available,
      // even when the busy host is ready.
      isProvisioning: hasManagement && convergeReady.isPending,
      error: hasManagement ? convergeReady.error : null,
      ensureFailure,
      progress,
      lastProgress: hasManagement ? failedProgress : null,
      hostBusy: hasManagement && inBusyKeepFlow,
      removed: hasManagement && isRemoved,
      removalChecked: hasManagement && removalState.data !== undefined,
      removalPending: hasManagement && removalState.isLoading,
      canManageHost: hasManagement,
      recoveryInFlight: hasManagement ? recoveryInFlight : null,
      retry,
      force,
      reinstall,
    }),
    [
      convergeReady.error,
      convergeReady.isPending,
      ensureFailure,
      failedProgress,
      force,
      hasManagement,
      inBusyKeepFlow,
      isRemoved,
      progress,
      recoveryInFlight,
      removalState.data,
      removalState.isLoading,
      reinstall,
      retry,
    ],
  );
}

/**
 * Mounts the local-host provisioning lifecycle and projects it to its readers.
 *
 * A render-prop rather than a context on purpose: it has exactly one mount
 * (the readiness controller, see this module's header) and one reader tree
 * below it, and the projection is already memoized for that reader's memos.
 */
export function HostProvisioningController(props: {
  readonly enabled: boolean;
  readonly isReady: boolean;
  readonly children: (lifecycle: HostProvisioningLifecycle) => ReactNode;
}): ReactNode {
  const runnerHost = useRunnerHost();
  // THE LANE, not this renderer's own mutation state. A first launch is driven by
  // the desktop's launch reconciler, so `provisioning.isProvisioning` is false
  // and `provisioning.progress` is null throughout the very install that trips
  // the staged wait: a renderer-side observer sees only the work it started
  // itself (see `useHostProvisioningProgress`).
  const laneStatus = useRunnerHostControllerStatusQuery();
  const laneProgress = laneStatus.data?.mutation?.progress ?? null;
  const advanceKey = laneProgressAdvanceKey(laneProgress);
  const laneStage = laneProgress?.stage ?? null;
  const installing = laneStage !== null && INSTALL_STAGES.has(laneStage);
  // A snapshot can arrive after Retry starts but before its pending render.
  // Only a settled failure can be reset when the local host answers or stops.
  const resetOnTransitionRef = useRef<(() => void) | null>(null);
  const { state, stage } = useLocalHostStartupState(
    runnerHost,
    advanceKey,
    resetOnTransitionRef,
  );
  const provisioning = useHostProvisioning({
    resetOnTransitionRef,
    enabled: props.enabled && state?.kind === "unavailable",
    isReady: props.isReady,
  });
  const localHostState = localHostLifecycleState(state);
  const queryClient = useQueryClient();
  const { hostManagement } = runnerHost;
  useEffect(() => {
    // A host that runs here again, also one a terminal installed, ends what
    // the last removal left.
    if (localHostState === "ready" && hostManagement !== null) {
      queryClient.setQueryData(
        runnerQueryKeys.traycerRemoved(hostManagement),
        null,
      );
    }
  }, [hostManagement, localHostState, queryClient]);
  // Memoized for the same reason as `provisioning` above: the readiness
  // controller memoizes on this object, so a fresh literal per render made
  // that memo - and the context value built from it - recompute every time.
  const lifecycle = useMemo<HostProvisioningLifecycle>(
    () => ({ localHostState, slowStartStage: stage, installing, provisioning }),
    [localHostState, provisioning, installing, stage],
  );
  return props.children(lifecycle);
}

function localHostLifecycleState(
  state: LocalHostState | null,
): HostProvisioningLifecycle["localHostState"] {
  if (state === null) return "unknown";
  return state.kind === "ready" ? "ready" : "unavailable";
}

interface LocalHostStartupState {
  readonly state: LocalHostState | null;
  readonly stage: LocalHostStartupStage;
}

/**
 * The local host snapshot and staged wait.
 *
 * Staged wait:
 *   1. "loading" - the immediate waiting state, no Retry affordance. The
 *      default on mount and after every Ready -> not-ready transition.
 *   2. "slow" - entered after `LOCAL_HOST_SLOW_START_THRESHOLD_MS` has
 *      elapsed without a usable snapshot; this is what puts a Retry
 *      (respawn) in front of the user.
 *   A usable snapshot arriving at any point returns the surfaces to ready
 *   without requiring the user to click anything.
 *
 * `IRunnerHost.onLocalHostChange(...)` is the only source of truth - there is
 * no `getLocalHost()` accessor. The runner contract requires the handler to
 * fire synchronously on subscribe, so the first render already knows the
 * snapshot ({@link readLocalHostState}); on a runner that never emits (a
 * future custom host that breaks the contract) the state stays unknown rather
 * than invent a snapshot.
 */
function useLocalHostStartupState(
  runnerHost: IRunnerHost,
  /**
   * The host controller lane's advance fingerprint, from
   * {@link laneProgressAdvanceKey}. Passed IN rather than read here because the
   * lane read has to happen where `HostProvisioningController` already reads it -
   * this hook runs before `useHostProvisioning`, whose `enabled` depends on the
   * state this hook produces, so reading the lane here would close that loop.
   */
  advanceKey: string | null,
  resetOnTransitionRef: RefObject<(() => void) | null>,
): LocalHostStartupState {
  const [state, setState] = useState<LocalHostState | null>(() =>
    readLocalHostState(runnerHost),
  );
  const [stage, setStage] = useState<LocalHostStartupStage>("loading");

  useEffect(() => {
    let cancelled = false;
    let previous: LocalHostState["kind"] | undefined;
    let awaitingAnswer = false;
    const subscription = runnerHost.onLocalHostChange((next) => {
      if (cancelled) {
        return;
      }
      const nextState = computeLocalHostState(next);
      setState(nextState);
      // A host that comes back `busy` exists but has not answered yet, so the
      // failed start still explains the wait until it is `available`.
      const answered =
        awaitingAnswer &&
        nextState.kind === "ready" &&
        nextState.snapshot.availability === "available";
      const stopped = previous === "ready" && nextState.kind === "unavailable";
      if (answered || stopped) {
        resetOnTransitionRef.current?.();
        resetOnTransitionRef.current = null;
      }
      if (stopped) setStage("loading");
      if (nextState.kind === "unavailable") awaitingAnswer = true;
      if (answered) awaitingAnswer = false;
      previous = nextState.kind;
    });

    return () => {
      cancelled = true;
      subscription.dispose();
    };
  }, [runnerHost, resetOnTransitionRef]);

  const isReady = state !== null && state.kind === "ready";
  // The last POSITION the lane was seen at, which is what the staged wait below
  // restarts on. Not the raw key: that changes on transitions to `null` too, and
  // a wait restarted by absence-of-evidence is the wrong direction entirely.
  //
  // A priming fetch can briefly replace a pushed event with null. Restarting
  // then would delay Retry on a stuck download.
  //
  // "Advance" means A DIFFERENT position, not a greater one. A stage change
  // resets `percent` to a lower number (download 90% -> extract 5%), so
  // requiring monotonic increase would read a legitimate transition as a stall.
  const [lastAdvance, setLastAdvance] = useState<string | null>(null);
  // Adjusted DURING RENDER, the same documented pattern the ready latch uses -
  // not in an effect. React re-runs this render immediately, before committing,
  // so the wait below sees the new position in the same pass. In an effect it
  // would land one commit late, which is a frame in which the timer is still
  // running against the previous position.
  //
  // `null` is not a position, so it neither advances nor rewinds the wait: an
  // accepted-but-silent lane keeps whatever timer is already running, which is
  // what lets it promote on schedule.
  if (advanceKey !== null && advanceKey !== lastAdvance) {
    setLastAdvance(advanceKey);
    // A new position clears the slow warning. The effect skips `slow`, so
    // return to loading to rearm Retry in case progress stalls again.
    setStage((current) => (current === "slow" ? "loading" : current));
  }

  // `lastAdvance` is a DEPENDENCY, and that is the entire mechanism: React tears
  // down and re-runs this effect whenever the lane reaches a new position, which
  // restarts the timer from zero. So the threshold measures time since progress
  // last moved rather than time since the wait began. Repeated identical events
  // leave it untouched, so a chatty stall still promotes on schedule.
  useEffect(() => {
    if (isReady || stage === "slow") {
      return;
    }
    const timer = setTimeout(() => {
      setStage("slow");
    }, LOCAL_HOST_SLOW_START_THRESHOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isReady, stage, lastAdvance]);

  return { state, stage };
}

/**
 * The snapshot the runner holds now, read through the subscription's
 * synchronous first call. The first render must already know a running host:
 * read as unknown, it would let the readiness gate draw for one commit over a
 * Start page that is about to open.
 */
function readLocalHostState(runnerHost: IRunnerHost): LocalHostState | null {
  let current: LocalHostState | null = null;
  runnerHost
    .onLocalHostChange((snapshot) => {
      current = computeLocalHostState(snapshot);
    })
    .dispose();
  return current;
}

function computeLocalHostState(
  snapshot: LocalHostSnapshot | null,
): LocalHostState {
  if (snapshot === null) {
    return { kind: "unavailable" };
  }
  if (snapshot.websocketUrl.length === 0) {
    return { kind: "unavailable" };
  }
  return { kind: "ready", snapshot };
}
