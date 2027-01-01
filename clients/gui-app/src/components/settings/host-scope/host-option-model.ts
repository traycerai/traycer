import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import {
  HOST_KIND_WORDS,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import {
  isSandboxAsleep,
  sandboxCapacityWait,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  formatPlatform,
  isUnenrolledSandboxOption,
  type HostScopeOption,
  type HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import {
  formatSandboxTime,
  sandboxFrozenWord,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  COMPUTER_ACTIVE,
  WAITING_FOR_CAPACITY,
  computerOfflineLine,
  computerSubLine,
} from "@/lib/sandboxes/sandbox-strings";
import type {
  FleetUpdateView,
  FleetUpdateViewKind,
} from "@/lib/host/fleet-update/fleet-update-view";

/**
 * What CHOOSING a host does on this surface — the one thing that legitimately
 * differs between the pickers now that they share a list.
 *
 * - `view`: point a read-only surface at the host (Settings' scoped sections,
 *   the header's usage popover). A host this client cannot dial is a legal
 *   pick: the surface then says why it is empty, and picking it is how you get
 *   back to it when it returns.
 * - `bind`: choose where work starts, for example in a worktree picker.
 * - `pin`: scope this surface's RPCs (git diff, files, new terminal).
 *   Both `pin` and `bind` require a dialable host or a wakeable sandbox.
 *
 * All intents draw the SAME row. Which hosts exist, what they are called and
 * whether they can be reached is one answer everywhere; only the consequence of
 * clicking differs.
 */
export type HostPickIntent = "view" | "bind" | "pin";

/**
 * A refusal the SURFACE holds against a host, keyed by `hostId` and carrying
 * the one word the row shows for it ("needs update").
 *
 * `connectable` is a fact about the host that every picker
 * shares. This is the other kind: a reason THIS picker cannot use THIS host,
 * which no other picker would state — the fork dialog's target must speak
 * `epic.createChat` at the minor that carries the cross-host owner hint, and a
 * host below it is perfectly fine everywhere else in the app.
 *
 * It travels as a map rather than a predicate so the picker chain stays
 * referentially stable and a surface with nothing to say passes
 * {@link NO_HOST_OPTION_REFUSALS} instead of a fresh closure per render.
 */
export const NO_HOST_OPTION_REFUSALS: ReadonlyMap<string, string> = new Map();

/**
 * What a surface is saying about one row, as ONE value.
 *
 * The union prevents a surface restriction and a conflicting per-host
 * diagnosis from appearing together.
 *
 * Inert LEADS: when the surface has put every row but one out of reach, the
 * surface owns the explanation and the rows stay silent.
 */
export type HostRowSurfaceState =
  | { readonly kind: "available" }
  /** This host's own problem, in one word, on this row. */
  | { readonly kind: "refused"; readonly word: string }
  /** The surface's problem. No word here — the surface says it once. */
  | { readonly kind: "inert" };

export function hostRowSurfaceState(input: {
  readonly surfaceRefusal: string | null;
  readonly surfaceInert: boolean;
}): HostRowSurfaceState {
  if (input.surfaceInert) return { kind: "inert" };
  if (input.surfaceRefusal !== null) {
    return { kind: "refused", word: input.surfaceRefusal };
  }
  return { kind: "available" };
}

export const AVAILABLE_HOST_ROW_SURFACE_STATE: HostRowSurfaceState = {
  kind: "available",
};

/** A host that is gone: removed from the registry or answered `destroyed`. */
function isHostEnded(host: HostScopeOption): boolean {
  return host.health.state === "removed" || host.sandbox?.state === "destroyed";
}

/** Keep the click gate and the row's explanation consistent across pickers. */
export function isHostOptionSelectable(
  host: HostScopeOption,
  intent: HostPickIntent,
  surfaceState: HostRowSurfaceState,
): boolean {
  if (surfaceState.kind !== "available" || isHostEnded(host)) return false;
  if (intent === "view") return true;
  if (host.sandbox !== null && host.sandbox.frozen) return false;
  return host.connectable || isSleepingSandboxPick(host);
}

/** Why a frozen sandbox cannot run, beside its state; `null` for any other host. */
export function hostFrozenWord(host: HostScopeOption): string | null {
  return host.sandbox === null
    ? null
    : sandboxFrozenWord(host.sandbox, host.sandbox.payerLost === true);
}

/**
 * A sandbox that is asleep (suspended, stopped or released, or on its way
 * there) and not frozen. Picking it in a `pin` or `bind` picker is the user's next
 * action, which wakes it (`wakeSandboxOnPick`), so the row is offered
 * whatever its route says: a sleeping sandbox reads `offline`, and past the
 * relay fuse's grace it has no route at all. The pin is stored
 * at once; the surface resolves to its fallback while the sandbox's lease
 * reads dead, so nothing lands on it before it answers, and returns to it
 * when it does. A frozen sandbox is never offered: a wake would only refuse.
 */
export function isSleepingSandboxPick(host: HostScopeOption): boolean {
  return (
    host.health.state !== "removed" &&
    host.sandbox !== null &&
    !host.sandbox.frozen &&
    isSandboxAsleep(host.sandbox.state)
  );
}

/**
 * The row's status word — the SAME vocabulary the Overview card speaks, in the
 * terse form a single-line row can carry.
 *
 * Use host health for status and isHostOptionSelectable for
 * interactivity. A missing route does not make a reported host offline.
 * Setup takes precedence over the table because installation is a local
 * mutation that an offline label would hide.
 *
 * Order of precedence, most-owning first: an INERT row says nothing at all
 * (the surface owns the explanation); `settingUp` and the lease-derived
 * status word lead next, because a host that is mid-setup or has no route
 * cannot also be meaningfully described by a surface refusal; and the
 * surface refusal speaks last, for a host that IS fine and still cannot be
 * used here.
 */
const STATUS_WORD: Record<HostHealthState, string | null> = {
  // Nothing to add: the dot carries it, and a word here would restate the
  // absence of a problem on every healthy row in the list.
  online: null,
  // Deliberately silent. The host is pickable and will dial; "reported
  // reachable" is a nuance for the card, not a warning for a row, and the
  // muted dot already withholds the liveness claim.
  "reported-reachable": null,
  // A blind cloud read is not something a person acts on from a picker.
  unknown: null,
  // Client connectivity affects the whole window. Avoid repeating the
  // same warning on every host.
  "viewer-offline": null,
  restarting: "restarting",
  offline: "offline",
  "update-required": "update required",
  removed: "removed",
  stopped: "stopped",
  "not-installed": "not installed",
};

export function hostOptionStatusWord(
  host: HostScopeOption,
  surfaceState: HostRowSurfaceState,
): string | null {
  if (surfaceState.kind === "inert") return null;
  if (host.movingFrom !== undefined) return "Moving…";
  if (host.settingUp) return "setting up";
  // A sandbox speaks its lifecycle instead of connectivity: "suspended" is
  // why it is not answering, which "offline" would hide. Except "awake",
  // which explains nothing about a row that cannot be reached: there the
  // health or the refusal word says why, and "awake" is left for the row
  // that is fine.
  const sandboxWord =
    host.sandbox === null ? null : sandboxStateWord(host.sandbox);
  if (
    host.sandbox !== null &&
    (host.sandbox.state !== "awake" || host.sandbox.frozen)
  ) {
    return sandboxWord;
  }
  if (host.health.offlineCause === "network") return host.health.label;
  const statusWord = STATUS_WORD[host.health.state];
  if (statusWord !== null) return statusWord;
  if (surfaceState.kind === "refused") return surfaceState.word;
  return sandboxWord;
}

/**
 * A computer's sub-line in the composer and in-task pickers: the machine's
 * OS and whether it answers (`Windows · Active`, `Linux · Active`). `pickable`
 * is the row's own {@link isHostOptionSelectable}, so the offline line
 * promises a wait only on a row that can be picked.
 */
export function composerComputerSubLine(
  host: HostScopeOption,
  pickable: boolean,
): string {
  return computerSubLine([
    formatPlatform(host.platform),
    composerComputerStatus(host, pickable),
  ]);
}

/**
 * The status part of {@link composerComputerSubLine}, from the same health
 * the status word reads. A blind read and a window-wide offline say nothing,
 * as the status word does not.
 */
function composerComputerStatus(
  host: HostScopeOption,
  pickable: boolean,
): string | null {
  if (host.settingUp) return "Setting up";
  switch (host.health.state) {
    case "online":
    case "reported-reachable":
      return COMPUTER_ACTIVE;
    case "offline":
      if (host.health.offlineCause === "network") return host.health.label;
      return computerOfflineLine(
        lastSeenLabel(host.item?.status.lastSeenAt ?? null),
        pickable,
      );
    case "unknown":
    case "viewer-offline":
      return null;
    case "restarting":
    case "update-required":
    case "removed":
    case "stopped":
    case "not-installed": {
      const word = STATUS_WORD[host.health.state];
      return word === null
        ? null
        : word.charAt(0).toUpperCase() + word.slice(1);
    }
  }
}

/** `Tue 09:12`: when an offline computer was last seen. */
function lastSeenLabel(lastSeenAt: string | null): string | null {
  if (lastSeenAt === null) return null;
  const at = Date.parse(lastSeenAt);
  if (Number.isNaN(at)) return null;
  const weekday = new Date(at).toLocaleDateString(undefined, {
    weekday: "short",
  });
  return `${weekday} ${formatSandboxTime(at)}`;
}

/**
 * Whether a sandbox's lifecycle word gives way to its host health: the
 * sandbox is `awake` (so its lifecycle explains no unreachability) and its
 * health has a word of its own (offline, restarting, update required...).
 * Every other lifecycle word (suspended, resuming, stopped, frozen, failed)
 * is itself why the host is not answering, and keeps the slot.
 */
export function sandboxWordYieldsToHealth(host: HostScopeOption): boolean {
  if (host.sandbox === null) return false;
  if (host.sandbox.state !== "awake" || host.sandbox.frozen) return false;
  return STATUS_WORD[host.health.state] !== null;
}

/**
 * Update progress is independent of connectivity. A row can show both
 * "offline" and "update failed", or show an update on a healthy host.
 *
 * SILENT during restart/reconnect on purpose. Those are the one genuine overlap
 * — the health state already has its own `restarting` word, and the doc's
 * "an observed expected restart is not flattened into ordinary Offline" cuts
 * both ways: connectivity owns that moment, and a second word beside it would
 * be the duplication this split exists to prevent.
 *
 * Use the same projected FleetUpdateView as describeUpdateOperation so
 * badges and full descriptions agree.
 *
 * Silent for `idle` and `complete` because a row is for exceptions: an
 * up-to-date host and a host that just finished both have nothing a person
 * needs to act on from a picker.
 *
 * A BARE `unknown` is silent too, and that rule is load-bearing rather than
 * tidy: a badge reading "unknown" on every pre-@1.3 remote host, indefinitely,
 * is noise that teaches people to ignore the column.
 *
 * A RETAINED phase is a different thing wearing the same `kind`, and it gets a
 * qualified word. The two cases are cleanly separable — a peer that never spoke
 * `@1.3` has nothing to retain, so `lastKnownKind` is exactly `null` for the
 * noise case and non-null only for a host we genuinely watched doing something
 * before losing it. The retained word is deliberately coarser than the live
 * one: from a picker, "which phase was it in" is not a question anyone acts on,
 * whereas "this machine was mid-update when it went quiet" is.
 */
export function hostOptionUpdateBadge(view: FleetUpdateView): string | null {
  if (view.kind === "unknown") {
    const lastKnown = view.lastKnownKind;
    if (lastKnown === null) return null;
    const retained = retainedBadgeWord(lastKnown);
    // Qualified in the badge itself. A row has no room for a separate marker,
    // so an unqualified "updating" on an offline host would be a claim we
    // cannot support.
    return retained === null ? null : `last seen ${retained}`;
  }
  if (view.qualified) {
    // A stale view can carry a NON-unknown kind too (`qualified` is the
    // view's own "surfaces MUST qualify this" flag, deliberately separate
    // from `kind`). Rendering `liveBadgeWord` for it would present "last
    // knew it was downloading" as "is downloading" — the exact present-tense
    // claim the retained vocabulary exists to avoid.
    const retained = retainedBadgeWord(view.kind);
    return retained === null ? null : `last seen ${retained}`;
  }
  return liveBadgeWord(view.kind);
}

/**
 * An exhaustive table catches new kinds without exceeding the lint limit
 * of 16 for cyclomatic complexity.
 */
const LIVE_BADGE_WORD: Record<FleetUpdateViewKind, string | null> = {
  updating: "updating",
  downloading: "updating",
  preparing: "updating",
  applying: "updating",
  verifying: "updating",
  "waiting-for-work": "update waiting",
  "waiting-to-activate": "restart to finish",
  failed: "update failed",
  // No badge, deliberately. The host is up to date and serving; a picker row is
  // a place to find a machine to work on, and the only thing this state would
  // tell someone scanning that list is that a file will be tidied up on its
  // own. The Overview card says it where a person is actually looking at that
  // host. A badge here would also have to be one word like "updated", which is
  // indistinguishable from `complete` — which draws no badge either.
  "finalizing-record": null,
  // Same: the row is not where a refused verification gets explained, and no
  // single word separates it from an ordinary quiet host. The Overview card
  // names what happened and points at Diagnostics.
  "verification-refused": null,
  unavailable: null,
  restarting: null,
  reconnecting: null,
  complete: null,
  idle: null,
  unknown: null,
};

function liveBadgeWord(kind: FleetUpdateViewKind): string | null {
  return LIVE_BADGE_WORD[kind];
}

/**
 * The badge a RETAINED (host-unreachable) view earns. Table for the same reason
 * as {@link LIVE_BADGE_WORD}.
 */
const RETAINED_BADGE_WORD: Record<FleetUpdateViewKind, string | null> = {
  // Every mid-update phase collapses to one word. "last seen restart to finish"
  // and "last seen update waiting" are compounds that read as instructions for
  // a machine this client cannot currently reach.
  updating: "updating",
  downloading: "updating",
  preparing: "updating",
  applying: "updating",
  verifying: "updating",
  "waiting-for-work": "updating",
  "waiting-to-activate": "updating",
  restarting: "updating",
  reconnecting: "updating",
  // Terminal and durable: the host still holds this record, so it remains true
  // after we lose contact rather than becoming merely old.
  failed: "update failed",
  // Unreachable, and for a reason that does not depend on where the projector
  // happens to put either route: `retainedBadgeWord` is only ever called with a
  // `lastKnownKind`, `lastKnownKind` is only ever produced by `phaseKind`, and
  // `phaseKind`'s codomain contains neither of these kinds — both are minted by
  // arms of their own, downstream of it.
  //
  // The earlier wording here said `verification-refused` "is decided before the
  // stale arm can retain it", which is BACKWARDS — the stale arm returns first
  // and the refusal route is reached only when the read is NOT stale. Worse, it
  // would have licensed hoisting that route above the stale arm, since the
  // comment would still have read as true afterwards. Stated as the structural
  // fact instead, so it cannot be used to justify a change that breaks it.
  //
  // Kept because the table is exhaustive, and `null` is the answer either would
  // want anyway: same reasoning as the live badge.
  "finalizing-record": null,
  "verification-refused": null,
  complete: null,
  idle: null,
  unavailable: null,
  unknown: null,
};

/** The picker's words for a retained phase ("Last seen: updating"). */
function retainedBadgeWord(kind: FleetUpdateViewKind): string | null {
  return RETAINED_BADGE_WORD[kind];
}

/**
 * Name the host kind in the identity card's visible tag.
 */
export function hostOptionKindLabel(host: HostScopeOption): string {
  return host.kind === null ? "Host" : HOST_KIND_WORDS[host.kind];
}

/**
 * A sandbox's lifecycle, as the one word a row carries in place of the
 * connectivity it would otherwise show. Every state has a word, `awake`
 * included: a sandbox is billed by state, so "awake" is information a person
 * scanning the list acts on, where a personal host's "online" is not.
 * Frozen is a condition shown beside the lifecycle, never in its place.
 */
export function sandboxStateWord(sandbox: HostScopeSandbox): string {
  if (sandboxWaitingForCapacity(sandbox) !== null) return WAITING_FOR_CAPACITY;
  return hostSandboxStateWord(sandbox.state);
}

/**
 * The summary of a sandbox waiting for capacity, only while the list row is
 * the lifecycle's source: once the registry speaks for it, the row is older.
 */
export function sandboxWaitingForCapacity(
  sandbox: HostScopeSandbox,
): SandboxSummary | null {
  const { summary } = sandbox;
  if (summary === null || sandbox.lifecycleFromRegistry === true) return null;
  return sandboxCapacityWait(summary) === null ? null : summary;
}

/**
 * Where a row sits in a host list:
 *
 * - `personal`: the user's own machines, the list's first group.
 * - `team-computer`: a physical computer under its owning team.
 * - `sandbox`: a personal or team sandbox a person can start work on.
 * - `agent-sandbox`: a burst sandbox an agent created for one task. The host
 *   list shows it in a collapsed sub-group. A picker lists it after every
 *   other host, and a picker with a short list keeps it out of that list:
 *   work started on it ends when the sandbox does.
 * - `hidden`: left out of this list.
 *
 * The Automations host (`kind: "automation"`) runs shells and refuses
 * agents. It is created by the first shell sent to it, never by a person, so
 * no list offers it: it is reached by its `automation` alias and listed on
 * the configuration's Sandboxes page.
 *
 * A sandbox building a setup image (`setupBuild`) stays out of every picker:
 * the server removes it when the build ends.
 *
 * `forHostList` is the host list (Settings), every other surface is a
 * picker. A picker fails CLOSED on a sandbox no host row stands for yet, and
 * on one whose control-plane row has not answered (`summary === null`): until
 * `GET /api/sandboxes` says it is not the Automations host, it might be.
 *
 * The server pool (`kind: "pool"`) is hidden from every list: it serves the
 * cloud's own read paths and is not a machine anyone picks or manages.
 */
export type HostPickerGroup =
  | "personal"
  | "team-computer"
  | "sandbox"
  | "agent-sandbox"
  | "hidden";

export function hostOptionPickerGroup(
  host: HostScopeOption,
  forHostList: boolean,
): HostPickerGroup {
  if (isHostEnded(host) || host.entry?.kind === "pool") return "hidden";
  if (host.sandbox === null) {
    return hostOptionTeamOwner(host) === null ? "personal" : "team-computer";
  }
  // A sandbox no host row stands for yet: never offered as a
  // host. The host list groups it by the rules below, like any sandbox.
  if (!forHostList && isUnenrolledSandboxOption(host)) return "hidden";
  const summary = host.sandbox.summary;
  if (summary === null) return forHostList ? "sandbox" : "hidden";
  if (summary.kind === "automation") return "hidden";
  if (!forHostList && summary.setupBuild === true) return "hidden";
  return summary.burst ? "agent-sandbox" : "sandbox";
}

/**
 * One team's computers and sandboxes, with agent-created burst sandboxes
 * kept separately, under the team's name.
 */
export interface HostTeamGroup {
  readonly teamId: string;
  readonly teamName: string;
  readonly computers: readonly HostScopeOption[];
  readonly sandboxes: readonly HostScopeOption[];
  readonly agentSandboxes: readonly HostScopeOption[];
}

export interface HostPickerGroups {
  readonly personal: readonly HostScopeOption[];
  readonly sandboxes: readonly HostScopeOption[];
  readonly agentSandboxes: readonly HostScopeOption[];
  /** Ordered by team name, then id. */
  readonly teams: readonly HostTeamGroup[];
}

/**
 * The known team owner of a computer or sandbox. Prefer the registry row,
 * then the directory owner; absent metadata never invents a team name.
 */
export function hostOptionTeamOwner(
  host: HostScopeOption,
): { readonly teamId: string; readonly teamName: string } | null {
  const owner =
    host.item?.owner ??
    (host.entry !== null && isRemoteHostDirectoryEntry(host.entry)
      ? (host.entry.owner ?? null)
      : null);
  if (owner === null || owner.kind !== "team") return null;
  return { teamId: owner.id, teamName: owner.name };
}

interface MutableTeamGroup {
  readonly teamId: string;
  readonly teamName: string;
  readonly computers: HostScopeOption[];
  readonly sandboxes: HostScopeOption[];
  readonly agentSandboxes: HostScopeOption[];
}

/**
 * Splits a list into its groups, in the list's own order. `keepHostId` is the
 * current row, retained while the account can still see it (a composer fixed
 * to a burst sandbox's tab still shows that tab's host).
 */
export function groupHostOptions(
  hosts: readonly HostScopeOption[],
  forHostList: boolean,
  keepHostId: string | null,
): HostPickerGroups {
  const personal: HostScopeOption[] = [];
  const sandboxes: HostScopeOption[] = [];
  const agentSandboxes: HostScopeOption[] = [];
  const teams = new Map<string, MutableTeamGroup>();
  for (const host of hosts) {
    const group = hostOptionPickerGroup(host, forHostList);
    const owner = hostOptionTeamOwner(host);
    let target = { computers: personal, sandboxes, agentSandboxes };
    if (owner !== null) {
      const team = teams.get(owner.teamId) ?? {
        teamId: owner.teamId,
        teamName: owner.teamName,
        computers: [],
        sandboxes: [],
        agentSandboxes: [],
      };
      teams.set(owner.teamId, team);
      target = team;
    }
    if (group === "personal" || group === "team-computer")
      target.computers.push(host);
    else if (group === "sandbox") target.sandboxes.push(host);
    else if (group === "agent-sandbox") target.agentSandboxes.push(host);
    else if (host.hostId === keepHostId && !isHostEnded(host))
      target.sandboxes.push(host);
  }
  return {
    personal,
    sandboxes,
    agentSandboxes,
    teams: [...teams.values()]
      .filter(
        (team) =>
          team.computers.length > 0 ||
          team.sandboxes.length > 0 ||
          team.agentSandboxes.length > 0,
      )
      .sort(
        (a, b) =>
          a.teamName.localeCompare(b.teamName) ||
          a.teamId.localeCompare(b.teamId),
      ),
  };
}

/**
 * {@link groupHostOptions} flattened for a surface that draws one flat list
 * (the browser sidebar, a sweep): personal hosts first, then the person's own
 * sandboxes, then each team's in team order, then agent-created sandboxes.
 */
export function pickableHostOptions(
  hosts: readonly HostScopeOption[],
  keepHostId: string | null,
): readonly HostScopeOption[] {
  const groups = groupHostOptions(hosts, false, keepHostId);
  return [
    ...groups.personal,
    ...groups.sandboxes,
    ...groups.teams.flatMap((team) => [...team.computers, ...team.sandboxes]),
    ...groups.agentSandboxes,
    ...groups.teams.flatMap((team) => team.agentSandboxes),
  ];
}
