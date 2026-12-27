import { TEAM_MEMBERSHIP_REQUIRED_MESSAGE } from "@traycer-clients/shared/host-transport/local-open-auth";
import { DOOR_STATE_TITLES } from "@/lib/host/door-state-titles";
import {
  useHostDoorState,
  hostDoorStateFor,
} from "@/stores/host/host-door-state-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useHostStatusReading } from "@/components/settings/host-scope/use-host-read-refusal";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { HostRestartSessions } from "@/components/host/host-restart-sessions";
import { HostUpdateWaitingSessions } from "@/components/host/host-update-waiting-sessions";
import {
  SandboxHeaderActions,
  SandboxHeaderNotices,
} from "@/components/hosts/sandbox-card";
import {
  NO_SANDBOX_CONTROLS,
  type SandboxHeaderControls,
} from "@/components/hosts/sandbox-header-controls";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { HostDoctorIssue } from "@traycer/protocol/host/maintenance/index";
import { RestartHostConfirmDialog } from "@/components/host/restart-host-confirm-dialog";
import { HostBusyForceDeferDialog } from "@/components/host/host-busy-force-defer-dialog";
import {
  busyRestartMessage,
  HOST_CHANGED_DESCRIPTION,
} from "@/components/host/host-restart-copy";
import { DoctorSheet } from "@/components/settings/panels/host-settings-doctor-sheet";
import {
  HostIdentityCard,
  HostTag,
} from "@/components/settings/host-scope/host-identity-card";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostAppVersionFromDirectoryEntry } from "@/lib/host/version-skew-copy";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";
import { HostUpdateRequiredAction } from "@/components/settings/host-scope/host-update-required-action";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useLocalHostForegroundRun } from "@/hooks/host/use-local-host-foreground-run";
import { useLocalHostForegroundUpdateLine } from "@/hooks/host/use-local-host-foreground-update-line";
import { useHostRegistryUpdateMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import {
  hostPolicyWritable,
  useHostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { type HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import {
  HostOverviewHeaderActions,
  HostOverviewNameAction,
} from "@/components/settings/panels/host-overview-status-card";
import {
  HostRemoval,
  HostRemovalMenuItem,
} from "@/components/settings/host-scope/host-removal";
import { hostRemovalKind } from "@/components/settings/host-scope/host-removal-kind";
import { HostRunningTab } from "@/components/settings/hosts/tabs/host-running-tab";
import { hostRunningState } from "@/components/settings/hosts/tabs/host-running-state";
import { HostOverviewDiagnosticsTab } from "@/components/settings/hosts/tabs/host-overview-diagnostics-tab";
import { HostCopyDiagnosticsItem } from "@/components/settings/panels/host-copy-diagnostics-item";
import { hostRunningCount } from "@/lib/host/host-running-sessions";
import {
  HostOverviewTabCount,
  HostOverviewTabs,
} from "@/components/settings/panels/host-overview-tabs";
import {
  NO_HOST_OVERVIEW_TAB_BADGES,
  type HostOverviewSelectTab,
} from "@/components/settings/panels/host-overview-tab-state";
import { HostOverviewUpdateAction } from "@/components/settings/panels/host-overview-updates";
import { PreviousAccountRemoval } from "@/components/host/previous-account";
import { useHostPreviousAccount } from "@/hooks/host/use-host-previous-account";
import { sandboxWakeIdentity } from "@/hooks/sandboxes/use-sandbox-session-report";
import { HostOverviewUpdateRow } from "@/components/settings/panels/host-overview-update-row";
import { HostOverviewNotices } from "@/components/settings/panels/host-overview-notices";
import {
  describeHostOfflineNotice,
  inFlightUpdateKind,
} from "@/components/settings/panels/host-overview-status-model";
import { useHostUpdateCompletion } from "@/hooks/host/use-host-update-completion";
import {
  HostOverviewPortsCount,
  HostOverviewPortsTab,
} from "@/components/settings/panels/host-overview-ports-tab";
import { useHostPortForwards } from "@/components/settings/panels/host-port-forwards-state";
import { HostOverviewSimulatorsTab } from "@/components/settings/panels/host-overview-simulators-tab";
import { HostOverviewSimulatorsCount } from "@/components/settings/panels/host-overview-simulator-instances";
import { HostOverviewDataTab } from "@/components/settings/panels/host-overview-data-tab";
import { useOverviewInventoryBinding } from "@/components/settings/panels/use-overview-inventory";
import { LocalPackageManagerUpgradeDot } from "@/components/settings/panels/host-settings-package-manager-upgrade-hint";
import {
  useCanEditConfiguration,
  useLiveFlag,
  useConfigurationEnvironmentId,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { useHostsListNavigation } from "@/components/settings/hosts/hosts-list-navigation";
import { useHostOverviewPageContext } from "@/components/settings/hosts/host-overview-page-context";
import {
  HostOverviewMainTab,
  HostOverviewUpdatesTab,
  type HostVersionFallback,
} from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useHostOverviewUpdates } from "@/components/settings/panels/host-overview-updates-state";
import { useDesktopAppUpdates } from "@/hooks/runner/use-desktop-app-updates";
import { useOverviewOsService } from "@/components/settings/panels/host-overview-os-service";
import {
  customNameFromIdentityDraft,
  overviewMethodDegrade,
  resolveOverviewMethodDegrade,
  type OverviewDegradeReason,
} from "@/components/settings/panels/host-overview-model";
import {
  liveBusyBreakdown,
  liveBusySessionCount,
  liveHostBusy,
  settledBusyBreakdown,
  settledBusySessionCount,
  settledHostBusy,
} from "@/components/settings/panels/my-hosts-model";
import { persistedDraftFromIdentity } from "@/components/settings/panels/host-settings-panel-model";
import { useRunnerHostRemovalStateQuery } from "@/hooks/runner/use-runner-host-removal-state-query";
import { useRunnerReinstallTraycer } from "@/hooks/runner/use-runner-reinstall-traycer-mutation";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  managedInstallation,
  useHostIdentityQuery,
  useHostIdentitySet,
  useHostInstallationInfoQuery,
  useHostOverviewStatusQuery,
  useHostRestart,
  useHostServiceStatusQuery,
  useRefreshOverviewStatusOnSessionActivity,
} from "@/components/settings/panels/host-overview-rpc";
import { newTransitionId } from "@/components/settings/panels/host-overview-transition-id";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useInlineRename } from "@/hooks/ui/use-inline-rename";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  hostServiceWriteLatches,
  newOverviewIncarnation,
  registerOverviewIncarnation,
  useHostServiceWriteLatchStore,
  UPDATE_DISPATCH_UNSEEN_TTL_MS,
  type HostUpdateDispatchSlot,
} from "@/components/settings/panels/host-service-write-latch-store";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { useLocalAttemptRecordObservation } from "@/hooks/host/use-local-attempt-record-observation";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  type FleetUpdateAttemptPosition,
  type FleetUpdateObservation,
  type FleetUpdateView,
  holdsLifecycleGate,
  isQuietUpdateView,
  isRecordObservation,
  offersForceRestart,
  recordObservationAgesWithTime,
  UNKNOWN_FLEET_UPDATE_VIEW,
} from "@/lib/host/fleet-update/fleet-update-view";
import { projectLocalUpdate } from "@/lib/host/fleet-update/local-update-projection";
import {
  automaticActivationParkOf,
  canonicalReadIsLive,
  matchesActivationPark,
  observationFromCanonicalRead,
} from "@/lib/host/fleet-update/canonical-status-observation";
import { deriveLegacyUpdateFacts } from "@/lib/host/fleet-update/legacy-update-facts";
import { useActiveUpdatePollAccelerator } from "@/hooks/host/use-active-update-poll-accelerator";
import {
  toastHostRestartDeclined,
  toastHostRestartRequested,
} from "@/lib/host-restart-toast";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import type { HostRestartRequestResult } from "@traycer-clients/shared/platform/runner-host";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  hostListedOffline,
  isHostScopeUsable,
} from "@/components/settings/host-scope/host-scope-status";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  isUnenrolledSandboxOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { HostIdentity } from "@traycer/protocol/host/identity/index";
import type { HostRestartBusyVerdict } from "@traycer/protocol/host/restart/index";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostBusyBreakdown,
  HostStatusUpdateProgress,
  HostStatusUpdateOperation,
} from "@traycer/protocol/host/status/index";

/** How long an accepted install may hold the page before progress appears. */
const UPDATE_INSTALL_ACCEPTED_LATCH_MS = 60_000;

/**
 * How often this page re-reads the wall clock.
 *
 * One second, and it is a DEADLINE clock rather than a label clock: the
 * durable-record leg carries a holder probe whose proof lives five seconds
 * (`LOCAL_LIVENESS_PROOF_MS`), and the whole point of that bound is that it
 * expires while the host is unreachable — exactly when every query-derived
 * timestamp on this page has stopped advancing. A tick coarser than the proof
 * could not enforce it; a tick that only fired when something else re-rendered
 * would not fire at all in the state that matters.
 *
 * The visible consequence is that expiry lands on the first tick after the
 * deadline rather than at an exact five-second wall.
 */
const LOCAL_RECORD_TICK_MS = 1_000;

/**
 * ONE Overview, for every host.
 *
 * This page describes the SCOPED host by asking that host: `host.status` for
 * what it is running, `host.identity.get` for what it is called, and
 * `host.getInstallationInfo` for how it was installed. A machine on this desk
 * and a machine in a datacenter render the same components from the same
 * answers — that equivalence is the deliverable, not a side effect, and it is
 * what the fixture-parity test pins.
 *
 * What USED to be here was the local CLI bridge as primary source, which is why
 * a remote host got a thinner page describing it in a different dialect. The
 * bridge is gone from this page entirely — it can only ever speak for the local
 * machine, so no surface built on it can be part of a page that promises to
 * describe any host.
 *
 * The host name, actions, health and notices stay visible across tabs
 * (`host-overview-notices.tsx`, `host-overview-tabs.tsx`). Each tab body is its
 * own component (`host-overview-*-tab.tsx`) and draws what it is handed: the
 * queries, the mutations and every dialog stay HERE, so the update card in the
 * strip, the answer card and the version list on Updates are still one hook
 * instance, and a dialog opens over whichever tab is showing.
 *
 * Every button degrades on its OWN capability. An old host can support
 * `host.status` and not `host.restart`; a current host on a box with no Traycer
 * CLI can restart but cannot run doctor or update itself. Collapsing those into
 * one page-level gate is how a capability downgrade during a fleet update turns
 * into "this page is broken".
 */
// The identity card, each tab body and the dialogs are their own components;
// what is left here is the page's own state and the handful of conditions that
// decide which of its regions apply. That residue is irreducible branching over
// surfaced concerns rather than nesting, and the same disable sat on the page
// this replaced, for the same reason.
// eslint-disable-next-line complexity
export function HostOverviewPanel(props: {
  readonly scope: HostScope;
  /**
   * Settings shows the host from its account row while it still places it
   * (`SettingsHostScope.shownFromRow`).
   */
  readonly shownFromRow: boolean;
  /** True when this shell has a CLI bridge for the local-only doctor repairs. */
  readonly hasLocalBridge: boolean;
  readonly onLocalDoctorFix: (
    issue: HostDoctorIssue,
    onApplied: () => void,
  ) => void;
  readonly localDoctorFixPendingCode: string | null;
  /**
   * The selected tab, held by `HostSettingsPanel` ABOVE this page's per-host
   * remount so a switch of host keeps it.
   */
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  const { scope } = props;
  const isMobile = useIsMobileViewport();
  const embedded = useHostsListNavigation() !== null && !isMobile;
  const servedByCloud = useServedByCloud();
  const configSource = useConfigurationSource();
  const configEnvironmentId = useConfigurationEnvironmentId();
  const configName = useConfigurationName();
  const pageCtx = useHostOverviewPageContext();
  const providerId = useHostsPageStore((state) => state.providerId);
  const segment = useHostsPageStore((state) => state.segment);
  const focusKey = useHostsPageStore((state) => state.focusKey);
  const selectProvider = useHostsPageStore((state) => state.selectProvider);
  const host = scope.host;
  const sandbox = host?.sandbox ?? null;
  const mayChangeConfiguration = useCanEditConfiguration();
  // Whoever may use a sandbox may stop and destroy it, so restarting and
  // renaming it ask no role either.
  const canEdit = sandbox !== null || mayChangeConfiguration;
  const canEditNow = useLiveFlag(canEdit);
  // Another host the account lists as offline is not asked for its held plan: the
  // read needs only an address, which an offline host keeps, so it would dial it.
  // This app failing to reach a host is not enough: one that holds a plan refuses
  // ordinary sessions, and its owner needs the notice to remove it.
  const accountListsOffline =
    host !== null &&
    hostListedOffline(host) &&
    host.item?.status.connectivity === "offline";
  // Only the owner or a team Admin or Editor can read a held plan.
  const previousAccount = useHostPreviousAccount(
    accountListsOffline ? null : scope.hostId,
  );
  const localDoor = useHostDoorState(
    host?.isLocalMachine || host?.entry?.kind === "local" ? host.hostId : null,
  );

  // THE SCOPE'S OWN CLIENT, read directly rather than through the ambient
  // binding.
  //
  // This was `useHostBinding()?.hostClient`, and that was CORRECT — but only
  // because of something two files away. `HostSettingsPanel` wraps this
  // subtree in `<HostRuntimeContext.Provider value={scopedBinding}>` (`:148`),
  // so the binding read here was already the scoped host's. The wrapper is the
  // load-bearing part and it is not greppable from the words its old comment
  // used: searching `HostBindingProvider|HostRuntimeProvider` finds nothing,
  // because it is only ever spelled as the context's own `.Provider`. A
  // correct mechanism that reads as absent is one a future refactor removes
  // without noticing.
  //
  // Reading `scope.client` is behaviour-equivalent in both reachable arms —
  // under `ready` it is the same client the wrapper re-provides, and under
  // `following` `use-host-scope.ts:190` makes it the ambient one — and it
  // removes the dependency: this panel now addresses the host it names whether
  // or not anything above it re-provides. That matters because of what hangs
  // off this value. Eight reads, and three of them WRITE:
  // `host.identity.set` renames a machine, `host.restart` ends its sessions,
  // and the drain-gate force ends them without waiting. The rule they owe is
  // stated once, in `host-scope-status.ts`: "a visible host name must always
  // match the client used by every read, stream and mutation beneath it."
  //
  // `host-overview-scoped-client.test.tsx` is the guard, and it works by
  // forcing exactly the divergence the wrapper would otherwise hide.
  //
  // Still nullable, so the null-gating below is unchanged: `scope.client` is
  // null for `connecting`, `unreachable` and `vanished` — the states
  // `isHostScopeUsable` already refuses.
  const client = scope.client;
  // The ambient BINDING, still read here — but ONLY for `directory`, never
  // for a client. `#1253`'s local-restart flow needs THIS machine's own entry
  // (`:315`), and `useScopedHostBinding` overrides only `hostClient`, so
  // `binding.directory` stays ambient and `getLocalEntry()` keeps meaning this
  // machine rather than the scoped one. Deliberately NOT `binding.hostClient`:
  // that is precisely the read the line above replaced, and taking it back
  // would re-point every write below at whatever host happens to be bound.
  const binding = useHostBinding();
  // MOUNTING, not rendering. A query hook mounted under a non-ready scope still
  // fires against the ambient host and caches the answer under this page's key,
  // however well a gate hides the result.
  const usable = isHostScopeUsable(scope.status) && client !== null;
  const { binding: inventoryBinding, retry: retryInventory } =
    useOverviewInventoryBinding(scope, usable && !props.shownFromRow);
  // THIS machine's host, affirmatively down, with the bridge right here.
  // `unreachable` only — while `connecting` the route may still resolve. What
  // this state gets is NOT a Start verb: this machine's host is brought back
  // automatically whichever host the window is pointed at (the desktop's
  // launch reconciler and retrying boot actor, the selection authority's
  // ensure, the health monitor's crash respawn, the OS service manager), so a
  // button here was a second actor for the same process and read as "the app
  // forgot to start my host". It gets the bridge doctor, and — in the one
  // state the automation deliberately leaves alone, the user having removed
  // Traycer from this computer — the consent-reversing Reinstall.
  // A computer shown from its account row is refused or too old, not down:
  // it gets no bridge doctor and no Reinstall.
  const localDown =
    scope.status === "unreachable" &&
    (host?.isLocalMachine ?? false) &&
    props.hasLocalBridge &&
    !props.shownFromRow;

  const [doctorOpen, setDoctorOpen] = useState(false);
  // A sheet opened before the page turned into a computer's account-row view
  // closes, with any repair it had open: its logs and fixes reach the host.
  // Adjust-during-render, like the restart confirm's closes below.
  if (doctorOpen && props.shownFromRow) {
    setDoctorOpen(false);
  }
  // The status read the offline notice's "Try again" started, still in flight.
  const offlineRetryPending = useHostStatusReading(scope.hostId);
  // Which dispatch leg the open restart confirm is armed for - captured at
  // OPEN, never re-derived at confirm. The cooperative `host.restart` needs
  // the scope's client and is withdrawn with it (the `!usable` rule below);
  // the bridge respawn (`restartViaForceFallback`: a host whose handshake
  // refused `host.restart`, on a machine with a bridge) needs no client and
  // survives the scope going unusable. `null` is "no confirm open".
  const [restartConfirm, setRestartConfirm] = useState<
    "cooperative" | "bridge" | null
  >(null);
  const closeRestartConfirm = (): void => setRestartConfirm(null);
  // The id of a restart whose DISPATCH OUTCOME IS UNKNOWN - the transport threw
  // after the host may already have granted the claim. `host.restart` is
  // claim-gated, so the retry has to carry that same id to adopt the claim it
  // may already hold; minting a fresh one turns the idempotent retry this
  // contract exists for into a busy refusal. Cleared on every DEFINITIVE
  // answer, so a genuinely new action never inherits a stale claim.
  const armedRestartIdRef = useRef<string | null>(null);
  const hostIdCopy = useClipboardCopy({
    resetMs: 1600,
    onSuccess: () => toast.success("Host ID copied"),
    onError: () => toast.error("Couldn't copy the host ID"),
  });

  // The pre-rework recovery console offered Force restart when the host
  // denied the shutdown claim (OSS #1156 dropped the offer); this is that
  // offer's home on the one-page Overview. LOCAL machine with a bridge only,
  // by the nature of the transport rather than a scope rule: the bridge
  // respawn recycles THIS machine's host process, so surfacing it for a
  // remote host would kill the wrong process. The claim-gated `host.restart`
  // stays the default path for every host; force is the explicit consent to
  // end the sessions the claim protects.
  const management = useRunnerHostOrNull()?.hostManagement ?? null;
  // The host a force offer would be ABOUT, or `null` when this page has no
  // force route at all: the respawn goes over THIS machine's CLI bridge, so it
  // exists for the local host with a bridge attached and for nothing else. A
  // remote host has no transport that can kill its process.
  //
  // One value rather than a boolean gate beside an id, because the two must
  // never disagree - the id IS the reason the route exists, and reading them
  // apart is how an offer ends up pinned to a host the gate already refused.
  // None for a computer shown from its account row: the page can turn into
  // that view without remounting, and the null id closes a confirm or offer
  // armed before it did.
  const forceRestartLocalHostId =
    host !== null &&
    host.isLocalMachine &&
    props.hasLocalBridge &&
    management !== null &&
    !props.shownFromRow
      ? host.hostId
      : null;

  const {
    identity: identityDegrade,
    identitySet: identitySetDegrade,
    restart: capabilityRestartDegrade,
    restartViaForceFallback,
    restartSupported,
    logsSupported,
    doctor: doctorDegrade,
    installInfo: installInfoDegrade,
    updateCheck: updateCheckDegrade,
    updateInstall: updateInstallDegrade,
    serviceStatus: serviceStatusDegrade,
    serviceRegister: serviceRegisterDegrade,
    serviceDeregister: serviceDeregisterDegrade,
  } = useOverviewCapabilities(scope.hostId, {
    restartForceRoute: forceRestartLocalHostId !== null,
  });
  // THIS machine's host started in a terminal: the app never restarts a run it
  // did not start. One gate, read wherever the capability's is - the header's
  // Restart shows the reason, and every open restart dialog closes (the
  // render-time rules on `restartDegrade`, the bridge route's and the offers'
  // included) - so a run that starts under an open page stands those restarts
  // down at once. The card's controls take it at their props
  // (`foregroundHeldFinish`).
  const localForegroundRun =
    useLocalHostForegroundRun() && (host?.isLocalMachine ?? false);
  // What this page's update surfaces say in place of their controls during
  // that run - one picker, so the answer card, the update card and the
  // version rows name the same step (`hostForegroundUpdateLine`).
  const foregroundUpdateLine = useLocalHostForegroundUpdateLine();
  const localForegroundUpdateLine =
    (host?.isLocalMachine ?? false) ? foregroundUpdateLine : null;
  const restartDegrade: OverviewDegradeReason | null = localForegroundRun
    ? "terminal-run"
    : capabilityRestartDegrade;
  // Every surface that opens the restart confirm - the header's Restart, the
  // card's Restart and its attempt-park Force, the Doctor sheet's bridge
  // restart - arms it for the route the page routes Restart to at that
  // moment. The dialog's dispatch and its close rules read the armed route,
  // not the live fact, so the two cannot tear under an open dialog.
  const openRestartConfirm = (): void => {
    if (!canEditNow()) return;
    setRestartConfirm(restartViaForceFallback ? "bridge" : "cooperative");
  };

  const sandboxSummary = host?.sandbox?.summary ?? null;
  const statusQuery = useHostOverviewStatusQuery({
    client,
    enabled: usable,
    hostId: scope.hostId,
    cacheKeyIdentity:
      sandboxSummary === null ? undefined : sandboxWakeIdentity(sandboxSummary),
  });
  useRefreshOverviewStatusOnSessionActivity({
    hostId: scope.hostId,
    enabled: usable,
  });
  const identityQuery = useHostIdentityQuery({
    client,
    enabled: usable && identityDegrade === null,
  });
  const installationQuery = useHostInstallationInfoQuery({
    client,
    // The record leg's liveness rule (`installationLive` below) reads the
    // support half of this (`installInfoDegrade`) and deliberately not the
    // `usable` half - see the note there.
    enabled: usable && installInfoDegrade === null,
    runningVersion: statusQuery.data?.hostVersion ?? null,
  });
  // Overview ▸ Ports' lists, read ONCE here for the tab body and the count on
  // its trigger - so the read starts with the page, not at the tab's first
  // visit, and re-reads every 15 seconds while the page is open. A host
  // restarting waits in the connecting shape, as the rest of the page does.
  const portForwards = useHostPortForwards({
    client,
    hostId: scope.hostId,
    usable,
    connecting:
      scope.status === "connecting" || host?.health.state === "restarting",
  });

  const identitySet = useHostIdentitySet(client);
  const restart = useHostRestart(client);
  // Instantiated BEFORE the busy gate: its most consequential write is the
  // drain-force PATCH ("Apply now" sets force: true so the host bypasses its
  // session drain), and a gate that excluded it left Restart and the service
  // verbs live in exactly the window that write exists to make exclusive.
  const policyMutation = useHostRegistryUpdateMutation(scope.hostId);
  // ONE verdict for every update control on this host: for a team's sandbox
  // it is the server's (the rule its stop and destroy use), so the switch,
  // Update now, Install and Apply now are enabled together or not at all.
  const policyWritable = hostPolicyWritable(
    useHostPolicyWriteRoute(scope.hostId),
  );

  // The status read's HEALTH, carried beside its value to every consumer
  // that DISPATCHES on it: the drain count (`liveBusySessionCount`), the
  // operation observation's deadline, and the record-derived offers below.
  // One object, so those three cannot drift onto different liveness rules.
  // Not every reader is held to it: the updates summary's comparison
  // baseline (`hostVersion`, the debt's installed version) reads the
  // retained payload as EVIDENCE - which version the catalog is compared
  // against - and the install it leads to is revalidated by the host.
  // `usable` is the health's source: an unusable scope is a read with no
  // live source behind it, whatever the cache still holds.
  const statusHealth = {
    isError: statusQuery.isError,
    fetchStatus: statusQuery.fetchStatus,
    isStale: statusQuery.isStale,
    hasLiveSource: usable,
  };
  const statusLive = canonicalReadIsLive(statusHealth);
  const view = useOverviewDisplay({
    scope,
    host,
    identity: identityQuery.data ?? null,
    status: statusQuery.data ?? null,
    statusHealth,
  });
  const { identity, displayName } = view;

  // The busy verdict, as the offer it is: `host.restart` refused, and force is
  // the explicit consent to end the sessions it refused to interrupt.
  //
  // It renders through `HostBusyForceDeferDialog` — the SAME second modal the
  // menu/tray restart flow shows for the same answer (`LocalHostRestartFlow`).
  // What it replaces was an inline amber band on the card whose Force button
  // dispatched the respawn on the first press, so the identical verdict was
  // strictly more destructive answered here than from the Help menu. One
  // verdict, one affordance, one force/defer decision.
  //
  // Held as the OFFER rather than a boolean so the count the dialog states is
  // the count the force is sized from - captured when the verdict lands, not
  // re-read from whatever the page shows when the button is pressed.
  //
  // `hostId` is the host that PRODUCED the verdict, and it is carried because
  // the respawn is not host-scoped: `restartHost()` kills whichever host this
  // machine has local at the moment it runs. An offer that outlived a local
  // host identity change would therefore state A's session count above a button
  // that kills B - whose claim was never asked and whose sessions were never
  // counted. Both guards below compare against it, exactly as
  // `LocalHostRestartFlow` does; an id nothing checked would be worse than no
  // id at all. `null` is "no offer open".
  const [forceRestartOffer, setForceRestartOffer] = useState<{
    readonly hostId: string;
    readonly hostName: string;
    readonly verdict: HostRestartBusyVerdict;
  } | null>(null);
  // No variables: the unified toast wording (`toastHostRestartRequested` /
  // `toastHostRestartDeclined`, host-restart-toast.ts) dropped the host name
  // from the message entirely - the surface the click came from already
  // names the host being restarted - so there is nothing left for the settle
  // callbacks to need carried past the mutation boundary.
  const forceRestart = useMutation<HostRestartRequestResult>({
    mutationKey: runnerMutationKeys.hostRestart(),
    mutationFn: () => {
      if (management === null) {
        return Promise.reject(new Error("No local host bridge is available."));
      }
      // The REFUSING respawn, for both of this page's callers — the busy-force
      // offer and the fallback confirm. `restartHost()` queues behind whatever
      // owns the desktop's exclusive mutation lane, which the tray and menu
      // keep deliberately — they are RECOVERY surfaces, reachable when this
      // page cannot render, so they must never learn to refuse — and which is
      // wrong for a restart someone is watching: an install or service cycle
      // running underneath would swallow the click and fire the kill
      // afterwards, against a host in a state they never saw. Force overrides
      // the HOST's veto — a live claim, busy work — never the desktop's own
      // serialization. The refusal comes
      // back as `declined`, which this mutation already renders as
      // information rather than an error.
      // The host this page is scoped to, not whatever is local by the time
      // main handles it: `forceRestartLocalHostId` is this machine's host as
      // this render saw it, and main refuses if that is no longer true.
      const expectedHostId = forceRestartLocalHostId;
      if (expectedHostId === null) {
        return Promise.reject(new Error("No local host bridge is available."));
      }
      return management.restartHostIfIdle({ expectedHostId });
    },
    onSuccess: (result) => {
      // The offer is answered either way — a `declined` respawn performed
      // nothing, but it did ANSWER, and the toast below carries what happened.
      // Leaving the dialog up would re-offer a decision already made. The
      // fallback confirm (a capability-`false` host's Restart dispatches the
      // respawn from the confirm dialog itself) closes for the same reason.
      setForceRestartOffer(null);
      closeRestartConfirm();
      // `declined` survives even a forced respawn (removed-by-user, another
      // process holds the management lock) - informational, not an error.
      if (result.kind === "declined") {
        toastHostRestartDeclined(result.message);
        return;
      }
      toastHostRestartRequested();
    },
    onError: (error) => {
      setForceRestartOffer(null);
      closeRestartConfirm();
      toastFromRunnerError(error, "Couldn't restart host");
    },
  });
  // CACHE-derived, not observer-derived, for the page-wide gate. The panel's
  // inner tree is keyed per scope, so switching hosts unmounts this
  // component and a remounted `useMutation` observer starts idle even while
  // the bridge respawn it armed is still in flight - `forceRestart.isPending`
  // would read false and reopen every lifecycle write the gate exists to
  // exclude. `useIsMutatingOf` counts pending mutations in the shared cache
  // under this key, which survives any number of remounts.
  const forceRestartInFlight =
    useIsMutatingOf({ mutationKey: runnerMutationKeys.hostRestart() }) > 0;
  // The live local host at the instant of a CLICK, not as of the last committed
  // render. A host identity change arrives as a store update, so a press
  // processed against the previous render would compare stale against stale and
  // sail through - the same reason the menu/tray flow re-reads here.
  // `getLocalEntry()` is synchronous and current.
  const liveLocalHostIdNow = (): string | null => {
    if (binding === null) return null;
    const entry = binding.directory.getLocalEntry();
    return entry === null ? null : entry.hostId;
  };

  // Save and Reset are the SAME write with a different argument — `null` clears
  // the override and falls the name back to the host's own default. Sharing the
  // handler is what keeps their success and failure behaviour identical; two
  // copies drifted the moment one of them grew a toast the other did not.
  const { mutate: mutateIdentity } = identitySet;
  // A rejected rename's draft, kept so a failed save is RETRYABLE. The inline
  // editor closes on commit - before the mutation settles - so by the time a
  // rejection arrives the typed name is off screen; the page this replaced
  // deliberately kept the editor open with its draft on rejection. Cleared on
  // the next successful write; seeds `value` below so the reopened editor
  // holds the attempted name, not the persisted one.
  const [failedRename, setFailedRename] = useState<{
    readonly draft: string;
    readonly attempt: number;
  } | null>(null);
  const reopenRenameRef = useRef<() => void>(() => undefined);
  if (!canEdit && failedRename !== null) setFailedRename(null);
  const submitRename = (customName: string | null): void => {
    if (!canEditNow()) return;
    // Belt to the Save button's braces. The button is the UI guard against a
    // no-op write; this is the one that holds if a caller ever routes here
    // another way, because the write is not harmless: storing the current
    // effective name as an explicit `customName` FREEZES a registration label
    // that would otherwise keep tracking the host.
    if (customName === (identity?.customName ?? null)) return;
    mutateIdentity(
      { customName },
      {
        onSuccess: (next) => {
          setFailedRename(null);
          toast.success(`Renamed to ${next.effectiveName}`);
        },
        onError: (error) => {
          // The reopen happens in the EFFECT below, one render later, not
          // here: `startEditing` seeds the editor from the value its render
          // captured, so a same-batch reopen would copy the persisted name in
          // before the failed draft ever became the hook's value. The attempt
          // counter makes a repeat failure with identical text re-fire it.
          setFailedRename((previous) => ({
            draft: customName ?? "",
            attempt: (previous?.attempt ?? 0) + 1,
          }));
          toastFromHostError(error, "Couldn't rename this host.");
        },
      },
    );
  };

  const renameDegrade = identitySetDegrade ?? identityDegrade;

  // An accepted `host.update.install` returns the moment the CLI takes the job;
  // the swap itself continues DETACHED and is reported only through
  // `host.status.updateProgress`. Gating on the mutation alone therefore
  // re-enables Update now and every version row the instant the request is
  // ACCEPTED rather than when the update finishes - and a second selection from
  // there sends another install that can retarget the one already running.
  //
  // `updating` is the only state that means "still going". `failed` is terminal
  // and deliberately leaves the controls live, because that is exactly when
  // someone needs to retry.
  // ONE projection, used by both the lifecycle gate below and the card that
  // renders it — deriving these separately is how a page ends up locked for a
  // state it is simultaneously describing as parked.
  //
  // ⚠ THE FRESHNESS HERE IS DERIVED, NOT ASSERTED, and the previous version of
  // these lines is why that is worth a paragraph. It built the observation with
  // `freshUntilMs: Number.POSITIVE_INFINITY` and `connected: true`, and read
  // `nowMs` from `dataUpdatedAt` — three ways of saying "assume this reading is
  // current" — on the theory that the page's own live-source helpers already
  // demoted a retained read. They demoted the BUSY snapshot. Nothing applied
  // them here, so the two projections read one retained response and disagreed
  // about it.
  //
  // What that cost: a host that reported `downloading` and then went
  // unreachable kept projecting `downloading` forever. `holdsLifecycleGate`
  // stayed true, an open restart confirmation closed itself, the Doctor card's
  // bridge restart stayed refused — on a host whose only way back was the
  // restart being blocked. Same class as the parked-attempt gate this page
  // already fixed: a fact consumed outside the conditions that keep it true.
  //
  // `observationFromCanonicalRead` now carries those conditions with the fact,
  // and it is the same function the landing banner and the fleet's coalesced
  // reads use, so a fourth staleness rule cannot appear here by accident.
  //
  // The parks the legacy updater leaves behind WITHOUT a marker - bytes
  // installed under a host still running the old version, a stage waiting
  // for a busy host to go idle - are derived from the install and staged
  // records beside the same status read. This is the one leg that derives
  // them: the banner keeps its desktop-status debt arm and the fleet legs
  // read no installation info. `null` until both reads have answered, which
  // the projector treats as "not observed", never as "no park".
  //
  // Two reads, one snapshot: the installation query is keyed by the running
  // version the status read reported (`useHostInstallationInfoQuery`), so a
  // record fetched under the previous version is never compared against the
  // new one - it is a different key with no data yet. And the record leg is
  // held to the SAME liveness rule the status leg is projected under
  // (`canonicalReadIsLive` - not "has not failed" alone, and not a second
  // staleness rule with its own timestamp arithmetic): a read that has
  // failed, is paused, or has aged past its own staleness keeps its last
  // payload in the cache, and a comparison built on it would carry the
  // status read's freshness while the record leg is anyone's guess - a park
  // derived from a record the host has since consumed or purged, still
  // offering Force for a stage that is gone. Such a read yields NO facts:
  // the parks it fed are withdrawn, the offers keyed on them with them,
  // and the projector falls through to whatever the status leg says. The
  // demotion is scoped to the record leg on purpose. Expiring the whole
  // observation instead would demote a live attempt the status leg is
  // reporting - progress bar, lifecycle gate, fast poll - on one failed
  // `host.getInstallationInfo` poll, which is likeliest exactly during the
  // swap; the record leg feeds only the two record-derived rows, so only
  // those go. An in-flight refetch is live under the shared rule, and a
  // request whose response never arrives ends as an error rather than as
  // an indefinitely retained payload - each attempt is bounded by the
  // transport's 30 s response timeout (`DEFAULT_HOST_RPC_FRAME_TIMEOUT_MS`
  // on the local leg, `UNARY_RESPONSE_TIMEOUT_MS` on the remote one) and
  // the query client retries once, so a silent poll withdraws after about
  // a minute. (`paused` is part of the shared rule; this app's queries run
  // with `networkMode: "always"`, so it does not arise here.) The source
  // here is the support flip alone (`installInfoDegrade`), deliberately NOT
  // `usable`: an unusable scope is demoted through the status leg already,
  // and that demotion KEEPS the record-derived park as a qualified "Last
  // seen: …" sentence with its controls withdrawn. Erasing the facts here
  // on `!usable` would drop the card outright instead (the lifecycle-gate
  // suite pins the retained sentence). The support flip still has to be
  // here, because it disables the query over a cached payload, and a
  // disabled query never ages (`isStale` is false while `enabled` is) - so
  // without it that payload would read as live forever.
  const installationLive = canonicalReadIsLive({
    isError: installationQuery.isError,
    fetchStatus: installationQuery.fetchStatus,
    isStale: installationQuery.isStale,
    hasLiveSource: installInfoDegrade === null,
  });
  // The facts as READ - from the last successful record response, live or
  // not. Liveness is applied where each consumer needs it rather than by
  // erasing the facts: every OFFER and the projector's park take the live
  // facts below, while the catalog's comparison baseline keeps the read
  // debt (`activationDebt.live`). Erasing the facts on one failed poll
  // dropped the baseline, and the region then re-offered the version that
  // is already installed as "available" with a live Update now - for bytes
  // on disk that a failed poll did not change.
  const legacyFactsRead =
    statusQuery.data === undefined || installationQuery.data === undefined
      ? null
      : deriveLegacyUpdateFacts({
          installation: installationQuery.data,
          runningVersion: statusQuery.data.hostVersion,
          // The RAW read, not the live-source-demoted snapshot: the facts must
          // describe one instant of one response, and staleness is already
          // the observation deadline's job below.
          busy: statusQuery.data.busy,
          busySessionCount: statusQuery.data.busySessionCount,
        });
  const legacyFacts = installationLive ? legacyFactsRead : null;
  // Built whenever there IS a status read - including for a pre-@1.3 peer
  // whose `updateOperation` is `null`. This used to bail to `null` for that
  // peer and render the coarse marker through a separate notice; the
  // projector already has an arm for exactly that observation (coarse first,
  // then the record-derived parks, then `unknown`), and routing the old peer
  // through it is what lets its parks reach the card too.
  const operationObservation =
    statusQuery.data === undefined
      ? null
      : observationFromCanonicalRead({
          hostId: scope.hostId ?? "",
          status: statusQuery.data,
          dataUpdatedAt: statusQuery.dataUpdatedAt,
          health: statusHealth,
          source: "selected",
          legacyFacts,
        });
  // THE DURABLE-RECORD LEG, for the window in which the wire leg above cannot
  // answer at all: this machine's host is down, so `host.status` has nothing to
  // say, and `update-attempt.json` on this disk is the only evidence there is.
  //
  // LOCAL ONLY, and the gate is the point rather than an optimisation: the
  // record on this machine describes this machine's host. Handing it to a
  // remote scoped host would render one machine's update on another machine's
  // page — the same substitution the scoped-client rule exists to prevent, one
  // layer down. A remote host keeps the status-only observation and renders its
  // last polled phase as last-seen.
  //
  // Not to be confused with `installationLive` above. #1752's comment there
  // calls the INSTALLATION query "the record leg"; that is a different record
  // (the install and staged records, read over RPC from the host) feeding the
  // two legacy parks, and it says nothing about this one.
  const localAttemptObservation = useLocalAttemptRecordObservation(
    (host?.isLocalMachine ?? false) ? scope.hostId : null,
  );
  // ⚠ A TICKING CLOCK, and it belongs to the RECORD leg ALONE.
  //
  // The record leg's evidence expires on its own. A holder probe's positive
  // verdict is proof for five seconds (`LOCAL_LIVENESS_PROOF_MS`) and no
  // longer, and the two timestamps this page could have aged it against BOTH
  // stop advancing exactly when it matters: `statusQuery.dataUpdatedAt` because
  // the host is down (that is the whole situation), and the controller query's
  // own `dataUpdatedAt` because Desktop's broadcaster keeps its idle loop
  // running through a failing `publish()` — the 5 s loop continues, nothing new
  // lands in a query with `staleTime: Infinity`, and the payload saying
  // `liveness: "live"` sits there forever. A deadline measured against either
  // would never arrive, and the lifecycle gate would be held by a proof nobody
  // is refreshing.
  //
  // The WIRE leg keeps `statusQuery.dataUpdatedAt`, which is what it always
  // had. `observationFromCanonicalRead` folds the query's health into the
  // deadline and stamps an unhealthy read as already expired, so freshness
  // there is a HEALTH verdict — not a race against how long the round trip
  // took. This page briefly fed the tick to both, and the cost was not the
  // "one extra condition" the comment here used to claim: a single `host.status`
  // slower than the fresh window (2.5 × the poll delay, so 5 s while the
  // accelerator holds the poll at 2 s — reachable over the relay) demoted the card to
  // "Last seen", dropped the page-wide gate, and disengaged the very
  // accelerator that was supposed to keep ahead of it, once per cycle.
  //
  // What remains is a render per second while the record can still project
  // differently later (`recordObservationAgesWithTime`), which is accepted: the
  // record leg cannot be correct without it, and the surfaces it re-renders are
  // already re-rendering on a 2 s poll during the window that matters.
  const nowMs = useNowMs(
    LOCAL_RECORD_TICK_MS,
    recordObservationAgesWithTime(localAttemptObservation),
  );
  // ONE precedence-plus-projection, shared with the landing banner's hook
  // (`projectLocalUpdate`). This page used to call `projectFleetUpdateView`
  // directly with the wire observation alone, so the two surfaces held
  // different opinions about the same host in precisely the window the record
  // leg exists for.
  const projection = projectLocalUpdate({
    wire: operationObservation,
    record: localAttemptObservation,
    clock: { wireNowMs: statusQuery.dataUpdatedAt, recordNowMs: nowMs },
    connected: usable,
  });
  const operationView =
    projection.observation === null ? null : projection.view;
  // The same 2s acceleration the landing banner runs, for the same attempt.
  // Not a correctness mechanism — freshness is settled above — but a
  // CONSISTENCY one: without it this card renders the identical operation off
  // the 10s baseline while the banner shows it at 2s, so the same download
  // advances at two different rates depending on which surface you are looking
  // at, and the slower one reads as stalled. `warrantsFastPoll` bounds it to
  // operations that are genuinely moving.
  useActiveUpdatePollAccelerator({
    hostId: scope.hostId,
    view: operationView ?? UNKNOWN_FLEET_UPDATE_VIEW,
  });
  // The success acknowledgement, held HERE rather than in the update card: the
  // card unmounts whenever the view goes quiet or the host goes offline, and a
  // timer living in it would restart from zero each time it came back.
  const completion = useHostUpdateCompletion(
    operationView ?? UNKNOWN_FLEET_UPDATE_VIEW,
  );
  // ATTEMPT-AWARE, with the coarse field as the fallback — and the difference
  // is a lockout bug, not a refinement.
  //
  // The coarse derivation maps a PARKED attempt
  // (`waiting-for-work`/`waiting-to-activate`) to `{state:"updating"}`, which is
  // right for what that field means. But this gate reads "updating" as "a
  // mutation is in flight, lock the page", and `waiting-to-activate` is designed
  // to survive a reboot and sit for days waiting for a restart. Read off the
  // coarse field alone, a parked update would close the restart confirmation
  // (below), refuse the Doctor card's bridge restart, and lock the service verbs
  // — for as long as the park lasted, with the restart it is waiting for being
  // the very thing it blocked.
  //
  // `holdsLifecycleGate` answers the narrower question (`execution === "active"`)
  // that this gate actually wants. For a pre-@1.3 peer `updateOperation` is
  // `null` and we fall back to the coarse marker — the behaviour those hosts
  // ship with, so no host regresses and only the ones that CAN tell us more
  // get the fix. Keyed on the PEER's field rather than on whether a projection
  // exists: the projection is now built for that peer too (so its parks reach
  // the card), and its `updating` kind is deliberately fail-open in
  // `holdsLifecycleGate`, which would have quietly dropped the gate those
  // hosts ship with.
  //
  // The coarse fallback reads the PROJECTED kind, not the raw wire field. The
  // two agree while the read is healthy; they part when it is not, and that
  // is the case that matters: `projectFleetUpdateView` demotes a retained,
  // failed, paused or aged read to `unknown`, while the raw `updateProgress`
  // on the retained response still says `updating`. A pre-@1.3 host whose
  // updater crashed mid-swap leaves that marker behind with nothing to clear
  // it, and holding the gate on it would lock Restart — the one action that
  // recovers the host — for as long as the response was retained.
  //
  // The coarse fallback is keyed on the observation that WON, not on the raw
  // peer field alone. A durable-record observation reaches the gate too (a
  // probed-live `restarting` holds it, exactly as a live wire `restarting`
  // does), and that observation has no `updateProgress` marker behind it — the
  // pre-@1.3 arm would read `kind === "updating"`, find `restarting`, and drop
  // a gate the record leg is entitled to hold.
  const updateInFlight = updateHoldsLifecycleGate({
    view: operationView,
    observation: projection.observation,
    peerReportedOperation: view.updateOperation,
  });
  const corePending =
    restart.isPending ||
    // Unscoped on purpose: the forced bridge respawn replaces the LOCAL host
    // process, and no lifecycle write on this page should dispatch beside
    // that regardless of which host the page is currently scoped to.
    forceRestartInFlight ||
    identitySet.isPending ||
    updateInFlight ||
    policyMutation.isPending;

  const serviceStatusQuery = useHostServiceStatusQuery({
    client,
    enabled: usable && serviceStatusDegrade === null,
  });
  const service = useOverviewOsService({
    client,
    hostName: displayName,
    status: serviceStatusQuery.data,
    loading: serviceStatusQuery.isPending,
    statusFailed: serviceStatusQuery.isError,
    statusDegrade: serviceStatusDegrade,
    registerDegrade: serviceRegisterDegrade,
    deregisterDegrade: serviceDeregisterDegrade,
    busy: corePending,
    foregroundRun: localForegroundRun,
    hostId: scope.hostId,
    scopeUsable: usable,
    settledBusy: view.settledBusy,
    settledBusySessionCount: view.settledBusySessionCount,
    settledBusyBreakdown: view.settledBusyBreakdown,
    refetchStatus: () => {
      void serviceStatusQuery.refetch();
    },
  });
  // The service writes are IN the page-wide gate, not only gated BY it.
  // Re-registering cycles the OS service and replaces this very host process,
  // so a Restart or a detached update launched beside it races that lifecycle;
  // the section locks the page for the same reason the page locks the section.
  const gatePending =
    corePending || service.registerPending || service.deregisterPending;
  // The install REQUEST is in the gate too, not only the detached progress:
  // between pressing Install and the `accepted` answer, `updateProgress` has
  // not started yet, and that gap is exactly wide enough for a Restart or a
  // service write to race the install being granted. The ACCEPTED latch then
  // bridges the second gap - after the answer, before the detached updater
  // publishes progress - and releases the moment progress appears, on a scope
  // flip, or by its bounded timer (the host-keyed store survives remounts).
  const updateInstallAcceptedAt = useHostServiceWriteLatchStore(
    (state) =>
      hostServiceWriteLatches(state.byHost, scope.hostId)
        .updateInstallAcceptedAt,
  );
  useEffect(() => {
    if (scope.hostId === null || updateInstallAcceptedAt === null) return;
    const hostId = scope.hostId;
    // ONLY an `updating` frame releases: it is the one progress state that
    // proves the NEW detached updater is publishing. A `failed` frame can be
    // the terminal state of the PREVIOUS attempt, still on `host.status` when
    // a retry arms the latch - releasing on it reopened exactly the gap the
    // latch closes. A retry that itself fails fast without an `updating`
    // frame is covered by the bounded timer, in the safe direction.
    if (view.updateProgress?.state === "updating") {
      useHostServiceWriteLatchStore
        .getState()
        .releaseUpdateInstallAccepted(hostId);
      return;
    }
    const remaining = Math.max(
      0,
      updateInstallAcceptedAt + UPDATE_INSTALL_ACCEPTED_LATCH_MS - Date.now(),
    );
    const timer = setTimeout(() => {
      useHostServiceWriteLatchStore
        .getState()
        .releaseUpdateInstallAccepted(hostId);
    }, remaining);
    return () => clearTimeout(timer);
  }, [scope.hostId, updateInstallAcceptedAt, view.updateProgress]);
  // The accepted latch is part of the gate the UPDATE controls consume too:
  // read before the hook below so Check now, Update now and the version rows
  // freeze during the accepted-to-first-progress gap, not only the rest of
  // the page.
  const updateGatePending = gatePending || updateInstallAcceptedAt !== null;
  // Whatever deployed this host owns its version (`host.status@1.10`): the
  // update region retires to its one-line reason before a catalog is fetched,
  // the same retirement the first refused install used to be the only way to
  // discover. `null` is a host that predates the field, which keeps that
  // discovery path.
  const updatesExternallyManaged =
    statusQuery.data?.updatesExternallyManaged === true;

  // DISPATCH OWNERSHIP. One token per mount, registered while this panel
  // is on screen, captured by every update dispatch at arm time.
  //
  // It answers one question and gates one thing: may THIS page open a dialog
  // about the attempt it is looking at? An install's settle deliberately
  // outlives the mount — that is how the latch settles and the reads are
  // invalidated for a swap the user navigated away from — and the ownership
  // write is the one part of it that must not, because its only consumer is a
  // modal that a mount opens. See `settleUpdateDispatch`.
  const [incarnation] = useState(newOverviewIncarnation);
  useEffect(() => registerOverviewIncarnation(incarnation), [incarnation]);
  const updateDispatch = useHostServiceWriteLatchStore(
    (state) =>
      hostServiceWriteLatches(state.byHost, scope.hostId).updateDispatch,
  );
  // `seen` and two of the slot's three frame-driven clears. Reads the RAW peer
  // frame rather than the projection: this is bookkeeping about which attempt
  // the host has REPORTED, which a retained response answers as truthfully as
  // a fresh one — the frame did arrive, and it did name that id. Demoting it
  // for staleness would leave `seen` false through the exact window the ACK
  // races the poll, which is the window the flag exists to describe.
  const reportedOperation = view.updateOperation;
  useEffect(() => {
    if (scope.hostId === null) return;
    useHostServiceWriteLatchStore.getState().observeUpdateDispatchFrame(
      scope.hostId,
      reportedOperation === null || reportedOperation.kind !== "attempt"
        ? null
        : {
            attemptId: reportedOperation.attemptId,
            terminal: reportedOperation.execution === "terminal",
          },
    );
  }, [scope.hostId, reportedOperation]);
  // THE DISPATCH SLOT'S UNSEEN-TTL CLEAR - the first of the two the
  // status stream cannot express, beside the deregister clear in
  // `host-overview-rpc.ts`, and the third of the slot's four in total. An
  // acknowledged attempt that no frame ever named.
  // The host answered `accepted {id}` and then either never published it or
  // published it while nothing was observing — either way this page is waiting
  // for an ACK it will not recognise, and an owned dispatch nothing can spend
  // would arm the auto-open against whatever park drifts past next.
  const dispatchedAt = updateDispatch?.dispatchedAt ?? null;
  const dispatchSeen = updateDispatch?.seen ?? false;
  useEffect(() => {
    if (scope.hostId === null || dispatchedAt === null || dispatchSeen) return;
    const hostId = scope.hostId;
    const remaining = Math.max(
      0,
      dispatchedAt + UPDATE_DISPATCH_UNSEEN_TTL_MS - Date.now(),
    );
    const timer = setTimeout(() => {
      useHostServiceWriteLatchStore.getState().clearUpdateDispatch(hostId);
    }, remaining);
    return () => clearTimeout(timer);
  }, [scope.hostId, dispatchedAt, dispatchSeen]);

  // The update story lives at PAGE level because it renders in two places: the
  // update in flight in the notices strip above the tab bar, on every tab, and
  // the answer and the decisions behind it on Updates. One instance of each
  // hook, so the two cannot disagree about what the last check returned or
  // which write is in flight.
  //
  // This is also the single `useHostRegistryUpdateMutation`, which BOTH the
  // drain gate and the auto-update switch write through. Two instances would
  // each track their own `isPending`, so one control would stay live while the
  // other's write was still going.
  const desktopUpdates = useDesktopAppUpdates();
  const automaticActivation =
    statusLive && !updatesExternallyManaged
      ? (automaticActivationParkOf(statusQuery.data) ??
        (localAttemptObservation?.activationPollArmed === true
          ? localAttemptObservation
          : null))
      : null;
  const updates = useHostOverviewUpdates({
    client,
    hostName: displayName,
    // Identifies whose filter the RC override belongs to. `HostScopeGate` can
    // swap the scoped host under a mounted subtree, and an override carried
    // across that swap would apply one machine's decision to another.
    hostId: scope.hostId,
    runningVersion: view.hostVersion,
    storeFormats: statusQuery.data?.storeFormats ?? null,
    install: statusQuery.data?.install ?? null,
    // From the facts as READ, qualified by the record leg's liveness - see
    // `legacyFactsRead`.
    activationDebt:
      legacyFactsRead?.activationDebt === undefined ||
      legacyFactsRead.activationDebt === null
        ? null
        : {
            installedVersion: legacyFactsRead.activationDebt.installedVersion,
            // BOTH legs: the debt is the record's installed version read
            // against the status read's running version, so a status read
            // that failed or aged (the host may already have restarted
            // onto the installed version) makes the sentence "last known"
            // exactly as a failed record read does. `statusLive` carries
            // `usable` too. The region renders only under `usable`, so an
            // unusable scope never reaches this sentence at all.
            live: installationLive && statusLive,
          },
    platformKey: host?.platform ?? null,
    // Deliberately NOT held to `installationLive`: the manifest describes
    // the CLI installed on the host - a property of the installation, not
    // of its stage - and the floor remedy it feeds belongs to Update now as
    // much as to Force. The Force offer itself is gated through
    // `stagedVersion`, which comes from the observed record leg only.
    cliManifest:
      managedInstallation(installationQuery.data)?.cliManifest ?? null,
    isLocalMachine: host?.isLocalMachine ?? false,
    desktopUpdate:
      desktopUpdates.bridge === null ? null : desktopUpdates.snapshot,
    stagedVersion: legacyFacts?.stagedWait?.stagedVersion ?? null,
    // The check reads on its own now, so this gate is load-bearing rather than
    // cosmetic: without it the page would spawn a CLI process on the host from
    // a scope that has not resolved, and cache the answer under this page's key.
    // It also waits for a status ANSWER: the host says there whether anything
    // here can change its version, and a catalog fetched before that answer
    // would put a version list on screen for the next render to retire. An
    // answer, not merely a settled query: a failed first read leaves the query
    // settled with no data, and a host that recovers from it would show the
    // list for the span until its status arrived.
    enabled: usable && statusQuery.data !== undefined,
    checkDegrade: updatesExternallyManaged
      ? "externally-managed"
      : updateCheckDegrade,
    installDegrade: updatesExternallyManaged
      ? "externally-managed"
      : updateInstallDegrade,
    busy: updateGatePending,
    inFlight: inFlightUpdateKind(operationView) !== null,
    writable: policyWritable,
    foregroundUpdateLine: localForegroundUpdateLine,
    incarnation,
  });
  const anyPending = updateGatePending || updates.summary.installing;

  // The staged-wait force, as the OFFER it is: a newer host is staged, the
  // running host is busy, and "Force update…" on the card opens this before
  // anything is dispatched — the ellipsis is a promise, and the count the
  // dialog states is the count captured when the offer was made, not
  // whatever the page shows when the button is pressed. Confirming dispatches
  // `host.update.install {version: staged, force: true}` through the page's
  // one install mutation, so the accepted latch, the invalidations and the
  // outcome toasts are the ones every other install here gets.
  const [forceUpdateOffer, setForceUpdateOffer] = useState<{
    readonly stagedVersion: string;
    readonly blockingSessionCount: number | null;
    // The store-format loss the stage carries, captured when the offer was
    // made like the count beside it: the dialog renders it as its own
    // paragraph (`detail`), and confirming is consent to exactly what was
    // named. `null` for a stage with no such restriction, which dispatches
    // without loss consent.
    readonly storeFormatConfirmation: string | null;
  } | null>(null);
  // Same stale-open rule as the restart confirm: close for every arming of
  // the page-wide gate EXCEPT this offer's own dispatch, which keeps the
  // dialog up to show its spinner. Adjust-during-render so the close lands in
  // the arming commit.
  if (forceUpdateOffer !== null && anyPending && !updates.summary.installing) {
    setForceUpdateOffer(null);
  }
  // And when the region the offer belongs to retires under it: a handshake
  // that withdraws `host.update.install`, or a discovered refusal
  // (externally managed, unsupported install method), is the same fact the
  // header and the region already act on, and an offer left answerable past
  // it would dispatch a method the page knows it cannot perform.
  if (forceUpdateOffer !== null && updates.degrade !== null) {
    setForceUpdateOffer(null);
  }
  // And when the update verdict stops admitting writes: the force is the same
  // `host.update.install` the verdict gates everywhere else on this page.
  if (forceUpdateOffer !== null && !policyWritable) {
    setForceUpdateOffer(null);
  }
  // And when the fact it describes is gone - the stage was applied by another
  // actor, or the host went idle and the next run is about to take it. A
  // force over a stage that no longer waits would install something the
  // dialog never described.
  // "Gone" means OBSERVED gone: a record leg that is not live (`legacyFacts`
  // null - not answered yet, failed, or aged) says nothing about the stage,
  // and an open confirm closing itself on a poll that merely aged is the
  // defect `canonicalReadIsLive` was written against. The one window this
  // leaves - the running version moved, which re-keys the installation
  // query and is itself evidence the stage was consumed - is closed by the
  // `!usable` rule below: a restarted host drops reachability first.
  if (
    forceUpdateOffer !== null &&
    legacyFacts !== null &&
    (legacyFacts.stagedWait?.stagedVersion ?? null) !==
      forceUpdateOffer.stagedVersion
  ) {
    setForceUpdateOffer(null);
  }
  // And when the route to the host is gone. `usable` withdraws the controls
  // that OPEN these two confirms (`onRestart` / `onForceUpdate` are `null`
  // below), but a confirm opened while the route was up is not withdrawn by
  // that: answered, it would dispatch over a client the scope no longer
  // vouches for, and it cannot be re-opened either, so closing it is the
  // same withdrawal one commit late. Adjust-during-render like the gate rule
  // above, so no unusable render ever commits an answerable dialog and the
  // handlers need no guard of their own. NOT a restart confirm armed for the
  // BRIDGE route, and NOT the force-restart offer below: both dispatch the
  // bridge respawn, which needs no client — the one action that stays
  // legitimate, and is most needed, while this machine's host is
  // unreachable. The route is the one captured at OPEN (`restartConfirm`),
  // so a fallback confirm keeps its dispatch leg however the handshake fact
  // it was armed from moves underneath; it closes on its own settlement
  // (`forceRestart`'s callbacks) and, below, when this page's host stops
  // being this machine's.
  if (!usable && restartConfirm === "cooperative") {
    closeRestartConfirm();
  }
  if (!usable && forceUpdateOffer !== null) {
    setForceUpdateOffer(null);
  }
  // A cooperative confirm armed while `host.restart`'s support was still
  // unknown (the handshake tri-state's `null`, under which Restart is live)
  // must not dispatch the cooperative leg once the handshake lands `false`:
  // the page now routes Restart to the bridge, and a dialog armed for the
  // other leg closes rather than switching legs under an answer nobody
  // gave to the bridge respawn's consequences. Re-opening arms the bridge.
  if (restartConfirm === "cooperative" && restartViaForceFallback) {
    closeRestartConfirm();
  }
  // The DIALOGS are deliberately not held to `statusLive`, unlike the
  // controls that open them: the Force offer's stage fact comes from the
  // record leg (live by construction of `legacyFacts`) and its dispatch
  // revalidates against the current catalog, and `host.restart` is
  // claim-gated on the host. A dialog that closed itself on a poll that
  // merely failed once would be the stale-open defect `canonicalReadIsLive`
  // was written against, arriving from the other direction. The bound offer
  // below is held to the same rule for the same reason: its attempt fact is
  // the projector's, which already qualifies a read that aged, and its
  // dispatch revalidates against the record on the host.

  // THE BOUND-DISPATCH OFFER: one state and one dialog for both
  // intents, because the decision has the same shape either way — live work
  // stands between the person and the update, and they choose whether to end
  // it. What "force" DOES differs, which is what the intent selects: an
  // activation restarts into bytes already placed; a continuation resumes an
  // attempt that parked. `attemptId` is what gets dispatched; `targetVersion`
  // and the count are what the sentence says, captured when the offer opened
  // rather than re-read when the button is pressed.
  const [boundOffer, setBoundOffer] =
    useState<BoundDispatchConfirmation | null>(null);
  // Which attempt the auto-open has already fired for. One shot per attempt:
  // Defer, Escape and a scope change all close the dialog and none of them
  // clears this, so the next poll re-satisfies the open condition and must not
  // re-open. Without it the dialog would reappear on every `host.status` frame
  // for as long as the park lasted, which for `waiting-to-activate` is by
  // design "until someone restarts the host".
  const [autoOpenedFor, setAutoOpenedFor] = useState<string | null>(null);
  // The offer belongs to the host it was made about. `HostScopeGate` can swap
  // the scoped host under this mounted subtree, and an offer carried across
  // that swap would dispatch one machine's attempt id at another machine.
  // Adjust-during-render on a changed input, the same shape the updates hook
  // uses for its RC filter.
  const [boundOfferHostId, setBoundOfferHostId] = useState(scope.hostId);
  if (boundOfferHostId !== scope.hostId) {
    setBoundOfferHostId(scope.hostId);
    setBoundOffer(null);
  }
  // Same stale-open rule as the staged-wait force: close for every arming of
  // the page-wide gate EXCEPT this offer's own dispatch, which keeps the
  // dialog up to show its spinner. `updates.summary.installing` covers all
  // three update dispatches, which is why the three share a mutation key.
  if (boundOffer !== null && anyPending && !updates.summary.installing) {
    setBoundOffer(null);
  }
  // And when the region retires under it, the same rule and the same reason
  // as the staged-wait force above. The bound methods have their own
  // handshake gates (`updates.activate` / `updates.continueAttempt`, checked
  // again at Force below), but a region that has learned this host cannot be
  // updated at all — externally managed, an unsupported install method — has
  // learned it about the attempt too, and the card that opened this offer is
  // no longer on screen to withdraw it. This rule runs BEFORE the auto-open
  // below and would close an offer armed in the same pass, which is exactly
  // why the auto-open waits on `updates.degrade` as well as on the page-wide
  // gate — see `gateArmed` there.
  if (boundOffer !== null && updates.degrade !== null) {
    setBoundOffer(null);
  }
  // And when the update verdict stops admitting writes, as for the
  // staged-wait force above; a bound dispatch is an update like any other.
  if (boundOffer !== null && !policyWritable) {
    setBoundOffer(null);
  }
  // And when the attempt it describes is no longer the one on screen — the
  // host moved on, or another actor's dispatch superseded it. Held off during
  // our own dispatch, which settles the dialog itself: the frames arriving
  // mid-flight are exactly when the attempt legitimately changes.
  if (
    boundOffer !== null &&
    !updates.summary.installing &&
    operationView !== null &&
    operationView.attemptId !== boundOffer.attemptId
  ) {
    setBoundOffer(null);
  }
  // And when the route to the host is gone, for the reason the two confirms
  // above are closed on `!usable`: answered, it would dispatch over a client
  // the scope no longer vouches for.
  if (!usable && boundOffer !== null) {
    setBoundOffer(null);
  }
  const desktopAppBridge = host?.isLocalMachine ? desktopUpdates.bridge : null;
  // The trigger belongs to the wire attempt. A retained read or a newer
  // local record must keep its own projected notice.
  const automaticPark =
    desktopAppBridge === null &&
    projection.observation === operationObservation &&
    reportedOperation?.kind === "attempt" &&
    (reportedOperation.phase === "waiting-for-work" ||
      reportedOperation.phase === "waiting-to-activate") &&
    operationView?.kind === reportedOperation.phase &&
    !operationView.qualified &&
    reportedOperation.execution === "parked" &&
    (reportedOperation.trigger === "automatic" ||
      reportedOperation.trigger === "support-floor")
      ? reportedOperation
      : null;
  // THE ONE-SHOT AUTO-OPEN. A dispatch this page made, acknowledged by
  // the host, then SEEN on a status frame, that has parked waiting for a
  // restart: the person pressed a button and the answer is "one more click".
  // Putting that click in front of them is the whole point of tracking
  // ownership — and tracking ownership is what stops the dialog opening for a
  // park somebody else's dispatch produced, or one that was already sitting
  // there when the page loaded.
  const autoOpen = deriveActivationAutoOpen({
    usable,
    // WAIT, do not skip. The one-shot spends itself when it fires, and the
    // close rules above would shut a dialog opened while either of them holds
    // — in the same render pass, before anyone saw it, with `autoOpenedFor`
    // already recorded. Holding off costs a poll and keeps the one shot.
    //
    // BOTH conditions, because both are transient. The page-wide gate is the
    // ordinary sequence: an accepted dispatch's own latch is still held when
    // its first frames arrive. `updates.degrade` is the same shape and reads
    // as if it were not — it is a RECOVERABLE retirement, not a verdict.
    // `check.sticky` is derived from the latest answer rather than latched
    // (`host-overview-updates-state.ts`), `installDiscovered` is cleared by
    // `checkRefutesDiscoveredRefusal`, and `UPDATE_CHECK_CLI_RECOVERY_POLL_LANE`
    // re-asks at 5 s backing off to 60 s precisely so a reinstalled CLI
    // revives the region unprompted. So the realistic sequence is: this page
    // dispatches, a `host.update.check` poll answers `cli-unavailable`
    // mid-flight, the attempt parks, the first `seen` frame arrives, and
    // without this the one shot is spent on a dialog closed in the same pass
    // for a retirement that ends a few seconds later.
    //
    // An outstanding catalog answer too (`awaitingAnswer`): until it lands
    // the region is un-retired only because it has not heard back, and the
    // check is a CLI spawn that always answers after the status read that put
    // the park on screen - so without this the shot fires in that window and
    // a `cli-unavailable` answer closes it, the exact sequence above.
    //
    // A foreground run on this machine too: the rule after the restart
    // confirm's closes any offer opened under one, so firing now would spend
    // the one shot on a dialog nobody sees.
    gateArmed:
      anyPending ||
      updates.degrade !== null ||
      updates.awaitingAnswer ||
      restartDegrade === "terminal-run",
    supported: updates.activate !== null,
    dispatch: updateDispatch,
    incarnation,
    view: operationView,
  });
  // Continuing a work park here can give this page a dispatch receipt for
  // the same automatic attempt. Its activation still waits for a row press.
  if (
    automaticPark === null &&
    autoOpen !== null &&
    autoOpenedFor !== autoOpen.attemptId
  ) {
    setAutoOpenedFor(autoOpen.attemptId);
    setBoundOffer({ ...autoOpen, fromUpdateRow: false });
  }

  // Which write IS this dialog's own dispatch: the cooperative `host.restart`
  // ordinarily, the bridge respawn when the fallback routes Restart to the
  // force leg (`restartViaForceFallback`). The dialog's spinner, its stale-open
  // close below, and the header item's pending state must all read the same
  // answer, or a fallback confirm would close itself the moment it dispatched.
  // OBSERVER-derived on both legs, unlike the page-wide gate above: this
  // panel's `forceRestart.mutate` is the only dispatch that is OURS, while the
  // cache-wide `forceRestartInFlight` also counts a menu/tray respawn — which
  // must close this confirm like any competing write, not impersonate its
  // spinner and hand back an answerable dialog when the external settle lands.
  // The ARMED route while a confirm is open; the page's current routing
  // otherwise (the header item's pending state has no dialog to read).
  const restartDialogRoute =
    restartConfirm ?? (restartViaForceFallback ? "bridge" : "cooperative");
  const restartDialogOwnDispatch =
    restartDialogRoute === "bridge"
      ? forceRestart.isPending
      : restart.isPending;
  // The restart confirmation has the same stale-open window the OS-service
  // confirms do (`host-overview-os-service-section.tsx`): opened while idle,
  // it stays answerable while an automatic install or another lifecycle write
  // arms the page-wide gate under it. Close it for every arming EXCEPT its own
  // dispatch — this dialog deliberately stays open through its own dispatch
  // to show its spinner (and, on the cooperative leg, route the busy
  // verdict). Adjust-during-render so the close lands in the arming commit.
  if (
    restartConfirm !== null &&
    (anyPending || !canEdit) &&
    !restartDialogOwnDispatch
  ) {
    closeRestartConfirm();
  }
  // A COOPERATIVE confirm answers a `host.restart` the handshake can withdraw
  // while it is open (`restartDegrade`, the header's own gate); the bridge
  // route needs no method, so only a foreground run reaches it (below).
  if (
    restartConfirm === "cooperative" &&
    restartDegrade !== null &&
    !restartDialogOwnDispatch
  ) {
    closeRestartConfirm();
  }
  // A host started in a terminal on this machine, begun under an open
  // dialog, withdraws every dialog here that would restart it - whichever
  // route or offer armed it. The cooperative confirm closed above
  // (`terminal-run` is a `restartDegrade`); these are the bridge respawn's two
  // dialogs, which no method degrade reaches, and the two update-finish
  // offers whose openers the card withholds under the same fact
  // (`foregroundHeldFinish`). Each keeps a dispatch of its OWN already in
  // flight, as the page-wide rules do: that click was answered before the run
  // began, and the CLI's refusal is its backstop.
  if (restartDegrade === "terminal-run") {
    if (restartConfirm === "bridge" && !restartDialogOwnDispatch) {
      closeRestartConfirm();
    }
    if (forceRestartOffer !== null && !forceRestartInFlight) {
      setForceRestartOffer(null);
    }
    if (forceUpdateOffer !== null && !updates.summary.installing) {
      setForceUpdateOffer(null);
    }
    if (boundOffer !== null && !updates.summary.installing) {
      setBoundOffer(null);
    }
  }
  // The force offer has the same window and a sharper reason to close in it: no
  // lifecycle write on this page may dispatch beside a bridge respawn, and an
  // offer left answerable while one arms walks straight through that rule. Two
  // exclusions, both for writes that ARE this action rather than a competing
  // one — the `host.restart` whose busy answer OPENS the offer, and the respawn
  // the offer itself dispatched (which is what puts `forceRestartInFlight` into
  // `anyPending` to begin with).
  if (
    forceRestartOffer !== null &&
    ((anyPending && !restart.isPending) || !canEdit) &&
    !forceRestartInFlight
  ) {
    setForceRestartOffer(null);
  }
  // The other way the offer goes stale: the host it describes stopped being the
  // one the respawn would hit. `forceRestartLocalHostId` goes null the moment
  // this page's host is no longer this machine's - which is exactly a local
  // host identity change under an open dialog - and non-null it can only be
  // this host's own id, since that is where it comes from. Drop the offer
  // rather than leave a kill button over a count that no longer describes its
  // target; `⋯ → Restart` re-asks the new host cooperatively.
  if (
    forceRestartOffer !== null &&
    forceRestartOffer.hostId !== forceRestartLocalHostId
  ) {
    setForceRestartOffer(null);
  }
  // A restart confirm armed for the bridge goes the same way, for the same
  // reason: with no local bridge behind this page's host there is no respawn
  // to dispatch, and the dialog survived `!usable` above only because there
  // was one.
  if (restartConfirm === "bridge" && forceRestartLocalHostId === null) {
    closeRestartConfirm();
  }

  // The name edits in place, exactly as a tab title does — same hook, so Enter
  // commits, Escape reverts, blur settles once, and the input can never commit
  // an empty string. That last rule is why "Reset name to default" is a menu
  // item rather than a third button under the input: clearing the override is a
  // DIFFERENT write (`null`), not an empty save, and the editor deliberately has
  // no way to express it.
  const canRename =
    canEdit &&
    usable &&
    renameDegrade === null &&
    identity !== null &&
    !anyPending;
  const rename = useInlineRename({
    value: failedRename?.draft ?? view.persistedNameDraft,
    // `!anyPending` covers the identity write itself (via `corePending`) — the
    // editor closes on commit BEFORE the write settles, and an editor reopened
    // in that window enqueues a second `host.identity.set` the first one's
    // failure callback would then clobber — and the page-wide gate with it: a
    // rename must not dispatch while the host is swapping versions, restarting,
    // or rewriting its OS service, where the expected transport drop would
    // reject the write and strand its retry draft on an unusable scope. This is
    // why the hook lives BELOW the gate chain rather than with the other
    // identity wiring above.
    canEdit: canRename,
    onCommit: (next) => submitRename(customNameFromIdentityDraft(next)),
  });
  // Settle the inline editor after the live write gate closes. Blocking blur
  // inside the hook would leave the old draft open when access returns.
  const { onBlur: finishRename } = rename.inputProps;
  useLayoutEffect(() => {
    if (!canEdit && rename.isEditing) finishRename();
  }, [canEdit, rename.isEditing, finishRename]);
  // Ref-carried so the reopen effect below always calls THIS render's
  // `startEditing` - the closure that captured the failed draft as value.
  useEffect(() => {
    reopenRenameRef.current = rename.startEditing;
  });
  // Reopen AFTER the failed draft is the hook's current value (see onError).
  useEffect(() => {
    if (failedRename === null) return;
    reopenRenameRef.current();
  }, [failedRename]);

  // Focus restoration: the pencil unmounts while the input is up and comes back
  // on close, so the trigger is refocused on that true->false transition only —
  // never on mount, where it would steal focus from the page. Same pattern (and
  // the same `wasEditingRef`) the summary card uses for the same reason.
  const editNameRef = useRef<HTMLButtonElement>(null);
  const wasEditingRef = useRef(rename.isEditing);
  useEffect(() => {
    if (wasEditingRef.current && !rename.isEditing) {
      editNameRef.current?.focus();
    }
    wasEditingRef.current = rename.isEditing;
  }, [rename.isEditing]);
  // The host the confirm was opened for, so it never points at another one.
  const [removalHostId, setRemovalHostId] = useState<string | null>(null);
  const setRemovalOpen = useCallback(
    (open: boolean) => setRemovalHostId(open ? scope.hostId : null),
    [scope.hostId],
  );
  const localManagement = useRunnerHostOrNull()?.hostManagement ?? null;
  if (host === null) return null;

  const registryItem = host.item;
  const removalKind = hostRemovalKind(host, localManagement !== null);
  const removeItem =
    removalKind === null ? null : (
      <HostRemovalMenuItem
        kind={removalKind}
        hostName={displayName}
        canEdit={mayChangeConfiguration}
        foregroundRun={localForegroundRun}
        onSelect={() => setRemovalOpen(true)}
      />
    );

  // ATTEMPT-DERIVED CARD CONTROLS. When the view carries an attempt AND
  // this host advertises the matching bound method, the card's control comes
  // from the attempt's own continuation rather than from the install records:
  // the attempt knows what it was doing and what it is waiting for, where the
  // records can only be compared against the running version afterwards.
  //
  // `null` falls the card back to today's fact-based controls, which is the
  // whole compatibility story — a host that predates the cutover advertises
  // neither method, so it keeps `host.restart` and `installForce` unchanged.
  //
  // `statusLive`, not `usable`: the attempt this control acts on is a fact off
  // the status read, and `statusLive` subsumes reachability while ALSO
  // withdrawing the control when that read has failed or aged with a payload
  // still in the cache — the same rule the card's other three controls take
  // below. The projection keeps rendering the park, qualified; only the
  // dispatch goes.
  const attemptControl = deriveAttemptControl({
    usable: statusLive,
    view: operationView,
    canActivate: updates.activate !== null,
    canContinue: updates.continueAttempt !== null,
  });
  // The three card handlers, resolved here rather than in the JSX so the
  // attempt-first choice and the legacy fallback each read as one decision,
  // and so the gates the card documents are stated once. All three carry the
  // page-wide gates the header's Restart and the region's Update now carry
  // (the restart capability / `updates.degrade`, `anyPending`) on top of a
  // LIVE status read. A foreground run is applied once, where the card's
  // props are built (`foregroundHeldFinish`), so the card can say what it
  // withheld rather than simply lose its controls.
  const legacyDebtRestart =
    !statusLive ||
    !canEdit ||
    !policyWritable ||
    capabilityRestartDegrade !== null ||
    anyPending ||
    (legacyFacts?.activationDebt ?? null) === null
      ? null
      : () => openRestartConfirm();
  const legacyStagedForce =
    !statusLive ||
    !policyWritable ||
    updates.degrade !== null ||
    anyPending ||
    legacyFacts === null ||
    legacyFacts.stagedWait === null ||
    // ONE gate, shared with the dispatch's revalidation: the catalog still
    // lists the staged version, not withdrawn, no CLI floor, a usable asset
    // for this platform.
    !updates.stagedEntryOfferable
      ? null
      : () => {
          if (legacyFacts.stagedWait === null) return;
          setForceUpdateOffer({
            stagedVersion: legacyFacts.stagedWait.stagedVersion,
            // The count the card's control was offered on
            // (`offersForceRestart(view)`), so the dialog names the same
            // number - not the raw status read's, which can differ when an
            // attempt park and a staged wait coexist and the view is the
            // attempt's. The `??` arm is the view type's null; the optional
            // chain is this hoist's only difference from the inline form,
            // since the control it feeds renders only under a non-null view.
            blockingSessionCount:
              operationView?.blockingSessionCount ??
              legacyFacts.stagedWait.blockingSessionCount,
            storeFormatConfirmation: updates.stagedStoreFormatConfirmation,
          });
        };
  const dispatchBoundOffer = (
    offer: BoundDispatchOffer,
    force: boolean,
  ): void => {
    const dispatch =
      offer.intent === "activate" ? updates.activate : updates.continueAttempt;
    // A re-handshake can withdraw the method while its dialog is open.
    if (dispatch === null) {
      setBoundOffer(null);
      return;
    }
    dispatch({
      attemptId: offer.attemptId,
      force,
      // Bind the decision to the park whose work the person was shown.
      expected: offer.attemptPosition,
      targetVersion: offer.targetVersion,
      onSettled: () => setBoundOffer(null),
    });
  };
  // The BOUND dispatch's control. `attemptControl` already carries the live
  // status read and the two handshake gates, and with them the update verdict:
  // `useHostOverviewUpdates` withholds both verbs while it admits no writes.
  // The region gate and the page-wide one are the same two the legacy handlers
  // take, for the same reasons — an offer whose confirm the render-time rules
  // would close in the same commit is not a control.
  // A manual open of the ACTIVATE offer spends the auto-open's one shot too.
  // The auto-open can be on hold while this control is live (a catalog answer
  // in flight, `awaitingAnswer`), and a shot still unspent when the hold ends
  // would replace the dialog the person opened, or bring back one they had
  // just deferred.
  const openBoundOffer =
    attemptControl === null || updates.degrade !== null || anyPending
      ? null
      : () => {
          if (attemptControl.intent === "activate") {
            setAutoOpenedFor(attemptControl.attemptId);
          }
          if (
            automaticPark !== null &&
            !view.busy &&
            (attemptControl.blockingSessionCount === 0 ||
              attemptControl.blockingSessionCount === null)
          ) {
            // A new session can arrive after the idle read. Only the
            // confirmation below authorizes ending work.
            dispatchBoundOffer(attemptControl, false);
            return;
          }
          setBoundOffer({
            ...attemptControl,
            fromUpdateRow: automaticPark !== null,
          });
        };
  // The card's force handler for a PARK, hoisted because the sentence beside
  // the button now has to know whether the button is there. It was this exact
  // expression inline; naming it is what keeps the two from disagreeing.
  const parkForceControl =
    attemptControl?.intent === "continue" ? openBoundOffer : legacyStagedForce;
  // Restart cannot activate a stage, so the attempt-park Force restart is
  // offered only when no stage waits; see the card's `onForceRestart`.
  const parkForceRestart =
    statusLive &&
    canEdit &&
    policyWritable &&
    capabilityRestartDegrade === null &&
    !anyPending &&
    legacyFacts !== null &&
    legacyFacts.stagedWait === null
      ? () => {
          // Attempt parks keep the existing cooperative restart
          // confirmation and its fresh live-work check.
          openRestartConfirm();
        }
      : null;
  const cardRestart =
    attemptControl?.intent === "activate" ? openBoundOffer : legacyDebtRestart;
  // A host started in a terminal on this machine: every control that would
  // finish the update (restart, force restart, force update) reaches the CLI
  // and is refused, so the card withholds them and says what finishes it.
  const foregroundHeldFinish =
    cardRestart !== null ||
    parkForceRestart !== null ||
    parkForceControl !== null
      ? localForegroundUpdateLine
      : null;

  // THE REMEDY ROW'S OWN RENDER DECISION, named once and read twice.
  //
  // The card's CLI-floor sentence ends in "see installation help", and that
  // button belongs to the Updates tab's answer card — which does NOT render it
  // merely because a floor exists. The card shows the degraded sentence on
  // `degrade` and its answer only under `usable`, and the update card is
  // behind neither, so a floor read while healthy could leave the sentence
  // pointing at a button that had since gone: a scope that went unreachable
  // rendered "Last seen: … — see installation help" with no help anywhere on
  // the page. Deriving the sentence's precondition from the row's own
  // condition is what makes that unrepresentable rather than merely fixed.
  //
  // The answer card is withheld while an update is in flight, and a work
  // park IS in flight - but it keeps the fix whenever the summary names one,
  // so this precondition holds through the park too.
  const remedyRowRendered =
    usable && updates.degrade === null && updates.summary.remedy !== null;

  // Whether the card's park sentence may name the CLI floor. THREE conditions,
  // and each one is a defect that shipped without it:
  //
  // 1. The affordance is on screen (above). A sentence that names a way
  //    forward nobody can see is worse than the count it replaced.
  // 2. The floor is the PARK's, not the summary walk's. `updates.cliFloor` is
  //    about the version this region would offer to install, which is chosen
  //    by an ordered scan and need not be the version the park is stuck on: a
  //    manifest carrying a floored rc.4 above an installable rc.3 made a park
  //    on rc.3 claim a floor that did not apply to it.
  // 3. This card offers no live force control for the park. The floor gate
  //    withholds the RECORD-derived staged wait's Force update… (a floored
  //    stage is not `stagedEntryOfferable`), but a BOUND attempt's Force
  //    routes to `host.update.continue` and is deliberately not gated on the
  //    manifest floor at all — two different floors, the catalog's per-version
  //    requirement versus the host's own bound-intent floor, which the host
  //    answers itself with `cli-failed {cli-too-old}`. So a bound park with
  //    live work can render a working Force beside this sentence, and telling
  //    someone their update waits on the command-line tools while the button
  //    that resumes it sits next to the words is the same class of lie in the
  //    other direction. `offersForceRestart` is half the test because it is
  //    what decides the button RENDERS: at a zero count it does not, which is
  //    the observed hardware case and must still substitute.
  const cliFloorBlocked =
    operationView !== null &&
    remedyRowRendered &&
    !(parkForceControl !== null && offersForceRestart(operationView)) &&
    updates.cliFloorForVersion(operationView.targetVersion) !== null;

  // The header is one cluster for every host. The verbs that need a live host
  // to answer are left out while it can't be reached rather than disabled:
  // "disabled" would read as a capability verdict, and the notice under the
  // header already says why.
  const updateAction = HostOverviewUpdateAction(
    {
      summary: updates.summary,
      degrade: updates.degrade,
      desktopBridge: desktopUpdates.bridge,
      onInstallationHelp: () => setDoctorOpen(true),
      foregroundUpdateLine: localForegroundUpdateLine,
    },
    inFlightUpdateKind(operationView) !== null ||
      pageCtx?.versionFacts?.updateAsked === true,
    pageCtx?.versionFacts?.autoUpdate ??
      registryItem?.updatePolicy !== "manual",
  );
  const copyHostId = (): void => hostIdCopy.copy(host.hostId);
  // A sandbox brings its own, with its ledger and support reference.
  const copyDiagnostics = (
    <HostCopyDiagnosticsItem
      facts={{
        name: displayName,
        hostId: host.hostId,
        state: host.health.label,
        detail: host.health.detail,
        platform: host.platform,
        version: view.hostVersion ?? host.version,
        install:
          managedInstallation(installationQuery.data)?.installRecord ?? null,
        backgroundService: usable ? service.description : null,
      }}
    />
  );
  const renderHeaderActions = (controls: SandboxHeaderControls): ReactNode => (
    <HostOverviewHeaderActions
      hostName={displayName}
      primaryAction={
        <>
          {controls.primary}
          {usable ? updateAction : null}
        </>
      }
      verbs={controls.verbs}
      maintenance={
        !usable
          ? null
          : {
              canEdit,
              restartDegrade,
              doctorDegrade,
              restartPending: restartDialogOwnDispatch,
              anyPending,
              // Only offered when there is an override to clear. A host running
              // under its own default name has nothing to reset, and the write
              // would be the no-op `submitRename` already guards.
              onResetName:
                !canEdit || (identity?.customName ?? null) === null
                  ? null
                  : () => submitRename(null),
              resetNameDegrade: renameDegrade,
              onRestart: () => openRestartConfirm(),
              onOpenDoctor: () => setDoctorOpen(true),
            }
      }
      copyDiagnostics={controls.copyDiagnostics ?? copyDiagnostics}
      removeItem={controls.destroy ?? removeItem}
      onCopyHostId={copyHostId}
    />
  );
  const sandboxDestroyed = isUnenrolledSandboxOption(host)
    ? scope.returnToActive
    : null;
  let headerActions: ReactNode = null;
  if (localDown) {
    headerActions = (
      <LocalHostDownActions
        hostName={displayName}
        settingUp={host.settingUp}
        canEdit={canEdit}
        canEditNow={canEditNow}
        copyDiagnostics={copyDiagnostics}
        removeItem={removeItem}
        onCopyHostId={copyHostId}
        onOpenDoctor={() => setDoctorOpen(true)}
      />
    );
  } else if (host.sandbox !== null) {
    headerActions = (
      <SandboxHeaderActions
        sandbox={host.sandbox}
        onDestroyed={sandboxDestroyed}
        renderActions={renderHeaderActions}
      />
    );
  } else {
    headerActions = renderHeaderActions(NO_SANDBOX_CONTROLS);
  }

  // THE NOTICES STRIP, top to bottom: the offline notice, the update card, the
  // account's wait. Then the Updates tab's answer card. The decisions behind
  // each are stated here once.
  //
  // Offline is "can't be reached, for a reason other than a restart". A
  // restart is the update card's to narrate ("Restarting host to v1.5.1") and
  // the health word already reads "Restarting…"; a host still connecting has
  // an answer coming, and waits in its loading shape.
  const restarting = host.health.state === "restarting";
  const offline = !usable && scope.status !== "connecting" && !restarting;
  // The update in flight, retained phase included: the answer card's and
  // Check now's in-flight rule and the one-wait rule all read it.
  const inFlightKind = inFlightUpdateKind(operationView);
  let machineUpdateRow: ReactNode = null;
  if (automaticPark !== null && view.hostVersion !== null) {
    // An idle machine can still have the download. Read the stage itself,
    // since the legacy staged-wait projection requires a busy machine.
    const installation = installationLive
      ? managedInstallation(installationQuery.data)
      : null;
    const ready =
      automaticPark.phase === "waiting-to-activate" ||
      installation?.stagedRecord?.version === automaticPark.targetVersion ||
      legacyFacts?.activationDebt?.installedVersion ===
        automaticPark.targetVersion;
    machineUpdateRow = (
      <HostOverviewUpdateRow
        title={displayName}
        subject={host.sandbox === null ? "computer" : "sandbox"}
        currentVersion={view.hostVersion}
        latestVersion={automaticPark.targetVersion}
        status={ready ? "ready" : "available"}
        installBlockedReason={localForegroundUpdateLine}
        action={{
          kind: "restart",
          pending: updates.summary.installing,
          onClick: localForegroundRun ? null : openBoundOffer,
        }}
      />
    );
  }
  const operationShown =
    !offline &&
    operationView !== null &&
    !isQuietUpdateView(operationView) &&
    machineUpdateRow === null;

  // A sandbox comes back by its own Resume; a second one would be billed.
  const computerNeeded = servedByCloud && host.sandbox === null;
  // A placed local computer can still answer while refusing this account.
  const membershipRefused = localDoor?.kind === "not-a-member";
  let offlineNotice = null;
  if (previousAccount === null && (offline || membershipRefused)) {
    if (membershipRefused) {
      offlineNotice = {
        message: TEAM_MEMBERSHIP_REQUIRED_MESSAGE,
        onSwitchAccount: () => {
          // A change of sign-in clears the refusal. A stale press must not
          // offer to sign the new account out.
          if (hostDoorStateFor(localDoor.hostId) === localDoor)
            useSignOutConfirmStore.getState().setOpen(true);
        },
      };
    } else if (
      localDoor?.kind === "token-expired" ||
      localDoor?.kind === "token-unavailable"
    ) {
      offlineNotice = DOOR_STATE_TITLES[localDoor.kind];
    } else if (host.health.state !== "update-required") {
      offlineNotice = describeHostOfflineNotice({
        hostName: displayName,
        view: operationView,
        accountKnowsHost: registryItem !== null,
      });
    }
  }
  const notices = (
    <HostOverviewNotices
      previousAccount={
        previousAccount === null ? null : (
          <PreviousAccountRemoval
            key={host.hostId}
            hostId={host.hostId}
            held={previousAccount}
            presentation={{ kind: "overview", hostName: displayName }}
          />
        )
      }
      // One notice carrying what the page last knew, in place of every other
      // unreachable wording in the strip - including the update card's
      // retained "Last seen: …", whose phase the notice carries instead.
      offlineNotice={offlineNotice}
      // Also while a restart hides the offline line: it may be the only way
      // back for a host Settings shows from its account row.
      offlineRetry={
        usable ||
        previousAccount !== null ||
        host.health.state === "update-required"
          ? null
          : scope.retryEntryStatus
      }
      offlineRetryPending={offlineRetryPending}
      computerNeeded={computerNeeded}
      // The ATTEMPT, when this peer speaks it. Supersedes the coarse notice
      // rather than sitting beside it — two update lines describing one
      // operation in different vocabularies is the drift the shared
      // projection exists to prevent. A pre-@1.3 peer has no attempt to show
      // and keeps the coarse notice unchanged.
      //
      // A QUIET view renders nothing. `idle` used to render as "Host is up to
      // date" — a sentence about the catalog from a projection that knows only
      // the attempt record — directly above the updates region saying
      // "v1.3.0-rc.2 is available." about the same host. The card is for an
      // operation; when there is none, the answer card on Updates is the
      // whole answer. Same predicate the landing banner hides on.
      operation={
        !operationShown
          ? null
          : {
              view: operationView,
              hostName: displayName,
              // Resolved above, where the three conditions behind it are
              // stated.
              cliFloorBlocked,
              automaticActivation: matchesActivationPark(
                automaticActivation,
                operationView,
              ),
              // Panel-level: see `completion`.
              completion,
              // Restart cannot activate a stage. A floor gate must not turn a
              // staged wait's Force update into a different, ineffective
              // force - and a record leg that is not live does not vouch that
              // no stage waits, so it offers nothing either. Gated on a LIVE
              // status read like its two siblings (`statusLive`, which
              // subsumes `usable`): an offer made off a failed or aged read
              // would act on a park the host may have left. (The projection
              // withholds the whole force control under a demoted view
              // already, but the dispatch gate belongs with the handler,
              // `parkForceRestart`, not in the card's layout.) The confirm it
              // opens is armed for whichever route the page routes Restart
              // to, like the header's.
              onForceRestart: localForegroundRun ? null : parkForceRestart,
              // The card's three controls sit behind the SAME capability and
              // page-wide gates as the header's Restart and the region's
              // Update now (`restartDegrade`, `updates.degrade`,
              // `anyPending`): a method the handshake declined is not offered
              // from the card either, and a control whose confirm the
              // render-time rules would close in the same commit is not a
              // control. That last case was the card's state under
              // `anyPending` before this gate: the button rendered and its
              // confirm closed as it opened - including for a pre-@1.3 peer
              // whose stuck `updating` marker holds the gate while its read
              // is healthy (see `updateInFlight`), where the header's Restart
              // is disabled by the same gate. The gate makes that inertness
              // visible; it withdraws nothing that could dispatch.
              //
              // The two handlers below are resolved above
              // (`legacyDebtRestart`, `legacyStagedForce`, `openBoundOffer`),
              // where those gates are stated once; here each control reads as
              // the one decision it is - the attempt's own continuation
              // first, today's fact-based control otherwise.
              //
              // ATTEMPT FIRST, then the fact. A `waiting-to-activate` attempt
              // on a host with `host.update.activate` restarts through the
              // bound dispatch: the CLI owns that restart, so it can finish
              // the attempt's own record rather than leaving a park nobody
              // closed. The activation dialog it opens is the same one the
              // auto-open uses, locally and remotely — a remote debt host used
              // to get a "declined" toast and no way forward at all.
              //
              // Otherwise keyed on the FACT, not the view kind: a retained
              // `failed` marker beside real legacy debt keeps its failure text
              // and still gets the way forward. Same confirm the header's
              // Restart opens, so the transition id, the busy verdict and the
              // force/defer dialog are all the existing ones.
              onRestart: localForegroundRun ? null : cardRestart,
              // ATTEMPT FIRST here too. A `waiting-for-work` attempt resumes
              // through `host.update.continue`, which needs no catalog gate at
              // all: the bytes were authorized when the attempt was created,
              // and a downgrade park re-downloads the same version it was
              // created for — so this works for a park with NO stage, which
              // is exactly the case `installForce` cannot express.
              //
              // Otherwise today's staged-wait force.
              onForceUpdate: localForegroundRun ? null : parkForceControl,
              onInstallationHelp:
                cliFloorBlocked && props.tab !== "updates"
                  ? () => setDoctorOpen(true)
                  : null,
              foregroundHeldFinish,
            }
      }
      // On every tab, since Update now is in the header. Withdrawn while the
      // host can't be reached: trying again needs it.
      updateFailure={
        !usable || updates.summary.attemptFailureDescription === null
          ? null
          : {
              message: updates.summary.attemptFailureDescription,
              onRetry:
                updates.degrade !== null ||
                localForegroundUpdateLine !== null ||
                inFlightKind !== null ||
                !policyWritable ||
                anyPending
                  ? null
                  : updates.summary.onRetryAttempt,
            }
      }
      // ONE WAIT ON SCREEN. The account's wait shows only while the host has
      // not reported one of its own: once the view is `waiting-for-work`
      // (retained phase included), the update card above says it, with Force
      // update… as its control. Withheld too while the host can't be reached:
      // it names live work, so it needs the host's own count. Its Apply now
      // finishes the update on the host, so a foreground run on this machine
      // withholds it for the line Update now shows.
      drainGate={
        registryItem === null || !usable || inFlightKind === "waiting-for-work"
          ? null
          : {
              item: registryItem,
              mutation: policyMutation,
              writable: policyWritable,
              liveBusySessionCount: view.busySessionCount,
              liveBusyBreakdown: view.busyBreakdown,
              settledBusySessionCount: view.settledBusySessionCount,
              settledBusyBreakdown: view.settledBusyBreakdown,
              foregroundUpdateLine: localForegroundUpdateLine,
            }
      }
    />
  );

  // The tab bodies, each handed what it draws. Built on every render
  // and cheap to build - a body MOUNTS only once its tab is first visited.
  const versionConnecting =
    scope.status === "connecting" ||
    restarting ||
    (usable &&
      (operationView?.kind === "restarting" ||
        operationView?.kind === "reconnecting" ||
        operationView?.kind === "verifying"));
  // Show the connecting shape whenever the scope or host is connecting or
  // restarting, now that Updates is a dedicated tab without Installation.
  const connecting =
    scope.status === "connecting" || host.health.state === "restarting";
  const running = hostRunningState({
    usable,
    connecting,
    sandbox: host.sandbox,
    status: statusQuery.data,
    statusFailed: statusQuery.isError,
    statusLive,
  });
  let versionFallback: HostVersionFallback = null;
  if (versionConnecting) {
    versionFallback = { kind: "connecting", hostName: displayName };
  } else if (!usable) {
    versionFallback = { kind: "unreachable", hostName: displayName };
  }
  const effectiveEnvironmentId =
    pageCtx !== null ? pageCtx.environmentId : configEnvironmentId;
  const isLocalSettingsHost =
    pageCtx !== null
      ? pageCtx.isLocalSettingsHost
      : configEnvironmentId === null;
  const fallbackEnvironmentName =
    configSource.kind === "pool" ? configName : displayName;
  const effectiveEnvironmentName =
    pageCtx !== null ? pageCtx.environmentName : fallbackEnvironmentName;
  const isTeamEnvironment =
    pageCtx !== null
      ? pageCtx.isTeamEnvironment
      : configSource.kind === "pool" && configSource.configuration === "team";

  const overviewTab = (
    <HostOverviewMainTab
      scope={scope}
      hostId={host.hostId}
      hostName={displayName}
      usable={usable}
      connecting={connecting}
      shownFromRow={props.shownFromRow}
      hasPageContext={pageCtx !== null}
      duplicateNameCount={pageCtx?.duplicateNameCount ?? 1}
      canEdit={mayChangeConfiguration}
      environmentId={effectiveEnvironmentId}
      environmentName={effectiveEnvironmentName}
      isTeamEnvironment={isTeamEnvironment}
      isLocalSettingsHost={isLocalSettingsHost}
      retryInventory={retryInventory}
      sandbox={host.sandbox}
      overrides={pageCtx?.overrides ?? null}
      running={running}
      onOpenRunning={() => props.onSelectTab("running")}
      createdAt={registryItem?.createdAt ?? null}
      installInfoDegrade={installInfoDegrade}
      record={
        managedInstallation(installationQuery.data)?.installRecord ?? null
      }
      recordLoading={installationQuery.isPending}
      recordReadFailed={installationQuery.isError}
      service={usable ? { ...service, busy: anyPending || !canEdit } : null}
    />
  );
  const runningTab = (
    <HostRunningTab
      hostId={host.hostId}
      hostName={displayName}
      state={running}
    />
  );
  const runningCount =
    running.kind === "reported" ? hostRunningCount(running.sessions) : 0;
  // The header says a host is at work only where the Running tab can't.
  const workInHeader = running.kind !== "reported";
  const updatesTab = (
    <HostOverviewUpdatesTab
      answerCard={
        !usable
          ? null
          : {
              version: view.hostVersion ?? host.version,
              answer: {
                summary: updates.summary,
                degrade: updates.degrade,
                desktopBridge: desktopUpdates.bridge,
                onInstallationHelp: () => setDoctorOpen(true),
                foregroundUpdateLine: localForegroundUpdateLine,
              },
              inFlight: inFlightKind !== null,
            }
      }
      inFlight={inFlightKind !== null}
      updateRow={desktopAppBridge === null ? machineUpdateRow : null}
      autoUpdate={
        registryItem === null
          ? null
          : {
              item: registryItem,
              mutation: policyMutation,
              writable: policyWritable,
              facts: pageCtx?.versionFacts ?? null,
            }
      }
      versions={
        versionFallback === null && updates.degrade === null
          ? updates.picker
          : null
      }
      versionFallback={versionFallback}
      showPackageManagerHint={props.hasLocalBridge}
    />
  );
  const providersTab = isLocalSettingsHost ? null : (
    <HostProvidersTab
      environmentId={effectiveEnvironmentId}
      hostId={host.hostId}
      canEdit={mayChangeConfiguration}
      providerId={providerId}
      segment={segment}
      focusKey={focusKey}
      layout="menu"
      onSelect={selectProvider}
    />
  );
  const variablesTab = isLocalSettingsHost ? null : (
    <HostVariablesTab
      environmentId={effectiveEnvironmentId}
      hostId={host.hostId}
      canEdit={mayChangeConfiguration}
      focusKey={focusKey}
    />
  );
  const portsTab = (
    <HostOverviewPortsTab
      ports={portForwards}
      client={client}
      hostId={host.hostId}
      hostName={displayName}
      hosts={scope.hosts}
    />
  );
  const simulatorsTab = (
    <HostOverviewSimulatorsTab
      usable={usable}
      client={client}
      hostId={host.hostId}
      hostName={displayName}
    />
  );
  const dataTab = (
    <HostOverviewDataTab
      client={client}
      hostId={scope.hostId}
      hostName={displayName}
      connecting={connecting}
      usable={usable}
    />
  );
  const diagnosticsTab = (
    <HostOverviewDiagnosticsTab
      scope={scope}
      hostName={displayName}
      hostHealthState={host.health.state}
      environmentName={effectiveEnvironmentName}
      sandbox={host.sandbox}
      binding={inventoryBinding}
    />
  );
  const stillLocalHeaderExtra =
    pageCtx?.isStillLocalViewedFromPersonal === true ? (
      <>
        <HostTag label="Local" tone="muted" />
        {pageCtx.onOpenStillLocalSettings === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="host-identity-open-local-settings"
            onClick={pageCtx.onOpenStillLocalSettings}
          >
            {`Open ${displayName}'s settings`}
          </Button>
        )}
      </>
    ) : null;

  return (
    <>
      <HostIdentityCard
        host={
          previousAccount === null
            ? host
            : {
                ...host,
                health: {
                  ...host.health,
                  label: "Not started",
                  detail: null,
                  tone: "warn",
                },
              }
        }
        displayName={displayName}
        duplicateShortId={pageCtx?.duplicateShortId ?? null}
        nameExtra={stillLocalHeaderExtra}
        version={view.hostVersion ?? host.version}
        // What the HOST says about its own work, which is the fact that decides
        // whether Restart is safe to press. `null` until it answers, and where
        // the Running tab says it in full.
        busy={workInHeader ? view.busy : false}
        busySessionCount={workInHeader ? view.busySessionCount : null}
        busyBreakdown={workInHeader ? view.busyBreakdown : null}
        nameAction={
          !usable ? null : (
            <HostOverviewNameAction
              hostName={displayName}
              pendingWrite={identitySet.isPending}
              // The page-wide gate, distinct from `pendingWrite`: it locks the
              // trigger during ANY lifecycle write (install, restart, service
              // register/deregister) without claiming an identity write is in
              // flight — only `pendingWrite` swaps the pencil for the spinner.
              locked={anyPending || !canEdit}
              // The WRITE capability gates the rename affordance, not the read.
              // The pencil and "Retry name" both lead to `host.identity.set`,
              // so a host that can be read but not written must degrade them -
              // otherwise Save calls a method the handshake already declined.
              degrade={renameDegrade}
              loaded={identity !== null}
              // NOT `isError`, which goes false the instant the retry starts.
              // TanStack's `fetchState` clears `error` and returns `status` to
              // `pending` whenever a fetch begins with no data behind it, so an
              // `isError` gate unmounts the arm on the click that starts the
              // read — taking the spinner inside it with it, and flickering the
              // disabled pencil in for the duration of the very retry the
              // person just pressed. `errorUpdateCount` is the settle counter
              // the reducer never resets, so `no identity && it has settled in
              // error at least once` says exactly what this prop means: the
              // last settled read failed and there is still no name to edit.
              failed={identity === null && identityQuery.errorUpdateCount > 0}
              retrying={identityQuery.isFetching}
              onRetry={() => {
                if (scope.hostId !== null) redialHostForRetry(scope.hostId);
                void identityQuery.refetch();
              }}
              onEdit={rename.startEditing}
              buttonRef={editNameRef}
            />
          )
        }
        nameInput={
          !rename.isEditing ? null : (
            <input
              {...rename.inputProps}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 font-semibold text-foreground text-title-sm outline-hidden focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              aria-label="Host name"
              data-testid="host-overview-name-input"
            />
          )
        }
        actions={headerActions}
        healthAction={<HostUpdateRequiredSlot host={host} />}
        embedded={embedded}
      >
        {notices}
        {removalKind === null ? null : (
          <HostRemoval
            kind={removalKind}
            host={host}
            hostName={displayName}
            canEdit={mayChangeConfiguration}
            open={removalHostId === host.hostId}
            onOpenChange={setRemovalOpen}
            onRemoved={scope.returnToActive}
          />
        )}
        {host.sandbox === null ? null : (
          <SandboxHeaderNotices
            sandbox={host.sandbox}
            teamName={hostOptionTeamOwner(host)?.teamName ?? null}
            onDestroyed={sandboxDestroyed}
          />
        )}
        {/* The tab bar and the one body showing, pinned under the header. */}
        <HostOverviewTabs
          tab={props.tab}
          onSelectTab={props.onSelectTab}
          isMobile={isMobile}
          badges={{
            ...NO_HOST_OVERVIEW_TAB_BADGES,
            running:
              runningCount === 0 ? null : (
                <HostOverviewTabCount
                  count={runningCount}
                  counted="open"
                  testId="host-overview-running-count"
                />
              ),
            updates: props.hasLocalBridge ? (
              <LocalPackageManagerUpgradeDot />
            ) : null,
            ports:
              portForwards.count === null ? null : (
                <HostOverviewPortsCount count={portForwards.count} />
              ),
            simulators: usable ? (
              <HostOverviewSimulatorsCount
                client={client}
                hostId={host.hostId}
              />
            ) : null,
          }}
          bodies={{
            overview: overviewTab,
            running: runningTab,
            updates: updatesTab,
            providers: providersTab,
            variables: variablesTab,
            ports: portsTab,
            simulators: simulatorsTab,
            data: dataTab,
            diagnostics: diagnosticsTab,
          }}
        />
      </HostIdentityCard>

      {/* The dialogs stay at page level and open over whichever tab is
          showing: each is armed by a control on one tab (or the header) and
          must outlive a switch to another. */}
      <RestartHostConfirmDialog
        hostId={
          restartConfirm === "bridge" ? forceRestartLocalHostId : scope.hostId
        }
        open={restartConfirm !== null}
        onOpenChange={(open) => {
          if (!open) closeRestartConfirm();
        }}
        isPending={restartDialogOwnDispatch}
        onConfirm={() => {
          if (!canEditNow()) {
            closeRestartConfirm();
            return;
          }
          // A host whose handshake refused `host.restart` has no cooperative
          // leg to dispatch — the only restart this page can perform is the
          // bridge respawn, and this dialog's copy already states the force
          // consequences (sessions end, in-flight requests cancel). So on the
          // fallback route the confirm IS the force consent: same click-time
          // identity guard and same shared mutation key as the busy-offer
          // dialog's Force, so menu/tray/Settings respawns keep deduping.
          // The route ARMED at open, not the live fact: see `restartConfirm`.
          if (restartConfirm === "bridge") {
            const liveHostId = liveLocalHostIdNow();
            if (liveHostId !== null && liveHostId !== forceRestartLocalHostId) {
              closeRestartConfirm();
              toast.info("Host changed", {
                description: HOST_CHANGED_DESCRIPTION,
              });
              return;
            }
            forceRestart.mutate();
            return;
          }
          // Minted at CONFIRM — the moment the action is armed — then REUSED
          // for every attempt at that same action, including a retry after an
          // ambiguous transport failure. See `newTransitionId` for why neither
          // a fresh id per network retry nor a shared constant is correct.
          const transitionId = armedRestartIdRef.current ?? newTransitionId();
          armedRestartIdRef.current = transitionId;
          restart.mutate(
            { transitionId },
            {
              onSuccess: (response) => {
                closeRestartConfirm();
                // A definitive answer ends this action: accepted means the
                // claim is spent, busy means it was refused outright. Either
                // way the next confirm is a NEW action and must not adopt it.
                armedRestartIdRef.current = null;
                if (response.outcome === "busy") {
                  // Not an error: the host closed admission, found work in
                  // flight, and reopened it. Nothing was interrupted.
                  //
                  // Where a force route exists, the verdict IS the offer, and
                  // it opens the force/defer dialog below. Where none does —
                  // a remote host, or this machine with no CLI bridge — there
                  // is no second choice to put in a modal, so it is REPORTED:
                  // `toastHostRestartDeclined` is the same "deliberately not
                  // restarted, this clears on its own" register the declined
                  // respawn uses, deliberately not an error toast.
                  if (forceRestartLocalHostId === null || !canEditNow()) {
                    toastHostRestartDeclined(
                      busyRestartMessage(response.verdict, false),
                    );
                    return;
                  }
                  setForceRestartOffer({
                    hostId: forceRestartLocalHostId,
                    hostName: displayName,
                    verdict: response.verdict,
                  });
                  return;
                }
                toastHostRestartRequested();
              },
              onError: (error) => {
                closeRestartConfirm();
                // Deliberately NOT cleared: a transport failure says nothing
                // about whether the host granted the claim, so the id stays
                // armed for the retry that adopts it.
                toastFromHostError(error, "Couldn't restart this host.");
              },
            },
          );
        }}
      />
      {/* The busy verdict's whole affordance, and the SAME dialog the menu/tray
          restart flow shows for the same answer: Defer or Force restart, with
          the session count stated where the decision is made. Deferring ends
          the action exactly as it does there — Restart is one menu item away,
          and re-asking a host that may have drained since is the honest retry.
          The amber band with an inline one-press Force that used to sit on the
          card is gone; see `host-overview-status-card.tsx`. */}
      <HostBusyForceDeferDialog
        purpose="restart"
        detail={null}
        idleAction={null}
        open={forceRestartOffer !== null}
        title="Host is busy"
        message={
          forceRestartOffer === null
            ? ""
            : busyRestartMessage(forceRestartOffer.verdict, true)
        }
        // CACHE-derived, matching what the menu/tray flow passes here
        // (`forceRestart.isPending || respawnInFlight`), and for its reason
        // rather than the page gate's: menu, tray and Settings all submit
        // respawns under ONE mutation key against ONE bridge lane, and each
        // surface's own observer sees only its own dispatches. So this goes
        // inert for ANY respawn in flight, not just the one pressed here —
        // deliberately, so a second respawn cannot be stacked on the first.
        isForcing={forceRestartInFlight}
        forceLabel="Force restart"
        forceDestructive
        onForce={() => {
          if (forceRestartOffer === null) return;
          if (!canEditNow()) {
            setForceRestartOffer(null);
            return;
          }
          // Refuse on a POSITIVE mismatch only. `null` here is "cannot tell"
          // (no binding, or the local entry went away because the host is
          // down) - not evidence of a swap, and the state where a respawn is
          // most legitimate - so it falls through to the dispatch exactly as
          // the menu/tray flow does.
          const liveHostId = liveLocalHostIdNow();
          if (liveHostId !== null && liveHostId !== forceRestartOffer.hostId) {
            setForceRestartOffer(null);
            toast.info("Host changed", {
              description: HOST_CHANGED_DESCRIPTION,
            });
            return;
          }
          forceRestart.mutate();
        }}
        onDefer={() => setForceRestartOffer(null)}
      >
        {forceRestartOffer !== null ? (
          <HostRestartSessions
            hostId={forceRestartOffer.hostId}
            disabled={forceRestartInFlight}
            onNavigate={() => setForceRestartOffer(null)}
          />
        ) : null}
      </HostBusyForceDeferDialog>
      {/* The staged-wait force's confirmation - the same busy/force/defer
          dialog, because the decision is the same shape: live work stands
          between the person and the update, and they choose whether to end
          it. What "force" DOES differs and is named on the button: this one
          re-runs the updater with `--force` against the kept stage; the one
          above respawns the host process. */}
      <HostBusyForceDeferDialog
        purpose="update"
        detail={forceUpdateOffer?.storeFormatConfirmation ?? null}
        idleAction={null}
        open={forceUpdateOffer !== null}
        title="Host is busy"
        message={
          forceUpdateOffer === null
            ? ""
            : forceUpdateMessage(
                displayName,
                forceUpdateOffer.stagedVersion,
                forceUpdateOffer.blockingSessionCount,
              )
        }
        isForcing={updates.summary.installing}
        forceLabel="Force update"
        forceDestructive
        onForce={() => {
          if (forceUpdateOffer === null) return;
          // Closed on the ANSWER, whatever it is: an accepted force is now
          // reported by the card and the toasts, and a refused one by the
          // inline failure notice - leaving the dialog up over either would
          // re-offer a decision already made.
          //
          // Consent is what the dialog NAMED: a stage carrying a store-format
          // restriction had that loss in its message, so confirming here is
          // the same act as the row's Install anyway.
          updates.installForce(
            forceUpdateOffer.stagedVersion,
            forceUpdateOffer.storeFormatConfirmation !== null,
            () => setForceUpdateOffer(null),
          );
        }}
        onDefer={() => setForceUpdateOffer(null)}
      >
        {forceUpdateOffer === null || scope.hostId === null ? null : (
          <HostUpdateWaitingSessions
            hostId={scope.hostId}
            sessions={running.kind === "reported" ? running.sessions : null}
            onNavigate={() => setForceUpdateOffer(null)}
          />
        )}
      </HostBusyForceDeferDialog>
      {/* The BOUND dispatch's confirmation — the same busy/force/defer dialog
          the two above use, because the decision is the same shape a third
          time: live work stands between the person and the update, and they
          choose whether to end it. This is the one that can OPEN BY ITSELF
          (see `deriveActivationAutoOpen`), which is why deferring it is
          recorded: a dialog that reappeared on the next poll would be a modal
          the person cannot dismiss for as long as the park lasts.

          `purpose="update"` because Force here dispatches a bound UPDATE
          method on both legs — an activation's restart is the update
          finishing, not a `host.restart`, which is what the sibling
          force-restart dialog above marks itself as. */}
      <HostBusyForceDeferDialog
        purpose="update"
        detail={null}
        idleAction={null}
        open={boundOffer !== null}
        title={
          boundOffer === null ? "Host is busy" : boundDispatchTitle(boundOffer)
        }
        message={
          boundOffer === null
            ? ""
            : boundDispatchMessage(boundOffer, displayName)
        }
        isForcing={updates.summary.installing}
        forceLabel={
          boundOffer === null
            ? "Force update"
            : boundDispatchForceLabel(boundOffer)
        }
        // Force update ends the work it names; the activation offer's
        // "Restart host" stays an ordinary button, as Restart does everywhere
        // on this page.
        forceDestructive={boundOffer?.intent !== "activate"}
        onForce={() => {
          if (boundOffer !== null) dispatchBoundOffer(boundOffer, true);
        }}
        onDefer={() => setBoundOffer(null)}
      >
        {boundOffer === null || scope.hostId === null ? null : (
          <HostUpdateWaitingSessions
            hostId={scope.hostId}
            sessions={running.kind === "reported" ? running.sessions : null}
            onNavigate={() => setBoundOffer(null)}
          />
        )}
      </HostBusyForceDeferDialog>
      <DoctorSheet
        open={doctorOpen}
        onOpenChange={setDoctorOpen}
        source={
          // The bridge branch's one production caller: a stopped local host
          // cannot shell its own CLI over an RPC it cannot answer, and the
          // report this machine's bridge produces IS about the machine the
          // page names — the misattribution the rpc-only rule guards against
          // cannot happen when the subject is this computer.
          localDown
            ? {
                kind: "bridge",
                // Non-null in this branch by construction, and the `??` is
                // unreachable: `localDown` requires `hasLocalBridge`, which the
                // parent defines as `management !== null && isLocalMachine` —
                // every conjunct `forceRestartLocalHostId` needs. Not a
                // fail-closed default: an empty id is ALLOWED against a host
                // with no identity machinery (the `unenrolled` arm), so this
                // rests on the proof above, not on the fallback.
                expectedHostId: forceRestartLocalHostId ?? "",
              }
            : {
                kind: "rpc",
                client,
                hostName: displayName,
                isLocalMachine: host.isLocalMachine,
                hasLocalBridge: props.hasLocalBridge,
                degrade: doctorDegrade,
                // The capability itself, NOT `!restartViaForceFallback`: a
                // remote host can refuse `host.restart` too, where no force
                // route exists and the inverse would misread as "the RPC
                // works" — putting a live Restart button on the one host it
                // cannot restart.
                rpcRestartSupported: restartSupported,
                // The same derived fact the confirm dialog's dispatch leg
                // branches on, threaded rather than re-derived from
                // `isLocalMachine && hasLocalBridge` inside the card: the two
                // readings could tear (the force route also needs a runner
                // bridge), and a torn pair routes a Doctor restart to a
                // confirm whose dispatch leg then sends the refused RPC.
                bridgeRestartRoute: restartViaForceFallback,
                // OPENS THE SAME CONFIRM the header's Restart uses rather
                // than dispatching — the bridge respawn always forces, ending
                // sessions and cancelling in-flight requests, and the header
                // puts that consent behind `RestartHostConfirmDialog`. On the
                // fallback route the dialog's confirm IS the force consent:
                // same click-time identity guard, same page-wide lifecycle
                // gate, same cross-surface mutation key. A one-click Doctor
                // dispatch here was the one surface skipping all three.
                onBridgeRestart: () => {
                  if (anyPending || !canEditNow()) return;
                  openRestartConfirm();
                },
                bridgeRestartPending: forceRestartInFlight || anyPending,
                rpcLogsSupported: logsSupported,
                onLocalFix: props.onLocalDoctorFix,
                localFixPendingCode: props.localDoctorFixPendingCode,
              }
        }
      />
    </>
  );
}

/**
 * An offer to dispatch one of the two BOUND methods against a named attempt.
 *
 * `intent` is which method, and it is a property of the ATTEMPT's continuation
 * rather than of the button pressed: a `waiting-to-activate` park has bytes
 * placed and needs a restart, a `waiting-for-work` park has work to finish and
 * needs resuming. Nothing here chooses a version — the record owns that, and a
 * version chosen at this layer would be a second copy of it.
 */
interface BoundDispatchOffer {
  readonly intent: "activate" | "continue";
  readonly attemptId: string;
  /**
   * The position of the attempt this confirmation was rendered FROM — the
   * park whose busy-session count the sentence below is about.
   *
   * Carried because the dispatch it authorizes has to name it. The attempt can
   * advance and park again while the dialog is open, and the id alone still
   * matches, so without this the host cannot tell "resume the park the user
   * agreed to" from "resume whatever is parked now".
   */
  readonly attemptPosition: FleetUpdateAttemptPosition | null;
  readonly targetVersion: string | null;
  readonly blockingSessionCount: number | null;
}

interface BoundDispatchConfirmation extends BoundDispatchOffer {
  readonly fromUpdateRow: boolean;
}

/**
 * Whether the activation dialog should open BY ITSELF, and for which attempt.
 *
 * Five conditions, and every one of them is load-bearing:
 *
 *  - the view is a `waiting-to-activate` park — the only state whose remedy is
 *    a restart this dialog can perform;
 *  - the park's attempt is the one THIS page's dispatch was granted, so a park
 *    that was already there, or one another window started, opens nothing;
 *  - the grant belongs to this MOUNT (`incarnation`), so a settle that landed
 *    after an unmount cannot arm a modal for whatever mount comes next;
 *  - the host has actually REPORTED that attempt (`seen`), which is what
 *    distinguishes "our dispatch parked" from the cache still serving the
 *    previous attempt in the gap before the first frame carrying our id;
 *  - the scope can still reach the host, and the host advertises
 *    `host.update.activate`. A dialog whose Force cannot dispatch is a dead
 *    end with a modal in front of it.
 *
 * Returns the OFFER rather than a boolean so the sentence the dialog states is
 * built from the same view that satisfied the condition, in one place.
 */
function deriveActivationAutoOpen(input: {
  readonly usable: boolean;
  /** The page-wide lifecycle gate. See the call site for why this defers. */
  readonly gateArmed: boolean;
  readonly supported: boolean;
  readonly dispatch: HostUpdateDispatchSlot | null;
  readonly incarnation: string;
  readonly view: FleetUpdateView | null;
}): BoundDispatchOffer | null {
  const { dispatch, view } = input;
  if (!input.usable || input.gateArmed || !input.supported) return null;
  if (dispatch === null || !dispatch.seen) return null;
  if (dispatch.incarnation !== input.incarnation) return null;
  if (view === null || view.kind !== "waiting-to-activate") return null;
  if (view.attemptId !== dispatch.attemptId) return null;
  return {
    intent: "activate",
    attemptId: dispatch.attemptId,
    // From the VIEW, not the dispatch slot: the slot records which attempt this
    // page was granted and has no position in it. The guard above has already
    // proven the two name the same attempt, so the view is the only source here
    // that knows WHICH PARK of it the user is about to be shown.
    attemptPosition: view.attemptPosition,
    targetVersion: view.targetVersion,
    blockingSessionCount: view.blockingSessionCount,
  };
}

/**
 * Whether the update on screen is EXECUTING, and so may hold the page-wide
 * lifecycle gate.
 *
 * `holdsLifecycleGate` answers this for anything the projector produced. The
 * one exception is a pre-@1.3 peer, whose `updateOperation` is `null` and whose
 * only update signal is the coarse `updateProgress` marker — that cohort keeps
 * the gate it shipped with, read off the PROJECTED `updating` kind rather than
 * the raw wire field so a retained, failed or aged read demotes it (an old
 * host whose updater crashed mid-swap leaves that marker behind with nothing
 * to clear it, and a gate held by it would lock Restart indefinitely).
 *
 * The coarse arm is keyed on the observation that WON, not on the peer field
 * alone: a durable-record observation reaches the gate too — a probed-live
 * `restarting` holds it, exactly as a live wire `restarting` does — and it has
 * no marker behind it, so the pre-@1.3 test would find `restarting` where it
 * looks for `updating` and drop a gate the record leg is entitled to hold.
 */
function updateHoldsLifecycleGate(input: {
  readonly view: FleetUpdateView | null;
  readonly observation: FleetUpdateObservation | null;
  readonly peerReportedOperation: HostStatusUpdateOperation | null;
}): boolean {
  const { view, observation } = input;
  if (view === null || observation === null) return false;
  if (isRecordObservation(observation)) return holdsLifecycleGate(view);
  if (input.peerReportedOperation === null) return view.kind === "updating";
  return holdsLifecycleGate(view);
}

/**
 * Which bound control this view earns, or `null` for today's fact-based ones.
 *
 * Keyed on the view's own kind rather than on the install records, because the
 * attempt is the thing that knows what it parked FOR — a `waiting-for-work`
 * park with no stage on disk is invisible to the records and is exactly the
 * case `installForce` cannot express (there is no staged version to name).
 *
 * Each intent is gated on ITS OWN method. They are two authorizations, and a
 * host advertising one without the other must get the legacy route for the
 * other rather than a control whose dispatch the transport would refuse.
 */
function deriveAttemptControl(input: {
  readonly usable: boolean;
  readonly view: FleetUpdateView | null;
  readonly canActivate: boolean;
  readonly canContinue: boolean;
}): BoundDispatchOffer | null {
  const view = input.view;
  if (!input.usable || view === null) return null;
  const attemptId = view.attemptId;
  if (attemptId === null) return null;
  const identity = {
    attemptId,
    attemptPosition: view.attemptPosition,
    targetVersion: view.targetVersion,
    blockingSessionCount: view.blockingSessionCount,
  };
  if (view.kind === "waiting-to-activate" && input.canActivate) {
    return { intent: "activate", ...identity };
  }
  if (view.kind === "waiting-for-work" && input.canContinue) {
    return { intent: "continue", ...identity };
  }
  return null;
}

/**
 * What a bound dispatch's confirmation says, by intent.
 *
 * WHAT DEFER PROMISES IS THE PART THAT DIFFERS, and the two arms differ
 * because the evidence does. The staged-wait force's Defer was rewritten
 * (`forceUpdateMessage` below) for exactly this reason: a stage on disk has
 * nobody scheduled to install it, so "it continues on its own" was a promise
 * this page had no evidence of. The lesson is the unevidenced promise, not
 * the phrasing.
 *
 *  - `continue` (a `waiting-for-work` park) KEEPS the promise. The park-aware
 *    reconciler re-dispatches `host.update.continue` for a `waiting-for-work`
 *    record with a claim, and a host advertising that method is a host whose
 *    reconciler resumes it — the record IS the evidence, so Defer really does
 *    mean "it carries on once the work finishes".
 *  - `activate` (a `waiting-to-activate` park) does NOT. Nothing resumes it:
 *    it is finished by the user's Restart, or by a later run's debt arm. Its
 *    Defer therefore says only "restart later", which is a statement about
 *    what remains available, not a promise about what will happen.
 */
function boundDispatchMessage(
  offer: BoundDispatchConfirmation,
  hostName: string,
): string {
  const target =
    offer.targetVersion === null ? "The update" : `v${offer.targetVersion}`;
  if (offer.intent === "activate") {
    // The operation card also asks on idle activation. The update row only
    // asks when work would end, which can include work with no session count.
    if (
      !offer.fromUpdateRow &&
      (offer.blockingSessionCount === null || offer.blockingSessionCount === 0)
    ) {
      return `${target} is installed on ${hostName} and waiting. Restarting the host now finishes the update. Defer to restart later.`;
    }
    return `${target} is installed on ${hostName} and waiting. Restarting now ends ${describeBlockingWork(offer.blockingSessionCount)} and finishes the update. Defer to restart later.`;
  }
  const idleSubject = offer.fromUpdateRow ? hostName : "the host";
  return `${target} is waiting for work to finish on ${hostName}. Continuing now ends ${describeBlockingWork(offer.blockingSessionCount)} and carries the update on. Defer to let it continue on its own once ${idleSubject} is idle.`;
}

/** The button on a bound dispatch's confirmation, by what it actually does. */
function boundDispatchForceLabel(offer: BoundDispatchConfirmation): string {
  if (offer.intent === "continue") return "Force update";
  return offer.fromUpdateRow ? "Restart" : "Restart host";
}

/**
 * The HEADING on a bound dispatch's confirmation, by what is actually being
 * asked.
 *
 * Not "Host is busy", which is what this dialog hard-coded for every caller
 * before it took a title. The two legacy confirmations really are about a busy
 * host, but this one opens on an attempt that has PARKED — and for `activate`
 * the host is typically idle and merely waiting to be restarted, so the message
 * underneath may be counting no blocking work at all. Heading that with "Host
 * is busy" states the opposite of the sentence it introduces.
 */
function boundDispatchTitle(offer: BoundDispatchOffer): string {
  return offer.intent === "activate"
    ? "Restart to finish the update"
    : "Finish the update now";
}

/**
 * What the staged-wait force dialog says. The count is the one the card's
 * sentence named when the offer was made; `null` (a busy host that counts no
 * session) keeps the sentence unquantified rather than inventing a number.
 */
function forceUpdateMessage(
  hostName: string,
  stagedVersion: string,
  blockingSessionCount: number | null,
): string {
  // Defer keeps the stage; it does NOT schedule anything. The parked bytes
  // install on the next update run - the host's own automatic check where
  // one is enabled, or the next Update now - once the host is idle, so the
  // sentence names that rather than promising a continuation this page has
  // no evidence of. The one park that DOES have that evidence is a
  // `waiting-for-work` ATTEMPT, which the reconciler resumes: only that
  // dialog keeps the "continues on its own" promise, and
  // `boundDispatchMessage` states why. A stage on disk has no claim and no
  // reconciler, and neither does a `waiting-to-activate` park.
  return `v${stagedVersion} is downloaded and waiting. Installing it now ends ${describeBlockingWork(blockingSessionCount)} on ${hostName} and restarts the host. Defer to keep it waiting; it installs on the next update once the host is idle, or select Update now again then.`;
}

/**
 * The work a force would end, in words. `null` is a host that did not report a
 * count — deliberately unquantified rather than "0 sessions", which would be a
 * number nobody measured.
 */
function describeBlockingWork(blockingSessionCount: number | null): string {
  if (blockingSessionCount === null || blockingSessionCount === 0) {
    return "the work in progress";
  }
  if (blockingSessionCount === 1) return "1 session";
  return `${String(blockingSessionCount)} sessions`;
}

/** An incompatible host can be updated without its RPC connection. */
export function HostUpdateRequiredSlot(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  const lease = useHostLease(props.host.hostId);
  const entry = useHostDirectoryEntry(props.host.hostId);
  let detail =
    lease?.dead?.reason === "incompatible" ? lease.dead.detail : null;
  if (
    entry !== null &&
    hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  ) {
    detail = olderHostUpdateVariant(
      props.host.hostId,
      true,
      hostAppVersionFromDirectoryEntry(entry),
    ).detail;
  } else if (props.host.health.state !== "update-required") {
    return null;
  }
  if (detail === null) return null;
  return (
    <HostUpdateRequiredAction
      hostId={props.host.hostId}
      detail={detail}
      testId="host-scope-update-host"
    />
  );
}

/**
 * The header cluster for this computer's host when it is affirmatively DOWN.
 *
 * NO START VERB, by decision (2026-08-19). The local host's lifecycle is
 * automatic and independent of which host a window is pointed at: launch
 * converge and the retrying boot actor (main), the selection authority's
 * ensure, the health monitor's crash respawn, and the OS service manager
 * between them bring this machine's host back. A Start button here was a
 * second process actor for the same host and read as "the app forgot to start
 * my host" - which is exactly how it was reported. Two things remain, both
 * bridge-backed and so both honest without a route:
 *
 *  - REINSTALL, only when the user removed Traycer from this computer. That is
 *    the one down state the automation deliberately leaves alone (consent),
 *    and the danger-zone dialog promises "you can reinstall anytime from
 *    Settings" - this is where. It clears the removal sentinel and converges;
 *    `convergeReady` under the sentinel short-circuits `ok {running:false}`
 *    without installing, which is why the old Start button was a silent no-op
 *    in precisely this state (`useRunnerReinstallTraycer` does both steps).
 *  - the bridge doctor, which diagnoses without a route. Disabled while this
 *    machine's lifecycle lane is busy (`settingUp`, actor-agnostic): a CLI
 *    inspecting an installation the converge is mid-rewrite reports (and
 *    offers to fix) states that are simply "not done yet".
 *
 * Success needs no explicit refresh here: the host coming up flips the scope
 * status through its ordinary reactivity and the live cluster replaces this
 * one.
 */
function LocalHostDownActions(props: {
  readonly hostName: string;
  readonly settingUp: boolean;
  readonly canEdit: boolean;
  readonly canEditNow: () => boolean;
  readonly copyDiagnostics: ReactNode;
  /**
   * Also once Traycer is removed: the removal may have left its background
   * service registered, and only the notice of the visit that ran it knows.
   */
  readonly removeItem: ReactNode;
  readonly onCopyHostId: () => void;
  readonly onOpenDoctor: () => void;
}): ReactNode {
  const management = useRunnerHostOrNull()?.hostManagement ?? null;
  const removal = useRunnerHostRemovalStateQuery({
    enabled: management !== null,
  });
  const reinstall = useRunnerReinstallTraycer();
  const removed = removal.data?.removedByUser === true;
  // The verb SURVIVES ITS OWN FAILURE. `reinstall` clears the removal
  // sentinel first and converges second, so a converge that comes back
  // `failed`/`deferred` leaves the sentinel already cleared - `removed` flips
  // to false, and this cluster would drop the only affordance for a machine
  // that still has no host. Nothing else picks it up in this session either:
  // main's boot actor settled at launch on the sentinel it saw then. Keeping
  // the button on `isError` makes the retry the user's to take now; the next
  // launch sees a cleared sentinel and boots on the ladder without them.
  //
  // `isPending` is in here for the RETRY, and its absence was a real hole: a
  // second click flips the mutation error -> pending, so with the sentinel
  // already cleared BOTH other terms go false and the button unmounted for
  // the length of the attempt - taking its own spinner with it. The first
  // attempt never showed that, because `removed` is still true until the
  // sentinel refetch lands, which is why it needs its own test.
  const removalRepairable = removed || reinstall.isError || reinstall.isPending;
  const busy = props.settingUp || reinstall.isPending;
  return (
    <HostOverviewHeaderActions
      hostName={props.hostName}
      primaryAction={
        removalRepairable ? (
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={busy || !props.canEdit}
            data-testid="host-overview-reinstall-local"
            onClick={() => {
              if (!props.canEditNow()) return;
              reinstall.mutate(undefined, {
                onSuccess: () => {
                  toast.success(`Reinstalling Traycer on ${props.hostName}…`);
                },
                onError: (error) =>
                  toastFromRunnerError(
                    error,
                    `Couldn't reinstall Traycer on ${props.hostName}.`,
                  ),
              });
            }}
          >
            {reinstall.isPending ? (
              <AgentSpinningDots
                className="mr-2 size-3"
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Reinstall Traycer
          </Button>
        ) : null
      }
      verbs={
        <DropdownMenuItem
          disabled={busy}
          data-testid="host-overview-recovery-doctor"
          onSelect={props.onOpenDoctor}
        >
          <Stethoscope className="size-3.5" aria-hidden />
          Run doctor
        </DropdownMenuItem>
      }
      maintenance={null}
      copyDiagnostics={props.copyDiagnostics}
      removeItem={props.removeItem}
      onCopyHostId={props.onCopyHostId}
    />
  );
}

/**
 * Every Overview control's capability, asked separately.
 *
 * Six questions rather than one, because they have six different answers on a
 * fleet mid-update: a host can support `host.status` and not `host.restart`, and
 * a current host on a box with no Traycer CLI can restart but cannot run doctor
 * or update itself. One page-level gate would turn any of those into "this page
 * is broken", which is the ambiguity the whole track exists to remove.
 */
interface OverviewCapabilities {
  readonly identity: OverviewDegradeReason | null;
  readonly restart: OverviewDegradeReason | null;
  /**
   * `host.restart` came back handshake-`false` and this page has a force
   * route: Restart stays live but the confirm dispatches the bridge respawn —
   * there is no cooperative leg to send. Reads the same two inputs as
   * `restart` above, so the button and its routing cannot tear.
   */
  readonly restartViaForceFallback: boolean;
  /**
   * Whether `host.restart` itself is servable — the capability alone, apart
   * from any fallback route. The Doctor sheet needs this fact and not its
   * routing consequence: a REMOTE host can refuse `host.restart` too, where
   * no force route exists and `!restartViaForceFallback` would misread as
   * "the RPC works". Same tri-state treatment as `logsSupported` below.
   */
  readonly restartSupported: boolean;
  /** Whether `diagnostics.logs.tail` is servable. */
  readonly logsSupported: boolean;
  readonly doctor: OverviewDegradeReason | null;
  readonly installInfo: OverviewDegradeReason | null;
  readonly updateCheck: OverviewDegradeReason | null;
  readonly updateInstall: OverviewDegradeReason | null;
  /** `host.identity.set` support, negotiated apart from the read. */
  readonly identitySet: OverviewDegradeReason | null;
  /**
   * The three OS-service methods, asked separately for the same reason as the
   * rest: they landed together, but a host can be new enough to read its
   * registration and too old to change it, and the read is the one worth having
   * on its own — knowing a service is unregistered is useful even where nothing
   * here can fix it.
   */
  readonly serviceStatus: OverviewDegradeReason | null;
  readonly serviceRegister: OverviewDegradeReason | null;
  readonly serviceDeregister: OverviewDegradeReason | null;
}

/**
 * What can stand in for a method the handshake refused, threaded from the
 * page rather than re-derived here so enablement and routing read the same
 * facts.
 */
interface OverviewFallbackRoutes {
  /** A bridge respawn exists to stand in for a refused `host.restart`. */
  readonly restartForceRoute: boolean;
}

function useOverviewCapabilities(
  hostId: string | null,
  fallback: OverviewFallbackRoutes,
): OverviewCapabilities {
  const restartSupport = useHostMethodSupport(hostId, "host.restart");
  const logsSupport = useHostMethodSupport(hostId, "diagnostics.logs.tail");
  return {
    identity: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.identity.get"),
    ),
    // SEPARATE from the read. `host.identity.get` and `host.identity.set` are
    // independent registry capabilities, so a peer can advertise one without
    // the other - and inferring write support from a readable identity opened
    // Edit name against a host whose handshake said it cannot save, turning
    // Save into an RPC the negotiation already ruled out.
    identitySet: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.identity.set"),
    ),
    restart: resolveOverviewMethodDegrade(
      restartSupport,
      fallback.restartForceRoute,
    ),
    restartViaForceFallback:
      restartSupport === false && fallback.restartForceRoute,
    restartSupported: restartSupport !== false,
    logsSupported: logsSupport !== false,
    doctor: overviewMethodDegrade(useHostMethodSupport(hostId, "host.doctor")),
    installInfo: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.getInstallationInfo"),
    ),
    updateCheck: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.update.check"),
    ),
    updateInstall: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.update.install"),
    ),
    serviceStatus: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.service.status"),
    ),
    serviceRegister: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.service.register"),
    ),
    serviceDeregister: overviewMethodDegrade(
      useHostMethodSupport(hostId, "host.service.deregister"),
    ),
  };
}

/**
 * Everything the card DISPLAYS, derived in one place from the two host reads
 * plus the scope row.
 *
 * Pulled out of the component for a reason beyond tidiness: this is where the
 * name-precedence rule lives, and it is a rule about which of two sources wins,
 * not a rendering detail. `effectiveName` from a reachable host outranks the
 * registry `displayName` the scope row carries — and because the registry's copy
 * FOLLOWS that exact value over the presence heartbeat, the two agree on a
 * healthy fleet. So the hand-off is a settle onto the fresher of two agreeing
 * sources, never a blank waiting to be filled, and there is no state in which
 * this returns an empty name.
 */
interface OverviewDisplay {
  readonly identity: HostIdentity | null;
  readonly displayName: string;
  /** What the rename input shows before the user types. */
  readonly persistedNameDraft: string;
  readonly hostVersion: string | null;
  readonly updateProgress: HostStatusUpdateProgress | null;
  /**
   * The rich attempt projection when this peer speaks `host.status@1.3`, `null`
   * otherwise. Distinct from `updateProgress`: the coarse field cannot tell a
   * PARKED attempt from an executing one, which is the difference between
   * informing the user and locking them out of their own host.
   */
  readonly updateOperation: HostStatusUpdateOperation | null;
  /**
   * Live busy total from `host.status`, or `null` when this client has no live
   * read of the host. `null` is not zero — see `deriveUpdateAffordance`.
   *
   * The DISPLAY read: it survives a refetch of stale data so the row does not
   * blank for a round trip.
   */
  readonly busy: boolean;
  readonly busySessionCount: number | null;
  readonly busyBreakdown: HostBusyBreakdown | null;
  /**
   * The same facts, but only when the read is SETTLED — what the drain force
   * and re-register confirm may be armed against. Diverges from the display
   * fields exactly while a fetch is in flight, which is the window in which
   * the confirm-time equality guard would otherwise compare a retained number
   * to itself and wave through a force sized to a count nobody was shown.
   */
  readonly settledBusy: boolean;
  readonly settledBusySessionCount: number | null;
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
}

function useOverviewDisplay(input: {
  readonly scope: HostScope;
  readonly host: HostScopeOption | null;
  readonly identity: HostIdentity | null;
  /** The negotiated `host.status` response, as this client's registry sees it. */
  readonly status: ResponseOfMethod<HostRpcRegistry, "host.status"> | null;
  /** Freshness of the read above — retained cache data is not a live read. */
  readonly statusHealth: {
    readonly isError: boolean;
    readonly fetchStatus: "fetching" | "paused" | "idle";
    readonly isStale: boolean;
    readonly hasLiveSource: boolean;
  };
}): OverviewDisplay {
  const { scope, host, identity, status, statusHealth } = input;
  const busy = overviewBusySnapshot(status, statusHealth);
  return {
    identity,
    displayName: identity?.effectiveName ?? host?.name ?? scope.hostLabel,
    persistedNameDraft: persistedDraftFromIdentity(identity),
    // The loopback URL and pid that used to ride alongside this are GONE, and
    // with them the local/remote fork in the meta line. They were the page's
    // one legitimate per-kind difference, and what they bought was a monospace
    // band nobody acts on from Settings; the busy snapshot is the half that
    // answers a question the buttons below actually depend on.
    hostVersion: status?.hostVersion ?? null,
    updateProgress: status?.updateProgress ?? null,
    updateOperation: status?.updateOperation ?? null,
    ...busy,
  };
}

/**
 * Routed through the live-source helpers rather than read straight off the
 * response: a retained cache entry is not a live read, and this snapshot is
 * what the chip states and the drain force is sized from.
 */
function overviewBusySnapshot(
  status: ResponseOfMethod<HostRpcRegistry, "host.status"> | null,
  statusHealth: {
    readonly isError: boolean;
    readonly fetchStatus: "fetching" | "paused" | "idle";
    readonly isStale: boolean;
    readonly hasLiveSource: boolean;
  },
): Pick<
  OverviewDisplay,
  | "busy"
  | "busySessionCount"
  | "busyBreakdown"
  | "settledBusy"
  | "settledBusySessionCount"
  | "settledBusyBreakdown"
> {
  const liveSource = {
    reportedCount: status?.busySessionCount ?? null,
    isError: statusHealth.isError,
    fetchStatus: statusHealth.fetchStatus,
    isStale: statusHealth.isStale,
    hasLiveSource: statusHealth.hasLiveSource,
  };
  return {
    busy: liveHostBusy({
      ...liveSource,
      reportedBusy: status?.busy ?? false,
    }),
    busySessionCount: liveBusySessionCount(liveSource),
    busyBreakdown: liveBusyBreakdown({
      ...liveSource,
      reportedBreakdown: status?.busyBreakdown ?? null,
    }),
    settledBusy: settledHostBusy({
      ...liveSource,
      reportedBusy: status?.busy ?? false,
    }),
    settledBusySessionCount: settledBusySessionCount(liveSource),
    settledBusyBreakdown: settledBusyBreakdown({
      ...liveSource,
      reportedBreakdown: status?.busyBreakdown ?? null,
    }),
  };
}
