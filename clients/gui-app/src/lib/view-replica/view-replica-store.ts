import { useCallback, useMemo, useSyncExternalStore } from "react";
import { createIndexedDbViewReplicaBackend } from "@traycer-clients/shared/view-replica/indexeddb-backend";
import {
  viewReplicaSlotKey,
  type ViewReplicaAddress,
} from "@traycer-clients/shared/view-replica/identity";
import type { ViewReplicaService } from "@traycer-clients/shared/view-replica/service";
import {
  ViewReplicaStore,
  type ViewReplicaEviction,
} from "@traycer-clients/shared/view-replica/store";
import type { CloudVerdictLoss } from "@/stores/auth/auth-store";
import { persistKey } from "@/lib/persist/keys";

/** One origin database for every account; pages are keyed account first. */
export const VIEW_REPLICA_DB_NAME = persistKey("view-replica-v1");

/**
 * This renderer's replica tier. Each window warms its own memory from the
 * shared database at sign-in and writes the answers it receives.
 */
export const viewReplicaStore = new ViewReplicaStore(
  createIndexedDbViewReplicaBackend(
    () => globalThis.indexedDB,
    VIEW_REPLICA_DB_NAME,
  ),
);

/**
 * The cached page at `address` that may paint now, or `null`: read from the
 * warmed store and admitted through the service's paint gate, synchronously.
 * Re-reads when the store changes or the gate's registration does, and
 * returns the same page object while neither has.
 */
export function useViewReplicaPaint<Page>(
  service: ViewReplicaService<Page>,
  address: ViewReplicaAddress | null,
): Page | null {
  return useViewReplicaPaintWithGeneration(service, address)?.page ?? null;
}

/** A page that may paint, with the source generation it was stored with. */
export interface ViewReplicaPaint<Page> {
  readonly page: Page;
  readonly sourceGeneration: number | null;
}

/**
 * {@link useViewReplicaPaint}, with the hit's `sourceGeneration` read from
 * the same store read as the page. Returns the same object while neither
 * the store nor the gate has changed.
 */
export function useViewReplicaPaintWithGeneration<Page>(
  service: ViewReplicaService<Page>,
  address: ViewReplicaAddress | null,
): ViewReplicaPaint<Page> | null {
  const read = useMemo(() => createPaintReader(service), [service]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribeStore = viewReplicaStore.subscribe(listener);
      const unsubscribeGate = service.subscribe(listener);
      return () => {
        unsubscribeStore();
        unsubscribeGate();
      };
    },
    [service],
  );
  return useSyncExternalStore(subscribe, () => read(address));
}

function createPaintReader<Page>(
  service: ViewReplicaService<Page>,
): (address: ViewReplicaAddress | null) => ViewReplicaPaint<Page> | null {
  let last: {
    readonly slot: string;
    readonly storeVersion: number;
    readonly gateVersion: number;
    readonly hit: ViewReplicaPaint<Page> | null;
    readonly paint: ViewReplicaPaint<Page> | null;
  } | null = null;
  return (address) => {
    if (address === null) return null;
    const slot = viewReplicaSlotKey(address);
    const storeVersion = viewReplicaStore.version();
    const gateVersion = service.version();
    if (
      last !== null &&
      last.slot === slot &&
      last.storeVersion === storeVersion &&
      last.gateVersion === gateVersion
    ) {
      return last.paint;
    }
    const hit = viewReplicaStore.read(service, address);
    // Another slot's write: the gate composes a new page from the same stored
    // one, so asking it again would only change the paint's identity.
    if (
      last !== null &&
      last.slot === slot &&
      last.gateVersion === gateVersion &&
      sameHit(last.hit, hit)
    ) {
      last = { ...last, storeVersion };
      return last.paint;
    }
    const page =
      hit === null
        ? null
        : service.paintableFrom(service.admitFirstPaint(hit.page, address));
    const paint = paintOf(last?.paint ?? null, page, hit?.sourceGeneration);
    last = { slot, storeVersion, gateVersion, hit, paint };
    return paint;
  };
}

function sameHit<Page>(
  a: ViewReplicaPaint<Page> | null,
  b: ViewReplicaPaint<Page> | null,
): boolean {
  return a?.page === b?.page && a?.sourceGeneration === b?.sourceGeneration;
}

/** The paint for `page`: the same object as `previous` while the page and
 * its generation are, so an effect keyed on it does not re-run on an
 * unrelated slot's write. */
function paintOf<Page>(
  previous: ViewReplicaPaint<Page> | null,
  page: Page | null,
  sourceGeneration: number | null | undefined,
): ViewReplicaPaint<Page> | null {
  if (page === null || sourceGeneration === undefined) return null;
  if (
    previous !== null &&
    previous.page === page &&
    previous.sourceGeneration === sourceGeneration
  ) {
    return previous;
  }
  return { page, sourceGeneration };
}

/**
 * What losing the cloud verdict does to the replica, by why it was lost: an
 * unreachable authn or a refused token keeps the pages, a refused account
 * drops them. `ended-elsewhere` keeps them too: another window saw a refusal
 * this one cannot classify, and only a confirmed account refusal removes.
 */
export function viewReplicaEvictionForVerdictLoss(
  loss: CloudVerdictLoss,
  accountId: string,
): ViewReplicaEviction {
  switch (loss) {
    case "unreachable":
      return { kind: "transport-unavailable" };
    case "session-rejected":
    case "ended-elsewhere":
      return { kind: "credential-refused" };
    case "account-unavailable":
      return { kind: "account-refused", accountId };
  }
}
