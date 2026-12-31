import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useAwaitsFirstListing } from "@/hooks/host/use-host-discovery-concluded";
import {
  readLiveSettingsOwnHostId,
  useSettingsDefaultHostId,
  useSettingsEnvironmentDefaultHost,
} from "@/components/settings/settings-default-host";
import { useMemo, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientFor } from "@/hooks/host/use-host-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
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
import {
  useHostsRunningConfiguration,
  type LiveConfigurationMembership,
} from "@/components/settings/environment/use-hosts-running-configuration";
import { useSettingsHostEntry } from "@/components/settings/host-scope/use-settings-host-entry";
import {
  configurationOf,
  environmentPickValue,
  leavesWithConfiguration,
  UNRESOLVED_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  currentConfirmedMove,
  hostWhileMembershipLoads,
  resolveEnvironmentDefaultHostId,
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
  unlistedHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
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
  /** Drop an explicit pick and return to this surface's default. */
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
  /** True when the administered computer serves the app. */
  readonly isViewingActive: boolean;
  readonly status: HostScopeStatus;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** A view picker records a recent choice only when its owner returns true. */
  readonly setHostId: (hostId: string) => boolean | void;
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
  /** This machine's host controller state, when backed by `HostOptions`. */
  readonly localHost?: HostOptions["localHost"];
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
  /**
   * The saved Personal computer is listed by Personal and awaits its own
   * status read (or retries a failed one): keep verified members selectable
   * without marking or auto-picking another row in its place.
   */
  readonly waitingPersonalHost: boolean;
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
function normalizeOwnComputerHosts(
  hosts: readonly HostScopeOption[],
  ownHostId: string | null,
): readonly HostScopeOption[] {
  if (ownHostId === null) return hosts;
  const needsOwnLocal = hosts.some(
    (host) =>
      (host.hostId === ownHostId && !host.isLocalMachine) ||
      (host.hostId !== ownHostId && host.isLocalMachine),
  );
  if (!needsOwnLocal) return hosts;
  return hosts.map((host) => {
    const shouldBeLocal = host.hostId === ownHostId;
    return host.isLocalMachine === shouldBeLocal
      ? host
      : { ...host, isLocalMachine: shouldBeLocal };
  });
}

function normalizeOwnComputerOptions(
  rawOptions: HostOptions,
  ownHostId: string | null,
  followsOwnTarget: boolean,
): HostOptions {
  return {
    ...rawOptions,
    hosts: normalizeOwnComputerHosts(rawOptions.hosts, ownHostId),
    readHosts: () => {
      const liveHosts = rawOptions.readHosts();
      if (!followsOwnTarget) return liveHosts;
      const liveOwnHostId = readLiveSettingsOwnHostId({
        hosts: liveHosts,
        isLoading: rawOptions.isLoading,
        listsFailed: rawOptions.listsFailed,
        localHost: rawOptions.localHost,
      });
      return normalizeOwnComputerHosts(liveHosts, liveOwnHostId);
    },
  };
}

function useSettingsHostOptions(): {
  readonly options: HostOptions;
  readonly servingHostId: string | null;
  readonly environmentHostId: string | null;
  readonly isOwnComputer: boolean;
} {
  const rawOptions = useHostOptions();
  const servingHostId = useEffectiveHostId();
  const {
    hostId: environmentHostId,
    isOwnComputer,
    followsOwnTarget,
  } = useSettingsEnvironmentDefaultHost(rawOptions, servingHostId);
  const ownHostId = isOwnComputer ? environmentHostId : null;
  const allowOwnTarget = followsOwnTarget !== false;
  const options = useMemo(
    () => normalizeOwnComputerOptions(rawOptions, ownHostId, allowOwnTarget),
    [allowOwnTarget, ownHostId, rawOptions],
  );
  return { options, servingHostId, environmentHostId, isOwnComputer };
}

export function useHostScope(): SettingsHostScope {
  const { options, servingHostId, environmentHostId } =
    useSettingsHostOptions();
  const targetHostId = useSelectionAuthorityStore((s) => s.targetHostId);
  const rawPick = useEnvironmentPick();
  const pendingHostId = useSettingsHostScopeStore((s) => s.pendingHostId);
  const pendingAct = useSettingsHostScopeStore((s) => s.pendingAct);
  const explicitPick = useSettingsEnvironmentPickStore((s) => s.pick);
  const defaultPick = useSettingsEnvironmentPickStore((s) => s.defaultPick);
  const defaultHostId = useSettingsEnvironmentPickStore((s) => s.defaultHostId);
  const defaultHostIsOwn = useSettingsEnvironmentPickStore(
    (s) => s.defaultHostIsOwn,
  );
  const environmentPicked = explicitPick !== null;
  const pick =
    !environmentPicked &&
    defaultHostIsOwn &&
    defaultHostId !== environmentHostId
      ? UNRESOLVED_PICK
      : rawPick;
  const editing = useSettingsHostScopeStore((s) => s.editing);
  const savedSelection = useSettingsHostScopeStore(
    (s) => s.hostByEnvironment[s.editing ?? environmentPickValue(pick)] ?? null,
  );
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const entry = useSettingsHostEntry();
  const configuration = configurationOf(pick);
  const membership = useHostsRunningConfiguration(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const membershipState = settingsMembershipState(pick, membership.state);
  const ready = membershipState === "ready";
  const confirmedHostId = useSettingsEnvironmentPickStore(
    (state) => currentConfirmedMove(state)?.hostId,
  );
  const arrivingHostId = useSettingsEnvironmentPickStore(
    hostWhileMembershipLoads,
  );
  // The serving host and its binding have already answered. Use that row
  // while the destination list loads. Dispatch still checks live membership.
  const members = useMemo(() => {
    if (membershipState === "loading") {
      if (!arrivingHostId) return [];
      const row = findHostOption(options.hosts, arrivingHostId);
      const others = options.hosts.filter(
        (host) =>
          host.hostId !== arrivingHostId &&
          membership.hosts.some((member) => member.hostId === host.hostId),
      );
      if (row) return [row, ...others];
      if (savedSelection?.hostId !== arrivingHostId) return others;
      return [
        unlistedHostOption(arrivingHostId, savedSelection.name, {
          listsResolved: false,
          listsFailed: false,
          isLoading: true,
        }),
        ...others,
      ];
    }
    if (!ready) return [];
    const memberIds = new Set(
      pick.kind === "local"
        ? [pick.hostId]
        : membership.hosts.map((host) => host.hostId),
    );
    return options.hosts.filter((host) => memberIds.has(host.hostId));
  }, [
    ready,
    pick,
    membershipState,
    membership.hosts,
    options.hosts,
    savedSelection,
    arrivingHostId,
  ]);
  const { selection, waitingPersonalHost } = displayedHostSelection({
    pick,
    selection: savedSelection,
    editing,
    pendingHostId,
    confirmedHostId,
    membership,
    placedOutsidePersonal: entry.placedOutsidePersonal,
    memberCount: members.length,
  });
  const held = heldForConfirmation({
    selection: editing === null ? selection : null,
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
  const mainOptions = personalWaitOptions(
    heldOptions(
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
    ),
    waitingPersonalHost !== null,
  );
  const waited = findHostOption(
    options.hosts,
    settingsWaitedHostId({
      mainWaiting: mainOptions.isLoading && !mainOptions.listsFailed,
      entryUndecided: entry.undecided,
      defaultResolved: entry.defaultResolved,
      pendingHostId,
      waitingPersonalHost,
      pinned: selection !== null,
      environmentPicked,
      pick,
      activeHostId: environmentHostId,
    }),
  );
  const { fromRow, retryEntryStatus } = useSettingsHostRow(
    waited,
    options.nowMs,
    entry.retryStatus,
  );
  const hosts = settingsRowHosts(fromRow, members, mainOptions.hosts);
  // Personal's list names this computer and its own status read failed:
  // choosing it shows it from its account row, as its saved choice does. A
  // pending entry's request is never displaced by such a choice.
  const unreadListed =
    pendingHostId === null && pick.kind === "personal"
      ? findHostOption(options.hosts, membership.unreadListedHostId)
      : null;
  const liveHost = offeredHostReader(
    options,
    unreadListed === null ? members : [...members, unreadListed],
    viewerGeneration,
  );
  const renderedConfiguration = formatSettingsPickerConfiguration(
    explicitPick,
    defaultPick,
    defaultHostId,
    resolveEnvironmentDefaultHostId(
      defaultHostIsOwn,
      servingHostId,
      targetHostId,
    ),
  );
  const readHostAtDispatch = (hostId: string): HostScopeOption | null => {
    const store = useSettingsHostScopeStore.getState();
    if (
      renderedConfiguration !== settingsPickerConfiguration() ||
      store.pendingHostId !== pendingHostId ||
      store.pendingAct !== pendingAct ||
      store.hostByEnvironment[store.editing ?? environmentPickValue(pick)]
        ?.hostId !== savedSelection?.hostId
    )
      return null;
    const unreachableListed =
      hostId === unreadListed?.hostId &&
      membership.isUnreachableListedAtDispatch(hostId);
    if (
      hostId !== fromRow?.hostId &&
      !unreachableListed &&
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
          store.forget(environmentPickValue(pick), pendingHostId);
      }
      return false;
    }
    // A pending placement owns its row. A fallback row remains selectable.
    if (hostId === fromRow?.hostId && selection === savedSelection) return;
    const host = readHostAtDispatch(hostId);
    if (host === null) return false;
    chooseHost(pick, { hostId, name: host.name });
    return true;
  };
  const scope = useHostScopeWithOptions(
    {
      scopedHostId: resolveSettingsScopedHostId({
        fromRow,
        pick,
        selection,
        firstHostId: hosts.at(0)?.hostId ?? null,
      }),
      setScopedHostId,
      defaultsToFirstHost: pick.kind !== "local",
    },
    fromRow === null ? mainOptions : { ...options, hosts, retryLists },
    readHostAtDispatch,
    readsPageHost(pick, ready),
  );
  return {
    ...scope,
    readOnly: isSettingsScopeReadOnly(scope.readOnly, pick),
    retryEntryStatus,
    activeHost: findHostOption(options.hosts, servingHostId),
    vanishedSelection:
      scope.vanishedHostId !== null && selection !== null
        ? {
            name: selection.name,
            forget: () => {
              useSettingsEnvironmentPickStore.getState().endFollows();
              useSettingsHostScopeStore
                .getState()
                .forget(
                  editing ?? environmentPickValue(pick),
                  selection.hostId,
                );
            },
          }
        : null,
    shownFromRow: fromRow !== null,
    waitingPersonalHost: waitingPersonalHost !== null,
    ...accountFacts(options),
  };
}

function resolveSettingsScopedHostId(input: {
  readonly fromRow: HostScopeOption | null;
  readonly pick: EnvironmentPick;
  readonly selection: SettingsHostSelection | null;
  readonly firstHostId: string | null;
}): string | null {
  if (input.fromRow !== null) return input.fromRow.hostId;
  if (input.pick.kind === "local") return input.pick.hostId;
  return input.selection?.hostId ?? input.firstHostId;
}

// Follow Personal's default without overwriting a choice that can return.
// A confirmed move into Personal wins over a lagging source status.
function displayedHostSelection(input: {
  readonly pick: EnvironmentPick;
  readonly selection: SettingsHostSelection | null;
  readonly editing: string | null;
  readonly pendingHostId: string | null;
  readonly confirmedHostId: string | undefined;
  readonly membership: LiveConfigurationMembership;
  readonly placedOutsidePersonal: (hostId: string) => boolean;
  readonly memberCount: number;
}): {
  selection: SettingsHostSelection | null;
  waitingPersonalHost: string | null;
} {
  const { selection, membership } = input;
  if (
    selection !== null &&
    input.pick.kind === "personal" &&
    input.editing === null &&
    input.pendingHostId === null &&
    selection.hostId !== input.confirmedHostId &&
    membership.state === "ready" &&
    !membership.readFailed &&
    selection.hostId !== membership.unreadListedHostId &&
    !membership.hosts.some((host) => host.hostId === selection.hostId) &&
    input.placedOutsidePersonal(selection.hostId)
  ) {
    // If the only Personal row is unreachable, show Retry without letting
    // Hosts auto-select that row over the saved computer.
    return {
      selection: null,
      waitingPersonalHost:
        input.memberCount === 0 ? membership.unreadListedHostId : null,
    };
  }
  return {
    selection,
    waitingPersonalHost: unreadSavedPersonalHostId(
      input.pick,
      selection,
      membership.unreadListedHostId,
    ),
  };
}

function isSettingsScopeReadOnly(
  readOnly: boolean,
  pick: EnvironmentPick,
): boolean {
  return readOnly || pick.kind === "local";
}

function formatSettingsPickerConfiguration(
  pick: EnvironmentPick | null,
  defaultPick: EnvironmentPick,
  defaultHostId: string | null,
  servingHostId: string | null,
): string {
  return JSON.stringify([
    environmentPickValue(pick ?? defaultPick),
    pick === null ? [defaultHostId, servingHostId] : null,
  ]);
}

// Read the same window-local pick stores at the click edge, ahead of React's
// next render. An implicit configuration also belongs to its default host.
function settingsPickerConfiguration(): string {
  const { pick, defaultPick, defaultHostId, defaultHostIsOwn } =
    useSettingsEnvironmentPickStore.getState();
  const authority = useSelectionAuthorityStore.getState();
  return formatSettingsPickerConfiguration(
    pick,
    defaultPick,
    defaultHostId,
    resolveEnvironmentDefaultHostId(
      defaultHostIsOwn,
      servingComputerHostIdOf(authority),
      authority.targetHostId,
    ),
  );
}

/** The live inventory can withdraw a row but cannot expand the offered list. */
function offeredHostReader(
  options: HostOptions,
  offered: readonly HostScopeOption[],
  viewer: number,
): (hostId: string) => HostScopeOption | null {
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
 * A saved Personal computer may be missing from the filtered list only
 * because its own status is still unread. A real removal still offers Forget.
 */
function unreadSavedPersonalHostId(
  pick: EnvironmentPick,
  selection: SettingsHostSelection | null,
  unreadListedHostId: string | null,
): string | null {
  return pick.kind === "personal" &&
    selection !== null &&
    selection.hostId === unreadListedHostId
    ? selection.hostId
    : null;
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

/**
 * Main's lists while a saved Personal computer awaits its own status: keep
 * verified Personal members selectable while withholding a vanished verdict
 * for the unread saved computer.
 */
function personalWaitOptions(main: HostOptions, waiting: boolean): HostOptions {
  if (!waiting) return main;
  return {
    ...main,
    listsResolved: false,
    isLoading: main.isLoading || !main.listsFailed,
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
  // Use the pending editor's scope before endFollows retires the named entry.
  useSettingsHostScopeStore.getState().selectHost(pick, host);
  useSettingsEnvironmentPickStore.getState().endFollows();
}

// A failed read leaves the directory row visible, but it must not create a
// client. Mounting a live overview would immediately start the same read again.
function useSettingsHostRow(
  waited: HostScopeOption | null,
  nowMs: number,
  entryRetry: (() => void) | null,
): {
  readonly fromRow: HostScopeOption | null;
  readonly retryEntryStatus: (() => void) | null;
} {
  const waitedHostId = waited?.hostId ?? null;
  const refusal = useHostReadRefusal(waitedHostId);
  useHoldNobodySignedInSession(waitedHostId);
  const demotion = hostRowDemotion({
    host: waited,
    readRefused: refusal.refused,
    outdated: refusal.outdated,
  });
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
  return {
    fromRow,
    retryEntryStatus: settingsScopeRetry(
      demotion,
      refusal.retryStatus,
      entryRetry,
    ),
  };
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
 * entry's, the saved Personal computer awaiting status, or the window's
 * own while nothing is pinned, no environment was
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
  readonly waitingPersonalHost: string | null;
  readonly pinned: boolean;
  readonly environmentPicked: boolean;
  readonly pick: EnvironmentPick;
  readonly activeHostId: string | null;
}): string | null {
  if (!input.mainWaiting) return null;
  if (input.pendingHostId !== null)
    return input.entryUndecided ? input.pendingHostId : null;
  if (input.waitingPersonalHost !== null) return input.waitingPersonalHost;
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
  return useOfferedHostScope(selection, useSettingsHostOptions().options);
}

/** A Still local preview has no saved Settings entry of its own to retry. */
export function useStillLocalHostScope(
  selection: HostScopeSelection,
): SettingsHostScope {
  const { options } = useSettingsHostOptions();
  const { fromRow, retryEntryStatus } = useSettingsHostRow(
    findHostOption(options.hosts, selection.scopedHostId),
    options.nowMs,
    null,
  );
  const hosts = useMemo(
    () => settingsRowHosts(fromRow, options.hosts, options.hosts),
    [fromRow, options.hosts],
  );
  const scope = useOfferedHostScope(selection, { ...options, hosts });
  return {
    ...scope,
    retryEntryStatus,
    shownFromRow: fromRow !== null,
    waitingPersonalHost: false,
    ...accountFacts(options),
  };
}

function useOfferedHostScope(
  selection: HostScopeSelection,
  options: HostOptions,
): HostScope {
  const viewerGeneration = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  return useHostScopeWithOptions(
    selection,
    options,
    offeredHostReader(options, options.hosts, viewerGeneration),
    true,
  );
}

/** {@link hostReadsAway} for the scope's host, reading its lease. */
function useListedAway(host: HostScopeOption | null): boolean {
  const lease = useHostLease(host === null ? null : host.hostId);
  return host !== null && hostReadsAway(host, lease);
}

/**
 * Whether Settings' scope, with nothing chosen and no computer listed, reads
 * the page's own host. A configuration that answered names its own
 * computers: the window's computer, once it moved out, is not that page's
 * host, and pinned there it read as removed from the account with nothing on
 * the page leading away.
 */
function readsPageHost(pick: EnvironmentPick, ready: boolean): boolean {
  return pick.kind === "unresolved" || !ready;
}

/**
 * `pageHostDefault`: with nothing selected, the scope reads the Settings
 * page's own host (the computer that serves the app), else whatever
 * `resolveScopedHost` resolves with nothing pinned.
 */
function useHostScopeWithOptions(
  selection: HostScopeSelection,
  options: HostOptions,
  readHostAtDispatch: HostScope["readHostAtDispatch"],
  pageHostDefault: boolean,
): HostScope {
  const ambientClient = useHostClient();
  const { hosts, listsResolved, listsFailed, nowMs } = options;

  const { setScopedHostId, defaultsToFirstHost } = selection;
  const pageHostId = useSettingsDefaultHostId(null);
  const activeHostId = useEffectiveHostId();
  const scopedHostId =
    selection.scopedHostId ?? (pageHostDefault ? pageHostId : null);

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
  const awaitsFirstListing = useAwaitsFirstListing();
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
    awaitsFirstListing,
  });

  // `overrideClient` is null for `connecting`, `unreachable` and `vanished`
  // — guaranteed by the `connectable` gate on `overrideEntry` above, not by
  // hope — so only the `following` branch may swap in the ambient client.
  // Any other branch handing back `ambientClient` would be the exact
  // substitution this status enum exists to make impossible.
  const scopedClient = status === "following" ? ambientClient : overrideClient;
  const resolvedClient = isHostScopeUsable(status) ? scopedClient : null;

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
    client: resolvedClient,
    setHostId: setScopedHostId,
    isLoading: options.isLoading,
    listsFailed,
    retryLists: options.retryLists,
    accountHasRegisteredHost: false,
    retryEntryStatus: null,
    nowMs,
    localHost: options.localHost,
  };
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
