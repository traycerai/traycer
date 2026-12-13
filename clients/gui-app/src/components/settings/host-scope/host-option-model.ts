import {
  sameWakeRate,
  sandboxWakeQuote,
  type SandboxWakeQuote,
} from "@/lib/sandboxes/sandbox-wake-quote";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import {
  HOST_KIND_WORDS,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import { isSandboxAsleep } from "@traycer-clients/shared/host-client/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  formatPlatform,
  isUnenrolledSandboxOption,
  type HostScopeOption,
  type HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import {
  formatSandboxTime,
  SANDBOX_DEFAULT_IDLE_MINUTES,
} from "@/lib/sandboxes/sandbox-row-lines";
import { sandboxIdleClockRuns } from "@/lib/sandboxes/sandbox-status-row";
import {
  awakeHourlyRate,
  idleLine,
  COMPUTER_ACTIVE,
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
 * - `bind`: make it the host this window RUNS on — where new work lands (the
 *   composer, the shell's Select host dialog). A host this client cannot dial
 *   is not a legal answer there, so its row is inert rather than a click that
 *   could only fail.
 * - `pin`: scope this surface's RPCs; never rebinds the window (git-diff
 *   panel, file tree, new-terminal picker). Undialable rows stay inert, and
 *   there is no "Active" chip — same pick legality as `bind`, different write.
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
 * A union rather than two independent fields because the combination
 * "unreachable because of the surface" AND "here is what is wrong with this
 * host" is not a state that should be expressible. It rendered as a globally
 * inert row still carrying "needs update", which invites a retry on another
 * machine that cannot possibly help — the per-host word contradicting the
 * class-level reason sitting next to it.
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

/**
 * Whether choosing this row is a legal answer for that intent.
 *
 * Every container asks THIS, rather than re-deriving "can I click it" from
 * `connectable` beside its own copy of the reason word. A second gate written
 * as a hand-rolled subset of this one is how a row ends up inert with no
 * explanation, or explained but still clickable — which is exactly why the
 * surface state is an argument here and not a second `&&` at each container.
 */
export function isHostOptionSelectable(
  host: HostScopeOption,
  intent: HostPickIntent,
  surfaceState: HostRowSurfaceState,
): boolean {
  if (surfaceState.kind !== "available") return false;
  if (intent === "view") return true;
  if (host.health.state === "removed") return false;
  if (host.sandbox !== null && host.sandbox.frozen) return false;
  if (isSleepingSandboxPick(host) && sandboxPayerUnknown(host)) return false;
  return host.connectable || isSleepingSandboxPick(host);
}

/**
 * A sandbox that is asleep (suspended, stopped or released, or on its way
 * there) and not frozen. Picking it in a `pin` or `bind` picker is the user's next
 * action, which wakes it (`wakeSandboxOnPick`), so the row is offered
 * whatever its route says: a sleeping sandbox reads `offline`, and past the
 * relay fuse's grace it has no route at all. The pin or preference is stored
 * at once; the surface resolves to its fallback while the sandbox's lease
 * reads dead, so nothing lands on it before it answers, and returns to it
 * when it does. A frozen sandbox is never offered: a wake would only refuse.
 */
export function isSleepingSandboxPick(host: HostScopeOption): boolean {
  return (
    host.sandbox !== null &&
    !host.sandbox.frozen &&
    isSandboxAsleep(host.sandbox.state)
  );
}

/**
 * The row's status word — the SAME vocabulary the Overview card speaks, in the
 * terse form a single-line row can carry.
 *
 * It used to answer a ROUTE question in STATUS words:
 *
 *     if (host.connectable) return null;
 *     return "unreachable";
 *
 * which made this the app's THIRD independent status vocabulary — after the
 * Settings health line and the tile banners — and the one that contradicted its
 * own row. A registry-only host whose health line read "Reported reachable"
 * carried the word "unreachable" beside it, in the same row, because the two
 * were answering different questions in the same voice.
 *
 * Those questions are now cleanly split. **Route decides interactivity**
 * (`isHostOptionSelectable` below, which the containers use to render a row
 * inert); **status decides words**, and status means the lease-derived
 * `health.state`. A row that cannot be dialled is therefore silent about it
 * here and inert to the touch, with the full reason spoken by the scope gate
 * when a `view` pick lands on it — rather than a fourth surface inventing its
 * own word for a fact three others already describe.
 *
 * `host.settingUp` outranks the table, and that ordering is the M5 requirement:
 * a machine whose host is being installed right now is not "offline" in any
 * sense a user can act on — it is mid-setup, and it will be dialable shortly.
 * It is also a mutation-lane fact rather than a status one, which is why it
 * sits outside the table instead of inside it.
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
  // A WINDOW-scope fact: when the client is offline every row is in this
  // state, so the global narrator owns it (`windowNarratorOwns`) and repeating
  // it down a list of eight is the layered-narration class this epic deletes.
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
  // The SURFACE state is consulted FIRST, not after status. When the surface
  // has put the row out of reach it owns the whole explanation, and a status
  // word alongside it contradicts that reason - "offline" on a row the
  // class already ruled out reads as a problem with
  // THAT machine, and invites trying another one when no other one can help.
  if (surfaceState.kind === "inert") return null;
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
 * The row's UPDATE badge — deliberately a second, separate word from
 * {@link hostOptionStatusWord}, and this file is the wrong place to merge them.
 *
 * The status word above answers **health and route**: can this machine be
 * reached, is it mid-setup, is it removed. This answers **what its update is
 * doing**. The rule is stated directly — "connectivity and
 * update state remain separate facts" — and the long note on `STATUS_WORD`
 * records what happened the last time one vocabulary tried to answer two
 * questions: a row contradicted its own health line, in the same row.
 *
 * So a host can legitimately carry both ("offline" · "update failed"), and it
 * can carry the update badge with no status word at all, which is the common
 * case: a perfectly healthy host that happens to be downloading.
 *
 * SILENT during restart/reconnect on purpose. Those are the one genuine overlap
 * — the health state already has its own `restarting` word, and the doc's
 * "an observed expected restart is not flattened into ordinary Offline" cuts
 * both ways: connectivity owns that moment, and a second word beside it would
 * be the duplication this split exists to prevent.
 *
 * IT TAKES THE PROJECTED VIEW, never a raw `host.status` response, and that is
 * what keeps it from becoming a fourth vocabulary. `describeUpdateOperation`
 * (sentences, for the banner and the Overview) and this (one or two words, for
 * a single-line row) are two renderings of the SAME `FleetUpdateView.kind`, so
 * they can differ in length but cannot disagree about what the host is doing.
 * A badge derived from the wire directly could, and would.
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
 * The badge a LIVE view earns, as a table rather than a switch.
 *
 * `Record<FleetUpdateViewKind, …>` keeps the exhaustiveness a switch gave —
 * a new kind is a missing key and a type error — while costing no cyclomatic
 * budget, which a 16-arm switch no longer had (oxlint caps a function at 16 and
 * a switch spends one per arm). Same construct as {@link STATUS_WORD} above,
 * for the same reason.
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
 * What KIND of host this is, in words.
 *
 * The row draws this as a glyph, which is `aria-hidden` — so when the Select
 * host dialog moved onto the shared row it silently dropped the `Local` /
 * `Remote` badge that had been the only kind information a screen reader ever
 * got there. The glyph stays the visual carrier; this is its text twin,
 * rendered `sr-only` beside it, so nobody has to infer a machine's kind from an
 * icon they cannot see.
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
  return hostSandboxStateWord(sandbox.state);
}

function isTeamSandbox(host: HostScopeOption): boolean {
  return host.sandbox?.teamOwned === true || host.sandbox?.ownerKind === "team";
}

function personalSandbox(host: HostScopeOption): boolean {
  return host.sandbox?.ownerKind === "user" && !host.sandbox.teamOwned;
}

export function sandboxPayerUnknown(host: HostScopeOption): boolean {
  return (
    host.sandbox !== null &&
    !personalSandbox(host) &&
    hostOptionTeamOwner(host) === null
  );
}

export function hostConfigurationLabel(host: HostScopeOption): string {
  const team = hostOptionTeamOwner(host);
  if (team !== null) return team.teamName;
  if (personalSandbox(host)) return "Personal";
  return isTeamSandbox(host) ? "Team credits" : "Payer unavailable";
}

export function eligibleForNewWork(host: HostScopeOption): boolean {
  return (
    host.sandbox?.frozen !== true &&
    !(isSleepingSandboxPick(host) && sandboxPayerUnknown(host)) &&
    hostOptionPickerGroup(host, false, null) !== "hidden"
  );
}

/** Existing pins can outlive the evidence needed to start new work. */
export function hostForNewWork(
  hosts: readonly HostScopeOption[],
  hostId: string | null,
): HostScopeOption | null {
  const row = hosts.find((candidate) => candidate.hostId === hostId);
  return row && eligibleForNewWork(row) ? row : null;
}

/** A staged launch belongs to its sandbox, even when another machine is dialable. */
export function canLaunchOnStagedSandbox(
  hosts: readonly HostScopeOption[],
  hostId: string | null,
): boolean {
  return hostForNewWork(hosts, hostId)?.sandbox?.state === "awake";
}

/** The displayed state can already reflect a wake while the price row is stale. */
export function burstPickerIdleLine(host: HostScopeOption): string | null {
  const sandbox = host.sandbox;
  const summary = sandbox?.summary;
  if (!summary?.burst || !sandbox?.state || sandbox.state === "failed")
    return null;
  if (
    !isSleepingSandboxPick(host) &&
    !sandboxIdleClockRuns({ state: sandbox.state, burst: true })
  )
    return null;
  return idleLine(summary.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES);
}

export function pickerWakeQuote(
  host: HostScopeOption,
): SandboxWakeQuote | null {
  const summary = host.sandbox?.summary;
  if (!summary || sandboxPayerUnknown(host)) return null;
  return sandboxWakeQuote(summary, hostOptionTeamOwner(host)?.teamId ?? null);
}

export function matchesWakeQuote(
  hosts: readonly HostScopeOption[],
  quote: SandboxWakeQuote,
): boolean {
  const host = hostForNewWork(hosts, quote.hostId);
  const current = host === null ? null : pickerWakeQuote(host);
  return (
    current !== null &&
    current.teamId === quote.teamId &&
    sameWakeRate(quote, current)
  );
}

export function samePickerQuote(
  shown: HostScopeOption,
  current: HostScopeOption,
): boolean {
  const summary = shown.sandbox?.summary;
  const updated = current.sandbox?.summary;
  if (!summary || !updated)
    return shown.sandbox === null && current.sandbox === null;
  return (
    isSleepingSandboxPick(shown) === isSleepingSandboxPick(current) &&
    hostOptionTeamOwner(shown)?.teamId ===
      hostOptionTeamOwner(current)?.teamId &&
    sameWakeRate(summary, updated) &&
    sandboxPickerLine(shown, false) === sandboxPickerLine(current, false)
  );
}

/** The composer already includes a payer tag and the creator's idle line. */
export function sandboxPickerLine(
  host: HostScopeOption,
  composer: boolean,
): string | null {
  const summary = host.sandbox?.summary;
  if (!summary || (!summary.burst && !isSleepingSandboxPick(host))) return null;
  if (composer && !summary.burst && hostOptionTeamOwner(host) !== null)
    return null;
  const price = summary.priceMcPerHour;
  const rate =
    price === null
      ? "Billed by the hour while awake"
      : `${awakeHourlyRate(price.awakeMc, price.offer ?? null)} while awake`;
  if (composer) return rate;
  const idle = burstPickerIdleLine(host);
  return [hostConfigurationLabel(host), rate, idle].filter(Boolean).join(" · ");
}

/**
 * Settings separates temporary agent sandboxes for management. Full-host
 * pickers require enrollment and a confirmed agent-capable sandbox. Who
 * started it affects its heading in the composer, never access.
 */
export type HostPickerGroup =
  | "personal"
  | "team-computer"
  | "sandbox"
  | "agent-sandbox"
  | "hidden";

/** An explicit runtime restriction outranks a cached control-plane summary. */
function excludedFromPicker(host: HostScopeOption): boolean {
  return (
    host.health.state === "removed" ||
    isUnenrolledSandboxOption(host) ||
    host.item?.profile === "automation" ||
    (host.entry !== null &&
      isRemoteHostDirectoryEntry(host.entry) &&
      host.entry.sandbox?.profile === "automation")
  );
}

export function hostOptionPickerGroup(
  host: HostScopeOption,
  hostList: boolean,
  composerViewer: ComposerPickerViewer | null,
): HostPickerGroup {
  if (host.entry?.kind === "pool") return "hidden";
  if (!hostList && excludedFromPicker(host)) return "hidden";
  const { sandbox } = host;
  if (sandbox === null) {
    return hostOptionTeamOwner(host) === null ? "personal" : "team-computer";
  }
  const { summary } = sandbox;
  if (summary === null) return hostList ? "sandbox" : "hidden";
  // The Automations host serves shells and refuses agents.
  if (summary.kind === "automation") return "hidden";
  if (composerViewer?.userId === null && isTeamSandbox(host)) return "hidden";
  return hostList && summary.burst ? "agent-sandbox" : "sandbox";
}

export interface ComposerPickerViewer {
  /** Null while signed out. */
  readonly userId: string | null;
}

/** The composer keeps the person's started and kept sandboxes together. */
function viewerStartedOrKept(
  sandbox: HostScopeSandbox,
  summary: SandboxSummary,
  viewer: ComposerPickerViewer,
): boolean {
  if (summary.burst) return false;
  if (!sandbox.teamOwned && sandbox.ownerKind !== "team") return true;
  return (
    summary.createdBy?.userId === viewer.userId ||
    summary.keptBy?.userId === viewer.userId
  );
}

/** The selection authority separately validates ownership and compatibility. */
export function hostOptionCanActivate(host: HostScopeOption): boolean {
  return (
    host.sandbox?.frozen !== true &&
    (host.sandbox === null || personalSandbox(host)) &&
    hostOptionPickerGroup(host, false, null) !== "hidden"
  );
}

/**
 * Why a team's host is never this window's host. Shown on its disabled
 * Activate and as the refusal when a switch to one is asked for anyway.
 */
export const TEAM_HOST_ACTIVATE_REASON =
  "A team's machine can't be the app's default.";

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
  if (owner === null) return host.sandbox?.environmentTeam ?? null;
  if (owner.kind !== "team") return null;
  return { teamId: owner.id, teamName: owner.name };
}

interface MutableTeamGroup {
  readonly teamId: string;
  readonly teamName: string;
  readonly computers: HostScopeOption[];
  readonly sandboxes: HostScopeOption[];
  readonly agentSandboxes: HostScopeOption[];
}

/** A current pin still names its host on the trigger, but never grants eligibility. */
export function groupHostOptions(
  hosts: readonly HostScopeOption[],
  hostList: boolean,
  composerViewer: ComposerPickerViewer | null,
): HostPickerGroups {
  const personal: HostScopeOption[] = [];
  const sandboxes: HostScopeOption[] = [];
  const agentSandboxes: HostScopeOption[] = [];
  const teams = new Map<string, MutableTeamGroup>();
  for (const host of hosts) {
    const group = hostOptionPickerGroup(host, hostList, composerViewer);
    if (group === "hidden") continue;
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
    else target.agentSandboxes.push(host);
  }
  return {
    personal,
    sandboxes,
    agentSandboxes,
    teams: [...teams.values()].sort(
      (a, b) =>
        a.teamName.localeCompare(b.teamName) ||
        a.teamId.localeCompare(b.teamId),
    ),
  };
}

export interface ComposerHostGroups {
  readonly yours: readonly HostScopeOption[];
  readonly started: readonly HostScopeOption[];
  readonly other: readonly HostScopeOption[];
  readonly teams: readonly HostTeamGroup[];
}

export function groupComposerHostOptions(
  hosts: readonly HostScopeOption[],
  viewer: ComposerPickerViewer,
): ComposerHostGroups {
  const groups = groupHostOptions(hosts, false, viewer);
  const started: HostScopeOption[] = [];
  const other: HostScopeOption[] = [];
  for (const host of [
    ...groups.sandboxes,
    ...groups.teams.flatMap((team) => team.sandboxes),
  ]) {
    const sandbox = host.sandbox;
    if (sandbox === null || sandbox.summary === null) continue;
    const target = viewerStartedOrKept(sandbox, sandbox.summary, viewer)
      ? started
      : other;
    target.push(host);
  }
  return {
    yours: groups.personal,
    started,
    other,
    teams: groups.teams.filter((team) => team.computers.length > 0),
  };
}

export function awakeSandboxCount(hosts: readonly HostScopeOption[]): number {
  return hosts.filter(
    (host) =>
      host.sandbox !== null &&
      !host.sandbox.frozen &&
      host.sandbox.state === "awake",
  ).length;
}

/**
 * {@link groupHostOptions} flattened for a surface that draws one flat list
 * (the browser sidebar, a sweep): personal hosts first, then the person's own
 * pickable sandboxes, then each team's in team order.
 */
export function pickableHostOptions(
  hosts: readonly HostScopeOption[],
): readonly HostScopeOption[] {
  const groups = groupHostOptions(hosts, false, null);
  return [
    ...groups.personal,
    ...groups.sandboxes,
    ...groups.teams.flatMap((team) => [...team.computers, ...team.sandboxes]),
  ];
}

/**
 * A team's physical computer other than the one this app runs on. The
 * selection authority never serves it as the app-wide host (`team-host`); a
 * member reaches it in a tab. The account menu leaves it out and Settings'
 * Activate is disabled for it.
 */
export function isTeamComputerElsewhere(host: HostScopeOption): boolean {
  return (
    host.sandbox === null &&
    hostOptionTeamOwner(host) !== null &&
    !host.isLocalMachine
  );
}

/**
 * The rows the app-wide host may be switched to (the account menu): personal
 * hosts, a team's computer only when it is the one this app runs on, then the
 * person's own pickable sandboxes. A team's computer elsewhere is never one:
 * the selection authority refuses it (`team-host`) and a member reaches it in
 * a tab, so offering it would be a pick that does nothing. Nor is a team's
 * sandbox - it serves its team's environment, and the authority refuses it.
 * A team sandbox whose registry row has not arrived lands in the own-sandbox
 * group (grouping reads the row's owner), so the directory's `teamOwned` fact
 * excludes it too. The current team computer stays visible while selected.
 */
export function appWideHostOptions(
  hosts: readonly HostScopeOption[],
  keepHostId: string | null,
): readonly HostScopeOption[] {
  const groups = groupHostOptions(hosts, false, null);
  return [
    ...groups.personal,
    ...groups.teams.flatMap((team) =>
      team.computers.filter(
        (host) => !isTeamComputerElsewhere(host) || host.hostId === keepHostId,
      ),
    ),
    ...groups.sandboxes.filter(personalSandbox),
  ];
}
