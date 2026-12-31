import { useMoveActivities } from "./move-activity";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { useSettingsHostScopeStore } from "./settings-host-scope-store";
import type { OnePlanMoveIntent } from "@traycer-clients/shared/environment/one-plan-move";
import { useSettingsDefaultHostId } from "@/components/settings/settings-default-host";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { create } from "zustand";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import type { MoveProgressDialogTarget } from "@/stores/settings/move-progress-dialog-store";
import {
  UNRESOLVED_PICK,
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";

/** Only these facts about an unanswered move travel with the window's pick. */
export interface SavedMove extends OnePlanMoveIntent {
  readonly attemptId?: string;
  /** Preserves the one-plan restart view. The outcome is still unknown. */
  readonly planId?: string;
  readonly hostName: string;
  readonly destinationKind: "local" | "personal" | "team";
}

/**
 * Keep the confirmed press across the keyed Overview remount. Only the
 * saved pick and host survive a reload, which also clears the old reads.
 */
export interface ConfirmedMove {
  readonly hostId: string;
  readonly act: number;
  readonly configuration: Exclude<EnvironmentPick, { kind: "unresolved" }>;
  readonly commitGeneration: number;
  readonly joiningClaimName?: string;
}

/** The press owns navigation. A later pick can supersede it without cancelling the move. */
export interface PendingMove {
  /** Review labels are available only in the pressing window. */
  readonly githubLogins?: ReadonlyMap<string, string>;
  readonly move: SavedMove;
  /** Watch during execute too, but let its reply decide the commit. */
  readonly executing?: boolean;
  readonly committed?: boolean;
  readonly observing?: boolean;
  readonly onResolved?: (
    landed: boolean,
    application: MoveProgressDialogTarget["application"],
  ) => boolean;
  readonly userId: string;
  readonly act: number;
  /** Only in the pressing window, never persisted. */
  readonly onLocal?: () => void;
  /** The exact progress target for this press; only in memory, never persisted. */
  readonly progressTarget?: MoveProgressDialogTarget;
}

interface InFlightMoveStart {
  readonly userId: string;
  readonly act: number;
}

/**
 * WHICH CONFIGURATION Settings ▸ Environment is showing: Personal, a team, or
 * a Local row (a computer whose settings have not moved).
 *
 * Choosing a different environment returns the editors to shared settings.
 * Automatic placement leaves the host selection with `settings-host-scope-store`.
 * Kept per window, as that store is. `pick`, with the computer the window
 * shows inside its configuration, is saved per window and per account by
 * `SettingsEnvironmentPickPersistLifecycleBridge`, so it survives a reload.
 *
 * `pick` is the person's own choice in this window, `null` until they make
 * one. `defaultPick` is what the dropdown resolves without one (the Local row
 * when this window's host has one, else Personal once it answers), written by
 * the dropdown as statuses arrive. Until then the default is unresolved.
 * The default belongs to `defaultHostId`: readers reject it synchronously
 * after a window-host change. Pages read `useEnvironmentPick()`.
 *
 * The pick moves only by an act of the person, and the newest act wins.
 * `acts` counts the person's acts in this window, in memory only: every
 * `setPick` is one. A write the person did not make (`setPickUnprompted`:
 * a stale Local pick or a team that is gone becoming Personal, a computer's
 * new host id) is not, and moves no computer in. A write that waits for an
 * answer (a Host Overview following its computer, a Settings host entry)
 * counts the act that started it (`startFollow`) and writes (`followPick`)
 * only while no later act has happened, so any later act, choosing the same
 * row again included, stops it for good. A change of account stops every
 * waiting write too (`endFollows`): a follow started under one sign-in never
 * writes under another.
 */
interface SettingsEnvironmentPickState {
  readonly pick: EnvironmentPick | null;
  readonly defaultPick: EnvironmentPick;
  readonly defaultHostId: string | null;
  readonly defaultHostIsOwn: boolean;
  readonly acts: number;
  readonly pendingMoves: readonly PendingMove[];
  readonly confirmedMove: ConfirmedMove | null;
  /** Binding confirmation may finish before the destination list's first read. */
  readonly arrival: ConfirmedMove | null;
  readonly followMove: (move: ConfirmedMove) => void;
  /** The last Confirm on each computer, independent of later navigation. */
  readonly moveActs: ReadonlyMap<string, number>;
  /** Confirms currently in flight before execute settles, keyed by hostId. */
  readonly inFlightMoves: ReadonlyMap<string, InFlightMoveStart>;
  readonly startMove: (hostId: string) => number;
  /**
   * Starts a move only when no executing or unresolved pending move exists for
   * this account and computer; returns null without mutating store state when
   * blocked.
   */
  readonly tryStartMove: (
    hostId: string,
    userId: string | null,
  ) => number | null;
  readonly finishMoveAttempt: (hostId: string, act: number) => void;
  readonly waitForMove: (pending: PendingMove) => void;
  readonly forgetMove: (pending: PendingMove) => void;
  /** The person's act: a row, an Accept, a link or a card they pressed. */
  readonly setPick: (pick: EnvironmentPick | null) => void;
  readonly setPickUnprompted: (pick: EnvironmentPick | null) => void;
  /** Counts the act that starts a waiting write; returns its number. */
  readonly startFollow: () => number;
  /** Writes only while `act` is still the newest act. */
  readonly followPick: (act: number, pick: EnvironmentPick | null) => void;
  /** The account changed: no write waiting from before it may land. */
  readonly endFollows: () => void;
  readonly setDefaultPick: (
    pick: EnvironmentPick,
    hostId: string | null,
  ) => void;
  readonly setWindowDefaultPick: (
    pick: EnvironmentPick,
    hostId: string | null,
    isOwnComputer: boolean,
  ) => void;
}

/** The same press owns both the pick and the selected computer across Overview remounts. */
export function currentConfirmedMove(
  state: SettingsEnvironmentPickState,
): ConfirmedMove | null {
  const move = state.confirmedMove;
  return move !== null &&
    move.configuration === state.pick &&
    move.act === state.acts &&
    state.moveActs.get(move.hostId) === move.act
    ? move
    : null;
}

/** A pending Personal claim can show progress, but cannot supply a serving row. */
export function hostWhileMembershipLoads(
  state: SettingsEnvironmentPickState,
): string | undefined {
  const move = state.arrival;
  return move &&
    move.configuration === state.pick &&
    move.act === state.acts &&
    state.moveActs.get(move.hostId) === move.act &&
    move.joiningClaimName === undefined
    ? move.hostId
    : undefined;
}

/**
 * Lists and ownership labels can lag even a successful reconnect. A cloud
 * binding proves the exact destination after its status arrives. Local has
 * no binding of its own (it shares Personal's), so a matching status cannot
 * release the pick to an unversioned list. Only a later move or act can.
 */
export function reconcileHostPlacement(
  owner: { readonly hostId: string; readonly act: number },
  pick: EnvironmentPick,
  status: EnvironmentStatusResponseV14 | null,
  bindingCurrent: (() => boolean) | undefined,
): boolean {
  const store = useSettingsEnvironmentPickStore;
  const state = store.getState();
  if (state.acts !== owner.act) return false;
  const confirmed = currentConfirmedMove(state);
  if (confirmed === null) return true;
  if (
    owner.hostId !== confirmed.hostId ||
    status === null ||
    status.moveDestination !== null ||
    status.sharingGeneration === null ||
    status.sharingGeneration < confirmed.commitGeneration
  )
    return false;
  if (
    status.sharingGeneration === confirmed.commitGeneration &&
    (pick.kind === "local" ||
      environmentPickValue(pick) !==
        environmentPickValue(confirmed.configuration))
  )
    return false;
  if (
    pick.kind !== "local" &&
    (status.principal?.kind !== pick.kind || !bindingCurrent?.())
  )
    return false;
  store.setState({ confirmedMove: null });
  return true;
}

let endsFollowsOnAccountChange = false;

/**
 * A change of account ends every waiting write at the change itself, in the
 * same turn as the auth store's write, so a follow from the outgoing account
 * is refused even by a writer that answers before any effect of the change
 * has run. Installed with the first follow: before one there is nothing to
 * end.
 */
function endFollowsOnAccountChange(): void {
  if (endsFollowsOnAccountChange) return;
  endsFollowsOnAccountChange = true;
  let owner = useAuthStore.getState().contextMetadata?.userId ?? null;
  useAuthStore.subscribe((next, previous) => {
    const nextOwner = next.contextMetadata?.userId ?? null;
    const switched =
      owner !== null && nextOwner !== null && owner !== nextOwner;
    const retired =
      next.status === "signed-out" &&
      next.namedRetirementAccountId !== null &&
      next.namedRetirementAccountId !== previous.namedRetirementAccountId;
    if (retired) owner = null;
    else if (nextOwner !== null) owner = nextOwner;
    if (switched || retired) {
      useSettingsEnvironmentPickStore.setState((state) => ({
        acts: state.acts + 1,
        moveActs: new Map(),
        inFlightMoves: new Map(),
        confirmedMove: null,
        arrival: null,
        pendingMoves: [],
      }));
    }
  });
}

/**
 * A Local row names a computer. Traycer cloud is none, so a pick naming it is
 * no pick at all: every write into the store, a restore included, keeps a
 * computer or nothing.
 */
export function computerPick(
  pick: EnvironmentPick | null,
): EnvironmentPick | null {
  return pick?.kind === "local" && pick.hostId === POOL_HOST_ID ? null : pick;
}

export const useSettingsEnvironmentPickStore =
  create<SettingsEnvironmentPickState>((set, get) => ({
    pick: null,
    defaultPick: UNRESOLVED_PICK,
    defaultHostId: null,
    defaultHostIsOwn: false,
    acts: 0,
    pendingMoves: [],
    confirmedMove: null,
    arrival: null,
    followMove: (move) =>
      set((state) =>
        state.acts === move.act
          ? { pick: move.configuration, confirmedMove: move, arrival: move }
          : state,
      ),
    moveActs: new Map(),
    inFlightMoves: new Map(),
    startMove: (hostId) => {
      const act = get().startFollow();
      set((state) => {
        const nextInFlight = new Map(state.inFlightMoves);
        nextInFlight.delete(hostId);
        return {
          moveActs: new Map(state.moveActs).set(hostId, act),
          inFlightMoves: nextInFlight,
          pendingMoves: state.pendingMoves.filter(
            ({ move }) => move.hostId !== hostId,
          ),
        };
      });
      return act;
    },
    tryStartMove: (hostId, userId) => {
      const current = get();
      if (hasActiveMoveForHost(current, hostId, userId)) return null;
      const act = current.startFollow();
      set((state) => {
        const nextInFlight = new Map(state.inFlightMoves);
        if (userId !== null && userId.length > 0) {
          nextInFlight.set(hostId, { userId, act });
        }
        return {
          moveActs: new Map(state.moveActs).set(hostId, act),
          inFlightMoves: nextInFlight,
          pendingMoves: state.pendingMoves.filter(
            ({ move }) => move.hostId !== hostId,
          ),
        };
      });
      return act;
    },
    finishMoveAttempt: (hostId, act) =>
      set((state) => {
        const entry = state.inFlightMoves.get(hostId);
        if (entry === undefined || entry.act !== act) return state;
        const nextInFlight = new Map(state.inFlightMoves);
        nextInFlight.delete(hostId);
        return { inFlightMoves: nextInFlight };
      }),
    waitForMove: (pending) =>
      set((state) =>
        state.moveActs.get(pending.move.hostId) !== pending.act
          ? state
          : {
              pendingMoves: [
                ...state.pendingMoves.filter(
                  ({ move }) => move.hostId !== pending.move.hostId,
                ),
                pending,
              ],
            },
      ),
    forgetMove: (pending) =>
      set((state) => ({
        pendingMoves: state.pendingMoves.filter((entry) => entry !== pending),
      })),
    setPick: (pick) => {
      const previous = get();
      const from = previous.pick ?? previous.defaultPick;
      if (
        environmentPickValue(from) !==
        environmentPickValue(pick ?? previous.defaultPick)
      )
        useSettingsHostScopeStore.getState().editEnvironment();
      set((state) => ({
        pick: computerPick(pick),
        acts: state.acts + 1,
        confirmedMove: null,
      }));
    },
    setPickUnprompted: (pick) =>
      set((state) =>
        pick?.kind === "personal" && currentConfirmedMove(state) !== null
          ? state
          : { pick: computerPick(pick), confirmedMove: null },
      ),
    startFollow: () => {
      endFollowsOnAccountChange();
      const act = get().acts + 1;
      set({ acts: act, confirmedMove: null });
      return act;
    },
    followPick: (act, pick) =>
      set((state) =>
        state.acts === act ? { pick: computerPick(pick) } : state,
      ),
    endFollows: () =>
      set((state) => ({ acts: state.acts + 1, confirmedMove: null })),
    setDefaultPick: (defaultPick, defaultHostId) =>
      set((state) => ({
        defaultPick,
        defaultHostId,
        defaultHostIsOwn:
          defaultHostId !== null &&
          (state.defaultHostId === defaultHostId ||
            (state.defaultPick.kind === "local" &&
              defaultPick.kind === "local" &&
              defaultPick.hostId === defaultHostId))
            ? state.defaultHostIsOwn
            : false,
      })),
    setWindowDefaultPick: (defaultPick, defaultHostId, defaultHostIsOwn) =>
      set({ defaultPick, defaultHostId, defaultHostIsOwn }),
  }));

/** The current account's executing or unresolved pending move for `hostId`. */
export function activePendingMoveForHost(
  state: Pick<SettingsEnvironmentPickState, "pendingMoves">,
  hostId: string,
  userId: string | null,
): PendingMove | null {
  if (userId === null || userId.length === 0) return null;
  return (
    state.pendingMoves.find(
      (entry) =>
        entry.userId === userId &&
        entry.move.hostId === hostId &&
        blocksMove(entry),
    ) ?? null
  );
}

/** After silence the old observer can still reconcile, until the next press supersedes it. */
function blocksMove(entry: PendingMove): boolean {
  if (entry.executing === true || entry.move.attemptId === undefined)
    return true;
  const activity = useMoveActivities.getState().get(entry.move.attemptId);
  return activity !== undefined && !activity.silent;
}

/** Whether `hostId` has an active confirm or unresolved pending move for `userId`. */
export function hasActiveMoveForHost(
  state: Pick<SettingsEnvironmentPickState, "pendingMoves" | "inFlightMoves">,
  hostId: string,
  userId: string | null,
): boolean {
  const inFlight = state.inFlightMoves.get(hostId);
  if (
    inFlight !== undefined &&
    (userId === null || userId.length === 0 || inFlight.userId === userId)
  ) {
    return true;
  }
  return state.pendingMoves.some(
    (entry) =>
      entry.move.hostId === hostId &&
      blocksMove(entry) &&
      (userId === null || userId.length === 0 || entry.userId === userId),
  );
}

function defaultDestinationLabel(kind: SavedMove["destinationKind"]): string {
  switch (kind) {
    case "local":
      return "Local";
    case "team":
      return "Team";
    case "personal":
      return "Personal";
  }
}

/** Resumes the exact progress target recorded for a pending move. */
export function progressTargetFromPendingMove(
  pending: PendingMove,
): MoveProgressDialogTarget {
  if (pending.progressTarget !== undefined) return pending.progressTarget;
  const { move } = pending;
  return {
    hostId: move.hostId,
    hostName: move.hostName,
    attemptId: move.attemptId,
    acceptanceId: move.acceptanceId,
    ...(move.planId === undefined ? {} : { planId: move.planId }),
    commitGeneration: move.commitGeneration,
    destinationKind: move.destinationKind,
    destinationLabel: defaultDestinationLabel(move.destinationKind),
    targetEnvironmentId: move.targetEnvironmentId,
    commitKnown: false,
  };
}

export function resolveEnvironmentDefaultHostId(
  defaultHostIsOwn: boolean,
  servingHostId: string | null,
  targetHostId: string | null,
): string | null {
  return defaultHostIsOwn && targetHostId !== null
    ? targetHostId
    : servingHostId;
}

/** The configuration the Environment group shows in this window. */
export function useEnvironmentPick(): EnvironmentPick {
  const servingHostId = useSettingsDefaultHostId(useEffectiveHostId());
  const targetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  return useSettingsEnvironmentPickStore((state) =>
    resolveEnvironmentPick(
      state,
      resolveEnvironmentDefaultHostId(
        state.defaultHostIsOwn,
        servingHostId,
        targetHostId,
      ),
    ),
  );
}

/** The Environment selection at a dispatch edge, before the window rerenders. */
export function readEnvironmentPickSnapshot(): EnvironmentPick {
  const state = useSettingsEnvironmentPickStore.getState();
  const authority = useSelectionAuthorityStore.getState();
  return resolveEnvironmentPick(
    state,
    resolveEnvironmentDefaultHostId(
      state.defaultHostIsOwn,
      servingComputerHostIdOf(authority),
      authority.targetHostId,
    ),
  );
}

function resolveEnvironmentPick(
  state: SettingsEnvironmentPickState,
  hostId: string | null,
): EnvironmentPick {
  return (
    state.pick ??
    (state.defaultHostId === hostId ? state.defaultPick : UNRESOLVED_PICK)
  );
}
