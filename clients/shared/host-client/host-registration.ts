import { bytesToHex } from "@noble/hashes/utils.js";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import {
  decodeHostPqPublicKey,
  decodeHostPublicKey,
} from "@traycer/protocol/host-transport/remote/noise-channel";

/** One access source and login generation. A narrow listing has its own population. */
export interface RegistryAuthority {
  readonly userId: string;
  readonly signal: AbortSignal;
  canAccess(hostId: string, owner: HostOwnerPrincipal): boolean;
  /** Captured at issue. A loss and regrant must still invalidate the old read. */
  captureAccess?(): (hostId: string, owner: HostOwnerPrincipal) => boolean;
  /** Evidence from the source, never inferred from a successful response.
   * The combined service cannot supply this until all readers are coherent. */
  readonly coverage?: "coherent";
}

export interface RegistrationRead {
  readonly authority: RegistryAuthority;
  /** Independent callers sharing this population use distinct stable handles. */
  readonly caller?: object;
  current(): boolean;
  info(line: string): void;
}

export interface Registration {
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision: string | undefined;
}

export interface RegistrationHistory {
  readonly accepted: Registration;
  /** A higher observation fences use even while storage is outstanding. */
  readonly pending: {
    readonly registrationRevision: string;
    readonly publicKey: string;
    readonly pqPublicKey?: string | null;
  } | null;
}

export type RegistrationRefusal =
  | "stale"
  | "unnumbered"
  | "missing-key"
  | "conflict";
export type Settlement =
  | { kind: "accepted" | "unchanged" | "dirty" }
  | {
      kind:
        | RegistrationRefusal
        | "retired"
        | "unavailable"
        | "disk-disagreement";
    }
  | { kind: "save-failed"; cause: unknown };

export interface RegistrationOffer {
  readonly hostId: string;
  readonly value: Registration;
  readonly minimum: RegistrationHistory | null;
  /** A reply can still advance a numbered registration after another reader
   * started. Only the latest list may replace keys without a number. */
  latestListing?(): boolean;
  current(): boolean;
}

export type RegistrationProgress = (
  ready: ReadonlyMap<string, Settlement>,
) => void;

export interface RegistrationStore {
  get(registry: string, hostId: string): RegistrationHistory | null;
  legacy(registry: string, hostId: string): Registration | null;
  /** Reserve the entire batch synchronously before callbacks. Equal offers
   * still require a receipt. Only the writer knows when acceptance occurred. */
  settle(
    registry: string,
    offers: readonly RegistrationOffer[],
    info: (line: string) => void,
    /** Report effective transitions after publishing the batch, even if delivery retired. */
    committed: (hostIds: readonly string[]) => void,
    /** Publish settled offers after all fences and INFO, before waiting on strict writes. */
    progress: RegistrationProgress | undefined,
  ): ReadonlyMap<string, Settlement> | Promise<ReadonlyMap<string, Settlement>>;
}

type RegistrationObserver = (
  store: RegistrationStore,
  registry: string,
  hostIds: readonly string[],
) => void;
const observers = new Set<RegistrationObserver>();

/** A notice only prompts rechecking captured admissions against the live store. */
export function observeHostRegistrations(
  observer: RegistrationObserver,
): () => void {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

export function settleRegistrations(
  store: RegistrationStore,
  registry: string,
  offers: readonly RegistrationOffer[],
  info: (line: string) => void,
  progress: RegistrationProgress | undefined,
) {
  return store.settle(
    registry,
    offers,
    info,
    (ids) => notifyObservers(store, registry, ids),
    progress,
  );
}

function notifyObservers(
  store: RegistrationStore,
  registry: string,
  ids: readonly string[],
) {
  if (!ids.length || !observers.size) return;
  for (const observer of [...observers]) {
    if (!observers.has(observer)) continue;
    try {
      observer(store, registry, ids);
    } catch {
      console.error("[host-key-pin] registration observer failed");
    }
  }
}

type RegistrationRow = Pick<
  HostListItem,
  "hostId" | "publicKey" | "pqPublicKey" | "registrationRevision"
> & {
  readonly owner?: HostOwnerPrincipal | null;
};

export function authorized(
  authority: RegistryAuthority,
  row: RegistrationRow,
): boolean {
  const { owner, hostId } = row;

  return (
    !!owner &&
    !!hostId &&
    !authority.signal.aborted &&
    (owner.kind === "team" || owner.id === authority.userId) &&
    authority.canAccess(hostId, owner)
  );
}

export function registration(row: RegistrationRow): Registration | null {
  const { registrationRevision, pqPublicKey } = row;
  if (
    pqPublicKey === undefined ||
    (registrationRevision !== undefined &&
      !registrationRevisionSchema.safeParse(registrationRevision).success)
  )
    return null;
  try {
    const publicKey = bytesToHex(decodeHostPublicKey(row.publicKey));
    if (pqPublicKey !== null) decodeHostPqPublicKey(pqPublicKey);
    return { registrationRevision, publicKey, pqPublicKey };
  } catch {
    return null;
  }
}

export function newer(
  next: string | undefined,
  floor: string | undefined,
): boolean {
  return (
    next !== undefined && (floor === undefined || BigInt(next) > BigInt(floor))
  );
}

function changed(before: Registration, after: Registration): boolean {
  return (
    before.publicKey !== after.publicKey ||
    (before.pqPublicKey !== null && before.pqPublicKey !== after.pqPublicKey)
  );
}

export function decideRegistration(
  previous: RegistrationHistory | null,
  offer: Registration,
): RegistrationHistory | RegistrationRefusal {
  const accepted = { accepted: offer, pending: null };
  if (!previous) return accepted;
  const floor = previous.pending ?? previous.accepted;
  const { registrationRevision, publicKey, pqPublicKey } = offer;
  if (
    registrationRevision !== undefined &&
    newer(registrationRevision, floor.registrationRevision)
  ) {
    if (
      (previous.accepted.pqPublicKey !== null || floor.pqPublicKey != null) &&
      pqPublicKey === null
    )
      return {
        accepted: previous.accepted,
        pending: { registrationRevision, publicKey },
      };
    return accepted;
  }
  if (registrationRevision !== floor.registrationRevision)
    return registrationRevision === undefined ? "unnumbered" : "stale";
  if (publicKey !== floor.publicKey) return "conflict";
  if (floor.pqPublicKey != null && floor.pqPublicKey !== pqPublicKey)
    return pqPublicKey === null ? "missing-key" : "conflict";
  if (
    previous.pending &&
    pqPublicKey === null &&
    previous.accepted.pqPublicKey !== null
  )
    return previous;
  return accepted;
}

const registries = new Map<string, Map<string, RegistrationHistory>>();

export const memoryRegistrations: RegistrationStore = {
  get(registry, hostId) {
    const state = registries.get(registry)?.get(hostId);
    return (state?.pending ?? state?.accepted)?.registrationRevision ===
      undefined
      ? null
      : (state ?? null);
  },
  legacy(registry, hostId) {
    const state = registries.get(registry)?.get(hostId);
    return state &&
      !state.pending &&
      state.accepted.registrationRevision === undefined
      ? state.accepted
      : null;
  },
  settle(registry, offers, info, committed) {
    const entries =
      registries.get(registry) ?? new Map<string, RegistrationHistory>();
    registries.set(registry, entries);

    const replacements: string[] = [];
    const transitions: string[] = [];
    const receipts = new Map(
      offers.map(
        ({ hostId, value, minimum, current }): [string, Settlement] => {
          if (!current()) {
            return [hostId, { kind: "retired" }];
          }
          const before = entries.get(hostId) ?? minimum;
          const next = decideRegistration(before, value);
          if (typeof next === "string") {
            return [hostId, { kind: next }];
          }
          entries.set(hostId, next);
          if (next.pending) {
            if (
              before?.pending?.registrationRevision !==
              next.pending.registrationRevision
            )
              transitions.push(hostId);
            return [hostId, { kind: "missing-key" }];
          }
          const prior = before?.accepted;
          const replaced = prior && changed(prior, value);
          if (
            prior &&
            !before?.pending &&
            !replaced &&
            prior.pqPublicKey === value.pqPublicKey &&
            prior.registrationRevision === value.registrationRevision
          )
            return [hostId, { kind: "unchanged" }];
          if (replaced) replacements.push(hostId);
          transitions.push(hostId);
          return [hostId, { kind: "accepted" }];
        },
      ),
    );
    for (const id of replacements)
      info(
        `[host-key-pin] accepted changed key host=${id.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
      );
    committed(transitions);
    return receipts;
  },
};

// A desktop renderer mirrors receipts from its own main process. Sequence
// orders snapshot/live overlap, including a fill at the same revision. No
// second settlement, pin write or acceptance log runs in the window.
const mirrored = new Map<string, number>();
export function mirrorRegistrations(
  changes: readonly {
    registry: string;
    hostId: string;
    history: RegistrationHistory;
    sequence: number;
  }[],
): void {
  const updated = new Map<string, string[]>();
  for (const { registry, hostId, history, sequence } of changes) {
    const key = JSON.stringify([registry, hostId]);
    if (sequence <= (mirrored.get(key) ?? 0)) continue;
    mirrored.set(key, sequence);
    const entries =
      registries.get(registry) ?? new Map<string, RegistrationHistory>();
    registries.set(registry, entries);
    entries.set(hostId, history);
    const ids = updated.get(registry) ?? [];
    ids.push(hostId);
    updated.set(registry, ids);
  }
  for (const [registry, ids] of updated)
    notifyObservers(memoryRegistrations, registry, ids);
}

export function clearRegistrations(): void {
  registries.clear();
  mirrored.clear();
}

/** Never use first-k for a new dial. Only an already attached legacy leg
 * may continue its dispatched work after the first fill on the same S. */
export function registrationStatus(
  store: RegistrationStore,
  registry: string,
  authority: RegistryAuthority,
  row: RegistrationRow,
): "current" | "first-k" | "stale" {
  if (!authorized(authority, row)) return "stale";
  const state = store.get(registry, row.hostId);
  if (state?.pending) return "stale";
  const accepted = state?.accepted ?? store.legacy(registry, row.hostId);
  if (!accepted || accepted.registrationRevision !== row.registrationRevision)
    return "stale";
  try {
    if (accepted.publicKey !== bytesToHex(decodeHostPublicKey(row.publicKey)))
      return "stale";
  } catch {
    return "stale";
  }
  if (accepted.pqPublicKey === row.pqPublicKey) return "current";
  return row.pqPublicKey === null && accepted.pqPublicKey !== null
    ? "first-k"
    : "stale";
}
