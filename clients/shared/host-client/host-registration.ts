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

/** One authenticated directory scope. Abort it on withdrawal, even for the same user. */
export interface RegistryAuthority {
  readonly userId: string;
  readonly signal: AbortSignal;
  canAccess(hostId: string, owner: HostOwnerPrincipal): boolean;
}

export interface RegistrationRead {
  readonly authority: RegistryAuthority;
  /** Includes supersession by another request in this scope. */
  current(): boolean;
  info(line: string): void;
}

interface Registration {
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision: string | undefined;
}

/** The only incomplete observation retained is an explicit null after a held K. */
export interface RegistrationHistory {
  readonly accepted: Registration;
  readonly pending: {
    readonly registrationRevision: string;
    readonly publicKey: string;
  } | null;
}

export interface RegistrationStore {
  /** An unscoped legacy caller cannot supply proof for an ordered registration. */
  has(hostId: string): boolean;
  get(registry: string, hostId: string): RegistrationHistory | null;
  /**
   * Decide against the latest history inside the writer. Null leaves it intact.
   * Publish the same object to get() only after the commit succeeds.
   */
  update(
    registry: string,
    hostId: string,
    decide: (
      previous: RegistrationHistory | null,
    ) => RegistrationHistory | null,
  ): Promise<void>;
}

const registries = new Map<string, Map<string, RegistrationHistory>>();

export const memoryRegistrations: RegistrationStore = {
  has(hostId) {
    for (const entries of registries.values()) {
      if (entries.has(hostId)) return true;
    }
    return false;
  },
  get(registry, hostId) {
    return registries.get(registry)?.get(hostId) ?? null;
  },
  async update(registry, hostId, decide) {
    const next = decide(this.get(registry, hostId));
    if (next === null) return;
    let entries = registries.get(registry);
    if (!entries) {
      entries = new Map();
      registries.set(registry, entries);
    }
    entries.set(hostId, next);
  },
};

export function clearRegistrations(): void {
  registries.clear();
  approved = new WeakMap();
  observations.clear();
}

type RegistrationRow = Pick<
  HostListItem,
  "hostId" | "publicKey" | "pqPublicKey" | "registrationRevision"
> & {
  readonly owner?: HostOwnerPrincipal | null;
};

function authorized(
  authority: RegistryAuthority,
  row: RegistrationRow,
): boolean {
  const { owner, hostId } = row;
  return (
    hostId.length > 0 &&
    owner !== undefined &&
    owner !== null &&
    (owner.kind === "team" || owner.id === authority.userId) &&
    !authority.signal.aborted &&
    authority.canAccess(hostId, owner)
  );
}

function registration(row: HostListItem): Registration | null {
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

function newer(next: string | undefined, floor: string | undefined): boolean {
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

function decideRegistration(
  previous: RegistrationHistory | null,
  offer: Registration,
): RegistrationHistory | "stale" | "conflict" {
  const accepted: RegistrationHistory = { accepted: offer, pending: null };
  if (previous === null) return accepted;
  const floor = previous.pending ?? previous.accepted;
  const { registrationRevision, publicKey, pqPublicKey } = offer;
  if (
    registrationRevision !== undefined &&
    newer(registrationRevision, floor.registrationRevision)
  ) {
    if (previous.accepted.pqPublicKey !== null && pqPublicKey === null)
      return {
        accepted: previous.accepted,
        pending: { registrationRevision, publicKey },
      };
    return accepted;
  }
  if (registrationRevision !== floor.registrationRevision) return "stale";
  if (publicKey !== floor.publicKey) return "conflict";
  // At the floor only a first fill can add material. For a pending
  // registration this completes the replacement over the older accepted pair.
  if (previous.pending !== null)
    return pqPublicKey === null ? "stale" : accepted;
  if (pqPublicKey === previous.accepted.pqPublicKey) return previous;
  return previous.accepted.pqPublicKey === null ? accepted : "conflict";
}

/** Check the captured registration at use without learning anything from it. */
export function isRegistrationCurrent(
  store: RegistrationStore,
  registry: string,
  authority: RegistryAuthority,
  row: RegistrationRow,
): boolean {
  const state = store.get(registry, row.hostId);
  if (state === null || state.pending !== null || !authorized(authority, row))
    return false;
  const accepted = state.accepted;
  if (
    accepted.registrationRevision !== row.registrationRevision ||
    accepted.pqPublicKey !== row.pqPublicKey
  )
    return false;
  try {
    return (
      accepted.publicKey === bytesToHex(decodeHostPublicKey(row.publicKey))
    );
  } catch {
    return false;
  }
}

/** For a full authorized directory response, before any ownership partition. */
export async function admitHostRegistrations(
  store: RegistrationStore,
  registry: string,
  rows: readonly HostListItem[],
  read: RegistrationRead,
  legacy: (hostId: string) => RegistrationHistory | null,
): Promise<{ hosts: HostListItem[]; reconcile: boolean }> {
  const { authority } = read;
  const groups = Map.groupBy(rows, (row) => row.hostId);
  const offers = rows.map((row) =>
    groups.get(row.hostId)?.length === 1 ? registration(row) : null,
  );
  let reconcile = false;
  const admitted = await Promise.all(
    rows.map(async (row, index) => {
      const offer = offers[index];
      if (!authorized(authority, row)) return false;
      const { hostId } = row;
      if (offer === null) {
        reconcile = true;
        return false;
      }
      let committed: RegistrationHistory | null = null;
      let logChange = false;
      try {
        await store.update(registry, hostId, (stored) => {
          if (!authorized(authority, row)) return null;
          const previous = stored ?? legacy(hostId);
          const decision = decideRegistration(previous, offer);
          if (
            decision === "conflict" &&
            offer.registrationRevision !== undefined
          )
            reconcile = true;
          if (!read.current()) {
            const floor = previous?.pending ?? previous?.accepted;
            if (newer(offer.registrationRevision, floor?.registrationRevision))
              reconcile = true;
            return null;
          }
          if (typeof decision === "string") return null;
          committed = decision;
          logChange =
            previous !== null &&
            decision.pending === null &&
            changed(previous.accepted, offer);
          return decision === stored ? null : decision;
        });
      } catch {
        // A strict save failure withholds just this computer.
        return false;
      }
      if (
        committed === null ||
        !read.current() ||
        !authorized(authority, row) ||
        store.get(registry, hostId) !== committed
      )
        return false;
      if (offer.registrationRevision !== undefined) {
        approved.set(row, { store, registry, authority });
        publishRegistration({
          kind: "registration",
          registry,
          hostId,
          history: committed,
        });
      }
      if (logChange) {
        const safeId = hostId.replace(/[^a-zA-Z0-9_.-]/g, "_");
        read.info(`[host-key-pin] accepted changed key host=${safeId}`);
      }
      return true;
    }),
  );
  return {
    hosts: rows.filter(
      (row, index) =>
        admitted[index] &&
        read.current() &&
        isRegistrationCurrent(store, registry, authority, row),
    ),
    reconcile: reconcile && !authority.signal.aborted,
  };
}

// A parsed field alone is never evidence that this row came through the
// opt-in read. Keep the proof in this process and out of every DTO.
interface Approval {
  readonly store: RegistrationStore;
  readonly registry: string;
  readonly authority: RegistryAuthority;
}
let approved = new WeakMap<HostListItem, Approval>();

export function stillApproved(row: HostListItem): boolean {
  const proof = approved.get(row);
  return (
    proof !== undefined &&
    isRegistrationCurrent(proof.store, proof.registry, proof.authority, row)
  );
}

export function withDirectoryStatus(
  row: HostListItem,
  status: HostListItem["status"],
): HostListItem {
  const updated = { ...row, status };
  const proof = approved.get(row);
  if (proof) approved.set(updated, proof);
  return updated;
}

/** Only committed directory decisions flow from desktop main to a renderer.
 * A pending observation raises the floor but carries no new dial authority. */
export interface RegistrationSignal {
  readonly kind: "registration";
  readonly registry: string;
  readonly hostId: string;
  readonly history: RegistrationHistory;
}

const observations = new Map<string, RegistrationSignal>();
const observers = new Set<(signal: RegistrationSignal) => void>();

export function observeRegistrations(
  listener: (signal: RegistrationSignal) => void,
): () => void {
  observers.add(listener);
  return () => {
    observers.delete(listener);
  };
}

export function snapshotRegistrations(): RegistrationSignal[] {
  return [...observations.values()];
}

function publishRegistration(signal: RegistrationSignal): void {
  const key = JSON.stringify([signal.registry, signal.hostId]);
  if (observations.get(key)?.history === signal.history) return;
  observations.set(key, signal);
  for (const observer of observers) {
    try {
      observer(signal);
    } catch {
      console.error("[host-key-pin] registration observer failed");
    }
  }
}

/** Mirror main's decision without running a second admission or writing disk.
 * The startup subscription overlaps the runner's subscription. A late snapshot
 * cannot undo a live replacement or a first K at the accepted revision. */
export function mirrorRegistration(signal: RegistrationSignal): boolean {
  const { registry, hostId, history } = signal;
  const next = history.pending ?? history.accepted;
  if (next.registrationRevision === undefined) return false;
  const previous = memoryRegistrations.get(registry, hostId);
  if (previous !== null) {
    const floor = previous.pending ?? previous.accepted;
    if (floor.registrationRevision === next.registrationRevision) {
      if (
        next.publicKey !== floor.publicKey ||
        history.pending !== null ||
        history.accepted.pqPublicKey === null ||
        (previous.pending === null && previous.accepted.pqPublicKey !== null)
      )
        return false;
    } else if (!newer(next.registrationRevision, floor.registrationRevision))
      return false;
  }
  let entries = registries.get(registry);
  if (!entries) {
    entries = new Map();
    registries.set(registry, entries);
  }
  entries.set(hostId, history);
  publishRegistration(signal);
  return true;
}
