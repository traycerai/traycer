import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { subscribeRemoteSessionReadiness } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";

import {
  draftInventoryOwnerHostIds,
  listDraftInventory,
  type DraftInventoryFilter,
  type DraftInventoryInput,
  type DraftInventoryRow,
  type DraftInventoryScope,
} from "@/lib/drafts/draft-inventory";
import {
  canOpenComputerDraft,
  computerListsOwnDraft,
  computerRetiredDraft,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { usePoolDraftList, type PoolDraftRow } from "@/lib/drafts/pool-drafts";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useOpenChatIds } from "@/stores/epics/canvas/canvas-selectors";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

let sessionEpoch = 0;

function subscribeSessionEpoch(onStoreChange: () => void): () => void {
  const invalidate = () => {
    sessionEpoch += 1;
    onStoreChange();
  };
  const stopMirror = subscribeDraftMirrorSessions(invalidate);
  const stopDirectory = subscribeAnyHostRowChanged(invalidate);
  const stopTransport = subscribeRemoteSessionReadiness(invalidate);
  // The owner can disconnect after render and before these listeners are attached.
  invalidate();
  return () => {
    stopMirror();
    stopDirectory();
    stopTransport();
  };
}

function readSessionEpoch(): number {
  return sessionEpoch;
}

function subscribeNoComputerRows(): () => void {
  return () => undefined;
}

export function draftInventoryAccount(state: AuthState): string | null {
  return admitsLocalPlane(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

function sameInventoryRow(left: DraftInventoryRow, right: DraftInventoryRow) {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.ownerHostId === right.ownerHostId &&
    (right.kind !== "chat" ||
      (left.kind === "chat" && left.chatId === right.chatId)) &&
    (right.kind !== "new-chat" ||
      (left.kind === "new-chat" && left.epicId === right.epicId))
  );
}

function poolRowIsRetired(pool: PoolDraftRow): boolean {
  const { draftId, ownerHostId } = pool.identity;
  return (
    (pool.row.kind === "landing" && landingDraftIsRetired(draftId)) ||
    (pool.kind === "ordinary" && computerRetiredDraft(draftId, ownerHostId))
  );
}

function prefersComputer(pool: PoolDraftRow): boolean {
  return (
    pool.kind === "ordinary" &&
    computerListsOwnDraft(pool.identity.draftId, pool.identity.ownerHostId)
  );
}

function poolRowWithOpenState(
  pool: PoolDraftRow,
  landing: DraftInventoryInput["landing"],
  openChatIds: DraftInventoryInput["openChatIds"],
): DraftInventoryRow {
  const { row, identity } = pool;
  const open =
    row.kind === "chat"
      ? openChatIds.has(row.chatId)
      : row.kind === "landing" &&
        landing.some(
          (draft) =>
            draft.id === row.id &&
            draft.wholeDraftOwnerUserId === identity.accountId &&
            isOpenLandingDraft(draft),
        );
  return row.open === open ? row : { ...row, open };
}

function localDraftSessionHosts(
  composer: DraftInventoryInput["composer"],
  newChat: DraftInventoryInput["newChat"],
  _epoch: number,
): ReadonlySet<string> {
  return new Set(
    draftInventoryOwnerHostIds(composer, newChat).filter(canOpenComputerDraft),
  );
}

function listLocalDrafts(input: DraftInventoryInput) {
  return listDraftInventory({
    ...input,
    landing: input.landing.filter(
      (draft) => draft.wholeDraftAnnotations === undefined,
    ),
  });
}

export interface DraftInventory {
  readonly rows: ReadonlyArray<DraftInventoryRow>;
  readonly readCurrentRow: (seen: DraftInventoryRow) => {
    readonly row: DraftInventoryRow;
    readonly pool: PoolDraftRow | null;
    readonly poolDuplicate?: PoolDraftRow;
  } | null;
  readonly refresh: () => Promise<void>;
}

/** Keep keystroke subscriptions in the picker and dialog, outside app chrome. */
export function useDraftInventory(
  scope: DraftInventoryScope,
  filter: DraftInventoryFilter,
  shown: boolean,
): DraftInventory {
  const account = useAuthStore(draftInventoryAccount);
  const landing = useLandingDraftStore((state) => state.drafts);
  const composer = useComposerDraftStore((state) => state.drafts);
  const newChat = useNewConversationModalStore(
    (state) => state.draftPatchesByEpicId,
  );
  const openChatIds = useOpenChatIds();
  const epoch = useSyncExternalStore(
    shown && filter === "all" ? subscribeSessionEpoch : subscribeNoComputerRows,
    readSessionEpoch,
    readSessionEpoch,
  );
  const { rows: poolRows, refresh } = usePoolDraftList(account, shown);
  const activeDraftId = scope.activeDraftId;
  const visiblePoolRows = useMemo(
    () =>
      poolRows.filter(
        ({ row, identity }) =>
          identity.accountId === account &&
          row.id !== activeDraftId &&
          (filter === "all" || row.kind === "landing"),
      ),
    [poolRows, account, activeDraftId, filter],
  );
  const rows = useMemo(() => {
    const local = listLocalDrafts({
      scope: { surface: "landing", activeDraftId },
      filter,
      landing,
      composer,
      newChat,
      openChatIds,
      liveSessionHostIds: localDraftSessionHosts(composer, newChat, epoch),
    });
    const availablePoolRows = visiblePoolRows.filter(
      (pool) =>
        !poolRowIsRetired(pool) &&
        (!prefersComputer(pool) ||
          !local.some((owned) => sameInventoryRow(owned, pool.row))),
    );
    return [
      ...local.filter(
        (owned) =>
          !availablePoolRows.some(({ row }) => sameInventoryRow(owned, row)),
      ),
      ...availablePoolRows.map((pool) =>
        poolRowWithOpenState(pool, landing, openChatIds),
      ),
    ].sort(
      (left, right) =>
        right.lastTouchedAt - left.lastTouchedAt ||
        left.id.localeCompare(right.id),
    );
  }, [
    activeDraftId,
    composer,
    epoch,
    filter,
    landing,
    newChat,
    openChatIds,
    visiblePoolRows,
  ]);

  const readCurrentRow = useCallback<DraftInventory["readCurrentRow"]>(
    (seen) => {
      if (draftInventoryAccount(useAuthStore.getState()) !== account)
        return null;
      const latestComposer = useComposerDraftStore.getState().drafts;
      const latestNewChat =
        useNewConversationModalStore.getState().draftPatchesByEpicId;
      const latestLanding = useLandingDraftStore.getState().drafts;
      const local = listLocalDrafts({
        scope: { surface: "landing", activeDraftId },
        filter,
        landing: latestLanding,
        composer: latestComposer,
        newChat: latestNewChat,
        openChatIds,
        liveSessionHostIds: localDraftSessionHosts(
          latestComposer,
          latestNewChat,
          readSessionEpoch(),
        ),
      }).find((row) => sameInventoryRow(row, seen));
      const pool = visiblePoolRows.find(
        (candidate) =>
          sameInventoryRow(candidate.row, seen) && !poolRowIsRetired(candidate),
      );
      if (pool !== undefined && (local === undefined || !prefersComputer(pool)))
        return {
          row: poolRowWithOpenState(pool, latestLanding, openChatIds),
          pool,
        };
      if (local === undefined) return null;
      return {
        row: local,
        pool: null,
        ...(pool === undefined ? {} : { poolDuplicate: pool }),
      };
    },
    [account, activeDraftId, filter, openChatIds, visiblePoolRows],
  );
  const reader = useRef(readCurrentRow);
  useLayoutEffect(() => {
    reader.current = readCurrentRow;
  }, [readCurrentRow]);

  const readLatestRow = useCallback<DraftInventory["readCurrentRow"]>(
    (seen) => reader.current(seen),
    [],
  );
  return {
    rows,
    readCurrentRow: readLatestRow,
    refresh,
  };
}
