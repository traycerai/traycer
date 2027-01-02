import type {
  EpicListHome,
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HistoryItem } from "@/components/home/data/home-page.data";

export type HistoryListedTask = ListTaskLight & {
  readonly syncPending?: true;
  readonly listedByPeerId: string;
};

export type HistoryListedPage = Omit<ListTasksResponse, "tasks"> & {
  readonly tasks: HistoryListedTask[];
};

export interface HistoryRowEvidence {
  readonly home: EpicListHome | undefined;
  readonly listedByPeerId: string;
}

// The task grant is independent of membership in the environment that owns it.
export function directlyGrantedTask(
  row: ListTaskLight,
  viewerId: string | null,
) {
  const grant = row.epic?.permission ?? row.phase?.permission;
  return grant?.accessType === "direct" && grant.userId === viewerId;
}

export function historyRowEvidence(
  item: Pick<HistoryItem, "home" | "isLocalHome" | "listedByPeerId">,
): HistoryRowEvidence {
  const { listedByPeerId } = item;
  const listedHome = listedByPeerId === POOL_HOST_ID ? "cloud" : item.home;
  return {
    home:
      item.isLocalHome === true || item.home === "local" ? "local" : listedHome,
    listedByPeerId,
  };
}

export interface HistoryActionScope {
  readonly userId: string | null;
  readonly peerId: string | null;
  readonly listPeerId: string | null;
}

export function historyActionScopeMatches(
  captured: HistoryActionScope,
  current: HistoryActionScope,
): boolean {
  return (
    captured.peerId !== null &&
    captured.peerId === current.peerId &&
    captured.listPeerId !== null &&
    captured.listPeerId === current.listPeerId &&
    captured.userId === current.userId
  );
}

/** Only account listing provenance identifies a cloud row without a home field. */
export function ownedCloudHistoryRow(
  row: ListTaskLight,
  hostId: string,
  userId: string | null,
): boolean {
  const grant = row.epic?.permission;
  return (
    (row.home === "cloud" ||
      (hostId === POOL_HOST_ID && row.home === undefined)) &&
    grant?.accessType === "direct" &&
    grant.userId === userId &&
    grant.role === "owner"
  );
}

export function withHistoryRowPeer(
  row: ListTaskLight,
  peerId: string,
): HistoryListedTask {
  return { ...row, listedByPeerId: peerId };
}

/** Pending work belongs to the serving host. A fresh empty answer clears
 * the display fact even when the winning row came from a cached page. */
export function withHistorySyncPending(
  row: HistoryListedTask,
  pending: ReadonlySet<string>,
): HistoryListedTask {
  const id = row.epic?.light?.id;
  if (id && pending.has(id)) return { ...row, syncPending: true };
  if (!row.syncPending) return row;
  const { syncPending: _pending, ...clear } = row;
  return clear;
}

/** Wire and cached pages are read under an address. A composed row may
 * already carry the different peer that contributed it. */
export function historyPageFromAddress(
  page: ListTasksResponse,
  peerId: string,
): HistoryListedPage {
  const pending = new Set(page.syncPendingTaskIds);
  return {
    ...page,
    tasks: page.tasks.map((row) =>
      withHistorySyncPending(
        withHistoryRowPeer(
          row,
          "listedByPeerId" in row && typeof row.listedByPeerId === "string"
            ? row.listedByPeerId
            : peerId,
        ),
        pending,
      ),
    ),
  };
}

/** The cloud page and its local contribution can be served by different peers. */
export function historyRowPeerId(
  pagePeerId: string | null,
  servingPeerId: string | null,
  row: HistoryRowEvidence | undefined,
  poolTookOver: boolean,
): string | null {
  if (row === undefined) return null;
  const { home, listedByPeerId } = row;
  if (poolTookOver) return home === "cloud" ? POOL_HOST_ID : null;
  if (home === "local") {
    // A context read from the serving computer can identify a local home
    // even while the pool's page still lists the cloud copy.
    return servingPeerId !== POOL_HOST_ID &&
      (listedByPeerId === POOL_HOST_ID || listedByPeerId === servingPeerId)
      ? servingPeerId
      : null;
  }
  if (listedByPeerId === POOL_HOST_ID)
    return home === "cloud" && pagePeerId === POOL_HOST_ID
      ? POOL_HOST_ID
      : null;
  return listedByPeerId === servingPeerId ? listedByPeerId : null;
}
