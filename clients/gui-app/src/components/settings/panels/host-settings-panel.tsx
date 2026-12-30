import { HostsListNavigationContext } from "@/components/settings/hosts/hosts-list-navigation";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostDoctorIssue as RpcDoctorIssue } from "@traycer/protocol/host/maintenance/index";
import {
  HostScopeConnecting,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import { LocalRecoveryDangerZone } from "@/components/settings/host-scope/host-danger-zone";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { useScopedStreamBinding } from "@/components/settings/host-scope/use-scoped-stream-binding";
import { HostOverviewPanel } from "@/components/settings/panels/host-overview-panel";
import { HostOverviewOpening } from "@/components/settings/panels/host-overview-settings-card";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import {
  useHostOverviewTabSelection,
  type HostOverviewSelectTab,
} from "@/components/settings/panels/host-overview-tab-state";
import {
  fixActionLabel,
  parseFreePortInput,
  runFixAction,
} from "@/components/settings/panels/host-doctor-actions";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { useHostCapabilityProbe } from "@/hooks/host/use-host-capability-probe";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  runnerMutationKeys,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import {
  toastHostRepairDeclined,
  toastHostRestartDeclined,
} from "@/lib/host-restart-toast";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import type {
  HostDoctorIssue as BridgeDoctorIssue,
  HostInstalledRecord,
  IHostManagement,
  DoctorRepairDispatch,
  DoctorRepairIntent,
} from "@traycer-clients/shared/platform/runner-host";
import { use, type ReactNode } from "react";
import type {
  HostScope,
  SettingsHostScope,
} from "@/components/settings/host-scope/use-host-scope";

/**
 * The one Overview page. No second surface, and so no decision about which to
 * show.
 *
 * `HostOverviewPanel` reads the SCOPED HOST'S OWN RPC, and a machine on this
 * desk renders the same components from the same answers as a machine in a
 * datacenter. There used to be a second page beside it — a CLI-bridge recovery
 * console, picked when the subject was THIS COMPUTER and no host process was up
 * — and the pair is what this file no longer does. The bridge can only ever
 * speak for the local machine, so anything built on it is a surface a remote
 * host can never have; a page whose layout depends on which machine you are
 * looking at, and on whether its process happens to be up, is two products
 * wearing one name. That is how the offline surface drifted a full redesign
 * behind the online one without anyone noticing.
 *
 * When a host cannot answer, the page says so and shows what the ACCOUNT
 * REGISTRY already knows — never a hidden local fallback. Restarting a host
 * that is down belongs to the window narrator, which owns the app-level "your
 * host isn't up" surface; that is app state, not a property of the host you
 * happen to be viewing.
 */
export function HostSettingsPanel() {
  const scope = useHostScope();
  // The selected tab lives HERE, above the key below, and that split is the
  // whole host-switch rule: every host has the same four tabs, so the page
  // stays on the one the reader chose, while everything open for the previous
  // host dies with the remount.
  const { tab, selectTab, scopePending } = useHostOverviewTabSelection(scope);
  // Keyed by scoped host: every piece of page state below — an open restart
  // confirmation, a half-typed rename, a doctor sheet — belongs to ONE host.
  // Without this, a scope switch while a confirmation was open left the dialog
  // mounted and armed against the host the page had just moved away from.
  const scopeKey = scope.hostId ?? "unresolved";
  // An open intent naming another machine moves the scope before paint; until
  // it has, nothing mounts - and starts a read - against the machine the page
  // is about to leave.
  return (
    <HostOverviewOpening>
      {scopePending ? null : (
        <HostSettingsPanelInner
          key={scopeKey}
          tab={tab}
          onSelectTab={selectTab}
        />
      )}
    </HostOverviewOpening>
  );
}

export function HostSettingsDetailPane(props: {
  readonly scope: SettingsHostScope;
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  const { scope } = props;
  const runnerHost = useRunnerHost();
  const compact = useSettingsDensity() === "compact";
  const management = runnerHost.hostManagement;
  const scopedBinding = useScopedHostBinding(scope);
  const scopedStreamBinding = useScopedStreamBinding(scope);
  const ambientStreamBinding = use(StreamRuntimeContext);
  const ambientBinding = useHostBinding();
  const scopedIsLocalMachine = scope.host?.isLocalMachine ?? false;

  const localDoctorFix = useLocalDoctorFixMutation(
    management,
    scopedIsLocalMachine ? (scope.hostId ?? null) : null,
  );
  useOverviewCapabilityProbe(scope);
  const localRecoveryZone = useEmptyAccountLocalRecoveryZone(scope, management);
  const unresolved = scope.host === null || scope.status === "vanished";

  const listNavigation = use(HostsListNavigationContext);
  const body = renderOverviewBody({
    hasList: listNavigation,
    scope,
    unresolved,
    compact,
    hasLocalBridge: management !== null && scopedIsLocalMachine,
    localRecoveryZone,
    onLocalDoctorFix: (issue, onApplied) => {
      void localDoctorFix.mutateAsync(issue).then(
        (outcome) => {
          if (outcome.applied) onApplied();
        },
        // The mutation reports failures. Only applied repairs change the report.
        () => undefined,
      );
    },
    localDoctorFixPendingCode: localDoctorFix.isPending
      ? localDoctorFix.variables.code
      : null,
    tab: props.tab,
    onSelectTab: props.onSelectTab,
  });

  return (
    <HostRuntimeContext.Provider value={scopedBinding ?? ambientBinding}>
      <StreamRuntimeContext.Provider
        value={scopedStreamBinding ?? ambientStreamBinding}
      >
        {body}
      </StreamRuntimeContext.Provider>
    </HostRuntimeContext.Provider>
  );
}

function HostSettingsPanelInner(props: {
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}) {
  const scope = useHostScope();
  const isMobile = useIsMobileViewport();
  const unresolved = scope.host === null || scope.status === "vanished";
  const pinned = !isMobile && !unresolved;
  const description =
    scope.host === null
      ? "Status, updates and maintenance for the selected host."
      : `Status, updates and maintenance for ${scope.host.name}.`;
  return (
    <SettingsPanelShell
      title="Hosts"
      description={description}
      fillHeight={pinned}
      bodyClassName={cn(
        "overflow-visible rounded-none border-none bg-transparent",
        pinned && "flex flex-col",
      )}
    >
      <HostSettingsDetailPane
        scope={scope}
        tab={props.tab}
        onSelectTab={props.onSelectTab}
      />
    </SettingsPanelShell>
  );
}

/**
 * Keeps a stale `false` capability answer from becoming permanent.
 *
 * This page parks reads on those answers — the identity read, the installation
 * read, and the buttons around them — and the reads that would produce the next
 * handshake are exactly the ones a `false` turns off. Without a counterweight, a
 * host upgraded in place under the same id keeps its stale verdict and the page
 * keeps promising an update that already happened. The probe keeps one bounded
 * released-floor read mounted while that is true; the response is unused, the
 * handshake is the point.
 *
 * `scope.client`, never the ambient one: probing the wrong machine would refresh
 * a capability record for a host this page is not showing.
 */
function useOverviewCapabilityProbe(scope: HostScope): void {
  const identitySupported = useHostMethodSupport(
    scope.hostId,
    "host.identity.get",
  );
  const installInfoSupported = useHostMethodSupport(
    scope.hostId,
    "host.getInstallationInfo",
  );
  useHostCapabilityProbe({
    client: scope.client,
    stale: identitySupported === false || installInfoSupported === false,
    incarnation: [
      scope.host?.version ?? null,
      scope.host?.connectable ?? false,
    ],
  });
}

/**
 * Two outcomes, not three.
 *
 * There used to be a third — a CLI-bridge "recovery console" that replaced this
 * whole page whenever the local host had no process to answer for itself. It is
 * gone, and deliberately not replaced by a fallback data source: the bridge can
 * only ever speak for THIS computer, so anything built on it is a surface a
 * remote host can never have. A page whose layout depends on which machine you
 * are looking at, and on whether its process happens to be up, is two products
 * wearing one name — which is exactly how the offline surface drifted a full
 * redesign behind the online one without anyone noticing.
 *
 * So: either the scope cannot name a host at all, or `HostOverviewPanel`
 * describes it from whatever source can answer — the host's own RPCs when it is
 * reachable, the account registry when it is not, and it says which.
 */
function renderOverviewBody(input: {
  readonly hasList: boolean;
  readonly scope: SettingsHostScope;
  readonly unresolved: boolean;
  readonly compact: boolean;
  readonly hasLocalBridge: boolean;
  /** The empty-account uninstall carve-out; `null` in every other state. */
  readonly localRecoveryZone: ReactNode | null;
  readonly onLocalDoctorFix: (
    issue: RpcDoctorIssue,
    onApplied: () => void,
  ) => void;
  readonly localDoctorFixPendingCode: string | null;
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  const { scope } = input;
  if (input.unresolved) {
    return (
      <div className="flex w-full flex-col gap-5">
        <HostScopeGate
          scope={scope}
          loading={
            input.hasList || input.localRecoveryZone !== null ? null : (
              <SettingsPageLoading>Loading hosts…</SettingsPageLoading>
            )
          }
          skeleton={<HostScopeConnecting hostName={scope.hostLabel} />}
        >
          {null}
        </HostScopeGate>
        {input.localRecoveryZone}
      </div>
    );
  }
  return (
    // No `key` here: `HostSettingsPanel` already remounts everything below it on
    // a scope change (`key={scopeKey}`), so a second one would be decoration.
    // That is also what makes it safe for the update state to live at page level
    // now that its two halves render in two different containers — an armed
    // drain-gate confirmation and the manifest the last check returned die with
    // the host they belonged to, one boundary up.
    <HostOverviewPanel
      scope={scope}
      shownFromRow={scope.shownFromRow}
      hasLocalBridge={input.hasLocalBridge}
      onLocalDoctorFix={input.onLocalDoctorFix}
      localDoctorFixPendingCode={input.localDoctorFixPendingCode}
      tab={input.tab}
      onSelectTab={input.onSelectTab}
    />
  );
}

/**
 * What the bridge fix actually did, carried out of `mutationFn` so the
 * callbacks can tell "applied" from "nothing was enqueued". A discriminated
 * pair rather than a bare boolean, because the declined arm is the only one
 * with a message and the applied arm must never carry one.
 *
 * The declined arm is deliberately intent-FREE: it says only that the repair
 * did not run. Which repair it was is the mutation's own variable, so the
 * callbacks read it from there rather than from a copy in here that could
 * disagree with the issue that was actually clicked.
 */
type LocalDoctorFixOutcome =
  | { readonly applied: true; readonly declinedMessage: null }
  | { readonly applied: false; readonly declinedMessage: string };

/**
 * A refusing dispatch's answer as this sheet's outcome. `lane-busy`,
 * `host-changed` and a `deferred` outcome all mean the repair did not run for
 * a reason that is information rather than a failure - another actor holds
 * the lane, the host was replaced, or the lane itself refused the intent
 * (this app committed `none`, or the host was started in a terminal) - so
 * each is a declined notice carrying its own message, never "Fix failed".
 * Anything else that is not `ok` did fail.
 */
function settleDoctorDispatch(
  dispatch: DoctorRepairDispatch,
): LocalDoctorFixOutcome {
  if (dispatch.kind !== "dispatched") {
    return { applied: false, declinedMessage: dispatch.message };
  }
  if (dispatch.outcome.kind === "deferred") {
    return { applied: false, declinedMessage: dispatch.outcome.message };
  }
  if (dispatch.outcome.kind !== "ok") {
    throw new Error(dispatch.outcome.message);
  }
  return { applied: true, declinedMessage: null };
}

// Tripwire, never called: the query above is `enabled` only with a bridge.
function skipInstalledRecord(): Promise<HostInstalledRecord | null> {
  return Promise.reject(new Error("host management bridge unavailable"));
}

/**
 * The one carve-out the whole-panel gate still owes: an install that completed
 * while sign-in did not. An EMPTY account (both lists answered, nothing
 * failed, no host in the account's registry, no vanished pick) with installed
 * local components has exactly one
 * thing left to offer — removal over the CLI bridge, which needs no host row —
 * and `LocalRecoveryDangerZone`'s contract names this page as the only
 * uninstall surface. Everything else about recovery stays the window
 * narrator's job; this is the verb that must not vanish with the row. The caller decides
 * whether anything is actually installed — the zone cannot know — so the
 * bridge's install record is the gate, and only the empty-account state asks.
 */
function useEmptyAccountLocalRecoveryZone(
  scope: SettingsHostScope,
  management: IHostManagement | null,
): ReactNode | null {
  // The account's own lists decide: a configuration this app shows no
  // computer of is no empty account, and its member read is not waited on.
  const emptyAccountLocalRecovery =
    scope.host === null &&
    scope.vanishedHostId === null &&
    scope.hosts.length === 0 &&
    scope.accountListsAnswered &&
    !scope.accountHasRegisteredHost;
  const installedRecord = useQuery(
    queryOptions<HostInstalledRecord | null>({
      queryKey:
        management === null
          ? runnerQueryKeys.hostInstalledRecordUnavailable()
          : runnerQueryKeys.hostInstalledRecord(management),
      queryFn:
        management === null
          ? skipInstalledRecord
          : () => management.installedRecord(),
      enabled: management !== null && emptyAccountLocalRecovery,
      staleTime: 30_000,
    }),
  );
  if (!emptyAccountLocalRecovery || management === null) return null;
  if ((installedRecord.data ?? null) === null) return null;
  return <LocalRecoveryDangerZone />;
}

/**
 * Which Doctor fix actions are controller LIFECYCLE intents, and therefore
 * take the refusing dispatch rather than the queueing one. `null` means the
 * action is a repair for a host that is already down, where waiting behind
 * whatever is running is the point.
 */
function doctorRepairIntentFor(
  fixAction: string | null,
): DoctorRepairIntent | null {
  // Both spellings of "there is no usable host installed" converge - and
  // version-seeking, since "unusable" includes a host too old for this
  // client, which the liveness-only `converge-ready` would keep.
  if (fixAction === "host-install" || fixAction === "host-install-latest") {
    return "converge-latest";
  }
  if (fixAction === "service-install") return "register-service";
  return null;
}

/**
 * The doctor's local-only repairs (`service-install`, `free-port-and-restart`,
 * `host-install-latest`) over the CLI bridge.
 *
 * These stay local by design and not for want of an RPC: they repair a host
 * that is down or broken, and such a host generally cannot answer one. The
 * remote degrade is the terminal command, not a remote verb — the plan dropped
 * those deliberately, because they would be dead controls.
 *
 * The issue shape crosses transports here. The RPC report and the bridge report
 * describe the same CLI diagnostics, and `runFixAction` reads only `fixAction`
 * and `details`, so the bridge runner serves both.
 */
function useLocalDoctorFixMutation(
  management: IHostManagement | null,
  /**
   * The local host these repairs are for, or `null` when the scoped host is
   * not this machine. Sent with the two LIFECYCLE repairs so main can refuse
   * one aimed at a host that has since been replaced.
   */
  localHostId: string | null,
) {
  const queryClient = useQueryClient();
  // `mutationFn` REPORTS the outcome; it does not announce it. Raising the
  // toasts inside it also collapsed "declined" into a resolved promise, so
  // `onSuccess` invalidated the installed-record query after a fix that never
  // ran - a re-read charged to a change that did not happen.
  return useMutation<LocalDoctorFixOutcome, Error, RpcDoctorIssue>({
    mutationKey: runnerMutationKeys.hostRunDoctor(),
    mutationFn: async (issue) => {
      if (management === null) {
        throw new Error("This shell has no local Traycer CLI to run that fix.");
      }
      // No conversion: the two `HostDoctorIssue` declarations are the same
      // seven fields with the same severity union, because they describe the
      // same CLI diagnostic — one arrived over the wire and one over the
      // bridge. `runFixAction` reads only `fixAction` and `details`.
      const issueForBridge: BridgeDoctorIssue = issue;
      // The two LIFECYCLE repairs take the refusing path. `convergeReady`
      // converges to LATEST and `registerService` adds a service cycle, and
      // both QUEUE behind a running controller intent rather than being
      // refused — so one clicked during a pinned install lands after it and
      // overrides the version the person chose. This page cannot gate that on
      // its own: its lifecycle state cannot see a lane the tray or the
      // background reconciler armed. The remaining repairs keep the queueing
      // path, which is right for a host that is already down.
      // Free port + restart is the third repair that must be REFUSED rather
      // than queued for a sheet someone is watching: it kills the recorded
      // process and forces a restart, so landing it behind a competing
      // lifecycle write aims a kill the person approved for one state at
      // another. The card's own gate cannot close that window — it sees only
      // what it last rendered — so admission is tested in main, atomically.
      if (issue.fixAction === "host-free-port-and-restart") {
        const input = parseFreePortInput(issueForBridge);
        if (input === null) {
          throw new Error("Doctor issue is missing a valid conflicting port.");
        }
        const dispatch = await management.freePortAndRestartIfIdle({
          ...input,
          expectedHostId: localHostId ?? "",
        });
        return settleDoctorDispatch(dispatch);
      }
      const repair = doctorRepairIntentFor(issue.fixAction);
      if (repair !== null && localHostId !== null) {
        const dispatch = await management.runDoctorRepairIfIdle({
          repair,
          expectedHostId: localHostId,
        });
        return settleDoctorDispatch(dispatch);
      }
      // `localHostId` is null when this page's host is not this machine, and
      // an empty id is refused by every host that can name itself - the right
      // answer, since a bridge fix would then be running against a different
      // computer than the one the report describes.
      const result = await runFixAction(
        management,
        issueForBridge,
        localHostId ?? "",
      );
      return result.kind === "declined"
        ? { applied: false, declinedMessage: result.message }
        : { applied: true, declinedMessage: null };
    },
    onSuccess: (outcome, issue) => {
      if (!outcome.applied) {
        // WHICH action was refused decides the wording. Before the refusing
        // repair path existed, `declined` could only ever come from
        // `restartHost`, so "Host not restarted" was always true; now
        // `runDoctorRepairIfIdle` refuses Install host and Register service
        // through the same arm. React Query hands the mutation's own
        // variables back here, so the intent is read from the issue that was
        // clicked rather than re-derived or carried in the outcome.
        const fixAction = issue.fixAction;
        if (fixAction === "host-start" || fixAction === "host-restart") {
          toastHostRestartDeclined(outcome.declinedMessage);
          return;
        }
        toastHostRepairDeclined(
          fixActionLabel(fixAction ?? ""),
          outcome.declinedMessage,
        );
        return;
      }
      toast.success("Fix applied");
      if (management === null) return;
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.hostInstalledRecord(management),
      });
    },
    onError: (error) => toastFromRunnerError(error, "Fix failed"),
  });
}
