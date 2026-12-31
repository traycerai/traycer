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

/** Only an explicit null after a held K creates a durable pending observation. */
export interface RegistrationHistory {
  readonly accepted: Registration;
  /** A legacy PQ pin bound to a different S forbids NK without supplying K. */
  readonly requiresPq?: true;
  readonly pending: {
    readonly registrationRevision: string;
    readonly publicKey: string;
    /** In memory only, an exact replacement awaiting a strict save. */
    readonly pqPublicKey?: string | null;
  } | null;
}

export interface RegistrationStore {
  /** An unscoped legacy caller cannot supply proof for an ordered registration. */
  has(hostId: string): boolean;
  get(registry: string, hostId: string): RegistrationHistory | null;
  /**
   * Decide against the latest history inside the writer. Null leaves it intact.
   * A repeated decision can retry persistence. Keep changed keys pending
   * until strict commit, then publish the same object to get().
   */
  update(
    registry: string,
    hostId: string,
    decide: (
      previous: RegistrationHistory | null,
    ) => RegistrationHistory | null,
    current: () => boolean,
    legacy: () => RegistrationHistory | null,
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
  async update(registry, hostId, decide, current, legacy) {
    const next = decide(this.get(registry, hostId) ?? legacy());
    if (next === null || !current()) return;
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

export function registrationKeysChanged(
  before: Registration,
  after: Registration,
): boolean {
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
    if (
      pqPublicKey === null &&
      (previous.accepted.pqPublicKey !== null ||
        previous.requiresPq ||
        (previous.pending !== null && previous.pending.pqPublicKey !== null))
    )
      return {
        ...previous,
        pending: { registrationRevision, publicKey },
      };
    return accepted;
  }
  if (registrationRevision !== floor.registrationRevision) return "stale";
  if (publicKey !== floor.publicKey) return "conflict";
  // At the floor only a first fill can add material. For a pending
  // registration this completes the replacement over the older accepted pair.
  if (previous.pending !== null) {
    if (previous.pending.pqPublicKey !== undefined)
      return pqPublicKey === previous.pending.pqPublicKey
        ? accepted
        : "conflict";
    return pqPublicKey === null ? previous : accepted;
  }
  if (previous.requiresPq && pqPublicKey === null) return "conflict";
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
        await store.update(
          registry,
          hostId,
          (previous) => {
            if (!authorized(authority, row)) return null;
            const decision = decideRegistration(previous, offer);
            if (
              decision === "conflict" &&
              offer.registrationRevision !== undefined
            )
              reconcile = true;
            if (!read.current()) {
              const floor = previous?.pending ?? previous?.accepted;
              if (
                newer(offer.registrationRevision, floor?.registrationRevision)
              )
                reconcile = true;
              return null;
            }
            if (typeof decision === "string") return null;
            committed = decision;
            logChange =
              previous !== null &&
              decision.pending === null &&
              registrationKeysChanged(previous.accepted, offer);
            return decision;
          },
          () => read.current() && authorized(authority, row),
          () => legacy(hostId),
        );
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
