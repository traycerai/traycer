import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowDownToLine, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { olderHostBusy } from "@/lib/host/older-host-work";
import { WINDOWS_HOST_REOPEN_REQUIRED } from "@traycer-clients/shared/platform/runner-host";
import { HostUpdateReopenButton } from "@/components/host/local-host-update-recovery";
import { HostUpdateBusyDialog } from "@/components/host/host-update-busy-dialog";
import { cn } from "@/lib/utils";
import { useLocalUpdateCardDrawn } from "@/stores/host/drawn-door-cover-store";
import { useRunnerHost } from "@/providers/use-runner-host";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useHostBinding } from "@/lib/host/runtime";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  BusyContinuation,
  HostActivationDeferTarget,
  HostControllerStatus,
  HostUpdateDeferral,
  IHostManagement,
  MutationLaneStatus,
  MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  ENABLE_BACKGROUND_SERVICE_LABEL,
  SERVICE_REGISTRATION_DISABLED_CODE,
} from "@traycer-clients/shared/platform/host-service-notices";
import {
  isHostServiceDisabledNotice,
  isHostServiceNotice,
  toastHostServiceNotice,
} from "@/lib/host/host-service-notice";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostVersionNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useRunnerApplyStaged } from "@/hooks/runner/use-runner-apply-staged-mutation";
import { useRunnerActivateInstalled } from "@/hooks/runner/use-runner-activate-installed-mutation";
import { useRunnerRegisterService } from "@/hooks/runner/use-runner-register-service-mutation";
import { useLocalHostForegroundUpdateLine } from "@/hooks/host/use-local-host-foreground-update-line";
import {
  HOST_UPDATE_BANNER_SNOOZE_MS,
  isHostUpdateBannerSnoozed,
  useHostUpdateBannerStore,
} from "@/stores/settings/host-update-banner-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  useLocalHostUpdateOperation,
  UNBOUND_LOCAL_UPDATE_OPERATION,
  type LocalHostUpdateOperation,
} from "@/hooks/host/use-local-host-update-operation";
import { matchesActivationPark } from "@/lib/host/fleet-update/canonical-status-observation";
import {
  isQuietUpdateView,
  offersForceRestart,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import {
  describeUpdateOperation,
  operationProgressBytes,
  operationProgressPercent,
  showsProgressBar,
  type UpdateOperationCopy,
} from "@/components/home/host-update-operation-copy";
import { LocalHostRestartFlow } from "@/components/host/local-host-restart-flow";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import { UpdateProgressBar } from "@/components/host/update-progress-bar";
import {
  HOST_DISK_FULL_CODE,
  HOST_STORE_FORMAT_FLOOR_CODE,
} from "@traycer/protocol/config/host-update-attempt";
import { hostUpdateFailureMessage } from "@traycer-clients/shared/host-update/store-format-refusal-copy";

interface HostUpdateBannerProps {
  readonly className: string | undefined;
}

// `pendingActivation`/`activationUnknown` render identically ("debt");
// `"unavailable"` never renders debt UI here - that ambiguous state is the
// gate's domain, not a banner affordance (Renderer surfaces cutover ticket).
const ACTIVATION_DEBT_STATES: ReadonlySet<string> = new Set([
  "pendingActivation",
  "activationUnknown",
]);

const LOCAL_UPDATE_REQUIRED = "This computer needs a Traycer Host update.";

// Main probes this computer even when another peer serves the window. A
// restart can briefly remove that probe's answer, and applying a stage can
// leave an older host running. Only a new running version settles the gap.
function useLocalHostNeedsUpdate(status: HostControllerStatus | undefined) {
  const [needed, setNeeded] = useState(false);
  if (status === undefined || status.removedByUser) {
    if (needed) setNeeded(false);
    return false;
  }
  if (status.runningRuntimeVersion === null) return needed;
  const belowMinimum = hostVersionNeedsUpdate(
    status.runningRuntimeVersion,
    MINIMUM_HOST_VERSION,
  );
  if (belowMinimum !== needed) setNeeded(belowMinimum);
  return belowMinimum;
}

/** Local update, activation and compatibility offers share one banner. */
export function HostUpdateBanner(props: HostUpdateBannerProps) {
  const runnerHost = useRunnerHost();
  const binding = useHostBinding();
  const management = runnerHost.hostManagement;
  if (management === null) {
    return null;
  }
  // SPLIT ON THE BINDING, exactly as `LocalHostRestartFlow` does and for the
  // same reason: reading the durable attempt needs a host client, and
  // `useHostClient()` THROWS without a mounted `<HostRuntimeProvider>` rather
  // than returning null. Hooks cannot be called conditionally, so the branch
  // has to be a component boundary.
  //
  // The unbound arm is not a degraded stub — it is today's shipped banner,
  // driven by the two-lane `HostControllerStatus` alone. That is a truthful
  // answer for a client with no host runtime: it still knows a stage is ready
  // or that activation is owed, and it correctly claims nothing about an
  // attempt it cannot read.
  return binding === null ? (
    <HostUpdateBannerInner
      management={management}
      className={props.className}
      localUpdate={UNBOUND_LOCAL_UPDATE_OPERATION}
    />
  ) : (
    <BoundHostUpdateBanner
      management={management}
      className={props.className}
    />
  );
}

/** The bound arm: identical banner, plus the durable attempt. */
function BoundHostUpdateBanner(props: {
  readonly management: IHostManagement;
  readonly className: string | undefined;
}) {
  const localUpdate = useLocalHostUpdateOperation();
  return (
    <HostUpdateBannerInner
      management={props.management}
      className={props.className}
      localUpdate={localUpdate}
    />
  );
}

interface HostUpdateBannerInnerProps {
  readonly management: IHostManagement;
  readonly className: string | undefined;
  readonly localUpdate: LocalHostUpdateOperation;
}

type BannerIntent = "apply" | "activate";
type BoundHostActivation = Extract<
  HostActivationDeferTarget,
  { readonly kind: "host" }
>;

interface BusyState {
  readonly intent: BannerIntent;
  readonly continuation: BusyContinuation;
  readonly message: string;
  readonly handoff?: BoundHostActivation;
}

interface TerminalOutcomeState {
  readonly intent: BannerIntent;
  readonly message: string;
  readonly errorCode: string | null;
}

interface HostServiceNoticeActions {
  /** Registers this machine's host service, or `null` with no local host. */
  readonly enableService: (() => void) | null;
  readonly enableServicePending: boolean;
  /** Says a service-registration notice once, as a toast. */
  readonly showServiceNotice: (message: string) => void;
}

/**
 * The enable action for a service registration its owner switched off:
 * Doctor's Register service (`host service install`, the one repair that turns
 * the task back on), fenced to THIS machine's host like every Doctor repair,
 * and `null` while no local host is known to fence it to. And the notice a
 * deferred outcome carries instead of a failed update: said once, with that
 * action where it helps, and never as the failure banner and Retry (retrying
 * cannot change a disabled task or another user's task).
 */
function useHostServiceNoticeActions(
  localEntry: HostDirectoryEntry | null,
): HostServiceNoticeActions {
  const registerServiceMutation = useRunnerRegisterService();
  const localHostId = localEntry?.hostId ?? null;
  const enableService =
    localHostId === null
      ? null
      : (): void => {
          registerServiceMutation.mutate({ expectedHostId: localHostId });
        };
  const showServiceNotice = (message: string): void => {
    if (!isHostServiceDisabledNotice(message) || enableService === null) {
      toastHostServiceNotice(message);
      return;
    }
    toast.warning(message, {
      action: {
        label: ENABLE_BACKGROUND_SERVICE_LABEL,
        onClick: enableService,
      },
    });
  };
  return {
    enableService,
    enableServicePending: registerServiceMutation.isPending,
    showServiceNotice,
  };
}

/** Why the ready update is waiting, while the row offers one. */
function readyUpdateDeferral(
  showUpdate: boolean,
  status: HostControllerStatus | undefined,
): HostUpdateDeferral | null {
  if (!showUpdate || status === undefined) return null;
  return status.updateDeferral;
}

function localHostLabel(entry: HostDirectoryEntry | null): string {
  return entry?.label ?? "This computer";
}

function reopenBanner(input: {
  readonly localCardDrawn: boolean;
  readonly status: HostControllerStatus | undefined;
  readonly management: IHostManagement;
  readonly mutationLane: MutationLaneStatus | null;
  readonly showOperation: boolean;
  readonly className: string | undefined;
}): ReactNode {
  const { status, management, mutationLane, showOperation, className } = input;
  // This banner follows this computer even when a different host is
  // selected. Retrying the same update cannot restore a missing parent.
  if (
    status?.lastEnsureFailure?.code === WINDOWS_HOST_REOPEN_REQUIRED.code &&
    !status.removedByUser &&
    management.reopenForHostUpdate &&
    mutationLane === null &&
    !showOperation
  ) {
    return (
      <HostUpdateReopenButton
        reopen={management.reopenForHostUpdate}
        banner={{
          className: deriveBannerClassName(false, className),
          localCardDrawn: input.localCardDrawn,
          runningRuntimeVersion: status.runningRuntimeVersion,
        }}
      />
    );
  }

  return null;
}

// Force can already be on its way when another window reports Reopen.
// Success still has its toast. Keep a distinct failure here without Retry.
function ForceOutcome(props: {
  readonly outcome: TerminalOutcomeState | null;
  readonly apply: { readonly force: boolean } | undefined;
  readonly activate: { readonly force: boolean } | undefined;
  readonly className: string | undefined;
}): ReactNode {
  const { outcome } = props;
  if (
    outcome === null ||
    outcome.errorCode === WINDOWS_HOST_REOPEN_REQUIRED.code
  )
    return null;
  const request = outcome.intent === "apply" ? props.apply : props.activate;
  if (!request?.force) return null;
  return (
    <div role="alert" className={deriveBannerClassName(true, props.className)}>
      {outcome.message}
    </div>
  );
}

function HostUpdateBannerInner(props: HostUpdateBannerInnerProps) {
  const { className } = props;
  const snoozeUntilByVersion = useHostUpdateBannerStore(
    (state) => state.snoozeUntilByVersion,
  );
  const snooze = useHostUpdateBannerStore((state) => state.snooze);

  const statusQuery = useRunnerHostControllerStatusQuery();
  const status = statusQuery.data;
  const needsUpdate = useLocalHostNeedsUpdate(status);
  const foregroundUpdateLine = useLocalHostForegroundUpdateLine();

  // The DURABLE attempt, which outranks the two-lane controller status below
  // whenever it has something to say. The controller lane knows this client
  // started a mutation; the attempt knows what is actually happening on the
  // host, survives this window closing, and names its phase. See
  // `operationSupersedesControllerStatus` for exactly when it wins.
  const localUpdate = props.localUpdate;
  const localEntry = useReactiveLocalHostEntry();
  const localHostName = localHostLabel(localEntry);
  // Drives the SHARED local restart flow: cooperative `host.restart` first
  // (which re-asks the host about live work and answers with its current busy
  // verdict), then the existing confirmation. See the Force restart… handler.
  const [forceRestartRequested, setForceRestartRequested] = useState(false);

  const [busy, setBusy] = useState<BusyState | null>(null);
  const [terminalOutcome, setTerminalOutcome] =
    useState<TerminalOutcomeState | null>(null);
  const { enableService, enableServicePending, showServiceNotice } =
    useHostServiceNoticeActions(localEntry);

  const applyStagedMutation = useRunnerApplyStaged();
  const activateInstalledMutation = useRunnerActivateInstalled();
  const dismissLandingAttempt = useHostUpdateBannerStore(
    (state) => state.dismissLandingAttempt,
  );
  // The canonical in-app route to a Settings section, the same one the menu and
  // tray bridges use. Taking a router dependency here is deliberate: the
  // failure copy has always pointed at Diagnostics, and pointing somewhere the
  // user cannot get to from the pointer is the gap this closes.
  const { openSettings } = useSystemTabModalActions();

  const handleApplyOutcome = (
    outcome: MutationOutcome<ApplyStagedOk>,
  ): void => {
    applyMutationOutcome("apply", outcome, {
      setBusy,
      setTerminalOutcome,
      onServiceNotice: showServiceNotice,
      onOk: (value) => {
        if (needsUpdate && !value.applied) {
          toast.info("No new host version was installed.");
          return;
        }
        toast.success(`Updated host to v${value.appliedVersion}`);
        useHostUpdateBannerStore.getState().clearSnooze(value.appliedVersion);
      },
    });
  };

  const handleActivateOutcome = (
    outcome: MutationOutcome<ActivateInstalledOk>,
  ): void => {
    if (outcome.kind === "ok" && !outcome.value.activated) {
      setBusy(null);
      return;
    }
    applyMutationOutcome("activate", outcome, {
      setBusy,
      setTerminalOutcome,
      onServiceNotice: showServiceNotice,
      onOk: () => {
        toast.success("Host activated");
      },
    });
  };

  const runApply = (force: boolean): void => {
    Analytics.getInstance().track(AnalyticsEvent.HostUpdateStarted, {
      source: "direct_ui",
    });
    applyStagedMutation.mutate(
      { trigger: "manual", force },
      { onSuccess: handleApplyOutcome },
    );
  };

  const runActivate = (force: boolean): void => {
    Analytics.getInstance().track(AnalyticsEvent.HostUpdateStarted, {
      source: "direct_ui",
    });
    const target =
      boundActivationForClick(handoff, busy, force) ?? manualActivationTarget;
    activateInstalledMutation.mutate(
      {
        force,
        retryWhenIdle: false,
        ...(target === undefined ? {} : { handoff: target }),
      },
      {
        onSuccess: (outcome) => {
          if (target !== undefined && outcome.kind === "busy") {
            setBusy({
              intent: "activate",
              continuation: outcome.continuation,
              message: outcome.message,
              handoff: target,
            });
            return;
          }
          handleActivateOutcome(outcome);
        },
      },
    );
  };

  const nowMs = useHostUpdateNowMs();

  // Update-over-debt priority: a ready update supersedes
  // activation debt outright, since applying the new bytes activates them.
  const {
    showUpdate,
    showDebt,
    hostDown,
    offeredVersion,
    hasOffer,
    installedVersion,
  } = deriveOfferedVersion(status, needsUpdate);
  const {
    handoff,
    onDeferActivation,
    deferringActivation,
    withdrewDisplayedActivation,
  } = useIdleActivationBanner({
    foregroundUpdateLine,
    management: props.management,
    status,
    localUpdate,
    refresh: statusQuery.refetch,
  });
  const manualActivationTarget = manualActivationPark({
    status,
    view: localUpdate.view,
    handoff,
    withdrewDisplayedActivation,
    foregroundUpdateLine,
    showDebt,
  });
  const updateDeferral = readyUpdateDeferral(showUpdate, status);
  const showBannerUpdate = handoff === null && showUpdate;
  const snoozed =
    terminalOutcome === null &&
    offeredVersion !== null &&
    isHostUpdateBannerSnoozed(snoozeUntilByVersion, offeredVersion, nowMs);

  // An attempt that is doing something is NOT snoozable and does not wait for
  // the controller lane to agree — "active, parked, or reconnecting operations
  // cannot be snoozed away", and a parked
  // `waiting-to-activate` is precisely the state a person needs to see.
  //
  // Failures can be dismissed here, and the dismissal is shared with the
  // Settings Overview card (one per-attempt list), so a dismissed failure is
  // gone from both; the Doctor card and `traycer host doctor` still report
  // the record. Successful updates have no landing notice; Settings owns
  // that acknowledgement.
  const dismissedAttemptIds = useHostUpdateBannerStore(
    (state) => state.landingDismissedAttemptIds,
  );
  const showOperation = shouldShowUpdateOperation({
    handoff,
    manualActivation: manualActivationTarget !== undefined,
    withdrewDisplayedActivation,
    view: localUpdate.view,
    hasControllerOffer: hasOffer,
    dismissedAttemptIds,
  });
  const localCardDrawn = useLocalUpdateCardDrawn();
  const shouldShow = shouldShowUpdateBanner({
    localCardDrawn,
    showBannerUpdate,
    updateDeferral,
    foregroundUpdateLine,
    applying: applyStagedMutation.isPending,
    activating: activateInstalledMutation.isPending,
    busy,
    forceRestartRequested,
    handoff,
    manualActivation: manualActivationTarget !== undefined,
    withdrewDisplayedActivation,
    showOperation,
    terminalOutcome,
    hasOffer,
    snoozed,
  });

  const mutationLane = status?.mutation ?? null;
  const percent = deriveActivePercent(
    mutationLane,
    applyStagedMutation.isPending,
    activateInstalledMutation.isPending,
  );

  const recovery = reopenBanner({
    localCardDrawn,
    status,
    management: props.management,
    mutationLane,
    showOperation,
    className,
  });
  if (recovery !== null) {
    // As on the card, Reopen replaces the update controls and their question.
    // Forget the question so it cannot return when the host recovers.
    if (busy !== null) setBusy(null);
    return (
      <>
        {recovery}
        <ForceOutcome
          outcome={terminalOutcome}
          apply={applyStagedMutation.variables}
          activate={activateInstalledMutation.variables}
          className={className}
        />
      </>
    );
  }
  if (!shouldShow) return null;

  // Disables off the mutation lane only (never the download lane) - and off
  // the SHARED lane, not just this banner's own mutations, so a mutation
  // started from Settings, the tray/menu, or the background auto-update
  // reconciler disables this banner's button too (the exclusive mutation
  // lane can only run one intent system-wide at a time).
  const isPending =
    deferringActivation ||
    applyStagedMutation.isPending ||
    activateInstalledMutation.isPending ||
    mutationLane !== null;

  const handleForce = (): void => {
    resolveForceAction(busy, runApply, runActivate);
  };

  const operationCopy = describeUpdateOperation({
    view: localUpdate.view,
    hostName: localHostName,
    // This surface has no CLI-floor lane. The floor is the update REGION's
    // finding — it comes out of the Overview's summary walk over the available
    // manifest, which this banner never performs — and the substituted sentence
    // points at a `Show installation help` affordance that exists only there.
    // Naming a way forward that is nowhere on this screen is the dead end the
    // Overview card's own header warns about, so the banner keeps the count.
    cliFloorBlocked: false,
    automaticActivation: matchesActivationPark(
      localUpdate.automaticActivation ?? null,
      localUpdate.view,
    ),
  });

  // THE RENDERED BRANCH, AS A VALUE — computed once and read by the markup, the
  // label, the styling and the live region alike.
  //
  // These were four parallel ternaries over the same two conditions, and one of
  // them disagreed with the other three. `aria-live` derived its politeness from
  // `describeUpdateOperation(localUpdate.view)` unconditionally, so when the
  // controller lane rendered a FAILURE the local rich view was typically
  // `idle`/`unknown`, `assertive` was false, and a failed apply was announced
  // politely — while the visible text, the accessible label and the destructive
  // styling all correctly said "failed". A screen-reader user got the one
  // rendering that had quietly kept reading a branch nobody was looking at.
  //
  // Naming the branch is the structural fix: there is now no way to derive a
  // property from a branch that is not on screen, because there is only one
  // expression that decides which branch that is.
  const branch = resolveBannerBranch({
    showOperation,
    terminalOutcome,
    handoff,
  });
  const showsFailure =
    branch === "operation"
      ? localUpdate.view.kind === "failed"
      : branch === "terminal-outcome";
  const bannerAriaLabel = updateBannerAriaLabel({
    automatic: handoff !== null,
    branch,
    operationCopy,
    terminalOutcome,
    updateDeferral,
    offeredVersion,
  });
  // Destructive styling tracks the FACT, from whichever source is speaking: a
  // terminal mutation outcome, or an attempt the host reports as failed.
  const bannerClassName = deriveBannerClassName(showsFailure, className);

  return (
    <>
      {/*
        The SHARED local restart flow, mounted unconditionally so the banner
        never owns a second restart path. It re-asks the host about live work
        (cooperative `host.restart`), renders the existing busy/force
        confirmation, and runs its forced respawn under the same mutation key
        every other restart gate watches — which is what "through the existing
        confirmation modal to the attempt-aware restart boundary" means. The
        banner only sets `requested`.
      */}
      <LocalHostRestartFlow
        requested={forceRestartRequested}
        firstLeg="cooperative"
        onClose={() => {
          setForceRestartRequested(false);
        }}
      />
      <HostUpdateBusyDialog
        olderHostUpdate={olderHostBusy(status)}
        busy={busy}
        isForcing={isPending}
        onActivateOutcome={handleActivateOutcome}
        onForce={handleForce}
        onDefer={() => {
          setBusy(null);
        }}
      />
      <output
        aria-label={bannerAriaLabel}
        data-testid="host-update-banner"
        // Polite for ordinary phase changes, assertive for a failure — the
        // accessibility rule. `aria-live` on the same element
        // as `aria-label` is what makes each phase transition announce itself
        // rather than only being readable on focus.
        //
        // Reads `showsFailure`, which is derived from the branch actually
        // rendered. It must never go back to consulting one lane's copy while
        // the other lane is on screen.
        aria-live={showsFailure ? "assertive" : "polite"}
        className={bannerClassName}
      >
        <BannerBody
          branch={branch}
          view={localUpdate.view}
          copy={operationCopy}
          terminalOutcome={terminalOutcome}
          isPending={isPending}
          showUpdate={showBannerUpdate}
          onDeferActivation={onDeferActivation}
          foregroundUpdateLine={foregroundUpdateLine}
          updateDeferral={updateDeferral}
          enableServicePending={enableServicePending}
          onEnableService={enableService}
          offeredVersion={offeredVersion}
          installedVersion={installedVersion}
          percent={percent}
          onForceRestart={() => {
            setForceRestartRequested(true);
          }}
          onOperationRetry={() => {
            // A `failed` view does not carry the phase it failed in — the
            // projection's `failed` arms set `lastKnownKind: null` — so the
            // attempt itself cannot say whether bytes still need applying or
            // only activating, and the controller lane has to decide.
            //
            // Activate when the machine owes an activation OR when the host is
            // DOWN. The second half is the fix: `showDebt` is
            // `!updateReady && activation ∈ {pendingActivation,
            // activationUnknown}`, and `deriveActivationState` returns
            // `unavailable` — in neither set — whenever there is no running
            // runtime identity. A packaged-macOS activation that fails after
            // bootout leaves exactly that state, so the one case this routing
            // was added for took the apply arm and re-ran `applyStaged` against
            // a stage the failed attempt had already consumed. The recovery
            // button did not recover, on a machine whose host was not running.
            //
            // `hostDown` is a SEPARATE flag rather than a wider
            // `ACTIVATION_DEBT_STATES`, because that set also gates banner
            // visibility and `unavailable` is the ordinary state during every
            // healthy swap — widening it would raise a debt banner on each
            // restart.
            //
            // Apply stays the default for everything else, including a healthy
            // `activated` host with no ready stage: an attempt that failed
            // during download has nothing staged to activate, and apply is the
            // retry that re-runs the download. Routing that case to activate
            // would restart an already-correct host to no purpose.
            if (showDebt || hostDown) {
              runActivate(false);
              return;
            }
            runApply(false);
          }}
          onDiagnostics={() => {
            openSettings({
              section: "diagnostics",
              resetToGeneral: false,
              tab: null,
              draft: null,
              hostId: null,
            });
          }}
          onHostSettings={() => {
            openSettings({
              section: "host",
              resetToGeneral: false,
              tab: "updates",
              draft: null,
              hostId: localUpdate.hostId,
            });
          }}
          onOperationDismiss={dismissLandingAttempt}
          onTerminalRetry={() => {
            if (terminalOutcome === null) return;
            setTerminalOutcome(null);
            if (terminalOutcome.intent === "apply") {
              runApply(false);
            } else {
              runActivate(false);
            }
          }}
          onTerminalDismiss={() => {
            setTerminalOutcome(null);
          }}
          onAction={() => {
            if (showBannerUpdate) {
              runApply(false);
            } else {
              runActivate(false);
            }
          }}
          onSnooze={() => {
            if (offeredVersion === null) return;
            snooze(offeredVersion, getHostUpdateSnoozeUntilMs());
            Analytics.getInstance().track(AnalyticsEvent.HostUpdateSnoozed, {
              source: "direct_ui",
            });
          }}
        />
      </output>
    </>
  );
}

function boundActivationForClick(
  handoff: HostActivationDeferTarget | null,
  busy: BusyState | null,
  force: boolean,
): BoundHostActivation | undefined {
  if (force && busy?.handoff !== undefined) return busy.handoff;
  return handoff?.kind === "host" ? handoff : undefined;
}

/**
 * Whether the durable attempt has something to say that outranks the two-lane
 * controller status.
 *
 * `idle` does NOT: the host looked and there is no attempt, so the controller's
 * "a stage is ready" / "activation debt" answer is the more useful one.
 *
 * Concrete progress and problems win, including `unavailable`. Successful
 * updates belong in Settings and do not raise a landing banner.
 *
 * `unknown` SPLITS, and used to be rejected outright.
 *
 * A BARE unknown (`lastKnownKind === null`) still loses: we could not establish
 * anything, and an unknown must never displace a concrete local fact the
 * controller does know.
 *
 * A RETAINED ATTEMPT phase does not lose, because it is not the absence of
 * knowledge — and rejecting it made the host-down window
 * unrenderable on this surface. The projection's record arm ALWAYS returns
 * `kind: "unknown"` with `lastKnownKind` set: that is the deliberate shape for
 * "an attempt exists and the host is unreachable", chosen so the view holds no
 * lifecycle gate and earns no active poll. The blanket `kind !== "unknown"`
 * test therefore suppressed 100% of record-backed views, and the landing banner
 * showed nothing at all while a local update sat half-finished behind a host
 * that was not answering. The two modules downstream of this one were already
 * built for the case — `primarySentence` has a "Last seen: …" arm and
 * `showsProgressBar` an `unknown`-with-progress arm — and neither could ever be
 * reached from here.
 *
 * Retained `idle` is different: it means the last successful read found no
 * update attempt. It remains useful last-known context in Settings, but it is
 * not an operation and must not raise the landing update banner merely because
 * startup temporarily made that quiet read stale.
 *
 * It still may not DISPLACE a concrete controller fact, which is the original
 * rule kept verbatim: a ready stage or activation debt is something the user
 * can act on now, and it outranks a phase we are only remembering.
 */
function operationSupersedesControllerStatus(
  view: FleetUpdateView,
  controllerHasConcreteFact: boolean,
): boolean {
  if (isQuietUpdateView(view)) return false;
  // Retained success is just as quiet as a fresh completion. Opening the
  // landing page must not acknowledge or dismiss Settings' success notice.
  const kind = view.kind === "unknown" ? view.lastKnownKind : view.kind;
  if (kind === "complete" || kind === "finalizing-record") return false;
  if (view.kind === "unknown") return !controllerHasConcreteFact;
  return true;
}

/** Which of the three bodies is on screen. See where it is computed. */
type BannerBranch = "operation" | "terminal-outcome" | "update-or-debt";

const AUTOMATIC_ACTIVATION_BANNER =
  "Update installed. The host restarts when nothing is running.";

function useIdleActivationBanner(input: {
  readonly foregroundUpdateLine: string | null;
  readonly management: IHostManagement;
  readonly status: HostControllerStatus | undefined;
  readonly localUpdate: LocalHostUpdateOperation;
  readonly refresh: () => Promise<unknown>;
}) {
  const [withdrawnActivation, setWithdrawnActivation] =
    useState<HostActivationDeferTarget | null>(null);
  const { foregroundUpdateLine, status, localUpdate, refresh } = input;
  const defer = input.management.deferIdleActivation;
  const deferral = useMutation({
    mutationFn: (target: HostActivationDeferTarget) =>
      defer?.(target) ?? Promise.resolve(false),
    onSuccess: (withdrawn, target) => {
      if (withdrawn) setWithdrawnActivation(target);
    },
    onError: (error) =>
      toastFromRunnerError(error, "Couldn't update this host."),
    onSettled: async () => {
      await Promise.allSettled([refresh(), localUpdate.refreshStatus?.()]);
    },
  });
  const observed =
    status !== undefined &&
    ACTIVATION_DEBT_STATES.has(status.activation) &&
    foregroundUpdateLine === null &&
    defer !== undefined
      ? activationDeferTarget(status, localUpdate)
      : null;
  const handoff = sameActivationDeferTarget(observed, withdrawnActivation)
    ? null
    : observed;
  const position = localUpdate.view.attemptPosition;
  const withdrewDisplayedActivation =
    withdrawnActivation?.kind === "host" &&
    localUpdate.view.kind === "waiting-to-activate" &&
    localUpdate.view.attemptId === withdrawnActivation.attemptId &&
    position !== null &&
    position.generation === withdrawnActivation.generation &&
    position.sequence === withdrawnActivation.sequence;

  const onDeferActivation =
    defer === undefined || handoff === null
      ? null
      : () => deferral.mutate(handoff);

  return {
    handoff,
    onDeferActivation,
    deferringActivation: deferral.isPending,
    withdrewDisplayedActivation,
  };
}

function shouldShowUpdateOperation(input: {
  readonly handoff: HostActivationDeferTarget | null;
  readonly manualActivation: boolean;
  readonly withdrewDisplayedActivation: boolean;
  readonly view: FleetUpdateView;
  readonly hasControllerOffer: boolean;
  readonly dismissedAttemptIds: ReadonlyArray<string>;
}): boolean {
  return (
    input.handoff === null &&
    !input.manualActivation &&
    !input.withdrewDisplayedActivation &&
    operationSupersedesControllerStatus(input.view, input.hasControllerOffer) &&
    !isLandingDismissed(input.view, input.dismissedAttemptIds)
  );
}

interface UpdateBannerState {
  readonly localCardDrawn: boolean;
  readonly showBannerUpdate: boolean;
  readonly updateDeferral: HostUpdateDeferral | null;
  readonly foregroundUpdateLine: string | null;
  readonly applying: boolean;
  readonly activating: boolean;
  readonly busy: BusyState | null;
  readonly forceRestartRequested: boolean;
  readonly handoff: HostActivationDeferTarget | null;
  readonly manualActivation: boolean;
  readonly withdrewDisplayedActivation: boolean;
  readonly showOperation: boolean;
  readonly terminalOutcome: TerminalOutcomeState | null;
  readonly hasOffer: boolean;
  readonly snoozed: boolean;
}

// The card repeats a plain offer. It cannot enable the service, explain a
// foreground run or show progress for a request started on the strip.
function repeatsCardOffer(input: UpdateBannerState): boolean {
  return (
    input.localCardDrawn &&
    input.showBannerUpdate &&
    input.updateDeferral === null &&
    input.foregroundUpdateLine === null &&
    !input.applying &&
    !input.activating &&
    input.busy === null &&
    !input.forceRestartRequested
  );
}

function shouldShowUpdateBanner(input: UpdateBannerState): boolean {
  return (
    input.handoff !== null ||
    input.manualActivation ||
    input.withdrewDisplayedActivation ||
    input.showOperation ||
    input.terminalOutcome !== null ||
    (input.hasOffer && !repeatsCardOffer(input) && !input.snoozed)
  );
}

function updateBannerAriaLabel(input: {
  readonly automatic: boolean;
  readonly branch: BannerBranch;
  readonly operationCopy: UpdateOperationCopy;
  readonly terminalOutcome: TerminalOutcomeState | null;
  readonly updateDeferral: HostUpdateDeferral | null;
  readonly offeredVersion: string | null;
}): string {
  if (input.automatic) return AUTOMATIC_ACTIVATION_BANNER;
  if (input.branch === "operation") return input.operationCopy.accessibleLabel;
  return deriveBannerAriaLabel(
    input.terminalOutcome,
    input.updateDeferral,
    input.offeredVersion,
  );
}

function activationDeferTarget(
  status: HostControllerStatus | undefined,
  localUpdate: LocalHostUpdateOperation,
): HostActivationDeferTarget | null {
  const target = localActivationTarget(status);
  const park = localUpdate.automaticActivation ?? null;
  if (
    target !== undefined &&
    (status?.activationPollGeneration !== undefined ||
      (park !== null &&
        park.attemptId === target.attemptId &&
        park.generation === target.generation &&
        park.sequence === target.sequence))
  ) {
    return target;
  }
  const generation = status?.activationPollGeneration;
  return generation === undefined ? null : { kind: "desktop", generation };
}

function manualActivationPark(input: {
  readonly status: HostControllerStatus | undefined;
  readonly view: FleetUpdateView;
  readonly handoff: HostActivationDeferTarget | null;
  readonly withdrewDisplayedActivation: boolean;
  readonly foregroundUpdateLine: string | null;
  readonly showDebt: boolean;
}): BoundHostActivation | undefined {
  // A park can survive the app closing while its host loses cooperative CLI
  // support. The released Restart control can still take the exact park.
  if (
    input.handoff !== null ||
    input.withdrewDisplayedActivation ||
    input.foregroundUpdateLine !== null ||
    !input.showDebt ||
    input.view.kind !== "waiting-to-activate"
  ) {
    return undefined;
  }
  const target = localActivationTarget(input.status);
  return matchesActivationPark(target ?? null, input.view) ? target : undefined;
}

function localActivationTarget(
  status: HostControllerStatus | undefined,
): BoundHostActivation | undefined {
  const record = status?.localAttempt;
  if (
    record?.phase !== "waiting-to-activate" ||
    record.activationInstallGeneration === undefined
  ) {
    return undefined;
  }
  return {
    kind: "host",
    attemptId: record.attemptId,
    generation: record.generation,
    sequence: record.sequence,
    installGeneration: record.activationInstallGeneration,
  };
}

function sameActivationDeferTarget(
  a: HostActivationDeferTarget | null,
  b: HostActivationDeferTarget | null,
): boolean {
  if (a === null || b === null) return false;
  if (a.kind === "desktop" && b.kind === "desktop")
    return a.generation === b.generation;
  return (
    a.kind === "host" &&
    b.kind === "host" &&
    a.generation === b.generation &&
    a.sequence === b.sequence &&
    a.attemptId === b.attemptId &&
    a.installGeneration === b.installGeneration
  );
}

function resolveBannerBranch(input: {
  readonly showOperation: boolean;
  readonly terminalOutcome: TerminalOutcomeState | null;
  readonly handoff: HostActivationDeferTarget | null;
}): BannerBranch {
  if (input.showOperation) return "operation";
  if (input.terminalOutcome !== null && input.handoff === null)
    return "terminal-outcome";
  return "update-or-debt";
}

interface BannerBodyProps {
  readonly branch: BannerBranch;
  readonly view: FleetUpdateView;
  readonly copy: UpdateOperationCopy;
  readonly terminalOutcome: TerminalOutcomeState | null;
  readonly isPending: boolean;
  readonly showUpdate: boolean;
  readonly onDeferActivation: (() => void) | null;
  readonly foregroundUpdateLine: string | null;
  readonly updateDeferral: HostUpdateDeferral | null;
  readonly enableServicePending: boolean;
  readonly onEnableService: (() => void) | null;
  readonly offeredVersion: string | null;
  readonly installedVersion: string | null;
  readonly percent: number | null;
  readonly onForceRestart: () => void;
  readonly onOperationRetry: () => void;
  readonly onDiagnostics: () => void;
  readonly onHostSettings: () => void;
  readonly onOperationDismiss: (attemptId: string) => void;
  readonly onTerminalRetry: () => void;
  readonly onTerminalDismiss: () => void;
  readonly onAction: () => void;
  readonly onSnooze: () => void;
}

/**
 * The one place the named branch becomes markup.
 *
 * A `switch` rather than the chained ternary this replaced, and separated from
 * the wrapper so that the element carrying `aria-live`, `aria-label` and the
 * destructive styling is built from `branch` in one place and rendered from
 * `branch` in another — with no room between them for a fourth reading of the
 * same two conditions.
 */
function BannerBody(props: BannerBodyProps) {
  switch (props.branch) {
    case "operation":
      return (
        <OperationContent
          view={props.view}
          copy={props.copy}
          onForceRestart={props.onForceRestart}
          onRetry={props.onOperationRetry}
          onDiagnostics={props.onDiagnostics}
          onHostSettings={props.onHostSettings}
          onDismiss={props.onOperationDismiss}
        />
      );
    case "terminal-outcome":
      return props.terminalOutcome === null ? null : (
        <TerminalOutcomeContent
          terminalOutcome={props.terminalOutcome}
          isPending={props.isPending}
          onRetry={props.onTerminalRetry}
          onHostSettings={props.onHostSettings}
          onDismiss={props.onTerminalDismiss}
        />
      );
    case "update-or-debt":
      return (
        <UpdateOrDebtContent
          showUpdate={props.showUpdate}
          onDeferActivation={props.onDeferActivation}
          foregroundUpdateLine={props.foregroundUpdateLine}
          updateDeferral={props.updateDeferral}
          enableServicePending={props.enableServicePending}
          onEnableService={props.onEnableService}
          offeredVersion={props.offeredVersion}
          installedVersion={props.installedVersion}
          isPending={props.isPending}
          percent={props.percent}
          onAction={props.onAction}
          onSnooze={props.onSnooze}
        />
      );
  }
}

/**
 * A failed attempt the landing banner has finished with.
 *
 * `unavailable` is NOT dismissible —
 * its whole purpose is to stay visible until the record is repaired, and it
 * carries no attempt id to key a dismissal by in any case.
 */
function isLandingDismissed(
  view: FleetUpdateView,
  dismissedAttemptIds: ReadonlyArray<string>,
): boolean {
  if (view.kind !== "failed") return false;
  return [view.attemptId, landingDismissalIds(view).at(0)].some(
    (id) => typeof id === "string" && dismissedAttemptIds.includes(id),
  );
}

/**
 * What closing a failed attempt's banner stores. The first id is the one that
 * keeps it closed.
 *
 * An update the disk has no room for is tried again automatically, each try a
 * new attempt, so its banner is remembered by reason and version. A try the
 * person starts shows its answer all the same. Neither stores the bare attempt
 * id: Settings reads this list too, and goes on showing the attempt.
 */
function landingDismissalIds(view: FleetUpdateView): ReadonlyArray<string> {
  if (view.kind !== "failed" || view.attemptId === null) return [];
  if (view.errorCode !== HOST_DISK_FULL_CODE || view.targetVersion === null) {
    return [view.attemptId];
  }
  const reason = `${HOST_DISK_FULL_CODE}:${view.targetVersion}`;
  return view.trigger === "manual"
    ? [`${HOST_DISK_FULL_CODE}:${view.attemptId}`, reason]
    : [reason];
}

interface OperationContentProps {
  readonly view: FleetUpdateView;
  readonly copy: UpdateOperationCopy;
  readonly onForceRestart: () => void;
  readonly onRetry: () => void;
  readonly onDiagnostics: () => void;
  readonly onHostSettings: () => void;
  readonly onDismiss: (attemptId: string) => void;
}

interface OperationRecoveryActionProps {
  readonly view: FleetUpdateView;
  readonly storeFormatRefusal: boolean;
  readonly onDiagnostics: () => void;
  readonly onHostSettings: () => void;
}

function OperationRecoveryAction(props: OperationRecoveryActionProps) {
  if (props.storeFormatRefusal) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={props.onHostSettings}
        data-testid="host-update-banner-open-host-settings"
      >
        Settings › Host
      </Button>
    );
  }
  if (
    props.view.kind === "failed" ||
    props.view.kind === "unavailable" ||
    props.view.kind === "verification-refused"
  ) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={props.onDiagnostics}
        data-testid="host-update-banner-operation-diagnostics"
      >
        Diagnostics
      </Button>
    );
  }
  return null;
}

/**
 * The attempt-driven banner body: named phase, continuous progress, and — only
 * when live work is genuinely blocking the update — a prominent
 * **Force restart…**.
 *
 * WHAT IS DELIBERATELY ABSENT: any control that disables anything else. This
 * banner never gates Restart, Diagnostics, Activate or the overflow menu.
 * Update state is not a host-action mutex, and the user is never
 * required to clear or dismiss this banner before recovering the host — which
 * is why there is no dismiss affordance on an active operation and no disabled
 * state applied to anything outside this element.
 */
function OperationContent(props: OperationContentProps) {
  const { view } = props;
  const storeFormatRefusal =
    view.errorCode === HOST_STORE_FORMAT_FLOOR_CODE &&
    (view.kind === "failed" ||
      (view.kind === "unknown" && view.lastKnownKind === "failed"));
  const percent = operationProgressPercent(view);
  const bytes = operationProgressBytes(view);
  const showProgress = showsProgressBar(view);
  const dismissalIds = landingDismissalIds(view);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          className="min-w-0 flex-1 @max-sm:basis-full"
          data-testid="host-update-banner-phase"
        >
          {props.copy.primary}
          {/*
            Freshness, stated rather than implied. A qualified view is the last
            thing we knew, not what is true now, and the doc requires it be
            marked honestly rather than presented as live.

            `needsQualifiedMarker`, not `view.qualified`: when the sentence
            already begins "Last seen: …" a second marker here would say the
            same thing twice in one line.
          */}
          {props.copy.needsQualifiedMarker ? (
            <span
              className="ml-1 opacity-70"
              data-testid="host-update-banner-qualified"
            >
              (last known)
            </span>
          ) : null}
        </span>
        {/*
          Byte detail rides BESIDE the percentage rather than instead of it, and
          appears whenever the host measured it — including for an operation
          with no percentage at all, which is the case that previously showed
          nothing but an anonymous moving bar.
        */}
        {bytes === null ? null : (
          <span
            className="shrink-0 font-mono text-code-xs tabular-nums opacity-80"
            data-testid="host-update-banner-progress-bytes"
          >
            {bytes}
          </span>
        )}
        {percent !== null ? (
          <span
            className="shrink-0 font-mono text-code-xs tabular-nums"
            data-testid="host-update-banner-progress-percent"
          >
            {percent}%
          </span>
        ) : null}
        {view.kind === "failed" && !storeFormatRefusal ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={props.onRetry}
            data-testid="host-update-banner-operation-retry"
          >
            Retry
          </Button>
        ) : null}
        {/* Diagnostics covers failed/unavailable/verification-refused views;
            a store-format refusal instead opens the existing Host settings. */}
        <OperationRecoveryAction
          view={view}
          storeFormatRefusal={storeFormatRefusal}
          onDiagnostics={props.onDiagnostics}
          onHostSettings={props.onHostSettings}
        />
        {offersForceRestart(view) ? (
          <Button
            type="button"
            size="sm"
            variant="default"
            className="shrink-0"
            onClick={props.onForceRestart}
            data-testid="host-update-banner-force-restart"
          >
            {/*
              The ellipsis is load-bearing: it promises a confirmation step, and
              there is one. This click only ARMS the shared restart flow, which
              re-asks the host about live work and then requires the existing
              modal. It never restarts on the first click.
            */}
            Force restart…
          </Button>
        ) : null}
        {/*
          Failed attempts are dismissed on the landing page only; Settings
          retains the failure. Active and parked operations stay visible.
        */}
        {dismissalIds.length === 0 ? null : (
          <Button
            type="button"
            variant="destructive-ghost"
            size="icon-xs"
            aria-label="Dismiss"
            className="text-current hover:text-current"
            onClick={() => {
              dismissalIds.forEach(props.onDismiss);
            }}
            data-testid="host-update-banner-operation-dismiss"
          >
            <X className="size-3" aria-hidden />
          </Button>
        )}
      </div>
      {showProgress ? (
        <UpdateProgressBar
          percent={percent}
          label={props.copy.accessibleLabel}
          className={undefined}
        />
      ) : null}
    </div>
  );
}

interface MutationOutcomeActions<TOk> {
  readonly setBusy: (busy: BusyState | null) => void;
  readonly setTerminalOutcome: (outcome: TerminalOutcomeState | null) => void;
  readonly onServiceNotice: (message: string) => void;
  readonly onOk: (value: TOk) => void;
}

function applyMutationOutcome<TOk>(
  intent: BannerIntent,
  outcome: MutationOutcome<TOk>,
  actions: MutationOutcomeActions<TOk>,
): void {
  if (outcome.kind === "ok") {
    Analytics.getInstance().track(AnalyticsEvent.HostUpdateSucceeded, null);
    actions.onOk(outcome.value);
    actions.setBusy(null);
    actions.setTerminalOutcome(null);
    return;
  }
  if (outcome.kind === "busy") {
    actions.setBusy({
      intent,
      continuation: outcome.continuation,
      message: outcome.message,
    });
    return;
  }
  if (outcome.kind === "deferred" && isHostServiceNotice(outcome.message)) {
    actions.setBusy(null);
    actions.setTerminalOutcome(null);
    actions.onServiceNotice(outcome.message);
    return;
  }
  Analytics.getInstance().track(AnalyticsEvent.HostUpdateFailed, {
    blocker: "unknown",
  });
  actions.setBusy(null);
  const errorCode = outcome.kind === "failed" ? outcome.errorCode : null;
  actions.setTerminalOutcome({
    intent,
    message: hostUpdateFailureMessage(errorCode, outcome.message),
    errorCode,
  });
}

function resolveForceAction(
  busy: BusyState | null,
  runApply: (force: boolean) => void,
  runActivate: (force: boolean) => void,
): void {
  if (busy === null) return;
  if (busy.continuation === "activate" || busy.intent === "activate") {
    runActivate(true);
    return;
  }
  runApply(true);
}

function deriveOfferedVersion(
  status: HostControllerStatus | undefined,
  needsUpdate: boolean,
): {
  readonly hasOffer: boolean;
  readonly showUpdate: boolean;
  readonly showDebt: boolean;
  /** Retry routing only — never banner visibility. See `onOperationRetry`. */
  readonly hostDown: boolean;
  readonly offeredVersion: string | null;
  readonly installedVersion: string | null;
} {
  if (status === undefined) {
    return {
      hasOffer: false,
      showUpdate: false,
      showDebt: false,
      hostDown: false,
      offeredVersion: null,
      installedVersion: null,
    };
  }
  const showDebt =
    !status.updateReady && ACTIVATION_DEBT_STATES.has(status.activation);
  // NOT part of `showDebt`, and deliberately separate from it.
  //
  // `ACTIVATION_DEBT_STATES` gates banner VISIBILITY across several surfaces,
  // and `unavailable` is the ordinary state during every healthy swap window —
  // widening that set would raise a debt banner every time a host restarts.
  // This flag is consumed by exactly one thing: which mutation a retry of an
  // ALREADY-FAILED attempt should dispatch. See `onOperationRetry`.
  const hostDown = !status.updateReady && status.activation === "unavailable";
  // Manual apply can install the bundled host even if the staged version
  // falls short. Keep activation and service recovery actions intact.
  const required =
    needsUpdate &&
    !showDebt &&
    readyUpdateDeferral(status.updateReady, status) === null;
  let offeredVersion: string | null = null;
  if (status.updateReady && !required) {
    offeredVersion = status.stagedVersion;
  } else if (showDebt) {
    offeredVersion = status.installedVersion;
  }
  return {
    showUpdate: status.updateReady || required,
    hasOffer: offeredVersion !== null || required,
    showDebt,
    hostDown,
    offeredVersion,
    installedVersion: status.installedVersion,
  };
}

function deriveBannerAriaLabel(
  terminalOutcome: TerminalOutcomeState | null,
  updateDeferral: HostUpdateDeferral | null,
  offeredVersion: string | null,
): string {
  if (terminalOutcome !== null) {
    return `Traycer host update failed: ${terminalOutcome.message}`;
  }
  if (updateDeferral !== null) {
    return `Traycer host update waiting: ${updateDeferral.message}`;
  }
  if (offeredVersion === null) return LOCAL_UPDATE_REQUIRED;
  return `Traycer host update available: ${offeredVersion}`;
}

function deriveBannerClassName(
  destructive: boolean,
  className: string | undefined,
): string {
  // Resolve the tint against the theme background rather than the wallpaper.
  const stateClassName = destructive
    ? "border-destructive/30 bg-[color-mix(in_srgb,var(--destructive)_10%,var(--background))] text-destructive"
    : "border-info/30 bg-[color-mix(in_srgb,var(--info)_10%,var(--background))] text-info-foreground";
  return cn(
    "@container flex items-center gap-2 rounded-md border px-3 py-2 text-ui-sm wrap-anywhere",
    stateClassName,
    className,
  );
}

function deriveActivePercent(
  mutationLane: MutationLaneStatus | null,
  applyPending: boolean,
  activatePending: boolean,
): number | null {
  if (applyPending && mutationLane?.kind === "apply") {
    return mutationLane.progress?.percent ?? null;
  }
  if (activatePending && mutationLane?.kind === "activate") {
    return mutationLane.progress?.percent ?? null;
  }
  return null;
}

interface TerminalOutcomeContentProps {
  readonly terminalOutcome: TerminalOutcomeState;
  readonly isPending: boolean;
  readonly onRetry: () => void;
  readonly onHostSettings: () => void;
  readonly onDismiss: () => void;
}

function TerminalOutcomeContent(props: TerminalOutcomeContentProps) {
  return (
    <>
      <span
        className="min-w-0 flex-1"
        data-testid="host-update-banner-deferred"
      >
        {props.terminalOutcome.message}
      </span>
      {props.terminalOutcome.errorCode === HOST_STORE_FORMAT_FLOOR_CODE ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={props.onHostSettings}
          data-testid="host-update-banner-open-host-settings"
        >
          Settings › Host
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.isPending}
          onClick={props.onRetry}
          data-testid="host-update-banner-retry"
        >
          Retry
        </Button>
      )}
      <Button
        type="button"
        variant="destructive-ghost"
        size="icon-xs"
        aria-label="Dismiss"
        className="text-current hover:text-current"
        onClick={props.onDismiss}
      >
        <X className="size-3" aria-hidden />
      </Button>
    </>
  );
}

interface UpdateOrDebtContentProps {
  readonly showUpdate: boolean;
  readonly onDeferActivation: (() => void) | null;
  /**
   * A host started in a terminal is running: what the offer says instead, or
   * `null` (`hostForegroundUpdateLine`). The desktop cannot finish an update
   * over it (the CLI refuses apply and activation with
   * `E_HOST_NOT_SERVICE_RUN`), so Update now / Restart host are withheld
   * until main pushes a view without it, and the line names what does finish
   * it - the person stopping that run, or, where this app updates no local
   * host, the person updating it.
   */
  readonly foregroundUpdateLine: string | null;
  /**
   * Why the ready update is waiting (`HostControllerStatus.updateDeferral`),
   * or `null`: this account cannot start the service the launch apply would
   * stop, so it left the stage in place. The row says so instead of Update
   * now, which could not finish either. For a disabled task it offers the one
   * action that does - enabling the background service; for a task another
   * Windows user owns there is none here to offer.
   */
  readonly updateDeferral: HostUpdateDeferral | null;
  readonly enableServicePending: boolean;
  readonly onEnableService: (() => void) | null;
  readonly offeredVersion: string | null;
  readonly installedVersion: string | null;
  readonly isPending: boolean;
  readonly percent: number | null;
  readonly onAction: () => void;
  readonly onSnooze: () => void;
}

interface DeferredUpdateContentProps {
  readonly deferral: HostUpdateDeferral;
  readonly onEnableService: (() => void) | null;
  readonly isPending: boolean;
  readonly enableServicePending: boolean;
  readonly onSnooze: () => void;
}

function DeferredUpdateContent(props: DeferredUpdateContentProps): ReactNode {
  return (
    <>
      <ArrowDownToLine className="size-3.5 shrink-0" aria-hidden />
      <span
        className="min-w-0 flex-1"
        data-testid="host-update-banner-service-disabled"
      >
        {props.deferral.message}
      </span>
      {props.onEnableService === null ||
      props.deferral.code !== SERVICE_REGISTRATION_DISABLED_CODE ? null : (
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={props.isPending || props.enableServicePending}
          onClick={props.onEnableService}
          data-testid="host-update-banner-enable-service"
        >
          {props.enableServicePending ? (
            <AgentSpinningDots
              className="mr-2 size-3"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {ENABLE_BACKGROUND_SERVICE_LABEL}
        </Button>
      )}
      <SnoozeButton onSnooze={props.onSnooze} />
    </>
  );
}

function UpdateOrDebtContent(props: UpdateOrDebtContentProps) {
  const snoozeButton =
    props.offeredVersion === null ? null : (
      <SnoozeButton onSnooze={props.onSnooze} />
    );
  if (props.foregroundUpdateLine !== null) {
    return (
      <>
        <ArrowDownToLine className="size-3.5 shrink-0" aria-hidden />
        <span
          className="min-w-0 flex-1"
          data-testid="host-update-banner-foreground"
        >
          {props.foregroundUpdateLine}
        </span>
        {snoozeButton}
      </>
    );
  }
  if (props.showUpdate && props.updateDeferral !== null) {
    return (
      <DeferredUpdateContent
        deferral={props.updateDeferral}
        onEnableService={props.onEnableService}
        isPending={props.isPending}
        enableServicePending={props.enableServicePending}
        onSnooze={props.onSnooze}
      />
    );
  }

  const updateLine =
    props.offeredVersion === null ? (
      LOCAL_UPDATE_REQUIRED
    ) : (
      <>
        A new Traycer host is available:{" "}
        <span className="font-mono">{props.offeredVersion}</span>
        {props.installedVersion !== null ? (
          <>
            {" "}
            (installed:{" "}
            <span className="font-mono">{props.installedVersion}</span>)
          </>
        ) : null}
        .
      </>
    );
  const debtLine =
    props.onDeferActivation === null
      ? "Update installed — restart host to finish."
      : AUTOMATIC_ACTIVATION_BANNER;
  const restartLabel =
    props.onDeferActivation === null ? "Restart host" : "Restart now";
  return (
    <>
      <ArrowDownToLine className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {props.showUpdate ? updateLine : debtLine}
      </span>
      <Button
        type="button"
        size="sm"
        variant="default"
        disabled={props.isPending}
        onClick={props.onAction}
        data-testid="host-update-banner-action"
      >
        {props.isPending ? (
          <>
            <AgentSpinningDots
              className="mr-2 size-3"
              testId={undefined}
              variant={undefined}
            />
            {props.percent !== null ? (
              <span
                className="mr-2 font-mono text-code-xs tabular-nums"
                data-testid="host-update-banner-progress-percent"
              >
                {Math.max(0, Math.min(100, Math.round(props.percent)))}%
              </span>
            ) : null}
          </>
        ) : null}
        {props.showUpdate ? "Update now" : restartLabel}
      </Button>
      {props.onDeferActivation === null ? (
        snoozeButton
      ) : (
        <Button
          type="button"
          size="sm"
          variant="info-ghost"
          disabled={props.isPending}
          onClick={props.onDeferActivation}
        >
          Defer
        </Button>
      )}
    </>
  );
}

function SnoozeButton(props: { readonly onSnooze: () => void }) {
  return (
    <Button
      type="button"
      variant="info-ghost"
      size="icon-xs"
      aria-label="Remind me later"
      data-testid="host-update-banner-snooze"
      className="text-current"
      onClick={props.onSnooze}
    >
      <X className="size-3" aria-hidden />
    </Button>
  );
}

function useHostUpdateNowMs(): number {
  const [nowMs] = useState(() => Date.now());
  return nowMs;
}

function getHostUpdateSnoozeUntilMs(): number {
  return Date.now() + HOST_UPDATE_BANNER_SNOOZE_MS;
}
