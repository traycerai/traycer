import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type {
  HostListItem,
  HostRegistryKind,
  HostSandboxState,
  HostUpdateState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostSandboxFacts,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  isSandboxFrozenInEffect,
  sandboxCapacityWait,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { EpicShareableTeam } from "@/stores/auth/auth-store";
import type { ServiceStatusSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  MINIMUM_HOST_VERSION,
  hostVersionNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  dialableHostEndpointFor,
  dialableEndpoint,
  hostEndpointDecision,
} from "@/lib/host/transport-key";
import {
  hostNameFromLabel,
  UNNAMED_HOST_LABEL,
} from "@/hooks/agent/use-host-reachability";
import {
  deriveHostHealth,
  hostRowHealth,
  offlineHostHealth,
  type HostHealth,
} from "@/components/settings/host-scope/host-health";

/**
 * ONE host, as every settings surface should see it.
 *
 * The app carries two host lists that do not have to agree:
 *
 *   - the **runtime directory** (`useHostDirectoryList`) — what this client
 *     can actually dial. It knows `websocketUrl`, so it alone decides whether
 *     a host can be administered at all.
 *   - the **cloud registry** (`useRegisteredHosts`) — what the ACCOUNT owns.
 *     It alone knows presence leases, platform, update state and policy.
 *
 * Every picker until now was built on exactly one of them, so each was blind
 * to a real class of host: directory-only pickers could not say whether a
 * machine was online, and a registry-only list would offer rows nothing could
 * connect to. This model is their UNION, keyed by `hostId`, with `connectable`
 * and `registered` recording which side each row came from — so a row that
 * exists in only one list renders honestly instead of being dropped or faked.
 */
export interface HostScopeOption {
  readonly movingFrom?: string | null;
  readonly hostId: string;
  /** Best available human name. Never a bare id unless nothing else exists. */
  readonly name: string;
  /** This client's own machine — the one whose service we can install/restart. */
  readonly isLocalMachine: boolean;
  /** Whether the authority currently resolves to this computer. */
  readonly isActive: boolean;
  /** In the runtime directory with a dialable URL — i.e. administrable. */
  readonly connectable: boolean;
  /**
   * This machine's own host is being installed or started right now (M5).
   *
   * A per-host fact, and it lives here beside `connectable` and `health` for
   * the same reason they do: every picker must answer "what is going on with
   * this machine" identically. It was briefly derived inside the row component
   * instead, which put a `useRunnerHost` read BELOW the boundary every picker
   * suite mocks — the pickers kept working in production and every one of
   * those suites threw, which is the shape of a fact living at the wrong
   * layer.
   *
   * Always false for a host that is not this machine: the mutation lane
   * belongs to the local host controller and says nothing about anyone else's.
   */
  readonly settingUp: boolean;
  /**
   * Why this machine's host is left alone, as the row's second line: main's
   * words for an ensure refused over a host a person started in a terminal
   * that does not answer, or `null`. Only ever this machine's, like
   * `settingUp`, and settled - never shown under a lane job in flight.
   */
  readonly terminalRunNote: string | null;
  /** Present in the account's host registry. */
  readonly registered: boolean;
  readonly platform: string | null;
  /** Version as last reported. `null` when nothing has reported one. */
  readonly version: string | null;
  readonly health: HostHealth;
  readonly updateState: HostUpdateState | null;
  /** The directory entry, when there is one — needed to build a client. */
  readonly entry: HostDirectoryEntry | null;
  /** The registry row, when there is one — needed for update policy writes. */
  readonly item: HostListItem | null;
  /**
   * The registry's kind (`personal`, `sandbox` or a team's `machine`), from
   * the registry row or, when only the directory has the host, from whether
   * its entry carries sandbox facts. `null` when neither says.
   */
  readonly kind: HostRegistryKind | null;
  /** The sandbox facts of a `kind: sandbox` row, else `null`. */
  readonly sandbox: HostScopeSandbox | null;
}

/**
 * What a sandbox row knows about its sandbox. `state` and `frozen` come with
 * the host list; `summary` is the control plane's row (`GET /api/sandboxes`),
 * which alone says whether the sandbox is `burst`, and is `null` until that
 * list has answered. A picker reads `null` as "might be the Automations host"
 * and leaves the row out (see `hostOptionPickerGroup`).
 */
export interface HostScopeSandbox {
  readonly state: HostSandboxState | null;
  /**
   * The registry's or directory entry's own state, which can see a pod wake
   * before the list row does; `null` with neither. `state` is the list row's
   * whenever the list's latest read stands.
   */
  readonly registryState: HostSandboxState | null;
  readonly frozen: boolean;
  readonly summary: SandboxSummary | null;
  /**
   * The state and frozen above came from the registry because the list's
   * latest read failed: the summary is older than they are, so what it says
   * of the lifecycle (a wait for capacity) is not current.
   */
  readonly lifecycleFromRegistry?: true;
  /** No host row matched, so even the lifecycle comes from a cached list. */
  readonly cachedListOnly?: true;
  /**
   * The registry, directory or control plane identifies this as a team
   * sandbox. Decides the card's team lines and whether a wake asks first.
   */
  readonly teamOwned: boolean;
  /** Absent ownership metadata cannot establish a personal sandbox. */
  readonly ownerKind: "user" | "team" | "unknown";
  /**
   * The name of the team that pays for a person's own sandbox, where the row
   * names one the app knows.
   */
  readonly payerTeamName?: string;
  /** The row names a paying team the person is no longer in. */
  readonly payerLost?: true;
}

export interface BuildHostScopeOptionsInput {
  readonly directory: readonly HostDirectoryEntry[];
  readonly registry: readonly HostListItem[];
  readonly localHostId: string | null;
  readonly activeHostId: string | null;
  /** Local service truth, used only for the local machine's row. */
  readonly localService: ServiceStatusSnapshot | undefined;
  /**
   * This machine's platform as the desktop shell reports it (`win32`), or
   * `null` outside the desktop. The local machine's row falls back to it when
   * its registry row names none, so its OS is still said.
   */
  readonly localPlatform: string | null;
  readonly hasLiveSession: (hostId: string) => boolean;
  /**
   * Every lease the selection authority has published, as the store holds
   * them. Looked up PER HOST below rather than taken as an already-resolved
   * value, because the lookup is the part that has been got wrong before:
   * a sealed probe degraded `useHostLease`'s `find(hostId)` to `leases[0]`
   * and survived, since every suite seeded exactly one lease and a wrong-host
   * answer was indistinguishable from a right one. Anything asserting against
   * this field owes a two-host arrangement.
   */
  readonly leases: readonly HostLeaseSnapshot[];
  /**
   * Whether the authority has attached at all. Threaded rather than inferred
   * from `leases.length === 0`, which cannot tell "not attached yet" from
   * "attached, and this account genuinely has no hosts" — and the two demand
   * opposite renderings.
   */
  readonly authorityAttached: boolean;
  /**
   * The local host controller's mutation lane is busy (install, start,
   * restart, update). Actor-agnostic by construction — the lane is the
   * controller's own, so this is true whether the desktop's launch reconciler,
   * the selection authority's ensure, or a user's Retry asked for it.
   */
  readonly localHostSettingUp: boolean;
  /** See `HostScopeOption.terminalRunNote`, for this machine. */
  readonly localHostTerminalRunNote: string | null;
  /**
   * The control plane's sandbox rows, or `null` until `GET /api/sandboxes`
   * has answered (or while it fails), which keeps every sandbox's `summary`
   * unknown rather than inventing "not burst".
   */
  readonly sandboxes: readonly SandboxSummary[] | null;
  /**
   * The list's latest read failed, so its rows are older than the registry's
   * answer: the registry then speaks for a sandbox's state and frozen, and the
   * rows keep only the facts the registry does not carry.
   */
  readonly sandboxListFailed: boolean;
  /**
   * The person's teams, which name the one that pays for a sandbox of theirs;
   * absent or `null` while they are not known.
   */
  readonly teams?: readonly EpicShareableTeam[] | null;
  readonly nowMs: number;
}

export function buildHostScopeOptions(
  input: BuildHostScopeOptionsInput,
): readonly HostScopeOption[] {
  const entries = new Map(input.directory.map((e) => [e.hostId, e]));
  const items = new Map(input.registry.map((i) => [i.hostId, i]));
  const leases = new Map(input.leases.map((l) => [l.hostId, l]));
  const sandboxes =
    input.sandboxes === null
      ? null
      : new Map(input.sandboxes.map((s) => [s.hostId, s]));
  const hostIds = [...new Set([...entries.keys(), ...items.keys()])];

  const options = hostIds.map((hostId): HostScopeOption => {
    const entry = entries.get(hostId) ?? null;
    const item = items.get(hostId) ?? null;
    const lease = leases.get(hostId) ?? null;
    const isLocalMachine = hostId === input.localHostId;
    const route = hostEndpointDecision(entry, input.hasLiveSession(hostId));
    const host: HostScopeOption = {
      hostId,
      name: resolveHostName(hostId, entry, item),
      isLocalMachine,
      isActive: hostId === input.activeHostId,
      connectable: dialableEndpoint(route) !== null,
      ...localLaneFacts(isLocalMachine, input),
      registered: item !== null,
      platform: item?.platform ?? (isLocalMachine ? input.localPlatform : null),
      version: item?.status.appVersion ?? entry?.version ?? null,
      health: deriveHostHealth({
        item,
        isLocalMachine,
        hasLiveSession: input.hasLiveSession(hostId),
        service: isLocalMachine ? input.localService : undefined,
        lease,
        authorityAttached: input.authorityAttached,
        nowMs: input.nowMs,
      }),
      updateState: item?.status.updateState ?? null,
      entry,
      item,
      ...sandboxFactsOf(entry, item, sandboxes?.get(hostId) ?? null, input),
    };
    return withComputerVersion(host, input.nowMs, route === "update-required");
  });
  const listed = new Set(hostIds);
  const unenrolled = (input.sandboxes ?? [])
    .filter(
      (summary) => !listed.has(summary.hostId) && summary.state !== "destroyed",
    )
    .map((summary) => unenrolledSandboxOption(summary, input));
  return [...options, ...unenrolled].sort(compareHostOptions);
}

// A below-floor version stops the transport before any handshake. A picker
// needs that verdict even when Settings never waits on a read. A registry
// report alone can explain the row, but does not authorize an update.
function withComputerVersion(
  host: HostScopeOption,
  nowMs: number,
  directoryNeedsUpdate: boolean,
): HostScopeOption {
  const { entry, item, health } = host;
  // The local controller can still be replacing the previous host.
  // Let its setup state and the lease speak for this computer.
  if (host.isLocalMachine || entry?.kind === "local" || host.sandbox !== null)
    return host;
  const tooOld =
    entry === null
      ? hostVersionNeedsUpdate(item?.status.appVersion, MINIMUM_HOST_VERSION)
      : directoryNeedsUpdate;
  if (!tooOld) return host;
  const remote =
    entry !== null && isRemoteHostDirectoryEntry(entry)
      ? entry.remoteStatus
      : null;
  const offline =
    (item?.status ?? remote)?.connectivity === "offline" &&
    (health.state === "unknown" || health.state === "update-required");
  return {
    ...host,
    health: offline
      ? offlineHostHealth(item, nowMs)
      : hostRowHealth({ demotion: "needs-update", health, item, nowMs }),
  };
}

/**
 * What the local host controller's lane says of a row: only ever about this
 * machine, so every other host is not setting up and carries no note.
 */
function localLaneFacts(
  isLocalMachine: boolean,
  input: BuildHostScopeOptionsInput,
): Pick<HostScopeOption, "settingUp" | "terminalRunNote"> {
  if (!isLocalMachine) return { settingUp: false, terminalRunNote: null };
  return {
    settingUp: input.localHostSettingUp,
    terminalRunNote: input.localHostTerminalRunNote,
  };
}

/**
 * A sandbox the control plane lists before any host row exists for it: its
 * guest has not enrolled yet (`creating`), or never will (`failed`, `lost`),
 * so authn has nothing to list. The host list shows it so the
 * person can see it and destroy it; with no entry and no registry row it is
 * management-only (see `hostOptionPickerGroup`), and once the guest enrols the
 * registry row takes this `hostId` over.
 */
function unenrolledSandboxOption(
  summary: SandboxSummary,
  input: BuildHostScopeOptionsInput,
): HostScopeOption {
  return {
    hostId: summary.hostId,
    name: hostNameFromLabel(summary.displayName, summary.hostId),
    isLocalMachine: false,
    isActive: summary.hostId === input.activeHostId,
    connectable: false,
    settingUp: false,
    terminalRunNote: null,
    registered: false,
    platform: null,
    version: null,
    health: deriveHostHealth({
      item: null,
      isLocalMachine: false,
      hasLiveSession: false,
      service: undefined,
      lease: null,
      authorityAttached: input.authorityAttached,
      nowMs: input.nowMs,
    }),
    updateState: null,
    entry: null,
    item: null,
    kind: "sandbox",
    sandbox: {
      state: summary.state,
      registryState: null,
      frozen: isSandboxFrozenInEffect(summary.state, summary.frozen),
      summary,
      ...(input.sandboxListFailed ? { cachedListOnly: true as const } : {}),
      ...payingTeam(summary, input.teams ?? null),
      ...sandboxOwnership(undefined, null, summary),
    },
  };
}

function payingTeam(
  summary: SandboxSummary | null,
  teams: readonly EpicShareableTeam[] | null,
): Pick<HostScopeSandbox, "payerTeamName" | "payerLost"> {
  const teamId = summary?.payerTeamId ?? null;
  if (teamId === null || teams === null) return {};
  const team = teams.find((entry) => entry.teamId === teamId);
  return team === undefined
    ? { payerLost: true }
    : { payerTeamName: team.slug };
}

/**
 * Whether this row is one `unenrolledSandboxOption` built: a listed sandbox
 * with no directory entry and no registry row. Destroying it removes the row,
 * so the overview hands Settings back to the active host rather than reading
 * the pick as vanished.
 */
export function isUnenrolledSandboxOption(host: HostScopeOption): boolean {
  return host.entry === null && !host.registered && host.sandbox !== null;
}

/**
 * The registry kind and sandbox facts of one row. The control plane's row is
 * the record: while its list's latest read stands, it speaks for the row's
 * state and frozen together, and the registry's answer (a projection of it,
 * and the only one a failed list leaves current) stands in only when the list
 * has no row or its latest read failed.
 */
function scopeSandboxRow(
  known: Pick<RemoteHostSandboxFacts, "state" | "frozen"> | null,
  summary: SandboxSummary | null,
  listFailed: boolean,
  payer: Pick<
    HostScopeSandbox,
    "ownerKind" | "teamOwned" | "payerTeamName" | "payerLost"
  >,
): HostScopeSandbox {
  const record = listFailed ? null : summary;
  const state = record === null ? (known?.state ?? null) : record.state;
  const frozen = record === null ? (known?.frozen ?? false) : record.frozen;
  return {
    state,
    registryState: known?.state ?? null,
    frozen: isSandboxFrozenInEffect(state, frozen),
    summary,
    ...(listFailed && summary !== null
      ? { lifecycleFromRegistry: true as const }
      : {}),
    ...payer,
  };
}

function sandboxFactsOf(
  entry: HostDirectoryEntry | null,
  item: HostListItem | null,
  summary: SandboxSummary | null,
  input: BuildHostScopeOptionsInput,
): Pick<HostScopeOption, "kind" | "sandbox"> {
  const entryFacts =
    entry !== null && isRemoteHostDirectoryEntry(entry) ? entry.sandbox : null;
  const kind = item === null ? kindOfEntryFacts(entryFacts) : item.kind;
  if (kind !== "sandbox") {
    return { kind, sandbox: null };
  }
  const known = knownSandboxFacts(entry, item);
  return {
    kind,
    sandbox: scopeSandboxRow(known, summary, input.sandboxListFailed, {
      ...payingTeam(summary, input.teams ?? null),
      ...sandboxOwnership(
        item?.owner?.kind ?? entry?.owner?.kind,
        entryFacts,
        summary,
      ),
    }),
  };
}

/**
 * The state of a row snapshot taken at one moment (the answer to a create)
 * set against the directory entry's later word: the entry's word, or the
 * snapshot's while it is still on its way to the destination the entry already
 * reads (`transitDestinationOf`) or once it has left a `creating` the entry
 * still reads, or the snapshot's when the entry has said nothing. The snapshot
 * is older than the entry by construction, so this is not the list's rule.
 */
export function sandboxStateOfSnapshotAgainstEntry(
  entryState: HostSandboxState | null,
  snapshot: SandboxSummary,
): HostSandboxState {
  if (entryState === null || sandboxCapacityWait(snapshot) !== null)
    return snapshot.state;
  // A sandbox is created once, so a row past `creating` is newer than an
  // entry still reading it and never moves the card backwards.
  if (entryState === "creating" && snapshot.state !== "creating") {
    return snapshot.state;
  }
  return transitDestinationOf(snapshot.state) === entryState
    ? snapshot.state
    : entryState;
}

/**
 * Where an in-flight server state lands, for the transitions the registry is
 * told the end of BEFORE the row gets there: the control plane revokes a
 * sandbox's credentials first, so the registry already reads `stopped` while
 * the stop is still running (or failed and waits for its retry). While the
 * registry reads exactly that destination and the control plane's row is
 * still in flight, the row's state is the true one; any other pairing keeps
 * the registry's word, so this never moves a card backwards.
 */
function transitDestinationOf(
  state: HostSandboxState,
): HostSandboxState | null {
  switch (state) {
    case "stopping":
      return "stopped";
    case "suspending":
      return "suspended";
    case "destroying":
      return "destroyed";
    default:
      return null;
  }
}

/**
 * Only team sandboxes can name a creator or wake payer. A keeper can appear
 * on personal sandboxes too, and older servers can omit all three.
 */
function sandboxOwnership(
  principalKind: "user" | "team" | undefined,
  entryFacts: RemoteHostSandboxFacts | null,
  summary: SandboxSummary | null,
): Pick<HostScopeSandbox, "ownerKind" | "teamOwned"> {
  const teamEvidence =
    entryFacts?.ownerTeamId ||
    entryFacts?.ownerTeamName ||
    summary?.createdBy ||
    summary?.wakePayer;
  const ownerKind = principalKind ?? (teamEvidence ? "team" : "unknown");
  return { ownerKind, teamOwned: ownerKind === "team" };
}

function kindOfEntryFacts(
  facts: RemoteHostSandboxFacts | null,
): HostRegistryKind | null {
  return facts === null ? null : "sandbox";
}

/**
 * The registry row's sandbox facts, else the directory entry's: what a host
 * row's `registryState` reads; `null` with neither.
 */
export function knownSandboxFacts(
  entry: HostDirectoryEntry | null,
  item: HostListItem | null,
): Pick<RemoteHostSandboxFacts, "state" | "frozen"> | null {
  const listed = item === null ? null : listedSandboxFacts(item);
  if (listed !== null) return listed;
  return entry !== null && isRemoteHostDirectoryEntry(entry)
    ? entry.sandbox
    : null;
}

/** The registry row's own sandbox facts, or `null` when it carried none. */
function listedSandboxFacts(
  item: HostListItem,
): Pick<RemoteHostSandboxFacts, "state" | "frozen"> | null {
  if (item.sandboxState === undefined || item.sandboxState === null) {
    return null;
  }
  return { state: item.sandboxState, frozen: item.sandboxFrozen === true };
}

/**
 * Can this row be administered over the host's own RPC right now?
 *
 * A directory entry with no websocket URL is a listing, not a route:
 * `buildDialableHostClient` returns null for it, so offering it as an
 * administrable target would produce a picker row that can never load.
 *
 * Dialability is half of that question, not a detail — so this now CALLS the
 * canonical rule (`dialableHostEndpointFor`, with the caller-subscribed
 * ready-session answer — the ambient form's cache read is a frozen answer in
 * a memoized model) instead of restating it. It used to
 * restate it as `status === "available"`, which was the same answer only for as
 * long as the two definitions happened to agree; they stopped agreeing when the
 * transport was taught that a failed liveness read still dials, and a
 * hand-copied predicate cannot be told that.
 *
 * The URL check matters on its own: `buildDialableHostClient` does not
 * re-check it, so a URL-only test handed back a live-looking client whose every
 * call hangs — the scope read `ready`, panels mounted, and the Add-host dialog
 * announced a machine as connected and ready to run agents.
 *
 * EXPORTED for `useConnectableHostIds`, which answers the same question of the
 * raw directory for a surface that must know the fleet's shape before it can
 * afford to mount `useHostOptions` (Sweep's host-picker gate). It calls THIS
 * rather than restating it, for exactly the reason the paragraph above gives:
 * a hand-copied dialability predicate is only right until the transport learns
 * something the copy cannot be told.
 */
export function isAdministrableRoute(
  entry: HostDirectoryEntry | null,
  hasLiveSession: boolean,
): boolean {
  return (
    entry !== null && dialableHostEndpointFor(entry, hasLiveSession) !== null
  );
}

/**
 * A name a person recognizes, in descending order of how deliberate it is:
 * the registry display name, then the directory label, then "the host"
 * (`UNNAMED_HOST_LABEL`) as a last resort - never the raw id, and never a
 * label that IS the id (`hostNameFromLabel`). Keys, selection and dedupe read
 * `hostId`, never this.
 *
 * This is the UNREACHABLE-host half of the naming rule. The host itself is the
 * master copy — `host.identity.get` answers `effectiveName`, and a surface with
 * a live route to the host reads that (see the Overview panel). What makes the
 * two halves agree is a settled host-side invariant rather than a coincidence:
 * `effectiveName` (`customName ?? hostLabel ?? systemName`, folded in ONE place)
 * is the value the presence heartbeat publishes, which is the value authn writes
 * to the registry's `displayName`. So a host named over RPC and the same host
 * named from this list are the same string, and this function is simply what is
 * left when there is no route to ask. It is also how the move sheet's callers
 * name this computer (`useThisComputer`), so the sheet and the picker always
 * agree.
 *
 * The local machine used to be special-cased here, preferring its directory
 * label. That existed because renaming wrote a local file the registry only
 * learned about at register/adopt time — it never learned about a rename at all,
 * so the registry name went stale for good and the fresher directory label was
 * the only honest answer. The comment that used to sit here claimed the registry
 * `displayName` "is what Edit name writes"; that path never existed. Now that the
 * heartbeat carries the name, the registry is kept fresh for every host, the two
 * sources agree, and the exception would only reintroduce a way for them not to.
 */
export function resolveHostName(
  hostId: string,
  entry: HostDirectoryEntry | null,
  item: HostListItem | null,
): string {
  const registryName = hostNameFromLabel(item?.displayName ?? null, hostId);
  if (registryName !== UNNAMED_HOST_LABEL) return registryName;
  return hostNameFromLabel(entry?.label ?? null, hostId);
}

/**
 * Keep this machine first, then sort by name. Changes in connectivity must
 * never move a row under the pointer while the registry is polling.
 */
function compareHostOptions(a: HostScopeOption, b: HostScopeOption): number {
  if (a.isLocalMachine !== b.isLocalMachine) return a.isLocalMachine ? -1 : 1;
  return a.name.localeCompare(b.name);
}

interface HostListStatus {
  readonly listsResolved: boolean;
  readonly listsFailed: boolean;
}

/** A directory snapshot can name this computer before the registry names the others. */
function missingHostState(
  lists: HostListStatus,
): "connecting" | "unknown" | "vanished" {
  if (!lists.listsResolved) return "connecting";
  return lists.listsFailed ? "unknown" : "vanished";
}

export interface ScopeResolution {
  readonly host: HostScopeOption | null;
  /** The id that was picked but is no longer listed. Only ever a real verdict. */
  readonly vanishedHostId: string | null;
}

/**
 * Turn an explicit pick (or its absence) into the host this surface administers.
 *
 * Resolution order matters, and the `vanished` branch is the load-bearing one.
 * An explicit pick that is no longer in the list must NOT quietly resolve to
 * the active host: that is a silent retarget of an administration surface, and
 * it is exactly how a destructive action ends up aimed at a machine the user
 * never chose. It resolves to nothing, and the caller is obliged to say so.
 *
 * Two conditions have to be true before that verdict may be spoken, and they
 * are different questions:
 *
 *   - both lists have ANSWERED (`listsResolved`) — still loading is not gone;
 *   - neither answered with an ERROR (`listsFailed`) — a failed source cannot
 *     testify that a host was removed. A directory failure hides every
 *     directory-only host and a registry failure hides every registry-only one,
 *     so the pinned host is missing from the union for a reason that has
 *     nothing to do with it.
 *
 * With nothing pinned the scope follows the active host, and no other computer
 * stands in for it: while the lists can still name an active host that is
 * missing, there is no host yet; once they have settled without it, there is
 * none, unless `defaultsToFirstHost`. Only a surface with its own host picker
 * passes that: a window's own host is the active host or nothing.
 *
 * Lives here rather than inside `useHostScope` for the same reason
 * `hostListReadiness` does: every panel suite mocks that hook wholesale, so a
 * rule written inside it is a rule no test can reach.
 */
export function resolveScopedHost(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly scopedHostId: string | null;
  readonly activeHostId: string | null;
  readonly listsResolved: boolean;
  readonly listsFailed: boolean;
  readonly defaultsToFirstHost: boolean;
}): ScopeResolution {
  if (input.scopedHostId !== null) {
    const picked = findHostOption(input.hosts, input.scopedHostId);
    if (picked !== null) return { host: picked, vanishedHostId: null };
    return {
      host: null,
      vanishedHostId:
        missingHostState(input) === "vanished" ? input.scopedHostId : null,
    };
  }
  const active = findHostOption(input.hosts, input.activeHostId);
  if (active !== null) return { host: active, vanishedHostId: null };
  const activeMayArrive =
    input.activeHostId !== null && missingHostState(input) !== "vanished";
  if (activeMayArrive || !input.defaultsToFirstHost) {
    return { host: null, vanishedHostId: null };
  }
  // Administer the first machine rather than render a pane the user cannot
  // act on. This is a default, not a fallback from a pick: nothing was
  // overridden, and the surface's own picker can change it.
  return { host: input.hosts[0] ?? null, vanishedHostId: null };
}

/**
 * The one rule for which directory entry a transient client may be built
 * from. `buildDialableHostClient` independently checks the canonical
 * transport predicate and authenticated request context, but panels read
 * `scope.client` before their gate renders (Notifications does). Withholding
 * a non-`connectable` entry here keeps those panels from mounting a client for
 * a route the scope already knows cannot be administered.
 *
 * `isFollowing` is not a refusal — the active host already has the ambient
 * client, and building a second one would duplicate its socket.
 *
 * Lives here rather than inline in `useHostScope` for the same reason every
 * other rule in this file does: panel suites mock the hook wholesale, so a
 * rule inside it is a rule no test can reach.
 */
export function transientClientEntry(
  host: HostScopeOption | null,
  isFollowing: boolean,
): HostDirectoryEntry | null {
  if (isFollowing || host === null || !host.connectable) return null;
  return host.entry;
}

/** Why a config surface is reading this computer's disk instead of a host RPC. */
export type LocalConfigFallbackReason = "host-stopped" | "host-outdated";

/**
 * Whether a config surface may honestly read the on-disk store through the
 * local CLI bridge instead of over the host's own RPC — and if so, why.
 *
 * One condition is non-negotiable: the row must be THIS machine
 * (`isLocalMachine`, an id identity — see `buildHostScopeOptions`). The store
 * the bridge reads is machine-OS-user-global, so for a local row it describes
 * exactly the host being named; for any remote row it would be the substitution
 * the whole scope model exists to prevent. A remote host that cannot answer has
 * no local truth to fall back to and must say so instead.
 *
 * Given that, two states make the RPC path unusable, and both must fall back or
 * a working page would go dark:
 *
 *   - **`host-stopped`** — no route to the process exists (`connectable`, the
 *     same dialability rule `deriveHostScopeStatus` turns into `unreachable`).
 *   - **`host-outdated`** — the process answered a handshake that did not carry
 *     the config methods. This one matters most during a fleet update: the app
 *     updates before the host it manages, and without this branch shell and
 *     diagnostics editing would disappear for exactly that window even though
 *     the on-disk store is right here and the host reads it on start.
 *
 * `methodsSupported` is deliberately the TRI-STATE answer.  `null` means no
 * handshake has completed yet — and the panel's own first RPC is what produces
 * one — so treating it as absent would abandon the RPC path before it was ever
 * tried, permanently, for a host that supports everything.
 */
export function localConfigFallbackReason(
  host: HostScopeOption | null,
  methodsSupported: boolean | null,
): LocalConfigFallbackReason | null {
  if (host === null || !host.isLocalMachine) return null;
  if (!host.connectable) return "host-stopped";
  if (methodsSupported === false) return "host-outdated";
  return null;
}

export function findHostOption(
  options: readonly HostScopeOption[],
  hostId: string | null,
): HostScopeOption | null {
  if (hostId === null) return null;
  return options.find((option) => option.hostId === hostId) ?? null;
}

/**
 * A short platform word for the identity line ("macOS", "Linux", "Windows").
 * The registry reports raw Node platform triples like `darwin-arm64`, which
 * name the build target rather than the machine and read as debug output in
 * an identity line. The architecture is kept as a separate detail rather than
 * discarded — it matters when picking an install — but it stops leading.
 */
export function formatPlatform(platform: string | null): string | null {
  if (platform === null || platform.length === 0) return null;
  const [os] = platform.split("-");
  switch (os) {
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    case "win32":
      return "Windows";
    default:
      return platform;
  }
}

/** The architecture half of a `darwin-arm64` style triple, when present. */
export function formatArchitecture(platform: string | null): string | null {
  if (platform === null) return null;
  const parts = platform.split("-");
  if (parts.length < 2) return null;
  const arch = parts.slice(1).join("-");
  return arch.length === 0 ? null : arch;
}

/**
 * Host versions arrive in two flavours: a real semver (`1.4.2`) and a staging
 * build id (`vstaging.1785936318070.4e951281b`). The build id was being
 * rendered as the primary version string, which is unreadable and says nothing
 * a person can act on. Real versions get a `v` prefix; anything else is
 * reported as a build so the identity line never claims a version it doesn't
 * have.
 */
export function formatHostVersion(version: string | null): string | null {
  if (version === null || version.length === 0) return null;
  if (/^\d+\.\d+\.\d+/.test(version)) return `v${version}`;
  return "Preview build";
}

/** Use the same evidence as Settings for a pin absent from the merged list. */
export function unlistedHostOption(
  hostId: string,
  name: string,
  lists: HostListStatus & { readonly isLoading: boolean },
): HostScopeOption {
  const state = missingHostState(lists);
  if (state === "connecting" && lists.isLoading) {
    const row = connectingHostOption(hostId, null);
    // The directory can supply a name early, but falls back to the host id.
    return name === "Unavailable" ||
      hostNameFromLabel(name, hostId) === UNNAMED_HOST_LABEL
      ? row
      : { ...row, name };
  }
  const row = unavailableHostOption(hostId, name);
  if (state === "vanished") return row;
  // A disabled registry (unverified sign-in) leaves the lists unresolved
  // indefinitely. Like a failed read, it says nothing about connectivity.
  return { ...row, health: { ...row.health, state: "unknown", label: "" } };
}

/**
 * The stand-in row for a host a surface is PINNED to but the merged list has
 * never heard of — an agent's own host, in a window that has since lost
 * sight of it.
 *
 * Deliberately a real `HostScopeOption` rather than a special case in the
 * picker: the row that says "this is the machine, and it cannot be reached
 * right now" already exists and is drawn identically everywhere. A one-off
 * shape for this case is how the fixed surface would drift back into having its
 * own vocabulary for "offline".
 */
export function unavailableHostOption(
  hostId: string,
  name: string,
): HostScopeOption {
  return {
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    // A host the merged list has never heard of is not a machine we are
    // installing: the mutation lane only ever describes THIS machine, and this
    // stand-in is by definition some other one.
    settingUp: false,
    terminalRunNote: null,
    registered: false,
    platform: null,
    version: null,
    health: {
      state: "offline",
      label: "Offline",
      detail: null,
      tone: "idle",
    },
    updateState: null,
    entry: null,
    item: null,
    kind: null,
    sandbox: null,
  };
}

/** What a composer shows as its host while no computer can take its work. */
export function noComputerOption(): HostScopeOption {
  const none = unavailableHostOption(POOL_HOST_ID, "No computer");
  return { ...none, health: { ...none.health, state: "unknown", label: "" } };
}

/** Keep a selected host visible while its fleet or directory row is pending. */
export function connectingHostOption(
  hostId: string,
  listed: HostScopeOption | null,
): HostScopeOption {
  return {
    ...(listed ?? unavailableHostOption(hostId, "Connecting…")),
    name: listed === null ? "Connecting…" : `${listed.name} · Connecting…`,
    connectable: false,
    isActive: true,
    health: {
      state: "unknown",
      label: "Connecting…",
      detail: null,
      tone: "idle",
    },
  };
}
