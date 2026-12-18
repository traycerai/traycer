import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { persistRouted } from "@/lib/persist/routed-persist";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/** Where a host can move: Local, Personal, or one team's environment. */
export type MoveDestination =
  | { readonly kind: "local" }
  | { readonly kind: "personal" }
  | { readonly kind: "team"; readonly teamId: string };

export interface OpenMoveDialogArgs {
  readonly hostId: string;
  /** Where the host is now. */
  readonly from: "local" | "personal" | "team";
  /** A fixed destination ("Move to Personal…"), or null to let the person choose ("Move to…"). */
  readonly to: MoveDestination | null;
}

/** An open move dialog: what it was opened for, and the destination picked in it. */
export interface MoveDialogRequest extends OpenMoveDialogArgs {
  /** Counts openings, so a dialog opened again for the same host starts afresh. */
  readonly opening: number;
  /** The picker's choice while `to` is null; null shows the picker. */
  readonly picked: MoveDestination | null;
}

/** Account id to the hosts whose Keep-local answer is stored on this computer. */
type KeptLocalByAccount = Readonly<Record<string, readonly string[]>>;

interface OnePlanMoveState {
  readonly request: MoveDialogRequest | null;
  /**
   * Hosts whose upgrade card the signed-in person has answered:
   * "Keep <host> local", or a move to Local. The slice of
   * `keptLocalByAccount` for the current account; empty when signed out.
   */
  readonly keptLocalHostIds: ReadonlySet<string>;
  /**
   * The stored answers, one list of host ids per account. This is what a
   * restart reads. The in-memory set is only the signed-in account's list,
   * so clearing that set does not drop another account's answer.
   */
  readonly keptLocalByAccount: KeptLocalByAccount;
  /** The opening whose 409 already reread where the computer is. */
  readonly placementReadOpening: number | null;
  /** The opening whose reread changed where the review starts, so it shows the stale banner. */
  readonly relocatedOpening: number | null;
  readonly open: (args: OpenMoveDialogArgs) => void;
  readonly pick: (destination: MoveDestination | null) => void;
  readonly close: () => void;
  readonly keepLocal: (hostId: string) => void;
  /**
   * Takes back the signed-in account's Keep-local answer for `hostId`: a move
   * to Local recorded it, and the move turned out never to have committed.
   */
  readonly undoKeepLocal: (hostId: string) => void;
  /**
   * The computer is not where this review started. One reread per opening.
   * `clearFixedDestination` drops a destination the computer is already at,
   * so the picker shows. `environmentChanged` is a different environment on
   * the same side (one team to another): the review reloads under the banner
   * without changing `from`.
   */
  readonly noteComputerPlacement: (update: {
    readonly from: OpenMoveDialogArgs["from"];
    readonly clearFixedDestination: boolean;
    readonly environmentChanged: boolean;
  }) => void;
}

const ONE_PLAN_KEPT_LOCAL_PERSIST_KEY = persistKey(STORE_KEYS.onePlanKeptLocal);

function isPlainRecord(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUnknown(record: object, key: string): unknown {
  if (!Object.hasOwn(record, key)) return undefined;
  const value: unknown = Reflect.get(record, key);
  return value;
}

function hostIdsFrom(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0) continue;
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

/** Drop a record that is not account id to host ids. Extra fields are ignored. */
function readKeptLocalByAccount(persisted: unknown): KeptLocalByAccount {
  if (!isPlainRecord(persisted)) return {};
  const raw = readUnknown(persisted, "keptLocalByAccount");
  if (!isPlainRecord(raw)) return {};
  const map: Record<string, readonly string[]> = {};
  for (const accountId of Object.keys(raw)) {
    if (accountId.length === 0) continue;
    const hosts = hostIdsFrom(readUnknown(raw, accountId));
    if (hosts.length === 0) continue;
    map[accountId] = hosts;
  }
  return map;
}

function hostsForAccount(
  map: KeptLocalByAccount,
  userId: string | null,
): ReadonlySet<string> {
  if (userId === null || userId.length === 0) return new Set();
  if (!Object.hasOwn(map, userId)) return new Set();
  return new Set(hostIdsFrom(readUnknown(map, userId)));
}

function sameHostIds(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const hostId of left) {
    if (!right.has(hostId)) return false;
  }
  return true;
}

export const useOnePlanMoveStore = create<OnePlanMoveState>()(
  persistRouted(
    (set) => ({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
      placementReadOpening: null,
      relocatedOpening: null,
      open: (args) =>
        set((state) => ({
          request: {
            hostId: args.hostId,
            from: args.from,
            to: args.to,
            opening: (state.request?.opening ?? 0) + 1,
            picked: null,
          },
          placementReadOpening: null,
          relocatedOpening: null,
        })),
      pick: (destination) =>
        set((state) =>
          state.request === null
            ? {}
            : { request: { ...state.request, picked: destination } },
        ),
      close: () =>
        set({
          request: null,
          placementReadOpening: null,
          relocatedOpening: null,
        }),
      keepLocal: (hostId) =>
        set((state) => {
          if (state.keptLocalHostIds.has(hostId)) return {};
          const keptLocalHostIds = new Set([...state.keptLocalHostIds, hostId]);
          const userId = signedInUserId(useAuthStore.getState());
          if (userId === null || userId.length === 0)
            return { keptLocalHostIds };
          const saved = Object.hasOwn(state.keptLocalByAccount, userId)
            ? hostIdsFrom(readUnknown(state.keptLocalByAccount, userId))
            : [];
          if (saved.includes(hostId)) return { keptLocalHostIds };
          return {
            keptLocalHostIds,
            keptLocalByAccount: {
              ...state.keptLocalByAccount,
              [userId]: [...saved, hostId],
            },
          };
        }),
      undoKeepLocal: (hostId) =>
        set((state) => {
          if (!state.keptLocalHostIds.has(hostId)) return {};
          const keptLocalHostIds = new Set(
            [...state.keptLocalHostIds].filter((id) => id !== hostId),
          );
          const userId = signedInUserId(useAuthStore.getState());
          if (
            userId === null ||
            userId.length === 0 ||
            !Object.hasOwn(state.keptLocalByAccount, userId)
          )
            return { keptLocalHostIds };
          const saved = hostIdsFrom(
            readUnknown(state.keptLocalByAccount, userId),
          ).filter((id) => id !== hostId);
          const keptLocalByAccount: KeptLocalByAccount =
            saved.length === 0
              ? Object.fromEntries(
                  Object.entries(state.keptLocalByAccount).filter(
                    ([id]) => id !== userId,
                  ),
                )
              : { ...state.keptLocalByAccount, [userId]: saved };
          return { keptLocalHostIds, keptLocalByAccount };
        }),
      noteComputerPlacement: (update) =>
        set((state) => {
          const request = state.request;
          if (request === null) return {};
          const fromChanged = request.from !== update.from;
          const clear = update.clearFixedDestination && request.to !== null;
          const relocated = fromChanged || update.environmentChanged;
          if (!fromChanged && !clear && !relocated) {
            return { placementReadOpening: request.opening };
          }
          return {
            request: {
              ...request,
              from: update.from,
              to: clear ? null : request.to,
              picked: clear ? null : request.picked,
            },
            placementReadOpening: request.opening,
            relocatedOpening:
              relocated && !clear ? request.opening : state.relocatedOpening,
          };
        }),
    }),
    {
      ...basePersistOptions(ONE_PLAN_KEPT_LOCAL_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      merge: (persistedState, currentState) => {
        const keptLocalByAccount = readKeptLocalByAccount(persistedState);
        return {
          ...currentState,
          keptLocalByAccount,
          keptLocalHostIds: hostsForAccount(
            keptLocalByAccount,
            signedInUserId(useAuthStore.getState()),
          ),
        };
      },
      // The account map is the stored answer. The set is only this account's
      // slice, so a write that clears the set leaves every account's answer.
      partialize: (state) => ({
        keptLocalByAccount: state.keptLocalByAccount,
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useOnePlanMoveStore,
  ONE_PLAN_KEPT_LOCAL_PERSIST_KEY,
);

useAuthStore.subscribe((next, previous) => {
  const userId = signedInUserId(next);
  if (userId === signedInUserId(previous)) return;
  const state = useOnePlanMoveStore.getState();
  const keptLocalHostIds = hostsForAccount(state.keptLocalByAccount, userId);
  if (sameHostIds(state.keptLocalHostIds, keptLocalHostIds)) return;
  useOnePlanMoveStore.setState({ keptLocalHostIds });
});

/**
 * An account's stored Keep-local answers go with the account's retirement
 * (a sign-out or a removal), as every other per-account stored choice does;
 * an account switch keeps them, for the account to find again.
 */
export function forgetKeptLocal(accountId: string): void {
  useOnePlanMoveStore.setState((state) => {
    if (!Object.hasOwn(state.keptLocalByAccount, accountId)) return {};
    const keptLocalByAccount: KeptLocalByAccount = Object.fromEntries(
      Object.entries(state.keptLocalByAccount).filter(
        ([id]) => id !== accountId,
      ),
    );
    return {
      keptLocalByAccount,
      keptLocalHostIds: hostsForAccount(
        keptLocalByAccount,
        signedInUserId(useAuthStore.getState()),
      ),
    };
  });
}

/**
 * Opens the move dialog, mounted once app-wide (`EnvironmentSheetsHost`):
 * the review of exactly what moving `hostId` to its destination does, or the
 * destination picker first when `to` is null.
 */
export function openMoveDialog(args: OpenMoveDialogArgs): void {
  useOnePlanMoveStore.getState().open(args);
}

/** The destination the dialog reviews: the fixed one, else the picker's. */
export function reviewedDestination(
  request: MoveDialogRequest,
): MoveDestination | null {
  return request.to ?? request.picked;
}
