import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouterState } from "@tanstack/react-router";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { AppHeader } from "@/components/layout/header/app-header";
import { EndRunningCall } from "@/components/layout/voice/end-running-call";
import { HostBootCard } from "@/components/centered-card";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { HostEnsureFailureMessage } from "@/components/host/host-ensure-failure-message";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { LocalBootstrapAttempts } from "@/components/host/local-bootstrap-attempts";
import {
  BootstrapLogDisclosure,
  LocalHostBodyShell,
} from "@/components/local-host-loading";
import { hostFailureReportIssueAction } from "@/components/layout/host-failure-report";
import { compatibilityPresentation } from "@/components/layout/host-compatibility-presentation";
import {
  HostReadinessControllerContext,
  admitsAppBeforeHost,
  admitsStartPageBeforeHost,
  gateBlocksApp,
  gateCardReadiness,
  gateCoverReadiness,
  gateLatch,
  isHostDialable,
  type GateCoverReadiness,
  type GateDrawnReadiness,
  targetPresentsLocalHostLifecycle,
  projectDefaultHostReadiness,
  resolveSurfaceReadiness,
  useHostReadinessController,
  useSurfaceReadiness,
  windowNarratorOwns,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
  type HostReadinessScope,
  type HostTargetKind,
  type SurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import {
  HostProvisioningController,
  type HostProvisioningLifecycle,
} from "@/components/host/host-provisioning-controller";
import { GATE_BYPASS_PATH_PREFIX } from "@/lib/host/gate-bypass-path";
import { publishThisComputerStarting } from "@/lib/host/this-computer-starting";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { resolveAppWideHostClient } from "@/lib/host/binding-host-client";
import { recoverPoolSession } from "@/lib/host/pool-session-opener";
import { useDerivedEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostDiscoveryConcluded } from "@/hooks/host/use-host-discovery-concluded";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { listsNoOwnComputer } from "@/hooks/host/use-no-own-computer";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import {
  findLease,
  isServingLease,
  windowNarrationAwaitsDiscovery,
} from "@/lib/host/window-narration";
import {
  useHostCompatibility,
  type HostCompatibility,
} from "@/lib/host/compatibility-state";
import {
  useRunnerHost,
  useRunnerHostOrNull,
} from "@/providers/use-runner-host";
import { requestAppQuit } from "@/lib/desktop-app-lifecycle";
import { useRunnerHostLifecycleQuery } from "@/hooks/runner/use-runner-host-lifecycle-query";
import { useRunnerHostLifecycleSetMutation } from "@/hooks/runner/use-runner-host-lifecycle-set-mutation";
import {
  NO_LOCAL_HOST_DESKTOP_LEAD,
  NO_LOCAL_HOST_DESKTOP_TAIL,
  NO_LOCAL_HOST_INSTALL_COMMAND,
  NO_LOCAL_HOST_RUN_HERE_APPLIED,
  NO_LOCAL_HOST_RUN_HERE_LABEL,
  hostLifecycleSetRefusalCopy,
} from "@/lib/host/host-lifecycle-copy";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { cn } from "@/lib/utils";
import { BELOW_APP_HEADER_TOP_CLASS } from "@/components/layout/header/app-header-height";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthStatus,
} from "@/stores/auth/auth-store";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { defaultStageShape } from "@/lib/sandboxes/sandbox-stage-model";
import { useStagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** A single signed-in owner for host reachability and lifecycle state. */
export function HostReadinessControllerProvider(props: {
  readonly onConfigureShell: () => void;
  readonly onOpenSettings: () => void;
  /**
   * Whether the window is showing its Start page, from the caller's router
   * (`useStartPageShown`): this controller sits above the router.
   */
  readonly startPageShown: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const runnerHost = useRunnerHost();
  const authStatus = useAuthStore((state) => state.status);
  // The authority can name a computer before its directory entry arrives.
  const effectiveHostId = useDerivedEffectiveHostId();
  // The authority's own verdicts, for the default-host readiness arm below.
  const leases = useHostLeases();
  const authorityAttached = useSelectionAuthorityAttached();
  // This machine's host can be known while a different computer serves.
  const authorityTargetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  const shellAdmission = useShellLocalPlaneAdmission();
  const servingPeerHostId = useServingPeerHostId();
  // The pool, or a computer other than the effective one, serves the window
  // while the effective computer (usually this machine's own) still starts.
  const servedElsewhere =
    servingPeerHostId === POOL_HOST_ID ||
    (servingPeerHostId !== effectiveHostId &&
      isServingLease(findLease(leases, servingPeerHostId)));
  // The app-wide client, resolved from that id. It used to be the spine, whose
  // answer came from the active slot; P4.2 deleted the slot, so the id-pinned
  // requester is what reports "the effective host, once its row exists".
  //
  // APP-WIDE BY CONSTRUCTION: this controller is a top-level provider, so every
  // host-scoped surface renders INSIDE it and none can re-provide above it. The
  // explicit hook is what keeps that true if the tree ever moves - this is the
  // app's readiness authority, and a controller reporting a settings panel's
  // host would gate the whole window on a machine the user is only inspecting.
  const client = useMemo(
    () => resolveAppWideHostClient(binding, effectiveHostId),
    [binding, effectiveHostId],
  );
  const readiness = useReactiveHostReadiness(client);
  const directoryEntries = useHostDirectoryEntries(
    binding === null ? null : binding.directory,
  );
  const activeEntry = directoryEntries.find(
    (entry) => entry.hostId === readiness.hostId,
  );
  // Subscribed, not read at render time: every dialability answer below is
  // ready-session-aware, and a readiness flip changes no directory value.
  // The lookup's identity changes exactly when some listed host's readiness
  // does, which is what re-runs the memoized context value and re-renders
  // every readiness consumer.
  const hasReadySessionFor = useRemoteSessionsPollReadiness(
    useMemo(
      () => directoryEntries.map((entry) => entry.hostId),
      [directoryEntries],
    ),
  );
  const defaultHostDialable = isHostDialable(
    activeEntry,
    activeEntry !== undefined && hasReadySessionFor(activeEntry.hostId),
  );
  const selectedEntry = client === null ? null : client.getActiveHost();
  const targetEntry = selectedEntry ?? activeEntry;
  const targetKind = resolveHostTargetKind(targetEntry);
  const compatibility = useHostCompatibility();
  const selectionIntent: LocalBootSelection | null =
    binding === null
      ? null
      : {
          selectedHostId: effectiveHostId,
          localHostId: binding.directory.getLocalHostId(),
        };
  const localBootIntent = resolveLocalBootIntent({
    hasLocalHost: runnerHost.hasLocalHost,
    targetEntry,
    selectionIntent,
  });
  const localHostId =
    selectionIntent === null ? null : selectionIntent.localHostId;
  const targetsThisMachine = authorityAimsAtThisMachine({
    attached: authorityAttached,
    targetHostId: authorityTargetHostId,
    localHostId,
    hasLocalHost: runnerHost.hasLocalHost,
  });
  const discoveryConcluded = useHostDiscoveryConcluded();
  // A pool build is served without a computer, so an empty list holds nothing.
  const poolBuild = readProcessHostRpcTierPlan().pool !== null;
  const awaitingDiscovery =
    !poolBuild &&
    windowNarrationAwaitsDiscovery({
      attached: authorityAttached,
      effectiveHostId,
      localHostExpected: runnerHost.hasLocalHost,
      discoveryConcluded,
      leases,
      targetHostId: authorityTargetHostId,
    });
  // Keyed on INTENT, not on "not remote". Keying it on the latter armed the
  // real local lifecycle for an unresolved remote selection:
  // `HostProvisioningController` forwards enablement whenever the local
  // snapshot is unavailable, which fires `convergeReady`, enables the
  // removal-state read, and burns the one-shot attempt latch on an episode
  // belonging to a machine the user is not pointed at. `hasLocalHost` is
  // folded into the intent - a shell with no local host is never booting one.
  // SURFACE, not capability - and worth stating what this still drives, because
  // its name outlived its old job. The automatic launch-time `convergeReady`
  // was retired (D14/C5), so this no longer arms any process: what `enabled`
  // reaches now is the removal-sentinel read in `useHostProvisioning`
  // (`useRunnerHostRemovalStateQuery`), which asks this machine's own disk
  // whether the user removed Traycer's background components. Every other
  // lifecycle fact and gesture there is gated on `hasManagement` instead.
  //
  // That read is a purely local question, so it is admitted for `unverified`
  // like the rest of the local plane - the same predicate this file already
  // applies in `DefaultHostReadyGate` and `resolveSurfaceReadiness`. Left on
  // the verdict, an offline user whose host had been removed got the generic
  // "couldn't reach the host" narration with a Retry that could never succeed,
  // instead of the removed card that tells them what actually happened.
  const canProvision = admitsLocalPlane(authStatus) && localBootIntent;
  const directory = binding === null ? null : binding.directory;
  const runtimeHostClient = binding === null ? null : binding.hostClient;
  const recoverPool = useCallback(() => {
    if (runtimeHostClient !== null) {
      recoverPoolSession(runtimeHostClient, "user-retry");
    }
  }, [runtimeHostClient]);
  // Stable identities: the presentation is memoized on its inputs, and a
  // fresh closure each render would re-run every readiness consumer in the
  // surface tree.
  const refreshDirectory = useCallback(() => {
    recoverPool();
    // A FAILED registry read is not an error here - `fetchRemoteOutcome`
    // collapses a throwing fetcher into the `failed` outcome that retains the
    // last-known entries, deliberately, so this button has nothing to report
    // in the case users actually hit. What can still reject is a subscriber
    // throwing out of the change emit, and letting that surface as an
    // unhandled rejection loses the stack. Log it and keep the click silent.
    directory?.refresh().catch((error: unknown) => {
      appLogger.warn("[host-readiness] directory refresh rejected", {
        error: describeLogError(error),
      });
    });
  }, [directory, recoverPool]);
  return (
    <HostProvisioningController
      enabled={canProvision}
      isReady={defaultHostDialable}
    >
      {(lifecycle) => (
        <HostReadinessControllerContents
          authStatus={authStatus}
          activeHostId={readiness.hostId}
          requestContextUserId={readiness.requestContextUserId}
          directoryEntries={directoryEntries}
          hasReadySessionFor={hasReadySessionFor}
          leases={leases}
          authorityAttached={authorityAttached}
          hasLocalHost={runnerHost.hasLocalHost}
          hasMobileNoHost={
            binding !== null &&
            (isWebApp()
              ? listsNoOwnComputer(binding.directory)
              : binding.directory.getCardinality() === "zero")
          }
          poolBuild={poolBuild}
          awaitingDiscovery={awaitingDiscovery}
          servedElsewhere={servedElsewhere}
          lifecycle={lifecycle}
          compatibility={compatibility}
          targetKind={targetKind}
          localBootIntent={localBootIntent}
          startPageShown={props.startPageShown}
          shellAdmitted={shellAdmission.admitted}
          targetsThisMachine={targetsThisMachine}
          localHostId={localHostId}
          onConfigureShell={props.onConfigureShell}
          onRecoverPool={recoverPool}
          onRefreshDirectory={refreshDirectory}
          onOpenSettings={props.onOpenSettings}
        >
          {props.children}
        </HostReadinessControllerContents>
      )}
    </HostProvisioningController>
  );
}

function HostReadinessControllerContents(props: {
  readonly authStatus: AuthStatus;
  readonly activeHostId: string | null;
  readonly requestContextUserId: string | null;
  readonly directoryEntries: ReadonlyArray<HostDirectoryEntry>;
  readonly hasReadySessionFor: (hostId: string) => boolean;
  /**
   * The authority's leases and its attach flag, threaded to the DEFAULT-HOST
   * arm of `resolveSurfaceReadiness`. Read there and nowhere else - the
   * tab-host arm stays a route question by design.
   */
  readonly leases: readonly HostLeaseSnapshot[];
  readonly authorityAttached: boolean;
  readonly hasLocalHost: boolean;
  readonly hasMobileNoHost: boolean;
  readonly poolBuild: boolean;
  /** `windowNarrationAwaitsDiscovery`, where the answer can be "no computer". */
  readonly awaitingDiscovery: boolean;
  readonly servedElsewhere: boolean;
  readonly lifecycle: HostProvisioningLifecycle;
  readonly compatibility: HostCompatibility;
  readonly targetKind: HostTargetKind;
  readonly localBootIntent: boolean;
  readonly startPageShown: boolean;
  /** `useShellLocalPlaneAdmission`, the gate's own admission. */
  readonly shellAdmitted: boolean;
  /** `authorityAimsAtThisMachine`. */
  readonly targetsThisMachine: boolean;
  /** This machine's own local host id, as the directory knows it. */
  readonly localHostId: string | null;
  readonly onConfigureShell: () => void;
  readonly onRecoverPool: () => void;
  readonly onRefreshDirectory: () => void;
  readonly onOpenSettings: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { onRecoverPool } = props;
  const lifecycleRetry = props.lifecycle.provisioning.retry;
  const retryProvisioning = useCallback(() => {
    onRecoverPool();
    lifecycleRetry();
  }, [onRecoverPool, lifecycleRetry]);
  const defaultHostPresentation = useMemo(
    () =>
      presentationFromLifecycle({
        lifecycle: props.lifecycle,
        compatibility: props.compatibility,
        targetKind: props.targetKind,
        localBootIntent: props.localBootIntent,
        configureShell: props.onConfigureShell,
        retryProvisioning,
        refreshDirectory: props.onRefreshDirectory,
        openSettings: props.onOpenSettings,
      }),
    [
      props.compatibility,
      props.lifecycle,
      props.localBootIntent,
      props.targetKind,
      props.onConfigureShell,
      retryProvisioning,
      props.onRefreshDirectory,
      props.onOpenSettings,
    ],
  );
  // ONE resolver, hoisted out of the controller memo so the latch below and the
  // context value cannot resolve readiness by two different routes.
  const resolveFor = useCallback(
    (scope: HostReadinessScope, tabHostId: string | null): SurfaceReadiness => {
      const readiness = resolveSurfaceReadiness({
        scope,
        tabHostId,
        authStatus: props.authStatus,
        activeHostId: props.activeHostId,
        requestContextUserId: props.requestContextUserId,
        directoryEntries: props.directoryEntries,
        hasReadySessionFor: props.hasReadySessionFor,
        hasLocalHost: props.hasLocalHost,
        hasMobileNoHost: props.hasMobileNoHost,
        poolBuild: props.poolBuild,
        servedElsewhere: props.servedElsewhere,
        leases: props.leases,
        authorityAttached: props.authorityAttached,
      });
      // The pool or another computer serving the app is ready whatever this
      // machine's own host is doing: switched off, removed or failed to start.
      return scope === "default-host" &&
        !(props.servedElsewhere && readiness.kind === "ready")
        ? projectDefaultHostReadiness({
            readiness,
            presentation: defaultHostPresentation,
          })
        : readiness;
    },
    // Depend on the individual fields this closes over, like the presentation
    // memo above. `props` is a fresh object every render, so listing it defeated
    // the memo entirely: the context value changed identity on each render and
    // re-ran every `useSurfaceReadiness` / `useHostReadinessController` consumer
    // across the surface tree.
    [
      defaultHostPresentation,
      props.activeHostId,
      props.authStatus,
      props.directoryEntries,
      props.hasReadySessionFor,
      props.hasLocalHost,
      props.hasMobileNoHost,
      props.poolBuild,
      props.servedElsewhere,
      props.leases,
      props.authorityAttached,
      props.requestContextUserId,
    ],
  );

  const resolveComputerReadiness = useCallback((): SurfaceReadiness => {
    const readiness = resolveSurfaceReadiness({
      scope: "default-host",
      tabHostId: null,
      authStatus: props.authStatus,
      activeHostId: props.activeHostId,
      requestContextUserId: props.requestContextUserId,
      directoryEntries: props.directoryEntries,
      hasReadySessionFor: props.hasReadySessionFor,
      hasLocalHost: props.hasLocalHost,
      hasMobileNoHost: props.hasMobileNoHost,
      poolBuild: props.poolBuild,
      servedElsewhere: false,
      leases: props.leases,
      authorityAttached: props.authorityAttached,
    });
    return projectDefaultHostReadiness({
      readiness,
      presentation: defaultHostPresentation,
    });
  }, [
    defaultHostPresentation,
    props.activeHostId,
    props.authStatus,
    props.directoryEntries,
    props.hasReadySessionFor,
    props.hasLocalHost,
    props.hasMobileNoHost,
    props.poolBuild,
    props.leases,
    props.authorityAttached,
    props.requestContextUserId,
  ]);

  // THE GATE'S LATCH, lifted from `DefaultHostReadyGate` because the window
  // modal now needs it too - see `HostReadinessController.hasBeenDefaultHostReady`
  // for why, and for why it stays render-adjusted rather than moving to an
  // effect. It is state adjusted DURING render (React's documented "adjusting
  // state when props change" pattern) rather than a ref read in render or a
  // `setState` in an effect: the gate's whole output is a function of it, so it
  // has to be render-visible, and React re-runs this render immediately - before
  // committing anything - instead of painting an un-latched frame first.
  //
  // Monotonic: set once, never cleared, so the widened re-render scope is one
  // extra pass per window rather than a recurring global invalidation.
  const [hasBeenDefaultHostReady, setHasBeenDefaultHostReady] =
    useState<boolean>(false);
  const defaultHostReadiness = resolveFor("default-host", null);
  if (defaultHostReadiness.kind === "ready" && !hasBeenDefaultHostReady) {
    setHasBeenDefaultHostReady(true);
  }
  const requestContextRestored = props.requestContextUserId !== null;
  const startPageAwaitingHost = useStartPageWait({
    computerReadiness: resolveComputerReadiness(),
    presentation: defaultHostPresentation,
    lifecycle: props.lifecycle,
    leases: props.leases,
    localHostId: props.localHostId,
    servedElsewhere: props.servedElsewhere,
    shellAdmitted: props.shellAdmitted,
    requestContextRestored,
    targetsThisMachine: props.targetsThisMachine,
    startPageShown: props.startPageShown,
  });
  useLayoutEffect(() => {
    publishThisComputerStarting(startPageAwaitingHost);
    return () => publishThisComputerStarting(false);
  }, [startPageAwaitingHost]);
  // Held until the ordinary ready latch takes over, even if the host never
  // answers.
  const openedBeforeHost = useOpenedBeforeHost(
    admitsAppBeforeHost({
      shellAdmitted: props.shellAdmitted,
      requestContextRestored,
      authorityAttached: props.authorityAttached,
      removalPending: props.lifecycle.provisioning.removalPending,
      awaitingDiscovery: props.awaitingDiscovery,
      readiness: defaultHostReadiness,
    }),
    hasBeenDefaultHostReady,
  );

  const controller = useMemo<HostReadinessController>(
    () => ({
      readinessFor: resolveFor,
      defaultHostPresentation,
      hasBeenDefaultHostReady,
      startPageAwaitingHost,
      openedBeforeHost,
    }),
    [
      resolveFor,
      defaultHostPresentation,
      hasBeenDefaultHostReady,
      startPageAwaitingHost,
      openedBeforeHost,
    ],
  );

  return (
    <HostReadinessControllerContext.Provider value={controller}>
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

/**
 * Whether the Start page waits for this machine's own host
 * (`HostReadinessController.startPageAwaitingHost`).
 *
 * Evaluated against this machine's own computer readiness (not `servedElsewhere`'s
 * immediate `ready`), with its own monotonic settle latch: once the computer
 * has been ready (or its start wait has ended on another peer),
 * `startPageWaitSettled` latches so a later host restart or switch never
 * re-enters the cold-start Start page wait.
 *
 * Another peer serving the window opens the gate at once, before `startPageShown`
 * or `removalChecked` settles, so the Start page can mount under it while
 * this machine's host is still starting. The wait arms on that first
 * frame too (`peerAwaitingLocalHost`), or the composer would draw that peer's
 * actions until those settle. A removal answered meanwhile ends
 * the wait through `presentation.removed`.
 */
function useStartPageWait(args: {
  readonly computerReadiness: SurfaceReadiness;
  readonly presentation: DefaultHostReadinessPresentation;
  readonly lifecycle: HostProvisioningLifecycle;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly localHostId: string | null;
  readonly servedElsewhere: boolean;
  readonly shellAdmitted: boolean;
  readonly requestContextRestored: boolean;
  readonly targetsThisMachine: boolean;
  readonly startPageShown: boolean;
}): boolean {
  const [startPageWaitSettled, setStartPageWaitSettled] =
    useState<boolean>(false);
  const [startPageAwaitingHost, setStartPageAwaitingHost] =
    useState<boolean>(false);
  // On a first install there is no host of this machine to come back to yet, so
  // the peer that serves meanwhile takes the page over.
  const servedOnFirstInstall =
    startPageAwaitingHost && args.servedElsewhere && args.localHostId === null;
  const waitEnded =
    servedOnFirstInstall ||
    startPageWaitEnded({
      computerReadiness: args.computerReadiness,
      servedElsewhere: args.servedElsewhere,
      localHostServing: isServingLease(
        findLease(args.leases, args.localHostId),
      ),
      installing: args.lifecycle.installing,
      presentation: args.presentation,
    });
  const nextStartPageWaitSettled =
    startPageWaitSettled ||
    args.computerReadiness.kind === "ready" ||
    waitEnded;
  if (nextStartPageWaitSettled !== startPageWaitSettled) {
    setStartPageWaitSettled(true);
  }
  const peerAwaitingLocalHost =
    args.servedElsewhere &&
    args.shellAdmitted &&
    args.requestContextRestored &&
    args.localHostId !== null &&
    args.targetsThisMachine &&
    windowNarratorOwns(args.computerReadiness);
  const nextStartPageAwaitingHost = startPageAwaitingHost
    ? !waitEnded
    : !nextStartPageWaitSettled &&
      (peerAwaitingLocalHost ||
        admitsStartPageBeforeHost({
          startPageShown: args.startPageShown,
          shellAdmitted: args.shellAdmitted,
          requestContextRestored: args.requestContextRestored,
          targetsThisMachine: args.targetsThisMachine,
          // A host this machine reports running has not been removed, and its
          // removal is never read: provisioning, and the read with it, is
          // armed only while the host is down. On a relaunch the host is up
          // before the page opens and still has to finish connecting.
          removalChecked: bootRemovalChecked(args.lifecycle),
          readiness: args.computerReadiness,
        }));
  if (nextStartPageAwaitingHost !== startPageAwaitingHost) {
    setStartPageAwaitingHost(nextStartPageAwaitingHost);
  }
  return nextStartPageAwaitingHost;
}

/** Keep the app mounted across selection and startup failures for this account. */
function useOpenedBeforeHost(admitted: boolean, waitEnded: boolean): boolean {
  const account = useAuthStore((state) =>
    admitsLocalPlane(state.status) ? (state.profile?.userId ?? null) : null,
  );
  const [waitingAccount, setWaitingAccount] = useState<string | null>(null);
  const nextWaitingAccount =
    !waitEnded && (admitted || waitingAccount === account) ? account : null;
  if (waitingAccount !== nextWaitingAccount) {
    setWaitingAccount(nextWaitingAccount);
  }
  return nextWaitingAccount !== null;
}

/**
 * Classifies the entry the default-host surface is pointed at. `undefined` -
 * no selection bound and no directory row for the active id - is `unknown`,
 * never local: see `HostTargetKind`. `mock` shells are local machines for
 * every purpose here, matching the pre-tri-state `kind !== "remote"` reading
 * for every entry that actually resolves.
 */
function bootRemovalChecked(lifecycle: HostProvisioningLifecycle): boolean {
  return (
    lifecycle.provisioning.removalChecked ||
    lifecycle.localHostState === "ready"
  );
}

function resolveHostTargetKind(
  entry: HostDirectoryEntry | undefined,
): HostTargetKind {
  if (entry === undefined) return "unknown";
  return entry.kind === "remote" ? "remote" : "local";
}

/**
 * Whether the app is booting THIS machine's own host - see
 * `DefaultHostReadinessPresentation.localBootIntent`.
 *
 * A resolved entry answers for itself. An UNRESOLVED target is decided by the
 * directory's IN-MEMORY selection intent - the live record of what the user
 * asked for, which exists before anything binds:
 *  - nothing selected -> a genuine cold local start (first install has no
 *    directory row until provisioning creates one);
 *  - the selected id IS this machine's local host -> local start, even while
 *    the host is down and its row is the non-dialable booting twin;
 *  - any other selected id -> a remote pick. Nothing local may arm, even
 *    though the row has not resolved yet. This is the case that used to run a
 *    real `convergeReady` against the wrong machine.
 *
 * The intent must come from memory, not from persisted keys: the local-id
 * write is best-effort and swallows failures, so on a machine with blocked
 * storage a local restart whose id write failed reads back as a remote pick.
 * That direction fails toward doing the wrong thing to the local machine,
 * which is the one thing this function exists to prevent.
 *
 * `selectionIntent === null` means there is no runtime binding yet. Nothing
 * can be effective in that state, so the only boot it can be is the local
 * one.
 */
interface LocalBootSelection {
  /**
   * The host this app is pointed at, or `null` when the authority has no
   * effective host at all (∅ - first run, or nothing usable). NOT resolved
   * against the directory: that is the point.
   */
  readonly selectedHostId: string | null;
  /** This machine's own local host id, as the directory knows it. */
  readonly localHostId: string | null;
}

function resolveLocalBootIntent(args: {
  readonly hasLocalHost: boolean;
  readonly targetEntry: HostDirectoryEntry | undefined;
  readonly selectionIntent: LocalBootSelection | null;
}): boolean {
  if (!args.hasLocalHost) return false;
  if (args.targetEntry !== undefined) return args.targetEntry.kind !== "remote";
  if (args.selectionIntent === null) return true;
  const { selectedHostId, localHostId } = args.selectionIntent;
  if (selectedHostId === null) return true;
  return localHostId !== null && selectedHostId === localHostId;
}

/**
 * The directory can know this computer's host before the authority does.
 * A different ID can appear briefly during re-enrollment. On a first install
 * neither knows one, and the host being installed is this machine's.
 */
function authorityAimsAtThisMachine(args: {
  readonly attached: boolean;
  readonly targetHostId: string | null;
  readonly localHostId: string | null;
  readonly hasLocalHost: boolean;
}): boolean {
  if (!args.attached) return false;
  if (args.localHostId === null) {
    return args.hasLocalHost && args.targetHostId === null;
  }
  return args.targetHostId === null || args.targetHostId === args.localHostId;
}

/**
 * Whether a Start page's wait for this machine's host is over
 * (`HostReadinessController.startPageAwaitingHost`): that host serves the
 * window - the default host is ready and no other peer serves, or another peer
 * serves the window and this host's lease serves too - or, with another peer
 * serving, this host is still being installed, or its start has failed, been
 * removed or gone slow. The page
 * then falls back to that peer's composer rather than wait on a start nothing
 * narrates while it serves.
 */
function startPageWaitEnded(args: {
  readonly computerReadiness: SurfaceReadiness;
  readonly servedElsewhere: boolean;
  readonly localHostServing: boolean;
  readonly installing: boolean;
  readonly presentation: DefaultHostReadinessPresentation;
}): boolean {
  if (!args.servedElsewhere) return args.computerReadiness.kind === "ready";
  if (args.localHostServing && args.computerReadiness.kind === "ready") {
    return true;
  }
  const { presentation } = args;
  return (
    args.installing ||
    presentation.provisioningError !== null ||
    presentation.ensureFailure !== null ||
    presentation.removed ||
    presentation.stage === "slow"
  );
}

function presentationFromLifecycle(args: {
  readonly lifecycle: HostProvisioningLifecycle;
  readonly compatibility: HostCompatibility;
  readonly targetKind: HostTargetKind;
  readonly localBootIntent: boolean;
  readonly configureShell: () => void;
  readonly retryProvisioning: () => void;
  readonly refreshDirectory: () => void;
  readonly openSettings: () => void;
}): DefaultHostReadinessPresentation {
  return {
    targetKind: args.targetKind,
    localBootIntent: args.localBootIntent,
    localHostState: args.lifecycle.localHostState,
    stage: args.lifecycle.slowStartStage,
    progress: args.lifecycle.provisioning.progress,
    lastProgress: args.lifecycle.provisioning.lastProgress,
    provisioningError: args.lifecycle.provisioning.error,
    ensureFailure: args.lifecycle.provisioning.ensureFailure,
    provisioning: args.lifecycle.provisioning.isProvisioning,
    removed: args.lifecycle.provisioning.removed,
    hostBusy: args.lifecycle.provisioning.hostBusy,
    canManageHost:
      targetPresentsLocalHostLifecycle(args.targetKind, args.localBootIntent) &&
      args.lifecycle.provisioning.canManageHost,
    retryProvisioning: args.retryProvisioning,
    forceProvisioning: args.lifecycle.provisioning.force,
    reinstall: args.lifecycle.provisioning.reinstall,
    configureShell: args.configureShell,
    refreshDirectory: args.refreshDirectory,
    openSettings: args.openSettings,
    compatibility: compatibilityPresentation(args.compatibility),
  };
}

export function HostScopeReady(props: {
  readonly scope: Exclude<HostReadinessScope, "none">;
  readonly children: ReactNode;
}): ReactNode {
  const readiness = useSurfaceReadiness(props.scope, null);
  return readiness.kind === "ready" ? props.children : null;
}

/**
 * The full-screen surface for a readiness kind the WINDOW NARRATOR does not
 * own - i.e. the only kinds this gate still draws for itself.
 *
 * Which kinds those are is a TYPE now, not a runtime check: `GateDrawnReadiness`
 * is `SurfaceReadiness` minus `ready` minus everything `windowNarratorOwns`
 * claims. That is what makes the deletions below provable rather than argued -
 * add a kind to the narrator without removing its case here and this file stops
 * compiling, instead of quietly reviving a second narrator.
 *
 * Exported for ONE reader outside this file: the boot-family screenshot gallery
 * (`__tests__/browser/host-boot-family-gallery.tsx`), which renders every face
 * of the launch. Production mounts it
 * only through `DefaultHostReadyGate`.
 */
export function SurfaceReadinessFallback(props: {
  readonly readiness: GateDrawnReadiness;
}): ReactNode {
  const controller = useHostReadinessController();
  const presentation = controller.defaultHostPresentation;
  const runnerHost = useRunnerHostOrNull();
  // A wait, not a terminal, so it draws what the rest of the launch draws.
  if (props.readiness.kind === "restoring-request-context") {
    return <LaunchMark testId="host-ready-gate-restoring-request-context" />;
  }
  // The same "no host" state on a DESKTOP launched with no local host (the
  // `none` lifecycle mode): the phone's copy would send the person to connect
  // a host "from this device", which is not what this machine needs - it can
  // run one again, and that is the one choice only this card can offer.
  if (
    props.readiness.kind === "mobile-no-host" &&
    runnerHost !== null &&
    runnerHost.hostLifecycle !== null
  ) {
    return <DesktopNoLocalHostFallback presentation={presentation} />;
  }
  // No install-progress read here any more. Every kind that HAD progress to
  // show (`loading-host`, `provisioning-host`, the slow-host card) belongs to
  // the window narrator now; the kinds left are terminals with nothing
  // streaming behind them.
  return (
    <FallbackFrame
      fallback={fallbackContent(props.readiness, presentation)}
      testId={`host-ready-gate-${props.readiness.kind}`}
      messageTestId={
        props.readiness.kind === "mobile-no-host" ? "mobile-no-host" : null
      }
    />
  );
}

/**
 * COLD-START default-host gate: holds the app back only until the window knows
 * which app to show - the session is restored, the selection authority has
 * attached, and this machine's host is known not to have been removed. It does
 * not wait for a host to connect (`HostReadinessController.openedBeforeHost`):
 * every surface says for itself what a missing host costs it, and a local
 * terminal reached later (a removed host, a failed provision) draws the card
 * OVER the app rather than in place of it.
 *
 * Once open the gate LATCHES and never replaces the app again (one exception
 * below). Blocking a second time is what made every host
 * switch - and every transient probe failure on a host that was running the
 * whole time - throw away the entire DOM: editors, terminals, scroll
 * positions, popovers. The recovery actions did not disappear with the block:
 * they are the window modal's now (D11), which derives from the
 * authority's leases and narrates once, for the window, wherever the app is.
 *
 * Latch semantics: per-window runtime state, so a window reload always
 * re-gates.
 *
 * Three properties are deliberate and must not be "simplified" away:
 *
 *  - It renders through `SurfaceReadinessFallback`, the same mapping the
 *    in-surface slot uses, so every recovery action (retry / force update /
 *    reinstall / report) survives the cold-start block. Collapsing this to a
 *    generic spinner - or re-deriving the surface here - would strand a user
 *    whose host cannot start, the exact lockout traycer#738 exists to prevent.
 *  - `/settings` still bypasses it. The splash's own "Configure shell" button
 *    navigates there, so gating settings on a ready host would make the
 *    escape hatch unreachable from the screen that offers it.
 *  - `mobile-no-host` keeps the full-screen surface even post-latch
 *    (`postLatchSurfaceFor`): a mobile shell with no host at all has no app
 *    worth keeping mounted, and it is not reachable from a desktop switch.
 *
 * Readiness and presentation both come from the one controller above; this
 * adds no second subscription.
 */
export function DefaultHostReadyGate(props: {
  readonly children: ReactNode;
}): ReactNode {
  const readiness = useSurfaceReadiness("default-host", null);
  const shellAdmission = useShellLocalPlaneAdmission();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // The latch is no longer this component's state - it moved to the readiness
  // controller so the window modal can read it too. See
  // `HostReadinessController.hasBeenDefaultHostReady`, which carries the reason
  // it stays render-adjusted rather than becoming an effect.
  const controller = useHostReadinessController();
  // Both questions come from ONE place, shared with the window modal. They are
  // genuinely different questions: for a narrator-owned kind this gate can
  // block while drawing no card of its own, leaving the words to the modal. Deriving either
  // one here as well as there is what let two surfaces narrate one failure.
  const predicateInput = {
    readiness,
    ...gateLatch(controller),
    // Admission, not validation: an `unverified` session DOES have a local
    // host that can be ready, so the gate must be allowed to narrate its
    // startup rather than short-circuit to "not signed in" and mount the app
    // over a host that cannot serve it yet.
    //
    // On a shell with no local host that premise fails, and `gateBlocksApp`'s
    // own reason for the `!signedIn` short-circuit is exactly this case -
    // "blocking anyone else would hide the sign-in surface behind a host that
    // cannot exist yet". An `unverified` relay-only session cannot reach a host
    // at all (the relay wants a cloud credential it does not have), so it must
    // NOT be held behind a readiness card in front of the auth surface that is
    // the only thing that can fix it.
    signedIn: shellAdmission.admitted,
    bypassed: pathname.startsWith(GATE_BYPASS_PATH_PREFIX),
  };
  const sandboxBootstrap = useHostlessSandboxBootstrap(readiness);
  const inWhatsNew = useWhatsNewStore((state) => state.drawn);
  if (sandboxBootstrap === "open" || !gateBlocksApp(predicateInput)) {
    const cover = inWhatsNew ? null : gateCoverReadiness(predicateInput);
    // Settings, or a sandbox the person can start, keeps the app open with no
    // computer to hold a call.
    const openWithoutHost = gateBlocksApp({
      ...predicateInput,
      bypassed: false,
    });
    return (
      <>
        {props.children}
        {cover === null ? null : <EarlyAppTerminalCover readiness={cover} />}
        {openWithoutHost ? <EndRunningCall reason="unreachable" /> : null}
      </>
    );
  }
  // The frame stays (header + background) so the block still looks like the
  // app rather than a blank document, and so a user whose modal is suppressed
  // on `/settings` is not left staring at nothing.
  //
  // `null` here means the window narrator owns this kind: `ready` and the
  // not-blocking cases are already gone via `gateBlocksApp` above. The card gets
  // the NARROWED value, so it cannot be handed a kind the narrator speaks for
  // even by accident.
  const cardReadiness = gateCardReadiness(predicateInput);
  return (
    <div
      className="flex min-h-safe-svh w-full flex-col bg-background text-foreground"
      data-testid="host-ready-gate"
      data-readiness={readiness.kind}
    >
      <EndRunningCall reason="unreachable" />
      <AppHeader variant="host-loading" />
      {cardReadiness === null || sandboxBootstrap === "checking" ? (
        <LaunchMark testId="host-gate-launch-mark" />
      ) : (
        <SurfaceReadinessFallback readiness={cardReadiness} />
      )}
    </div>
  );
}

/**
 * Whether a person with no host at all (`mobile-no-host`) gets the app anyway
 * because a sandbox can be their first host: the landing composer has one
 * staged, or the catalogue offers a shape to stage. The composer's picker and
 * its staged send create it, and the handoff pins the composer to it. Every
 * other readiness is the gate's as before.
 *
 * On the website a personal sandbox already listed opens the app too, in any
 * state on its way: the app never moves itself to a sandbox, so the readiness
 * stays `mobile-no-host` from its create to its first answer. `checking` holds
 * the no-host card back while the catalogue may still open the app.
 */
function useHostlessSandboxBootstrap(
  readiness: SurfaceReadiness,
): "open" | "checking" | "closed" {
  const noHost = readiness.kind === "mobile-no-host";
  const binding = useHostBinding();
  const staged = useStagedSandbox(useComposerSurfaceHostKey()) !== null;
  const catalogueQuery = useSandboxCatalogue(noHost);
  const catalogue = catalogueQuery.data ?? null;
  if (!noHost) return "closed";
  if (staged || (catalogue !== null && defaultStageShape(catalogue) !== null))
    return "open";
  if (!isWebApp()) return "closed";
  if (binding !== null && listsPersonalSandbox(binding.directory))
    return "open";
  return catalogueQuery.isLoading ? "checking" : "closed";
}

function listsPersonalSandbox(
  directory: Pick<HostDirectoryService, "snapshot">,
): boolean {
  return directory
    .snapshot()
    .some(
      (entry) =>
        isRemoteHostDirectoryEntry(entry) &&
        entry.sandbox !== null &&
        entry.owner?.kind === "user" &&
        entry.sandbox.state !== "destroying" &&
        entry.sandbox.state !== "destroyed" &&
        entry.sandbox.state !== "failed",
    );
}

/** The launch mark in the gate's frame, for a wait that holds the app back. */
function LaunchMark(props: { readonly testId: string }): ReactNode {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <HostBootSurface testId={props.testId} />
    </div>
  );
}

/**
 * The gate's own full-screen card, drawn through the SHARED boot card.
 *
 * This frame adds only the message, the optional detail line, a body slot and
 * the action row.
 */
function FallbackFrame(props: {
  readonly fallback: ReadinessFallback;
  readonly testId: string;
  readonly messageTestId: string | null;
}): ReactNode {
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-background p-6 text-foreground"
      data-testid={props.testId}
    >
      <FallbackCard
        fallback={props.fallback}
        messageTestId={props.messageTestId}
        viewportCapped={false}
      />
    </div>
  );
}

/**
 * A local terminal reached after the app opened before its host
 * (`gateCoverReadiness`): the gate's own card and recovery, drawn over the
 * app the way the narrator's startup card is - a `pointer-events-none` layer
 * below the header with only the card live - so a composer underneath keeps
 * its editor, focus and text through a Retry or a Reinstall.
 */
function EarlyAppTerminalCover(props: {
  readonly readiness: GateCoverReadiness;
}): ReactNode {
  const { defaultHostPresentation } = useHostReadinessController();
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-50 flex items-center justify-center p-6 text-foreground",
        BELOW_APP_HEADER_TOP_CLASS,
      )}
      data-testid={`host-ready-gate-cover-${props.readiness.kind}`}
    >
      <FallbackCard
        fallback={fallbackContent(props.readiness, defaultHostPresentation)}
        messageTestId={null}
        viewportCapped
      />
    </div>
  );
}

function FallbackCard(props: {
  readonly fallback: ReadinessFallback;
  readonly messageTestId: string | null;
  readonly viewportCapped: boolean;
}): ReactNode {
  const hasActionsRow =
    props.fallback.actions.length > 0 || props.fallback.footer !== null;
  return (
    <HostBootCard
      testId={null}
      dataset={{}}
      viewportCapped={props.viewportCapped}
    >
      {props.fallback.title === null ? null : (
        // The same heading treatment as the narrator's titled faces
        // (`WindowHostStartupCard`): a settled failure gets a title, and the
        // two cards that can say "this machine's host didn't start" say it
        // in the same type on the same card.
        <h2 className="font-heading text-lg leading-none font-medium">
          {props.fallback.title}
        </h2>
      )}
      {props.fallback.message === null ? null : (
        <p
          data-testid={props.messageTestId}
          className="text-ui-sm text-muted-foreground"
        >
          {props.fallback.message}
        </p>
      )}
      {props.fallback.body}
      {hasActionsRow ? (
        <div className="flex flex-wrap justify-center gap-2">
          {props.fallback.actions.map((action) => (
            <Button
              key={action.testId}
              type="button"
              size="sm"
              variant={action.variant}
              disabled={action.disabled}
              onClick={action.onClick}
              data-testid={action.testId}
            >
              <span className="inline-flex items-center gap-1.5">
                <span>{action.label}</span>
                {action.pending ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId={`${action.testId}-spinner`}
                    variant={undefined}
                  />
                ) : null}
              </span>
            </Button>
          ))}
          {props.fallback.footer}
        </div>
      ) : null}
    </HostBootCard>
  );
}

/** Add a computer, in place: the app this card stands for is not mounted. */
function ConnectFirstComputer(): ReactNode {
  const binding = useHostBinding();
  const openDialog = useAddHostDialogStore((state) => state.openDialog);
  const closeDialog = useAddHostDialogStore((state) => state.closeDialog);
  // The computer that connects takes the card away. Left open, the dialog
  // would come up over Settings later.
  useEffect(() => closeDialog, [closeDialog]);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          openDialog(binding?.directory.knownHostIds() ?? []);
        }}
      >
        Connect a computer
      </Button>
      <AddHostDialog />
    </>
  );
}

interface ReadinessFallbackAction {
  readonly label: string;
  readonly testId: string;
  readonly variant: "default" | "destructive" | "outline";
  readonly disabled: boolean;
  /**
   * Shows the inline spinner beside an UNCHANGED label, the way every gate
   * card did before consolidation and the way this app states pending work
   * everywhere else. Dropping it left a Retry that only greyed out, which
   * reads as "broken" rather than "working".
   */
  readonly pending: boolean;
  readonly onClick: () => void;
}

interface ReadinessFallback {
  /** The heading of a SETTLED state, or null for a card that is only a line. */
  readonly title: string | null;
  readonly message: string | null;
  /** Rich slot content rendered between the message and the actions row. */
  readonly body: ReactNode | null;
  /** Rich content rendered alongside the action buttons, in the same row. */
  readonly footer: ReactNode | null;
  readonly actions: ReadonlyArray<ReadinessFallbackAction>;
}

/**
 * The gate-drawn kinds that are TERMINALS - a card with a message and actions
 * rather than a wait. `restoring-request-context` is a wait and draws the boot
 * surface instead (see `SurfaceReadinessFallback`), so it is carved out here
 * at the type level: the switch below is total over what is left, and a new
 * gate-drawn kind has to say which of the two it is.
 */
type GateTerminalReadiness = Exclude<
  GateDrawnReadiness,
  { readonly kind: "restoring-request-context" }
>;

/**
 * Three kinds, and the type says so.
 *
 * `loading-host`, `provisioning-host` and `unavailable-host` are absent because
 * `GateDrawnReadiness` excludes them - the window narrator speaks for all three.
 * Their renderers went with them: `loadingFallback` (its last live kind was the
 * compat probe, deleted by D13 with the rest of the compat readiness
 * vocabulary), and `unavailableFallback` + `SlowHostFallback`, which had been
 * unreachable since the narrator landed and which nothing detected because
 * reachability was a predicate rather than a type.
 */
function fallbackContent(
  readiness: GateTerminalReadiness,
  presentation: DefaultHostReadinessPresentation,
): ReadinessFallback {
  switch (readiness.kind) {
    case "mobile-no-host":
      if (isWebApp()) {
        return {
          title: null,
          message: "No computer connected.",
          body: null,
          footer: <ConnectFirstComputer />,
          actions: [],
        };
      }
      return {
        title: null,
        message:
          "No host connected. Connect a host from this device to get started.",
        body: null,
        footer: null,
        actions: [],
      };
    case "provisioning-error":
      return provisioningErrorFallback(presentation);
    case "removed-host":
      return {
        title: "Traycer was removed",
        // The original card named the actual next step. "Reinstall to start
        // the host again" answered a question the user was not asking: they
        // removed it on purpose and need to know how to finish.
        message:
          "You removed Traycer's background components from this device, so the host won't start. Your agents and history are preserved. To finish, quit Traycer and drag it from Applications to the Trash.",
        body: null,
        footer: null,
        actions: [
          {
            label: "Quit Traycer",
            testId: "local-host-removed-quit",
            variant: "destructive",
            disabled: false,
            pending: false,
            onClick: () => {
              requestAppQuit();
            },
          },
          {
            label: "Reinstall",
            testId: "local-host-removed-reinstall",
            variant: "outline",
            disabled: false,
            pending: false,
            onClick: presentation.reinstall,
          },
          // Other computers remain available to manage after a local removal.
          {
            label: "Open settings",
            testId: "local-host-removed-open-settings",
            variant: "outline",
            disabled: false,
            pending: false,
            onClick: presentation.openSettings,
          },
        ],
      };
  }
}

/**
 * The no-host card for a desktop launched in `none`. "Run a host here
 * instead" writes the lifecycle policy back to Background; turning the local
 * host lanes on is restart-to-apply, so the card then says so and offers the
 * quit rather than pretending the host is starting. The follow-up state comes
 * from the lifecycle view, so a `traycer host lifecycle set` made from the CLI
 * reads the same way.
 */
function DesktopNoLocalHostFallback(props: {
  readonly presentation: DefaultHostReadinessPresentation;
}): ReactNode {
  const viewQuery = useRunnerHostLifecycleQuery();
  const setMode = useRunnerHostLifecycleSetMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const view = viewQuery.data;
  const switchedOn = view !== undefined && view.desired.mode !== "none";
  const openSettings: ReadinessFallbackAction = {
    label: "Open settings",
    testId: "no-local-host-open-settings",
    variant: "outline",
    disabled: false,
    pending: false,
    onClick: props.presentation.openSettings,
  };
  const fallback: ReadinessFallback = {
    title: null,
    message: null,
    body: (
      <div className="flex flex-col gap-2">
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="desktop-no-local-host"
        >
          {switchedOn ? (
            NO_LOCAL_HOST_RUN_HERE_APPLIED
          ) : (
            <>
              {NO_LOCAL_HOST_DESKTOP_LEAD}{" "}
              <code className="font-mono">{NO_LOCAL_HOST_INSTALL_COMMAND}</code>{" "}
              {NO_LOCAL_HOST_DESKTOP_TAIL}
            </>
          )}
        </p>
        {failure === null ? null : (
          <p
            className="text-ui-sm text-destructive"
            data-testid="no-local-host-run-here-error"
          >
            {failure}
          </p>
        )}
      </div>
    ),
    footer: null,
    actions: switchedOn
      ? [
          {
            label: "Quit Traycer",
            testId: "no-local-host-quit",
            variant: "default",
            disabled: false,
            pending: false,
            onClick: () => {
              requestAppQuit();
            },
          },
          openSettings,
        ]
      : [
          {
            label: NO_LOCAL_HOST_RUN_HERE_LABEL,
            testId: "no-local-host-run-here",
            variant: "default",
            disabled: view === undefined || setMode.isPending,
            pending: setMode.isPending,
            onClick: () => {
              setFailure(null);
              setMode.mutate(
                {
                  request: { mode: "background", stop: null },
                  source: "no-host-card",
                },
                {
                  onSuccess: (result) => {
                    if (result.kind === "failed") {
                      setFailure(hostLifecycleSetRefusalCopy(result.reason));
                    }
                  },
                },
              );
            },
          },
          openSettings,
        ],
  };
  return (
    <FallbackFrame
      fallback={fallback}
      testId="host-ready-gate-desktop-no-local-host"
      messageTestId={null}
    />
  );
}

function provisioningErrorFallback(
  presentation: DefaultHostReadinessPresentation,
): ReadinessFallback {
  return {
    // The same heading the narrator's settled cold-start face uses: both cards
    // say "this machine's host didn't start", and they say it identically.
    title: "Traycer Host didn't start",
    // The failure's own words, in the body with the narrator's settled arm's
    // clamp rather than the card's message slot: a CLI message can run long.
    // Main's record first - it is the same failure when this card's Retry
    // produced it, and the only one when a launch ensure did.
    message: null,
    // THE DIAGNOSTICS, and this card had none. It is drawn when this machine's
    // install just failed, and it WINS over the window narrator on that state
    // (`gateCardReadiness`) - which meant the narrator's settled arm, the one
    // place the attempt panel and the bootstrap.log path lived, was unreachable
    // for exactly the launch that most needed them. A user staring at "Could
    // not start Traycer Host." with Retry and nothing else has no path to take
    // the failure anywhere. Same body as the narrator's settled arm, by
    // composition rather than by copy: the attempt panel first (it explains
    // the state), then the log disclosure.
    body: (
      <LocalHostBodyShell>
        <HostEnsureFailureMessage
          message={
            presentation.ensureFailure?.message ??
            presentation.provisioningError?.message ??
            "Could not start Traycer Host."
          }
          code={presentation.ensureFailure?.code ?? null}
        />
        <LocalBootstrapAttempts />
        <BootstrapLogDisclosure
          onConfigureShell={presentation.configureShell}
        />
      </LocalHostBodyShell>
    ),
    footer: hostFailureReportIssueAction({
      title: "Could not start Traycer Host",
      message: "Traycer Host could not start.",
      code: "HOST_PROVISIONING_FAILED",
      source: "Host startup",
      presentation,
      // The one report the retained stage explains: this card renders only
      // while the converge error that produced it is still live.
      includeRetainedProgress: true,
    }),
    actions: [
      {
        label: "Retry",
        testId: "local-host-provisioning-retry",
        variant: "outline",
        disabled: presentation.provisioning,
        pending: presentation.provisioning,
        onClick: presentation.retryProvisioning,
      },
      // THE ESCAPE HATCH, and it was missing here.
      //
      // This card is drawn when the local host could not start, offering Retry -
      // an action that may keep failing for a reason only Settings ▸ Shell can
      // fix, since that page edits the launch config through the CLI with no
      // running host involved. A card that can only retry the thing that just
      // failed is a dead end for exactly the user who is stuck.
      //
      // Unconditional, deliberately, and the same rule the window modal states
      // for its own copy of this button: gating the escape hatch behind the
      // failure it exists to fix is the lockout that surface exists to prevent.
      // It is NOT disabled while provisioning either - a retry in flight is
      // precisely when someone wants to go and change the shell it is using.
      //
      // Independent of whether anything ever suppresses the modal over this
      // card: the gap is real on its own, and this card has to be survivable
      // whether it is the only narrator or not.
      {
        label: "Open settings",
        testId: "local-host-provisioning-open-settings",
        variant: "outline",
        disabled: false,
        pending: false,
        onClick: presentation.openSettings,
      },
    ],
  };
}

function useHostDirectoryEntries(
  directory: {
    readonly onChange: (
      listener: (
        entries: readonly HostDirectoryEntry[],
        localEntry: HostDirectoryEntry | null,
      ) => void,
    ) => { readonly dispose: () => void };
    readonly list: () => Promise<readonly HostDirectoryEntry[]>;
  } | null,
): ReadonlyArray<HostDirectoryEntry> {
  const entriesRef = useRef<ReadonlyArray<HostDirectoryEntry>>([]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (directory === null) return () => undefined;
      let subscribed = true;
      const subscription = directory.onChange((entries) => {
        entriesRef.current = entries;
        onStoreChange();
      });
      void directory.list().then((entries) => {
        if (!subscribed) return;
        entriesRef.current = entries;
        onStoreChange();
      });
      return () => {
        subscribed = false;
        subscription.dispose();
      };
    },
    [directory],
  );
  const getSnapshot = useCallback(() => entriesRef.current, []);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
