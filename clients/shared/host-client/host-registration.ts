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

export interface WithheldRegistration {
  readonly hostId: string;
  readonly reason:
    | "access"
    | "duplicate"
    | "invalid"
    | "unnumbered"
    | "stale"
    | "conflict"
    | "missing-key"
    | "unconfirmed"
    | "store-unavailable"
    | "save-failed";
}

interface RegistrationDecision {
  readonly hosts: HostListItem[];
  readonly withheld: WithheldRegistration[];
  readonly reconcile: boolean;
}

/** A retained result can outlive a neighbour's access or registration during a confirmation. */
export function recheckRegistrations(
  store: RegistrationStore | undefined,
  registry: string,
  read: RegistrationRead,
  decision: RegistrationDecision,
): RegistrationDecision {
  const withheld = [...decision.withheld];
  const hosts = decision.hosts.filter((row) => {
    if (
      store &&
      read.current() &&
      isRegistrationCurrent(store, registry, read.authority, row)
    )
      return true;
    const reason = authorized(read.authority, row) ? "stale" : "access";
    withheld.push({ hostId: row.hostId, reason });
    return false;
  });
  return { hosts, withheld, reconcile: decision.reconcile };
}

// An overtaken reply can ask the current reader to confirm a higher
// number. It cannot supply a row, a key or an admission.
function needsConfirmation(
  observations: readonly HostListItem[] | undefined,
  authority: RegistryAuthority,
  offer: Registration,
  previous: RegistrationHistory | null,
): boolean {
  const floor = previous?.pending ?? previous?.accepted;
  return (
    observations?.some((row) => {
      if (!authorized(authority, row)) return false;
      const hint = registration(row);
      return (
        hint !== null &&
        newer(hint.registrationRevision, offer.registrationRevision) &&
        !newer(floor?.registrationRevision, hint.registrationRevision)
      );
    }) ?? false
  );
}

/** For a full authorized directory response, before any ownership partition. */
export async function admitHostRegistrations(
  store: RegistrationStore | undefined,
  registry: string,
  rows: readonly HostListItem[],
  read: RegistrationRead,
  legacy: (hostId: string) => RegistrationHistory | null,
  superseded: readonly HostListItem[] | void,
): Promise<RegistrationDecision> {
  const { authority } = read;
  const groups = Map.groupBy(rows, (row) => row.hostId);
  const earlier = Map.groupBy(superseded ?? [], (row) => row.hostId);
  async function decide(
    group: HostListItem[],
  ): Promise<WithheldRegistration["reason"] | null> {
    const row = group[0];
    const { hostId } = row;
    if (!read.current() || !authorized(authority, row)) return "access";
    if (group.length !== 1) return "duplicate";
    if (row.registrationRevision === undefined) return "unnumbered";
    const offer = registration(row);
    if (!offer) return "invalid";
    if (!store) return "store-unavailable";
    let reason: WithheldRegistration["reason"] | null = "stale";
    let committed: RegistrationHistory | null = null;
    let logChange = false;
    try {
      await store.update(registry, hostId, (stored) => {
        if (!read.current() || !authorized(authority, row)) return null;
        const previous = stored ?? legacy(hostId);
        if (
          needsConfirmation(earlier.get(hostId), authority, offer, previous)
        ) {
          reason = "unconfirmed";
          return null;
        }
        const decision = decideRegistration(previous, offer);
        if (typeof decision === "string") {
          reason = decision;
          return null;
        }
        committed = decision;
        reason = decision.pending === null ? null : "missing-key";
        logChange =
          previous !== null &&
          decision.pending === null &&
          changed(previous.accepted, offer);
        return decision === stored ? null : decision;
      });
    } catch {
      return "save-failed";
    }
    // A completed save owns the log even if a newer request now owns delivery.
    if (logChange) {
      const safeId = hostId.replace(/[^a-zA-Z0-9_.-]/g, "_");
      read.info(`[host-key-pin] accepted changed key host=${safeId}`);
    }
    if (committed !== null && store.get(registry, hostId) !== committed)
      return "stale";
    return reason;
  }
  const decisions = await Promise.all(Array.from(groups.values(), decide));
  const hosts: HostListItem[] = [];
  const withheld: WithheldRegistration[] = [];
  let index = 0;
  for (const [hostId, group] of groups) {
    const reason = decisions[index++];
    if (reason === null) hosts.push(group[0]);
    else withheld.push({ hostId, reason });
  }
  return recheckRegistrations(store, registry, read, {
    hosts,
    withheld,
    reconcile:
      !authority.signal.aborted &&
      withheld.some(
        ({ reason }) => reason === "unconfirmed" || reason === "conflict",
      ),
  });
}
