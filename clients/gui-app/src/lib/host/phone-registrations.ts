import type { HostListItem } from "@traycer/protocol/host/host-status";
import { z } from "zod";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import {
  decideRegistration,
  newer,
  registration,
  type Registration,
  type RegistrationHistory,
  type RegistrationStore,
  type RegistrationOffer,
  type Settlement,
} from "@traycer-clients/shared/host-client/host-registration";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { phoneRegistrationKey } from "@/lib/persist/keys";

const historySchema = z.object({
  accepted: z.object({
    registrationRevision: registrationRevisionSchema.optional(),
    publicKey: z.string(),
    pqPublicKey: z.string().nullable(),
  }),
  pending: z
    .object({
      registrationRevision: registrationRevisionSchema,
      publicKey: z.string(),
    })
    .nullable(),
});

// The keys a released version saved. They bound the first live observation and
// are never one themselves. A computer saved without a second key may get one.
const releasedSchema = z.object({
  released: z.object({
    publicKey: z.string(),
    pqPublicKey: z.string().nullable(),
  }),
});

interface Stored {
  readonly history: RegistrationHistory | null;
  readonly released: Registration | null;
}

function decode(hostId: string, raw: string): Stored | null {
  try {
    const json: unknown = JSON.parse(raw);
    const old = releasedSchema.safeParse(json);
    if (old.success) {
      const released = registration({
        hostId,
        registrationRevision: undefined,
        ...old.data.released,
      });
      return released && { history: null, released };
    }
    const history = decodeHistory(hostId, json);
    return history && { history, released: null };
  } catch {
    return null;
  }
}

function decodeHistory(
  hostId: string,
  json: unknown,
): RegistrationHistory | null {
  const row = historySchema.parse(json);
  const accepted = registration({ hostId, ...row.accepted });
  if (!accepted) return null;
  const { pending } = row;
  if (!pending) return { accepted, pending };
  if (
    !accepted.pqPublicKey ||
    !newer(pending.registrationRevision, accepted.registrationRevision)
  )
    return null;
  const next = registration({ hostId, ...pending, pqPublicKey: null });
  return next
    ? { accepted, pending: { ...pending, publicKey: next.publicKey } }
    : null;
}

// Reconcile an unsaved local observation with a different window's durable
// history. Replay only facts, never another window's right to use a row.
function reconcile(
  disk: RegistrationHistory,
  local: RegistrationHistory,
): RegistrationHistory {
  const [older, later] = newer(
    disk.accepted.registrationRevision,
    local.accepted.registrationRevision,
  )
    ? [local, disk]
    : [disk, local];
  const accepted = decideRegistration(older, later.accepted);
  const history = typeof accepted === "string" ? older : accepted;
  if (!later.pending) return history;
  const next = decideRegistration(history, {
    ...later.pending,
    pqPublicKey: null,
  });
  return typeof next === "string" ? history : next;
}

interface Entry {
  history: RegistrationHistory | null;
  released: Registration | null;
  saved: string | null;
  invalid: boolean;
}

function sameRegistration(a: Registration, b: Registration): boolean {
  return (
    a.registrationRevision === b.registrationRevision &&
    a.publicKey === b.publicKey &&
    a.pqPublicKey === b.pqPublicKey
  );
}

export interface PhoneRegistrations extends RegistrationStore {
  /** A legacy cache can seed first launch only before any device observation. */
  canSeed(registry: string, row: HostListItem, legacy: boolean): boolean;
  /**
   * Keeps the keys a released version saved as read-only minimums, before any
   * live answer. They survive a later answer that lists the computer without
   * its second key, and the saved list being replaced.
   */
  keepReleased(registry: string, rows: readonly HostListItem[]): void;
}

/** Of the keys several accounts saved, those with a second key say more. */
function fuller(
  held: Registration | null,
  other: Registration | null,
): Registration | null {
  return held?.pqPublicKey || !other?.pqPublicKey ? (held ?? other) : other;
}

function minimumOf({ released }: Entry): RegistrationHistory | null {
  return released && { accepted: released, pending: null };
}

/** A first second key replaces nothing. */
function replacesKeys(prior: Registration, value: Registration): boolean {
  return (
    prior.publicKey !== value.publicKey ||
    (prior.pqPublicKey !== null && prior.pqPublicKey !== value.pqPublicKey)
  );
}

export function phoneRegistrations(): PhoneRegistrations {
  const entries = new Map<string, Entry>();

  function read(key: string, id: string): Entry {
    let entry = entries.get(key);
    if (!entry) {
      entry = { history: null, released: null, saved: null, invalid: false };
      entries.set(key, entry);
    }
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      // Do not overwrite an unreadable incumbent.
      entry.invalid = true;
      return entry;
    }
    if (raw === entry.saved && !entry.invalid) return entry;
    entry.saved = raw;
    const disk = raw === null ? null : decode(id, raw);
    entry.invalid = raw !== null && !disk;
    entry.released = fuller(entry.released, disk?.released ?? null);
    if (disk?.history)
      entry.history = entry.history
        ? reconcile(disk.history, entry.history)
        : disk.history;
    return entry;
  }

  function visible(registry: string, id: string) {
    const entry = read(phoneRegistrationKey(registry, id), id);
    return entry.invalid ? null : entry.history;
  }
  // Reserve the entire batch before yielding to a writer in another window.
  // Old registrations stop being usable even when the phone is out of space.
  function reserve(
    registry: string,
    offer: RegistrationOffer,
    changes: string[],
    replacements: Set<string>,
  ): Settlement {
    if (!offer.current()) return { kind: "retired" };
    const { hostId, value } = offer;
    const entry = read(phoneRegistrationKey(registry, hostId), hostId);
    if (entry.invalid) return { kind: "unavailable" };
    const before = entry.history ?? minimumOf(entry) ?? offer.minimum;
    const after = decideRegistration(before, value);
    if (typeof after === "string") return { kind: after };
    entry.history = after;
    if (after.pending) {
      if (
        before?.pending?.registrationRevision !==
        after.pending.registrationRevision
      )
        changes.push(hostId);
      return { kind: "missing-key" };
    }
    const prior = before?.accepted;
    if (prior && sameRegistration(prior, value)) return { kind: "unchanged" };
    if (prior && replacesKeys(prior, value)) replacements.add(hostId);
    changes.push(hostId);
    return { kind: "accepted" };
  }

  function persist(
    registry: string,
    offer: RegistrationOffer,
    receipt: Settlement,
    replacements: Set<string>,
  ): Settlement {
    const { hostId, value } = offer;
    if (!offer.current()) return { kind: "retired" };
    const key = phoneRegistrationKey(registry, hostId);
    const entry = read(key, hostId);
    if (entry.invalid || !entry.history) return { kind: "unavailable" };
    const next = decideRegistration(entry.history, value);
    if (typeof next === "string") return { kind: next };
    const raw = JSON.stringify(next);
    if (entry.saved === raw) {
      replacements.delete(hostId);
      return receipt;
    }
    try {
      window.localStorage.setItem(key, raw);
      entry.saved = raw;
    } catch {
      if (!next.pending) return { kind: "dirty" };
    }
    return receipt;
  }

  return {
    canSeed(registry, row, legacy) {
      const entry = read(
        phoneRegistrationKey(registry, row.hostId),
        row.hostId,
      );
      if (entry.invalid || entry.history?.pending) return false;
      const value = registration(row);
      if (!entry.history)
        return (
          legacy &&
          value !== null &&
          value.registrationRevision === undefined &&
          (!entry.released || sameRegistration(value, entry.released))
        );
      return value !== null && sameRegistration(value, entry.history.accepted);
    },
    keepReleased(registry, rows) {
      for (const row of rows) {
        const { hostId, publicKey, pqPublicKey } = row;
        const released = registration({
          hostId,
          publicKey,
          pqPublicKey,
          registrationRevision: undefined,
        });
        if (!released) continue;
        const key = phoneRegistrationKey(registry, hostId);
        const entry = read(key, hostId);
        if (entry.invalid || entry.history) continue;
        const kept = fuller(entry.released, released);
        if (kept === entry.released) continue;
        entry.released = kept;
        void requireAccountStorageLock(() => {
          // A live observation in any window already carries its own minimum.
          const now = read(key, hostId);
          if (now.invalid || now.history) return;
          const raw = JSON.stringify({ released: now.released });
          if (now.saved === raw) return;
          window.localStorage.setItem(key, raw);
          now.saved = raw;
        }).catch(() => undefined);
      }
    },
    get(registry, id) {
      const history = visible(registry, id);
      return history &&
        (history.pending || history.accepted.registrationRevision !== undefined)
        ? history
        : null;
    },
    legacy(registry, id) {
      const history = visible(registry, id);
      return history &&
        !history.pending &&
        history.accepted.registrationRevision === undefined
        ? history.accepted
        : null;
    },
    async settle(registry, offers, info, committed) {
      const result = new Map<string, Settlement>();
      const changes: string[] = [];
      const replacements = new Set<string>();
      const writes: RegistrationOffer[] = [];
      for (const offer of offers) {
        const receipt = reserve(registry, offer, changes, replacements);
        result.set(offer.hostId, receipt);
        if (
          receipt.kind === "accepted" ||
          receipt.kind === "unchanged" ||
          receipt.kind === "missing-key"
        )
          writes.push(offer);
      }
      if (!writes.length) return result;
      await requireAccountStorageLock(() => {
        for (const offer of writes) {
          const receipt = result.get(offer.hostId);
          if (receipt)
            result.set(
              offer.hostId,
              persist(registry, offer, receipt, replacements),
            );
        }
      }).catch(() => {
        for (const [id, receipt] of result) {
          if (receipt.kind === "accepted" || receipt.kind === "unchanged")
            result.set(id, { kind: "dirty" });
        }
      });
      for (const id of replacements) {
        const receipt = result.get(id);
        if (receipt?.kind === "accepted" || receipt?.kind === "dirty")
          info(
            `[host-key-pin] accepted changed key host=${id.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
          );
      }
      committed(changes);
      return result;
    },
  };
}
