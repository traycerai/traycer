import { app, dialog } from "electron";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { isDeepStrictEqual } from "node:util";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import {
  decideRegistration,
  newer,
  type Registration,
  type RegistrationOffer,
  type Settlement,
  type RegistrationRefusal,
  type RegistrationHistory,
  type RegistrationStore,
} from "@traycer-clients/shared/host-client/host-registration";
import { join } from "node:path";
import { z } from "zod";
import { describeLogError, log } from "../app/logger";
import { createJsonFileStore } from "../app/json-file-store";
import {
  installHostKeyPinStore,
  canonicalHostStaticKey,
  heldHostPqKey,
  hostVerificationCode,
  sameHostStaticKey,
  type HostKeyPinMismatchError,
  type HostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostKeyPinMismatch } from "../../ipc-contracts/platform-types";

/**
 * The durable half of the host Noise-static-key TOFU pin
 * (browser-security-hardening H11); the rule itself lives in
 * `@traycer-clients/shared/host-client/host-key-pin`.
 *
 * The file stores the static pin and, when known, the post-quantum pin beside
 * the other desktop stores. These public keys are integrity-relevant rather
 * than secret. Main admits its registry rows before relaying them over IPC;
 * renderers also hold admitted keys in their own process memory.
 */

const STORE_FILE_NAME = "host-key-pins.json";

/**
 * Where a refusal goes so a surface can say it happened, exactly as
 * `setPendingCertificateEmitter` carries the app shell's certificate
 * refusals: this store is installed in the on-ready phase, before the runner
 * host bridge exists, so startup hands the fan-out down afterwards. A refusal
 * before that (or in a shell with no bridge) is logged and nothing more -
 * the host is refused either way, which is the part that must not depend on
 * anyone listening.
 */
let mismatchEmitter: ((entry: HostKeyPinMismatch) => void) | null = null;

export function setHostKeyPinMismatchEmitter(
  emitter: (entry: HostKeyPinMismatch) => void,
): void {
  mismatchEmitter = emitter;
}

const pqPinSchema = z.object({
  publicKey: z.string(),
  pqPublicKey: z.string(),
});

const metadataSchema = z.looseObject({
  registrationRevision: registrationRevisionSchema.optional(),
  pending: z
    .looseObject({
      registrationRevision: registrationRevisionSchema,
      publicKey: z.string(),
    })
    .optional(),
  // Only a second registry using this same id needs its own key slots.
  keys: z
    .looseObject({ publicKey: z.string(), pqPublicKey: z.string().nullable() })
    .optional(),
});

const payloadSchema = z.object({
  pins: z.record(z.string(), z.string()).default({}),
  pqPins: z.record(z.string(), pqPinSchema).nullable().default({}).catch(null),
  // Keep unreadable hosts verbatim when saving a different computer.
  registrations: z.record(z.string(), z.unknown()).nullish().catch(null),
});

type Payload = z.infer<typeof payloadSchema>;

const FALLBACK: Payload = { pins: {}, pqPins: {} };

const histories = z.record(z.string(), metadataSchema);

function historiesFor(payload: Payload, id: string) {
  if (!hasHistory(payload, id)) return;
  const entries = histories.parse(payload.registrations?.[id]);
  // Only one registry uses the legacy slots. The writer omits its record
  // entirely until there is a number or a refusal to remember.
  let primary = false;
  for (const entry of Object.values(entries)) {
    const { keys, registrationRevision, pending } = entry;
    if (pending && !newer(pending.registrationRevision, registrationRevision))
      throw new Error("inconsistent registration floor");
    if (keys) continue;
    if (primary || !(registrationRevision || pending))
      throw new Error("invalid primary registration");
    primary = true;
  }
  if (!primary || !payload.pins[id])
    throw new Error("missing registered host pin");
  return entries;
}

function hasHistory({ registrations }: Payload, id: string) {
  return registrations === null || registrations?.[id] !== undefined;
}

function copyPayload(payload: Payload): Payload {
  return {
    ...payload,
    registrations: payload.registrations && { ...payload.registrations },
    pins: { ...payload.pins },
    pqPins: payload.pqPins === null ? null : { ...payload.pqPins },
  };
}

function historyFor(
  payload: Payload,
  registry: string,
  hostId: string,
): RegistrationHistory | null {
  const entries = historiesFor(payload, hostId);
  const metadata = entries?.[registry];
  if (entries && !metadata) return null;
  const { keys, pending, registrationRevision } = metadata ?? {};
  const pq = payload.pqPins?.[hostId];
  const key = keys?.publicKey ?? payload.pins[hostId] ?? pq?.publicKey;
  if (key === undefined) return null;
  const publicKey = canonicalHostStaticKey(key);
  const matches = pq && sameHostStaticKey(hostId, pq.publicKey, publicKey);
  const pqPublicKey = keys ? keys.pqPublicKey : matches ? pq.pqPublicKey : null;
  const accepted = { publicKey, pqPublicKey, registrationRevision };
  if (!pending) return { accepted, pending: null };
  const { publicKey: next, registrationRevision: revision } = pending;
  return {
    accepted,
    pending: { publicKey: next, registrationRevision: revision },
  };
}

function requiresPq(payload: Payload, registry: string, hostId: string) {
  const entries = historiesFor(payload, hostId);
  const row = entries?.[registry];
  if (entries && (!row || row.keys)) return !!row?.pending;
  return !!row?.pending || !!payload.pqPins?.[hostId];
}

function writeHistory(
  payload: Payload,
  registry: string,
  hostId: string,
  history: RegistrationHistory,
): void {
  const { publicKey, pqPublicKey, registrationRevision } = history.accepted;
  const entries = historiesFor(payload, hostId);
  const previous = entries?.[registry];
  const separate = entries && (!previous || previous.keys);
  if (payload.pqPins === null)
    throw new Error("remembered host keys are invalid");
  if (!separate) {
    payload.pins[hostId] = publicKey;
    if (pqPublicKey !== null)
      payload.pqPins[hostId] = { publicKey, pqPublicKey };
  }
  if (!separate && registrationRevision === undefined && !history.pending)
    return;
  payload.registrations ??= {};
  payload.registrations[hostId] = {
    ...entries,
    [registry]: {
      ...previous,
      registrationRevision,
      pending: history.pending
        ? { ...previous?.pending, ...history.pending }
        : undefined,
      keys: separate
        ? { ...previous?.keys, publicKey, pqPublicKey }
        : undefined,
    },
  };
}

interface Entry {
  history: RegistrationHistory | null;
  durable: RegistrationHistory | null;
  incomplete: boolean;
  conflict: boolean;
  requiresPq: boolean;
}

interface Reservation {
  hostId: string;
  target: RegistrationHistory;
  entry: Entry;
  offer: RegistrationOffer;
}

interface Dispatch {
  writes: ReadonlyMap<string, RegistrationHistory>;
  registry: string;
  info: (line: string) => void;
  committed: (ids: readonly string[]) => void;
}

function replaces(prior: Registration, next: Registration) {
  return (
    prior.publicKey !== next.publicKey ||
    (prior.pqPublicKey !== null && prior.pqPublicKey !== next.pqPublicKey)
  );
}

function reserve(
  entry: Entry,
  offer: RegistrationOffer,
  waiting: boolean,
): Reservation | RegistrationRefusal {
  const { value, hostId } = offer;
  const prior = entry.history?.accepted;
  let target = decideRegistration(entry.history, value);
  if (typeof target === "string") return target;
  const { publicKey, pqPublicKey, registrationRevision } = value;
  // A persisted refusal or a legacy K under another static pin sets a minimum.
  if (entry.requiresPq && pqPublicKey === null && !target.pending) {
    if (!prior || registrationRevision === undefined) return "missing-key";
    target = { accepted: prior, pending: { registrationRevision, publicKey } };
  }
  // Until a rename is verified even a return to the original bytes may
  // replace the installed pair. Fence the number without admitting it.
  entry.history =
    prior &&
    !target.pending &&
    registrationRevision !== undefined &&
    (waiting || replaces(prior, value))
      ? {
          accepted: prior,
          pending: { publicKey, registrationRevision, pqPublicKey },
        }
      : target;
  entry.requiresPq ||= pqPublicKey !== null;
  return { hostId, entry, offer, target };
}

function matches(entry: Entry, value: Registration) {
  const floor = entry.history?.pending ?? entry.history?.accepted;
  return (
    floor?.registrationRevision === value.registrationRevision &&
    floor?.publicKey === value.publicKey &&
    (floor.pqPublicKey ?? null) === value.pqPublicKey
  );
}

function live({ offer, entry }: Reservation) {
  return offer.current() && matches(entry, offer.value);
}

type Review = {
  readonly hostId: string;
  readonly code: string;
  readonly isCurrent: () => boolean;
  readonly readHost: () => Promise<HostListItem | null>;
};

let review: ((request: Review) => Promise<boolean>) | null = null;

export async function verifyDesktopHostKey(request: Review): Promise<boolean> {
  if (review === null || !/^[A-F0-9]{8}(-[A-F0-9]{8}){7}$/.test(request.code))
    return false;
  return review(request);
}

export function installDesktopHostKeyPins(): void {
  const filePath = join(app.getPath("userData"), STORE_FILE_NAME);
  const file = createJsonFileStore(filePath, FALLBACK, payloadSchema.parse);
  // Concurrent first contacts must share the same initial read.
  let initialized = false;
  let cached = FALLBACK;
  let coldFallback = false;
  let pins: Promise<Payload> | null = null;
  const pendingStaticPins = new Map<string, Promise<string>>();
  // A failed strict save may have renamed an approved replacement. Only that
  // exact pair can complete without another confirmation, after directory sync.
  const pendingReplacements = new Map<string, string>();
  const interruptedPins = new Map<
    string,
    { publicKey: string; pq: z.infer<typeof pqPinSchema> | undefined }
  >();
  let savingLegacy: string | null = null;
  let writes: Promise<void> = Promise.resolve();
  let pendingWrites = 0;
  let writeEpoch = 0;
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    pendingWrites += 1;
    writeEpoch += 1;
    const result = writes.then(action);
    const finish = () => {
      pendingWrites -= 1;
    };
    writes = result.then(finish, finish);
    return result;
  };
  const loaded = (): Promise<Payload> => {
    pins ??= file
      .load()
      .then((payload) => {
        initialized = true;
        coldFallback = payload === FALLBACK;
        cached = copyPayload(payload);
        return cached;
      })
      .catch((error: unknown) => {
        pins = null;
        throw error;
      });
    return pins;
  };

  // The same queue also serializes first contact and manual review. Reserve
  // by value before joining it: a second equal answer owns its own access.
  const registrations = new Map<string, Map<string, Entry>>();
  const registered = (id: string, disk: Payload) =>
    registrations.has(id) || hasHistory(cached, id) || hasHistory(disk, id);

  function entryFor(registry: string, offer: RegistrationOffer): Entry {
    const { hostId, minimum } = offer;
    const entries = registrations.get(hostId) ?? new Map<string, Entry>();
    const existing = entries.get(registry);
    if (existing) return existing;
    const durable = historyFor(cached, registry, hostId);
    const held = hasHistory(cached, hostId) ? null : minimum;
    const prior = durable?.accepted;
    const same = held && prior && held.accepted.publicKey === prior.publicKey;
    if (
      same &&
      prior.pqPublicKey &&
      prior.pqPublicKey !== held.accepted.pqPublicKey
    )
      throw new Error("remembered host keys changed");
    const entry: Entry = {
      history: same || !prior ? (held ?? durable) : durable,
      durable,
      incomplete: coldFallback || cached.pqPins === null,
      conflict: false,
      requiresPq: !!held || requiresPq(cached, registry, hostId),
    };
    entries.set(registry, entry);
    registrations.set(hostId, entries);
    return entry;
  }

  let dispatched: Dispatch | null = null;

  function competingSave(registry: string, offer: RegistrationOffer) {
    const prior =
      dispatched?.registry === registry && dispatched.writes.get(offer.hostId);
    return !!prior && replaces(prior.accepted, offer.value);
  }

  function installed(disk: Payload, registry: string, hostId: string) {
    try {
      return historyFor(disk, registry, hostId);
    } catch {
      // A broken reference in one row cannot veto other computers.
      return undefined;
    }
  }

  async function compare() {
    await file.syncPendingStrict();
    const disk = await file.loadStrict();
    if (!disk.pqPins) throw new Error("remembered host keys are invalid");
    if (coldFallback || cached.pqPins === null)
      Object.assign(cached, copyPayload(disk));
    coldFallback = false;
    if (!dispatched) return disk;
    const { registry, writes, info, committed } = dispatched;
    dispatched = null;
    const changed: string[] = [];
    const replacements: string[] = [];
    for (const [hostId, target] of writes) {
      const entry = registrations.get(hostId)?.get(registry);
      if (!entry) continue;
      const actual = installed(disk, registry, hostId);
      entry.conflict = !isDeepStrictEqual(actual, target);
      entry.durable = target;
      if (entry.conflict) continue;
      writeHistory(cached, registry, hostId, target);
      const history = entry.history;
      if (!history?.pending || target.pending) continue;
      const { pending } = history;
      if (replaces(history.accepted, target.accepted))
        replacements.push(hostId);
      entry.history = {
        accepted: target.accepted,
        pending: isDeepStrictEqual(pending, target.accepted) ? null : pending,
      };
      changed.push(hostId);
    }
    for (const id of replacements)
      info(
        `[host-key-pin] accepted changed key host=${id.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
      );
    if (changed.length) committed(changed);
    return disk;
  }

  async function persist(
    registry: string,
    batch: Reservation[],
    receipts: Map<string, Settlement>,
    info: (line: string) => void,
    committed: (ids: readonly string[]) => void,
  ) {
    const disk = await compare();
    let pending: Reservation[] = [];
    const revised: string[] = [];

    for (const item of batch) {
      const { hostId, entry, offer } = item;
      if (!live(item)) continue;
      const previous = entry.history;
      const saved = installed(disk, registry, hostId);
      // A cold fallback can hide a minimum. Restore it before admitting an offer.
      if (
        entry.incomplete &&
        saved &&
        !isDeepStrictEqual(entry.durable, saved)
      ) {
        entry.history = saved;
        entry.durable = saved;
        entry.requiresPq ||= requiresPq(disk, registry, hostId);
      }
      entry.incomplete = false;
      entry.conflict = !isDeepStrictEqual(saved, entry.durable);
      if (entry.conflict) continue;
      // The writer may have installed another pair while the offer waited.
      const update = reserve(entry, offer, false);
      if (!isDeepStrictEqual(previous, entry.history)) revised.push(hostId);
      if (typeof update === "string") {
        receipts.set(hostId, { kind: update });
        continue;
      }
      item.target = update.target;
      if (!isDeepStrictEqual(saved, item.target)) pending.push(item);
      else {
        receipts.set(hostId, {
          kind: item.target.pending ? "missing-key" : "unchanged",
        });
      }
    }
    if (revised.length) committed(revised);

    while (pending.length) {
      pending = pending.filter(live);
      if (!pending.length) return;
      const next = copyPayload(disk);
      const writes = new Map<string, RegistrationHistory>();
      for (const { hostId, target } of pending) {
        writeHistory(next, registry, hostId, target);
        writes.set(hostId, target);
      }
      // The last current check precedes the asynchronous rename. Later
      // offers must wait for its verified result even during the rename.
      const begin = () => {
        if (!pending.every(live)) return false;
        dispatched = { writes, registry, info, committed };
        return true;
      };
      try {
        if (!(await file.saveChecked(next, begin))) continue;
      } catch (error) {
        if (!file.hasPendingSync()) dispatched = null;
        throw error;
      }
      await compare();
      for (const { hostId, target } of pending)
        receipts.set(hostId, {
          kind: target.pending ? "missing-key" : "accepted",
        });
      return;
    }
  }

  function visible(registry: string, id: string) {
    const entry = registrations.get(id)?.get(registry);
    return entry?.conflict ? null : entry?.history;
  }

  function needsRecovery({ hostId, value }: RegistrationOffer) {
    return (
      interruptedPins.has(hostId) ||
      (value.registrationRevision !== undefined &&
        pendingReplacements.has(hostId))
    );
  }

  const ordered: RegistrationStore = {
    get(registry, hostId) {
      const state = visible(registry, hostId);
      if (!state) return null;
      const floor = state.pending ?? state.accepted;
      return floor.registrationRevision === undefined ? null : state;
    },
    legacy(registry, hostId) {
      const state = visible(registry, hostId);
      if (!state || state.pending) return null;
      return state.accepted.registrationRevision === undefined
        ? state.accepted
        : null;
    },
    async settle(registry, offers, info, committed, progress) {
      const receipts = new Map<string, Settlement>();
      if (!initialized) {
        try {
          await loaded();
        } catch {
          for (const { hostId } of offers)
            receipts.set(hostId, { kind: "unavailable" });
          return receipts;
        }
      }
      // A legacy write has no numbered reservation. Compare its installed
      // pair first, without holding up other computers in this response.
      const mustWait = (offer: RegistrationOffer) =>
        offer.hostId === savingLegacy || needsRecovery(offer);
      const waiting = offers.filter(mustWait);
      if (waiting.length) {
        const done = writes;
        const rest = offers.filter((offer) => !mustWait(offer));
        const early = ordered.settle(registry, rest, info, committed, progress);
        await done;
        await recoverLegacySaves(waiting, receipts);
        const later = await ordered.settle(
          registry,
          waiting.filter(({ hostId }) => !receipts.has(hostId)),
          info,
          committed,
          undefined,
        );
        return new Map([...(await early), ...receipts, ...later]);
      }
      const batch: Reservation[] = [];
      const changed: string[] = [];
      for (const offer of offers) {
        const { hostId } = offer;
        if (!offer.current()) {
          receipts.set(hostId, { kind: "retired" });
          continue;
        }
        try {
          // Loading the durable pair can itself make history visible to windows.
          const previous =
            registrations.get(hostId)?.get(registry)?.history ?? null;
          const entry = entryFor(registry, offer);
          const item = reserve(entry, offer, competingSave(registry, offer));
          if (typeof item === "string") receipts.set(hostId, { kind: item });
          else batch.push(item);
          if (!isDeepStrictEqual(previous, entry.history)) changed.push(hostId);
        } catch {
          receipts.set(hostId, { kind: "unavailable" });
        }
      }
      const saving = batch.length
        ? serialize(() => persist(registry, batch, receipts, info, committed))
        : null;
      if (changed.length) committed(changed);
      if (!saving) return receipts;
      if (progress) {
        const ready = new Map(receipts);
        for (const item of batch) {
          const { hostId, entry } = item;
          if (
            !live(item) ||
            entry.conflict ||
            competingSave(registry, item.offer)
          )
            continue;
          if (item.target.pending) ready.set(hostId, { kind: "missing-key" });
          else if (!entry.history?.pending)
            ready.set(hostId, { kind: "dirty" });
        }
        progress(ready);
      }
      try {
        await saving;
      } catch (cause) {
        for (const { hostId, target, entry } of batch) {
          if (receipts.has(hostId)) continue;
          if (target.pending) receipts.set(hostId, { kind: "missing-key" });
          else if (entry.history?.pending)
            receipts.set(hostId, { kind: "save-failed", cause });
          else receipts.set(hostId, { kind: "dirty" });
        }
      }
      for (const { hostId, offer, entry } of batch) {
        if (!offer.current()) receipts.set(hostId, { kind: "retired" });
        else if (entry.conflict)
          receipts.set(hostId, { kind: "disk-disagreement" });
        else if (
          !receipts.has(hostId) ||
          (!matches(entry, offer.value) &&
            receipts.get(hostId)?.kind !== "conflict" &&
            receipts.get(hostId)?.kind !== "unnumbered")
        )
          receipts.set(hostId, { kind: "stale" });
      }
      return receipts;
    },
  };

  function savedCode(disk: Payload, id: string) {
    const key = disk.pins[id];
    const pq = disk.pqPins?.[id];
    return key && disk.pqPins && (!pq || pq.publicKey === key)
      ? hostVerificationCode(id, key, pq?.pqPublicKey ?? null)
      : null;
  }

  function publishPin(disk: Payload, id: string) {
    cached.pins[id] = disk.pins[id];
    if (cached.pqPins && disk.pqPins?.[id]) cached.pqPins[id] = disk.pqPins[id];
    else if (cached.pqPins) delete cached.pqPins[id];
    // Reload an approved legacy pin on the next read so windows see it too.
    if (pendingReplacements.has(id)) registrations.delete(id);
  }

  // A rename can precede a failed directory sync. Only the approved pair
  // or the unchanged incumbent can settle that receipt.
  function recoverApproval(disk: Payload, id: string) {
    const saved = savedCode(disk, id);
    if (!saved || hasHistory(disk, id)) return false;
    if (saved !== pendingReplacements.get(id)) {
      if (saved !== savedCode(cached, id)) return false;
      pendingReplacements.delete(id);
      return null;
    }
    if (cached.pins[id] !== disk.pins[id]) publishPin(disk, id);
    pendingReplacements.delete(id);
    return saved;
  }

  // Only accept the exact pair this store renamed, after compare has
  // retried the directory sync and read the installed file back.
  function recoverPin(disk: Payload, id: string) {
    const pending = interruptedPins.get(id);
    if (!pending) return true;
    if (
      hasHistory(disk, id) ||
      disk.pins[id] !== pending.publicKey ||
      !isDeepStrictEqual(disk.pqPins?.[id], pending.pq)
    )
      return false;
    publishPin(disk, id);
    interruptedPins.delete(id);
    return true;
  }

  async function recoverLegacySaves(
    waiting: RegistrationOffer[],
    receipts: Map<string, Settlement>,
  ) {
    if (!waiting.some(needsRecovery)) return;
    await serialize(async () => {
      const disk = await compare().catch(() => null);
      for (const offer of waiting) {
        if (!needsRecovery(offer)) continue;
        const { hostId } = offer;
        if (!offer.current()) receipts.set(hostId, { kind: "retired" });
        else if (
          !disk ||
          !recoverPin(disk, hostId) ||
          (pendingReplacements.has(hostId) &&
            recoverApproval(disk, hostId) === false)
        )
          receipts.set(hostId, { kind: "unavailable" });
      }
    });
  }

  async function saveLegacy(disk: Payload, hostId: string) {
    savingLegacy = hostId;
    try {
      await file.saveStrict(disk);
      publishPin(disk, hostId);
    } catch (error) {
      if (file.hasPendingSync() && !pendingReplacements.has(hostId))
        interruptedPins.set(hostId, {
          publicKey: disk.pins[hostId],
          pq: disk.pqPins?.[hostId],
        });
      throw error;
    } finally {
      savingLegacy = null;
    }
  }

  async function savePin(disk: Payload, hostId: string) {
    await saveLegacy(disk, hostId);
    for (const [id, code] of pendingReplacements)
      if (cached.pins[id] !== disk.pins[id] && savedCode(disk, id) === code)
        publishPin(disk, id);
    log.info("[host-key-pin] pinned a host key on first sight", { hostId });
  }

  const store: HostKeyPinStore = {
    registrations: ordered,
    hasPqPin(hostId) {
      return cached.pqPins?.[hostId] !== undefined;
    },
    async read(hostId) {
      const current = await loaded();
      const pending = pendingStaticPins.get(hostId);
      if (pending !== undefined) await pending.catch(() => undefined);
      return current.pins[hostId] ?? null;
    },
    async readPq(hostId, publicKey) {
      const readEpoch = writeEpoch;
      if (pendingWrites > 0) throw new Error("host key persistence pending");
      const current = await file.loadStrict();
      if (pendingWrites > 0 || writeEpoch !== readEpoch)
        throw new Error("host key persistence changed during read");
      if (current.pqPins === null)
        throw new Error("remembered host keys are invalid");
      const entry = current.pqPins[hostId];
      if (
        entry === undefined ||
        !sameHostStaticKey(hostId, entry.publicKey, publicKey)
      )
        return null;
      // Do not wait for an in-flight write on a dial. A transient read
      // failure lets the caller use its offered K and retry the comparison.
      await file.syncPendingStrict();
      const confirmed = await file.loadStrict();
      if (pendingWrites > 0 || writeEpoch !== readEpoch)
        throw new Error("host key persistence changed during read");
      if (confirmed.pqPins === null)
        throw new Error("remembered host keys are invalid");
      const durable = confirmed.pqPins[hostId];
      return durable !== undefined &&
        sameHostStaticKey(hostId, durable.publicKey, publicKey)
        ? durable.pqPublicKey
        : null;
    },
    async readAllPq() {
      const readEpoch = writeEpoch;
      if (pendingWrites > 0) throw new Error("host key persistence pending");
      // As in `readPq`, a renamed file counts once its directory is synced.
      await file.syncPendingStrict();
      const { pqPins } = await file.loadStrict();
      if (pqPins === null) throw new Error("remembered host keys are invalid");
      return {
        isCurrent: () => pendingWrites === 0 && writeEpoch === readEpoch,
        pqKeyFor: (hostId, publicKey) => {
          const entry = pqPins[hostId];
          return entry !== undefined &&
            sameHostStaticKey(hostId, entry.publicKey, publicKey)
            ? entry.pqPublicKey
            : null;
        },
      };
    },
    async pin(hostId, publicKey) {
      const current = await loaded();
      const pending = pendingStaticPins.get(hostId);
      if (pending !== undefined) return pending;
      const write = serialize(async (): Promise<string> => {
        // Do not save a fallback-empty load over an unreadable file. The
        // classical read still has its historical fallback behavior.
        const disk = copyPayload(await compare());
        if (!recoverPin(disk, hostId) || registered(hostId, disk))
          throw new Error("host registration superseded pin");
        const incumbent = disk.pins[hostId];
        if (incumbent !== undefined) {
          current.pins[hostId] = incumbent;
          return incumbent;
        }
        if (disk.pqPins === null)
          throw new Error("remembered host keys are invalid");
        delete disk.pqPins[hostId];
        const canonical = canonicalHostStaticKey(publicKey);
        disk.pins[hostId] = canonical;
        await savePin(disk, hostId);
        return canonical;
      });
      pendingStaticPins.set(hostId, write);
      try {
        return await write;
      } finally {
        if (pendingStaticPins.get(hostId) === write)
          pendingStaticPins.delete(hostId);
      }
    },
    async pinPq(hostId, publicKey, pqPublicKey) {
      await loaded();
      return serialize(async () => {
        const disk = copyPayload(await compare());
        if (!recoverPin(disk, hostId) || registered(hostId, disk))
          throw new Error("host registration superseded pin");
        const pinnedStatic = disk.pins[hostId];
        if (
          pinnedStatic === undefined ||
          !sameHostStaticKey(hostId, pinnedStatic, publicKey)
        )
          throw new Error("static host key is not pinned");
        if (disk.pqPins === null)
          throw new Error("remembered host keys are invalid");
        const incumbent = disk.pqPins[hostId];
        if (
          incumbent !== undefined &&
          sameHostStaticKey(hostId, incumbent.publicKey, publicKey)
        ) {
          return incumbent.pqPublicKey;
        }
        disk.pqPins[hostId] = {
          publicKey: canonicalHostStaticKey(publicKey),
          pqPublicKey,
        };
        await savePin(disk, hostId);
        return pqPublicKey;
      });
    },
    describeLocation() {
      return filePath;
    },
  };

  // The renderer cannot select a key to install. Require independent comparison
  // in a native prompt, then re-check both the directory and the incumbent.
  review = async ({ hostId, code, isCurrent, readHost }) => {
    const current = await loaded();
    const incumbent = current.pins[hostId];
    // Manual review ends at the first numbered reservation.
    const entries = () => Array.from(registrations.get(hostId)?.values() ?? []);
    const legacyOnly = () =>
      !hasHistory(current, hostId) &&
      !entries().some(
        ({ history }) =>
          history?.pending ||
          history?.accepted.registrationRevision !== undefined,
      );
    if (!legacyOnly() || typeof incumbent !== "string" || !isCurrent())
      return false;
    const canConfirm = (disk: Payload) =>
      isCurrent() &&
      legacyOnly() &&
      !hasHistory(disk, hostId) &&
      current.pins[hostId] === incumbent;
    const matchingHost = async (): Promise<HostListItem | null> => {
      const host = await readHost();
      if (
        !isCurrent() ||
        host === null ||
        host.registrationRevision !== undefined ||
        host.hostId !== hostId ||
        hostVerificationCode(
          hostId,
          host.publicKey,
          host.pqPublicKey ?? null,
        ) !== code
      )
        return null;
      return host;
    };
    const offered = await matchingHost();
    if (offered === null) return false;
    if (pendingReplacements.has(hostId)) {
      const recovered = await serialize(async () => {
        await file.syncPendingStrict();
        const disk = await file.loadStrict();
        if (!canConfirm(disk)) return false;
        const saved = recoverApproval(disk, hostId);
        return saved === null ? null : saved === code;
      });
      if (recovered !== null) return recovered;
    }
    if (sameHostStaticKey(hostId, incumbent, offered.publicKey)) return false;
    const answer = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Cancel", "Trust verified key"],
      defaultId: 0,
      cancelId: 0,
      message: "Trust this computer’s new key?",
      detail: `Compare this code with the one shown by traycer host status on the other computer. Only continue if every group matches and you expected the key to change.\n\n${code}`,
    });
    if (answer.response !== 1 || !isCurrent()) return false;
    const host = await matchingHost();
    if (host === null) return false;
    return serialize(async () => {
      const disk = await file.loadStrict();
      const oldPq = disk.pqPins?.[hostId];
      if (
        !canConfirm(disk) ||
        interruptedPins.has(hostId) ||
        (host.pqPublicKey == null &&
          (oldPq !== undefined ||
            heldHostPqKey(hostId, incumbent) !== null ||
            entries().some((entry) => entry.requiresPq))) ||
        disk.pqPins === null ||
        disk.pins[hostId] !== incumbent ||
        (oldPq !== undefined &&
          !sameHostStaticKey(hostId, oldPq.publicKey, incumbent))
      )
        return false;
      const publicKey = canonicalHostStaticKey(host.publicKey);
      disk.pins[hostId] = publicKey;
      if (host.pqPublicKey != null)
        disk.pqPins[hostId] = { publicKey, pqPublicKey: host.pqPublicKey };
      pendingReplacements.set(hostId, code);
      await saveLegacy(disk, hostId);
      pendingReplacements.delete(hostId);
      return isCurrent();
    });
  };

  installHostKeyPinStore({
    store,
    onPinWriteFailed: (hostId: string, cause: unknown) => {
      log.warn("[host-key-pin] could not access remembered keys", {
        hostId,
        error: describeLogError(cause),
      });
    },
    onMismatch: (error: HostKeyPinMismatchError) => {
      log.error("[host-key-pin] refusing a host whose key changed", {
        hostId: error.hostId,
        pinnedKey: error.pinnedKey,
        offeredKey: error.offeredKey,
        message: error.message,
      });
      mismatchEmitter?.({
        hostId: error.hostId,
        pinnedKey: error.pinnedKey,
        offeredKey: error.offeredKey,
        pinLocation: filePath,
        remedy: error.message,
        observedAt: Date.now(),
      });
    },
  });
}
