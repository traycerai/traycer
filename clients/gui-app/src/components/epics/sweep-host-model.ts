import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  isHostOptionSelectable,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/index";

/**
 * Which host a Sweep concerns: the fleet gate in front of the host chip, the
 * chip's own popover rows, and the affordance gate that decides whether Sweep
 * is offered at all. One module because all three answer the same question
 * from the same evidence, and the two SURFACES (History and the Epic status
 * row) must answer it identically.
 */

/**
 * Does this Task's client-visible provenance name a machine OTHER than the one
 * this surface speaks to?
 *
 * THE reason the Sweep affordance stays live for a multi-host Task. Both
 * surfaces used to gate purely on their own host's worktree listing, which is
 * the only reliable per-host worktree oracle there is - and which therefore
 * says nothing at all about a Task whose agents ran elsewhere. That greyed out
 * the single route to those worktrees, for exactly the Tasks multi-host Sweep
 * exists for.
 *
 * It is a HINT and both surfaces treat it as one. It over-claims (a node on a
 * host does not imply a worktree there - see `useEpicNodeHostIds`), and the
 * dialog's own empty state is the accepted outcome when it does.
 *
 * `null` host ids (a peer that predates the field) answer NO rather than YES:
 * silence is not evidence, and the surface's own worktree listing is still the
 * other half of the gate. A surface with no host of its own answers NO too -
 * it has no client to sweep with, so there is nothing to compare against.
 */
export function namesHostOutsideSurface(input: {
  readonly hostIds: Iterable<string> | null;
  readonly surfaceHostId: string | null;
}): boolean {
  if (input.hostIds === null || input.surfaceHostId === null) return false;
  for (const hostId of input.hostIds) {
    if (hostId !== input.surfaceHostId) return true;
  }
  return false;
}

/**
 * The host a Sweep should OPEN on instead of the surface's own, or `null` to
 * open where the surface is.
 *
 * The surface's listing is the only worktree oracle in hand at open, and when
 * it has settled on "nothing here" while the Task's agents all sit on one
 * other machine, that machine is where the leftovers are. Opening on the
 * surface's host would spend a census proving an empty list first.
 *
 * Same hint as {@link namesHostOutsideSurface}, same limits: it names where
 * AGENTS are, so the dialog's own census still judges. Anything short of one
 * unambiguous other host - an unsettled listing, worktrees here, agents on two
 * other machines - answers `null`.
 */
export function sweepOpeningHostId(input: {
  readonly hostIds: Iterable<string> | null;
  readonly surfaceHostId: string | null;
  /** `null` while the surface's own listing has not settled. */
  readonly surfaceWorktreeCount: number | null;
}): string | null {
  if (input.hostIds === null || input.surfaceHostId === null) return null;
  if (input.surfaceWorktreeCount !== 0) return null;
  const others = new Set<string>();
  for (const hostId of input.hostIds) {
    if (hostId !== input.surfaceHostId) others.add(hostId);
  }
  if (others.size !== 1) return null;
  const [only] = others;
  return only;
}

/**
 * Whether Sweep must ask WHICH host before it can proceed.
 *
 * Worktrees are per host and one Sweep dialog is one host's census, so a Task
 * whose agents ran on several machines owns worktrees the surface's own host
 * cannot see. Asking is the fix - but only where there is something to ask.
 *
 * At one usable host the question has one answer, so there is no question:
 * the single-host install must see byte-for-byte the behaviour it has today,
 * which is why this is a hard `> 1` on the DIALABLE fleet rather than on the
 * account's host count. A host that cannot be dialled (offline) cannot serve
 * a proof or a sweep, so it never turns a one-answer question into two.
 */
export function sweepNeedsHostPicker(
  connectableHostIds: readonly string[],
): boolean {
  return connectableHostIds.length > 1;
}

export interface SweepHostPickerRow {
  readonly host: HostScopeOption;
  /**
   * The host the dialog is CURRENTLY censusing - the one the chip names.
   *
   * It used to mean "where Sweep was already pointed when the question was
   * asked", and marking it was the defect the standalone step died of: a
   * highlighted row in a modal that asks "which host?" reads as a selection
   * nobody made. In a popover hung off a chip the same mark is simply true -
   * it says where you are, next to a census of that machine.
   */
  readonly isDefault: boolean;
}

/** A task can own worktrees on a permitted host even if none of its agents ran there. */
export function buildSweepHostPickerRows(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly defaultHostId: string | null;
}): readonly SweepHostPickerRow[] {
  // A cached sandbox summary can still describe a wakeable host after removal.
  // Exclude it before the current-host exception and the gesture-time lookup.
  const hosts = input.hosts.filter((host) => host.health.state !== "removed");
  return pickableHostOptions(hosts, input.defaultHostId).map((host) => ({
    host,
    isDefault: host.hostId === input.defaultHostId,
  }));
}

/** Unknown requester availability keeps a permitted destination discoverable. */
export function sweepHostChoice(
  row: SweepHostPickerRow,
  unavailable: boolean,
): HostChoice {
  const disabled =
    unavailable ||
    !isHostOptionSelectable(row.host, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE);
  let consequence: string | null = null;
  if (!row.isDefault && !disabled) {
    consequence =
      row.host.sandbox === null && row.host.health.state === "offline"
        ? "Sweep may wait for this computer to reconnect"
        : hostChoiceConsequence(row.host, "sweep");
  }
  const choice = hostChoice(row.host, {
    inTask: false,
    disabled,
    immediate: !row.isDefault,
    consequence,
  });
  if (
    disabled &&
    (unavailable || (!choice.offline && !row.host.sandbox?.frozen))
  ) {
    return {
      ...choice,
      detail: [choice.detail, "Unavailable for Sweep"]
        .filter(Boolean)
        .join(" · "),
    };
  }
  return choice;
}

/**
 * How many distinct worktrees on one host belong to the selected Task(s).
 *
 * The SAME attribution the Sweep dialog's own candidates query uses as its
 * first step (`use-epic-sweep-worktree-candidates-query.ts`): a worktree
 * counts when any of its owner bindings - a chat, archived
 * or not - names a selected Task. A worktree shared by two selected Tasks
 * counts once, because the listing already lists it once.
 */
export function countTaskWorktrees(
  worktrees: ReadonlyArray<Pick<WorktreeHostEntryV14, "owners">>,
  selectedEpicIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const entry of worktrees) {
    if (entry.owners.some((owner) => selectedEpicIds.has(owner.epicId))) {
      count += 1;
    }
  }
  return count;
}

/**
 * The row's trailing pill, or `null` for no pill at all.
 *
 * Positive counts only. "No number" covers zero, unknown, loading and failed
 * alike, so a row never claims a zero it has not proven - and it keeps the
 * word, because a bare digit next to a host name reads as anything.
 */
export function sweepHostCountLabel(count: number | null): string | null {
  if (count === null || count <= 0) return null;
  return `${String(count)} worktree${count === 1 ? "" : "s"}`;
}
