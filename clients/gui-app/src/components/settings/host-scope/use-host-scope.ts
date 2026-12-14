import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useSettingsDefaultHostId } from "@/components/settings/settings-default-host";
import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { HostIdentityGetResponse } from "@traycer/protocol/host/identity/schemas";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostMaintenanceMutationKeys } from "@/lib/query-keys";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { TEAM_MEMBERSHIP_REQUIRED_MESSAGE } from "@traycer-clients/shared/host-transport/local-open-auth";
import { hostDoorStateFor } from "@/stores/host/host-door-state-store";
import { DOOR_STATE_TITLES } from "@/lib/host/door-state-titles";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { createLocalMaintenanceFallbackClient } from "@/lib/host/local-maintenance-fallback-client";
import type {
  ActivateRefusalReason,
  ActivateResult,
  SelectionAuthorityClient,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { toast } from "sonner";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientFor } from "@/hooks/host/use-host-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { appLogger } from "@/lib/logger";
import { noteDialInitiator } from "@traycer-clients/shared/host-transport/remote/dial-initiator";
import { UNNAMED_HOST_LABEL } from "@/hooks/agent/use-host-reachability";
import {
  deriveHostScopeStatus,
  hostReadsAway,
  hostRowDemotion,
  isHostScopeUsable,
  type HostScopeStatus,
} from "@/components/settings/host-scope/host-scope-status";
import {
  useHostOptions,
  type HostOptions,
} from "@/components/settings/host-scope/use-host-options";
import {
  useSettingsHostScopeStore,
  type SettingsHostSelection,
} from "@/stores/settings/settings-host-scope-store";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { useSettingsHostEntry } from "@/components/settings/host-scope/use-settings-host-entry";
import {
  configurationOf,
  environmentPickValue,
  leavesWithConfiguration,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useHostReadRefusal } from "@/components/settings/host-scope/use-host-read-refusal";
import { useHoldNobodySignedInSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import { hostRowHealth } from "@/components/settings/host-scope/host-health";
import {
  findHostOption,
  resolveScopedHost,
  transientClientEntry,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  wakeSandboxOnPick,
  wakeSandboxOnPickWithNotice,
} from "@/lib/sandboxes/sandbox-wake";
import {
  hostOptionCanActivate,
  TEAM_HOST_ACTIVATE_REASON,
} from "@/components/settings/host-scope/host-option-model";
import { useServedByCloud } from "@/lib/host/serving-decision";

export interface HostScope {
  /** The surface's options, with the global host facts preserved. */
  readonly hosts: readonly HostScopeOption[];
  /** Refresh facts for an already offered ID against this scope's current authority. */
  readonly readHostAtDispatch: (hostId: string) => HostScopeOption | null;
  /** The host being administered. `null` when there are no hosts, or `vanished`. */
  readonly host: HostScopeOption | null;
  readonly hostId: string | null;
  readonly hostLabel: string;
  /** The id that was picked but is no longer listed — only when `vanished`. */
  readonly vanishedHostId: string | null;
  /** Settings remembers the selected name after its membership row leaves. */
  readonly vanishedSelection: {
    readonly name: string;
    readonly forget: () => void;
  } | null;
  /** Drop an explicit pick and follow the active host again. */
  readonly returnToActive: () => void;
  /**
   * The scope follows its page's pick and nothing on the page can re-point it
   * (`WINDOW_HOST_SELECTION`, `usePersonalHostScope`): `setHostId` and
   * `returnToActive` do nothing, so no notice offers them.
   */
  readonly readOnly: boolean;
  /** The computer that serves the app, or `null` while Traycer cloud serves. */
  readonly activeHostId: string | null;
  readonly activeHost: HostScopeOption | null;
  /** True when the administered host is also the active one. */
  readonly isViewingActive: boolean;
  readonly status: HostScopeStatus;
  readonly client: HostClient<HostRpcRegistry> | null;
  /**
   * True when `client` is the local-maintenance fallback decorator: the
   * scoped host is THIS machine's local host and the shell has a
   * `hostManagement` bridge, so the v1.2.0 maintenance RPCs a too-old host
   * negotiated away are served over the desktop CLI lane instead of degrading
   * (see `lib/host/local-maintenance-fallback-client.ts`). Enablement must
   * read this same flag (`resolveOverviewMethodDegrade`) so a control is
   * live exactly when the client would serve its method.
   */
  readonly localMaintenanceFallback: boolean;
  /** A view picker records a recent choice only when its owner returns true. */
  readonly setHostId: (hostId: string) => boolean | void;
  /**
   * ACTIVATE: the app's one and only writer of `preferredHostId`.
   * It does not bind anything here - it asks the
   * selection authority, which validates against the fleet, persists, and
   * re-derives; the new effective host comes back down to every window.
   */
  readonly makeActive: (hostId: string) => Promise<boolean>;
  /**
   * An Activate is in flight. The button MUST gate on this.
   *
   * `makeActive` is fire-and-forget by shape, and the write behind it is not
   * cheap or idempotent-by-accident: `authority.activate` validates, persists
   * and re-derives, and a successful one fires the app's only `HostSelected`
   * analytics event. With the button live throughout, a double-click issued
   * two of each - two persists racing to decide the window's host, and a
   * duplicate event against a preference that landed once.
   */
  readonly isActivating: boolean;
  readonly isLoading: boolean;
  /**
   * A host list came back as an ERROR, so an empty `hosts` means "we could not
   * find out", not "you own no machines". The difference is the whole message:
   * one is recoverable by retrying, the other by installing a host.
   */
  readonly listsFailed: boolean;
  /** Re-request both host lists after a failure. */
  readonly retryLists: () => void;
  /**
   * Settings' scope lists one configuration's computers, so it answers whether
   * the account's own lists name a registered host: a configuration this app
   * shows no computer of is no empty account. Every other scope lists the
   * account's own hosts, where an empty list is an empty account: false.
   */
  readonly accountHasRegisteredHost: boolean;
  /** Retry a failed status read while a Settings host entry stays pending. */
  readonly retryEntryStatus: (() => void) | null;
  /** Reference "now" for relative timestamps; ticks once a minute. */
  readonly nowMs: number;
}

/**
 * WHERE a surface keeps its pick, handed in rather than imported, so the host
 * model below is not welded to one store.
 *
 * Settings owns the original (`settings-host-scope-store`, deliberately not
 * persisted); the header's usage popover owns a second, persisted one. They
 * are separate SELECTIONS on purpose — someone watching one machine's rate
 * limits has not thereby asked to administer it — but they must not become
 * separate host MODELS, because two answers to "what is this host called and
 * can I reach it" is exactly the drift `HostScopeOption` was introduced to
 * end. Everything below this line is therefore shared verbatim.
 */
export interface HostScopeSelection {
  /** `null` means "follow the active host" — not "no host". */
  readonly scopedHostId: string | null;
  /** `null` returns to following the active host. */
  readonly setScopedHostId: (hostId: string | null) => boolean | void;
  /**
   * Following, and the active host not listed once the lists settle: the
   * first computer, for a surface whose own host picker can change it, or no
   * host (`resolveScopedHost`).
   */
  readonly defaultsToFirstHost: boolean;
}

/** The Settings Host scope, with what only Settings knows of its host. */
export interface SettingsHostScope extends HostScope {
  /**
   * The host is shown from its account row alone while Settings still waits
   * to place it (`hostRowDemotion`): no environment is known to run it.
   */
  readonly shownFromRow: boolean;
  /** The account's own lists have answered, and their newest read did not fail. */
  readonly accountListsAnswered: boolean;
}

/**
 * The picked environment's host selection, shared by the rail and host panels.
 *
 * While it waits on a computer it can name (a pending entry's, or the
 * window's own while no environment is chosen and its default is unresolved)
 * that the app cannot read, the scope is that computer's account row
 * (`hostRowDemotion`), listed once with the environment's members, rather
 * than a wait that cannot end. The wait itself, and every pick, pin and
 * entry rule, are unchanged.
 */
export function useHostScope(): SettingsHostScope {
  const options = useHostOptions();
  const servingHostId = useEffectiveHostId();
  const pick = useEnvironmentPick();
  const pendingHostId = useSettingsHostScopeStore((s) => s.pendingHostId);
  const pendingAct = useSettingsHostScopeStore((s) => s.pendingAct);
  const selection = useSettingsHostScopeStore(
    (s) => s.hostByEnvironment[environmentPickValue(pick)] ?? null,
  );
  const environmentPicked = useSettingsEnvironmentPickStore(
    (s) => s.pick !== null,
  );
  const entry = useSettingsHostEntry();
  const configuration = configurationOf(pick);
  const membership = useHostsRunningConfiguration(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const membershipState = settingsMembershipState(pick, membership.state);
  const ready = membershipState === "ready";
  const members = useMemo(() => {
    if (!ready) return [];
    const memberIds = new Set(
      pick.kind === "local"
        ? [pick.hostId]
        : membership.hosts.map((host) => host.hostId),
    );
    return options.hosts.filter((host) => memberIds.has(host.hostId));
  }, [ready, pick, membership.hosts, options.hosts]);
  const held = heldForConfirmation({
    selection,
    pick,
    membershipReady: ready,
    memberIds: membership.hosts.map((host) => host.hostId),
    options,
  });
  const retryLists = (): void => {
    options.retryLists();
    membership.retry();
    entry.retry();
  };
  const mainOptions = heldOptions(
    settingsMainOptions({
      options,
      members,
      pendingHostId,
      ready,
      membershipState,
      membershipReadFailed: configuration !== null && membership.readFailed,
      entryFailed: entry.failed,
      retryLists,
    }),
    held,
    membership.readFailed,
  );
  const waited = findHostOption(
    options.hosts,
    settingsWaitedHostId({
      mainWaiting: mainOptions.isLoading && !mainOptions.listsFailed,
      entryUndecided: entry.undecided,
      defaultResolved: entry.defaultResolved,
      pendingHostId,
      pinned: selection !== null,
      environmentPicked,
      pick,
      activeHostId: servingHostId,
    }),
  );
  const refusal = useHostReadRefusal(waited?.hostId ?? null);
  useHoldNobodySignedInSession(waited?.hostId ?? null);
  const demotion = hostRowDemotion({
    host: waited,
    readRefused: refusal.refused,
    outdated: refusal.outdated,
  });
  const { nowMs } = options;
  const fromRow = useMemo(
    () =>
      waited === null || demotion === null
        ? null
        : {
            ...waited,
            connectable: false,
            health: hostRowHealth({
              demotion,
              health: waited.health,
              item: waited.item,
              nowMs,
            }),
          },
    [waited, demotion, nowMs],
  );
  const hosts = useMemo(
    () => settingsRowHosts(fromRow, members, mainOptions.hosts),
    [fromRow, members, mainOptions.hosts],
  );
  const liveHost = offeredHostReader(options, hosts);
  const renderedConfiguration = settingsPickerConfiguration();
  const readHostAtDispatch = (hostId: string): HostScopeOption | null => {
    const store = useSettingsHostScopeStore.getState();
    if (
      renderedConfiguration !== settingsPickerConfiguration() ||
      store.pendingHostId !== pendingHostId ||
      store.pendingAct !== pendingAct ||
      store.hostByEnvironment[environmentPickValue(pick)]?.hostId !==
        selection?.hostId
    )
      return null;
    if (
      hostId !== fromRow?.hostId &&
      configuration !== null &&
      !membership.isMemberAtDispatch(hostId)
    )
      return null;
    return liveHost(hostId);
  };
  const setScopedHostId = (hostId: string | null): boolean | void => {
    if (hostId === null) {
      if (fromRow === null) chooseHost(pick, null);
      else {
        // Forget only the pending entry this callback was drawn for.
        const store = useSettingsHostScopeStore.getState();
        if (pendingHostId !== null && store.pendingAct === pendingAct)
          store.abandonHostEntry(pendingHostId);
      }
      return false;
    }
    // Pinning the displayed account row would cancel its pending placement.
    if (hostId === fromRow?.hostId) return;
    const host = readHostAtDispatch(hostId);
    if (host === null) return false;
    chooseHost(pick, { hostId, name: host.name });
    return true;
  };
  const scope = useHostScopeWithOptions(
    {
      scopedHostId:
        fromRow?.hostId ?? (selection ?? hosts.at(0))?.hostId ?? null,
      setScopedHostId,
      defaultsToFirstHost: true,
    },
    fromRow === null ? mainOptions : { ...options, hosts, retryLists },
    readHostAtDispatch,
  );
  return {
    ...scope,
    retryEntryStatus: settingsScopeRetry(
      demotion,
      refusal.retryStatus,
      entry.retryStatus,
    ),
    activeHost: findHostOption(options.hosts, servingHostId),
    vanishedSelection:
      scope.vanishedHostId !== null && selection !== null
        ? { name: selection.name, forget: () => chooseHost(pick, null) }
        : null,
    shownFromRow: fromRow !== null,
    ...accountFacts(options),
  };
}

// Read the same window-local pick stores at the click edge, ahead of React's
// next render. An implicit configuration also belongs to its default host.
function settingsPickerConfiguration(): string {
  const { pick, defaultPick, defaultHostId } =
    useSettingsEnvironmentPickStore.getState();
  return JSON.stringify([
    environmentPickValue(pick ?? defaultPick),
    pick === null
      ? [
          defaultHostId,
          servingComputerHostIdOf(useSelectionAuthorityStore.getState()),
        ]
      : null,
  ]);
}

/** The live inventory can withdraw a row but cannot expand the offered list. */
function offeredHostReader(
  options: HostOptions,
  offered: readonly HostScopeOption[],
): (hostId: string) => HostScopeOption | null {
  const viewer = currentViewerGeneration();
  return (hostId) => {
    if (
      viewer !== currentViewerGeneration() ||
      findHostOption(offered, hostId) === null
    )
      return null;
    return findHostOption(options.readHosts(), hostId);
  };
}

/** What the account's own lists say, whichever configuration is picked. */
function accountFacts(
  options: HostOptions,
): Pick<
  SettingsHostScope,
  "accountHasRegisteredHost" | "accountListsAnswered"
> {
  return {
    accountHasRegisteredHost: options.hosts.some((host) => host.registered),
    accountListsAnswered: !options.isLoading && !options.listsFailed,
  };
}

const NO_HOSTS: readonly HostScopeOption[] = [];

/**
 * Whether the chosen computer waits to be confirmed gone: on a configuration
 * it leaves with (a team), its list or the account's lists no longer name it.
 * Until `EnvironmentPickUpkeep` drops the choice on a fresh answer, or a fresh
 * answer names it again, the page holds rather than show another computer in
 * its place or say "<name> is no longer here."
 */
function heldForConfirmation(input: {
  readonly selection: SettingsHostSelection | null;
  readonly pick: EnvironmentPick;
  readonly membershipReady: boolean;
  readonly memberIds: readonly string[];
  readonly options: HostOptions;
}): boolean {
  const { selection, options } = input;
  const configuration = configurationOf(input.pick);
  if (
    selection === null ||
    configuration === null ||
    !leavesWithConfiguration(configuration) ||
    !input.membershipReady
  )
    return false;
  const leftAccount =
    options.listsResolved &&
    !options.listsFailed &&
    findHostOption(options.hosts, selection.hostId) === null;
  return !input.memberIds.includes(selection.hostId) || leftAccount;
}

/**
 * Main's lists while the choice is held: no computer to show, waiting on the
 * list's answer, or the list's failure with its Retry once a read fails.
 */
function heldOptions(
  main: HostOptions,
  held: boolean,
  readFailed: boolean,
): HostOptions {
  if (!held) return main;
  return {
    ...main,
    hosts: NO_HOSTS,
    listsResolved: false,
    listsFailed: main.listsFailed || readFailed,
    isLoading: !readFailed,
  };
}

/** Main's lists: the members, and a wait while a named entry is pending. */
function settingsMainOptions(input: {
  readonly options: HostOptions;
  readonly members: readonly HostScopeOption[];
  readonly pendingHostId: string | null;
  readonly ready: boolean;
  readonly membershipState: "ready" | "loading" | "failed";
  readonly membershipReadFailed: boolean;
  readonly entryFailed: boolean;
  readonly retryLists: () => void;
}): HostOptions {
  const { options, pendingHostId } = input;
  return {
    ...options,
    hosts: pendingHostId === null ? input.members : NO_HOSTS,
    listsResolved:
      options.listsResolved && input.ready && pendingHostId === null,
    listsFailed:
      options.listsFailed ||
      input.membershipState === "failed" ||
      input.membershipReadFailed ||
      input.entryFailed,
    isLoading:
      options.isLoading ||
      input.membershipState === "loading" ||
      (pendingHostId !== null &&
        !input.entryFailed &&
        !input.membershipReadFailed),
    retryLists: input.retryLists,
  };
}

/**
 * The rows the Settings scope offers: while it shows the computer it waits on
 * from its account row, the environment's members with that row once, in its
 * own place or after them; otherwise main's.
 */
function settingsRowHosts(
  fromRow: HostScopeOption | null,
  members: readonly HostScopeOption[],
  mainHosts: readonly HostScopeOption[],
): readonly HostScopeOption[] {
  if (fromRow === null) return mainHosts;
  return findHostOption(members, fromRow.hostId) === null
    ? [...members, fromRow]
    : members.map((host) => (host.hostId === fromRow.hostId ? fromRow : host));
}

/**
 * The person's choice of computer inside the configuration: their newest act,
 * so a write that waited from before it (an Accept, a named open) does not
 * land over it.
 */
function chooseHost(
  pick: EnvironmentPick,
  host: SettingsHostSelection | null,
): void {
  useSettingsEnvironmentPickStore.getState().endFollows();
  useSettingsHostScopeStore.getState().selectHost(pick, host);
}

/**
 * The status retry the scope offers: main's entry retry, or for a computer
 * shown from its row after a refused read, that computer's status read again.
 * An outdated computer has none: reading it again cannot change its version.
 */
function settingsScopeRetry(
  demotion: "needs-update" | "refused" | null,
  rowRetry: () => void,
  entryRetry: (() => void) | null,
): (() => void) | null {
  if (demotion === null) return entryRetry;
  return demotion === "refused" ? rowRetry : null;
}

/**
 * The computer the Settings scope waits on and can already name: a pending
 * entry's, or the window's own while nothing is pinned, no environment was
 * picked and the default has not resolved. Only while main itself waits in
 * this render, by the entry's own outcome or the default this render knows: a
 * wait it ends (placed, abandoned, failed, defaulted) is never overridden,
 * even on the render before its write lands.
 */
function settingsWaitedHostId(input: {
  readonly mainWaiting: boolean;
  readonly entryUndecided: boolean;
  readonly defaultResolved: boolean;
  readonly pendingHostId: string | null;
  readonly pinned: boolean;
  readonly environmentPicked: boolean;
  readonly pick: EnvironmentPick;
  readonly activeHostId: string | null;
}): string | null {
  if (!input.mainWaiting) return null;
  if (input.pendingHostId !== null)
    return input.entryUndecided ? input.pendingHostId : null;
  if (input.pinned || input.environmentPicked || input.defaultResolved)
    return null;
  return input.pick.kind === "unresolved" ? input.activeHostId : null;
}

/**
 * Environment and Account pages never read through the Host picker: a pick
 * made under the Host group never changes what they show, and nothing on them
 * can re-point it - the setter is a no-op.
 *
 * Account pages follow the person, so they read through the window's own
 * host: the active host, and no host while the lists have not listed it,
 * never another computer in its place. Environment pages
 * read through the host the Environment dropdown names: a Local row's
 * computer. A team and Personal read the cloud instead (`PersonalPageFrame`).
 */
export const WINDOW_HOST_SELECTION: HostScopeSelection = {
  scopedHostId: null,
  setScopedHostId: noScopedHostWrite,
  defaultsToFirstHost: false,
};

function noScopedHostWrite(): void {
  return undefined;
}

export function usePersonalHostScope(): HostScope {
  return usePersonalScope(false);
}

/**
 * {@link usePersonalHostScope} for a computer's own page, which never reads
 * Traycer cloud: on a window the cloud serves, with no
 * Local pick, it reads the first computer listed rather than none.
 */
export function usePersonalComputerScope(): HostScope {
  return usePersonalScope(useServedByCloud());
}

function usePersonalScope(defaultsToFirstHost: boolean): HostScope {
  const pick = useEnvironmentPick();
  const localHostId = pick.kind === "local" ? pick.hostId : null;
  const selection = useMemo(
    (): HostScopeSelection => ({
      scopedHostId: localHostId,
      setScopedHostId: noScopedHostWrite,
      defaultsToFirstHost,
    }),
    [localHostId, defaultsToFirstHost],
  );
  return useHostScopeFor(selection);
}

/** One named computer, for a surface nothing on it can re-point. */
export function useNamedHostScope(hostId: string): HostScope {
  const selection = useMemo(
    (): HostScopeSelection => ({
      scopedHostId: hostId,
      setScopedHostId: noScopedHostWrite,
      defaultsToFirstHost: false,
    }),
    [hostId],
  );
  return useHostScopeFor(selection);
}

/** The window's own host, for Account pages. */
export function useAccountHostScope(): HostScope {
  return useHostScopeFor(WINDOW_HOST_SELECTION);
}

/**
 * The host model itself, over whichever selection the caller owns. Splitting
 * this out from `useHostScope` was the whole change: the rules that make a
 * scope safe — `resolveScopedHost`'s refusal to silently retarget a vanished
 * pick, `transientClientEntry`'s `connectable` gate, `deriveHostScopeStatus` —
 * are properties of reading somebody else's host, not properties of Settings.
 * A second surface that re-derived them would eventually re-derive one of them
 * wrongly.
 */
export function useHostScopeFor(selection: HostScopeSelection): HostScope {
  const options = useHostOptions();
  return useHostScopeWithOptions(
    selection,
    options,
    offeredHostReader(options, options.hosts),
  );
}

/** {@link hostReadsAway} for the scope's host, reading its lease. */
function useListedAway(host: HostScopeOption | null): boolean {
  const lease = useHostLease(host === null ? null : host.hostId);
  return host !== null && hostReadsAway(host, lease);
}

function useHostScopeWithOptions(
  selection: HostScopeSelection,
  options: HostOptions,
  readHostAtDispatch: HostScope["readHostAtDispatch"],
): HostScope {
  const ambientClient = useHostClient();
  const runnerHost = useRunnerHost();
  const { hosts, listsResolved, listsFailed, nowMs } = options;

  const { setScopedHostId, defaultsToFirstHost } = selection;
  const pageHostId = useSettingsDefaultHostId(null);
  // The scope's active host is the computer that SERVES, not the authority's
  // pick: it is the unpicked default, the host the scope follows and the one
  // its "Viewing" and "Back to" name. While Traycer cloud serves it is none.
  const activeHostId = useEffectiveHostId();
  const scopedHostId = selection.scopedHostId ?? pageHostId;
  const { makeActive, isActivating } = useMakeActiveHost(hosts);

  // Still loading is not the same as gone, and a list that FAILED cannot prove
  // a host was removed. Both rules — and the reason the `vanished` verdict is
  // never allowed to resolve silently to the active host — live in
  // `resolveScopedHost`, where a test can reach them.
  const resolved = useMemo(
    () =>
      resolveScopedHost({
        hosts,
        scopedHostId,
        activeHostId,
        listsResolved,
        listsFailed,
        defaultsToFirstHost,
      }),
    [
      hosts,
      scopedHostId,
      activeHostId,
      listsResolved,
      listsFailed,
      defaultsToFirstHost,
    ],
  );

  const host = resolved.host;
  // Following hands the scope the ambient client, which addresses the
  // computer that SERVES. So a scope follows only the host that serves, never
  // the authority's pick while another computer serves in its place: that
  // would read and write one computer under the other's name.
  const isFollowing =
    resolved.vanishedHostId === null &&
    host !== null &&
    host.hostId === activeHostId;

  // Gated on `connectable`, not on the entry's mere existence: an unavailable
  // entry can still carry a stale URL, so keying on the entry built a
  // live-looking client for a host the status machine was about to call `unreachable`.
  // The rule itself lives in `transientClientEntry`, where a test can reach it.
  // No client is built for an away computer, so nothing here dials it.
  const listedOffline = useListedAway(host);
  const overrideEntry = useMemo(
    () => transientClientEntry(listedOffline ? null : host, isFollowing),
    [isFollowing, host, listedOffline],
  );
  const overrideClient = useHostClientFor(overrideEntry);

  // The transient client is built SYNCHRONOUSLY (`createRequester` is a Proxy),
  // so for a connectable host the only reason one comes back null is a missing
  // request context or unbound user. That is a credential gap, not a connection
  // in progress, and it must not render as a spinner that can never resolve.
  const hasRequestAuthority = useRequestContextUserId(ambientClient) !== null;

  const status = deriveHostScopeStatus({
    isFollowing,
    host,
    vanishedHostId: resolved.vanishedHostId,
    overrideClient,
    hasRequestAuthority,
    listsResolved,
    listedOffline,
  });

  // `overrideClient` is null for `connecting`, `unreachable` and `vanished`
  // — guaranteed by the `connectable` gate on `overrideEntry` above, not by
  // hope — so only the `following` branch may swap in the ambient client.
  // Any other branch handing back `ambientClient` would be the exact
  // substitution this status enum exists to make impossible.
  const scopedClient = status === "following" ? ambientClient : overrideClient;
  const resolvedClient = isHostScopeUsable(status) ? scopedClient : null;

  // The local-maintenance fallback wrap, HERE and nowhere else: this is the
  // one point where every scope consumer's client is decided, so decorating
  // here is what guarantees the page's queries and mutations ride the
  // fallback — including the `following` state, whose binding names no host
  // and whose own `createRequesterForHostId` resolution would fall through
  // any decoration applied a level up. Fail-closed gates: this machine's
  // local host only (`isLocalMachine ?? false` is the row's own fail-closed
  // read), and only where a `hostManagement` bridge exists (never in a
  // browser shell, never for a remote scope).
  const fallbackHostId =
    host !== null && host.isLocalMachine ? host.hostId : null;
  const hostManagement = runnerHost.hostManagement;
  const client = useMemo(() => {
    if (
      resolvedClient === null ||
      fallbackHostId === null ||
      hostManagement === null
    ) {
      return resolvedClient;
    }
    return createLocalMaintenanceFallbackClient({
      client: resolvedClient,
      localHostId: fallbackHostId,
      management: hostManagement,
    });
  }, [resolvedClient, fallbackHostId, hostManagement]);

  return {
    hosts,
    readHostAtDispatch,
    host,
    hostId: host?.hostId ?? null,
    // A vanished pick is a host nothing lists any more: nothing names it.
    hostLabel:
      host?.name ??
      (resolved.vanishedHostId === null ? "No host" : UNNAMED_HOST_LABEL),
    vanishedHostId: resolved.vanishedHostId,
    vanishedSelection: null,
    returnToActive: () => setScopedHostId(null),
    readOnly: setScopedHostId === noScopedHostWrite,
    activeHostId,
    activeHost: findHostOption(hosts, activeHostId),
    isViewingActive: isFollowing,
    status,
    client,
    localMaintenanceFallback: client !== null && client !== resolvedClient,
    setHostId: setScopedHostId,
    makeActive,
    isActivating,
    isLoading: options.isLoading,
    listsFailed,
    retryLists: options.retryLists,
    accountHasRegisteredHost: false,
    retryEntryStatus: null,
    nowMs,
  };
}

/**
 * The activation in flight, per authority: ONE `authority.activate` at a time
 * for the whole window, whichever surface asked (R1-A2).
 *
 * It lives here, at module level, and not in the hook, because the hook's
 * callers come and go while a write is still running: the account menu's Host
 * section unmounts the moment a pick closes the menu, and Settings holds an
 * instance of its own. A latch per mounted hook was a latch per surface, so a
 * reopened menu - or Settings beside it - sent a second write before the first
 * settled. Keyed by the authority so a window's writes share it and nothing
 * else does. The entry is set synchronously before the write goes out (two
 * picks in one React batch still see it) and cleared when the write settles;
 * `requestActivate` never rejects, so it always does.
 */
interface PendingActivation {
  readonly hostId: string;
  readonly notice: ActivationWakeNotice | null;
}

const pendingActivations = new WeakMap<
  SelectionAuthorityClient,
  PendingActivation
>();

function activeActivationHost(
  authority: SelectionAuthorityClient,
): string | null {
  const pending = pendingActivations.get(authority);
  return pending === undefined || pending.notice?.current() === false
    ? null
    : pending.hostId;
}
const pendingActivationListeners = new Set<() => void>();

function notifyPendingActivation(): void {
  for (const listener of Array.from(pendingActivationListeners)) listener();
}

function subscribePendingActivation(listener: () => void): () => void {
  pendingActivationListeners.add(listener);
  return () => {
    pendingActivationListeners.delete(listener);
  };
}

/**
 * Settings' Activate, as a hook of its own so the account menu's Host section
 * (the one other place a person switches the window's host) calls the SAME
 * write, guard, refusal toasts and analytics, rather than a second copy.
 * `activatingHostId` is the write in flight from ANY surface, so every caller
 * can hold its controls while one is running.
 */
export type ActivationOutcome = "saved" | "declined" | "reported";

interface ActivationWakeNotice {
  readonly current: () => boolean;
  readonly report: (show: () => void) => void;
}

export function useMakeActiveHost(hosts: readonly HostScopeOption[]): {
  readonly makeActive: (hostId: string) => Promise<boolean>;
  readonly makeActiveWithWakeNotice: (
    option: HostScopeOption,
    report: (show: () => void) => void,
    current: () => boolean,
  ) => Promise<ActivationOutcome>;
  readonly isActivating: boolean;
  readonly activatingHostId: string | null;
} {
  const authority = useRunnerHost().selectionAuthority;
  const hostClient = useHostClient();
  const { mutateAsync: probeLocalHost } = useHostMutation<
    HostRpcRegistry,
    "host.identity.get",
    unknown,
    HostScopeOption
  >({
    client: (option) =>
      option.entry === null ? null : hostClient.createRequester(option.entry),
    method: "host.identity.get",
    mapVariables: () => ({}),
    options: {
      mutationKey: hostMaintenanceMutationKeys.identityGet(),
      retry: false,
    },
  });
  const activatingHostId = useSyncExternalStore(
    subscribePendingActivation,
    () => activeActivationHost(authority),
  );
  const activate = useCallback(
    async (
      hostId: string,
      option: HostScopeOption | null,
      notice: ActivationWakeNotice | null,
    ): Promise<ActivationOutcome> => {
      if (
        notice?.current() === false ||
        activeActivationHost(authority) !== null
      )
        return "declined";
      // Defence for every caller, not only the Overview that hides the
      // button: a management-only row is never made the window's host.
      if (option !== null && !hostOptionCanActivate(option)) {
        appLogger.debug("[host-scope] activate refused: management-only host", {
          hostId,
        });
        return "declined";
      }
      const pending = { hostId, notice };
      pendingActivations.set(authority, pending);
      notifyPendingActivation();
      try {
        if (
          notice === null &&
          option?.connectable &&
          option.entry?.kind === "local"
        ) {
          return await requestLocalHostActivation(
            authority,
            hostClient,
            option,
            probeLocalHost,
          );
        }
        return await requestActivation(authority, hostId, option, notice);
      } finally {
        if (pendingActivations.get(authority) === pending) {
          pendingActivations.delete(authority);
          notifyPendingActivation();
        }
      }
    },
    [authority, hostClient, probeLocalHost],
  );
  const makeActive = useCallback(
    async (hostId: string) =>
      (await activate(hostId, findHostOption(hosts, hostId), null)) === "saved",
    [activate, hosts],
  );
  const makeActiveWithWakeNotice = useCallback(
    (
      option: HostScopeOption,
      report: (show: () => void) => void,
      current: () => boolean,
    ) => activate(option.hostId, option, { current, report }),
    [activate],
  );
  return {
    makeActive,
    makeActiveWithWakeNotice,
    isActivating: activatingHostId !== null,
    activatingHostId,
  };
}

/**
 * An explicit local pick must ask the local door even when its old lease is
 * dead. Persisting preference alone can keep a ready remote host serving, so
 * the effective-host streams never try this computer and never explain its
 * admission refusal. This one read uses the existing request authority and
 * grant adapter; automatic selection and background work do not call it.
 */
async function requestLocalHostActivation(
  authority: SelectionAuthorityClient,
  client: HostClient<HostRpcRegistry>,
  option: HostScopeOption,
  probe: (option: HostScopeOption) => Promise<HostIdentityGetResponse>,
): Promise<ActivationOutcome> {
  const context = client.getRequestContext();
  if (context === null || option.entry === null) return "declined";
  try {
    await probe(option);
  } catch {
    // A different account must not inherit this account's refusal or pick.
    if (context.abortSignal.aborted || client.getRequestContext() !== context)
      return "declined";
    showLocalHostActivationFailure(option.hostId, option.name, () => {
      if (
        !context.abortSignal.aborted &&
        client.getRequestContext() === context
      )
        useSignOutConfirmStore.getState().setOpen(true);
    });
    return "reported";
  }
  if (context.abortSignal.aborted || client.getRequestContext() !== context)
    return "declined";
  return requestActivation(authority, option.hostId, option, null);
}

function showLocalHostActivationFailure(
  hostId: string,
  hostName: string,
  switchAccount: () => void,
): void {
  const doorState = hostDoorStateFor(hostId)?.kind;
  if (doorState === "not-a-member") {
    toast.error(TEAM_MEMBERSHIP_REQUIRED_MESSAGE, {
      action: {
        label: "Switch account",
        onClick: switchAccount,
      },
    });
    return;
  }
  if (doorState === "token-unavailable" || doorState === "token-expired") {
    toast.error(DOOR_STATE_TITLES[doorState]);
    return;
  }
  toast.error(activateRefusalMessage("unrecognized", hostName));
}

/**
 * The Activate write, with its refusal arms rendered (F14/D13).
 *
 * Exported for its own test: this IS the "only Settings writes preferred"
 * acceptance seam, and reaching it through `useHostScopeFor` would mean
 * standing up the whole Settings provider tree to observe one call and one
 * toast - the panels' own tests mock this module wholesale for exactly that
 * reason. `makeActive` is the one-line wiring that calls it.
 *
 * `ok: true` resolves only after the authority validated, persisted, and
 * re-derived, so the analytics event below is fired against a preference that
 * actually landed - and it is the ONLY `HostSelected` in the app now. A
 * recognized refusal says what the user can do about it. `unrecognized`
 * covers a failed call or an unreadable answer: the choice may already have
 * persisted, so its words make no claim about which machine is active.
 *
 * Deliberately not refused by the authority, and therefore never toasted
 * here: a registered host that is currently OFFLINE. Preferred is intent, not
 * liveness (D1/D5) - derivation serves a fallback until it returns.
 */
export async function requestActivate(
  authority: SelectionAuthorityClient,
  hostId: string,
  option: HostScopeOption | null,
): Promise<boolean> {
  return (await requestActivation(authority, hostId, option, null)) === "saved";
}

async function requestActivation(
  authority: SelectionAuthorityClient,
  hostId: string,
  option: HostScopeOption | null,
  notice: ActivationWakeNotice | null,
): Promise<ActivationOutcome> {
  const current = notice === null ? () => true : notice.current;
  if (!current()) return "declined";
  noteDialInitiator(hostId, "explicit-open");
  let result: ActivateResult;
  try {
    result = await authority.activate(hostId);
  } catch (error: unknown) {
    if (!current()) return "declined";
    // Like an unreadable answer, a failed call leaves the outcome unknown.
    // `unrecognized` makes no claim about which machine is active.
    appLogger.warn("[host-scope] activate request failed", {
      hostId,
      error: loggableIpcError(error),
    });
    toast.error(
      activateRefusalMessage("unrecognized", option?.name ?? "that machine"),
    );
    return "reported";
  }
  if (!current()) return "declined";
  if (result.ok) {
    // Preferred is intent, not liveness: a sleeping sandbox is now preferred,
    // so it is woken, and derivation serves a fallback until it is up.
    if (option !== null) {
      if (notice === null) wakeSandboxOnPick(option, null);
      else wakeSandboxOnPickWithNotice(option, notice.report, notice.current);
    }
    Analytics.getInstance().track(AnalyticsEvent.HostSelected, {
      source: "direct_ui",
      host_kind: option?.isLocalMachine === true ? "local" : "remote",
    });
    return "saved";
  }
  toast.error(
    activateRefusalMessage(result.reason, option?.name ?? "that machine"),
  );
  return "reported";
}

/**
 * One line of copy per refusal arm, as a total map over the CONTRACT's union
 * rather than a hand-written copy of it.
 *
 * A `Record` keyed on `ActivateRefusalReason` is the census: the day the
 * contract grows another arm, this object fails to compile with the missing
 * key named, instead of silently routing a new refusal into the generic
 * fallback and telling the user nothing about a reason the engine took the
 * trouble to distinguish. That is exactly how `persist-failed` arrived.
 */
const ACTIVATE_REFUSAL_COPY: Record<
  ActivateRefusalReason,
  (label: string) => string
> = {
  "unknown-host": () =>
    "It's gone from your account. The previous machine stays active.",
  incompatible: () => "Update the app to use this machine.",
  "team-host": () => TEAM_HOST_ACTIVATE_REASON,
  "not-attached": () => "Try again in a moment.",
  // Nothing moved: the preference was refused BEFORE any state changed and no
  // event fired, so the same Activate is safe to retry verbatim - which is why
  // this says "try again" and not "it may or may not have applied".
  "persist-failed": () =>
    "The choice didn't stick — the previous machine stays active. Try again.",
  // A failed call or an unreadable answer leaves the outcome unknown, so
  // this makes no claim about which machine is active.
  unrecognized: (label) =>
    `Couldn't confirm ${label} as the app's machine. Check which machine is active, then try again.`,
};

function activateRefusalMessage(
  reason: ActivateRefusalReason,
  label: string,
): string {
  return ACTIVATE_REFUSAL_COPY[reason](label);
}

/** A Local pick needs no membership; an unresolved pick cannot claim its result. */
function settingsMembershipState(
  pick: EnvironmentPick,
  state: "ready" | "loading" | "failed",
): "ready" | "loading" | "failed" {
  if (pick.kind === "local") return "ready";
  if (pick.kind === "unresolved") return "loading";
  return state;
}
