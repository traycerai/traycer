import { app, dialog } from "electron";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { isDeepStrictEqual } from "node:util";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import {
  decideRegistration,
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

const metadataSchema = z.object({
  registrationRevision: registrationRevisionSchema.optional(),
  pending: z
    .object({
      registrationRevision: registrationRevisionSchema,
      publicKey: z.string(),
    })
    .optional(),
  // Only a second registry using this same id needs its own key slots.
  keys: z
    .object({ publicKey: z.string(), pqPublicKey: z.string().nullable() })
    .optional(),
});

const payloadSchema = z.object({
  pins: z.record(z.string(), z.string()).default({}),
  pqPins: z.record(z.string(), pqPinSchema).nullable().default({}).catch(null),
  registrations: z
    .record(z.string(), z.record(z.string(), metadataSchema))
    .optional(),
});

type Payload = z.infer<typeof payloadSchema>;

const FALLBACK: Payload = { pins: {}, pqPins: {} };

function parsePayload(value: unknown): Payload {
  return payloadSchema.parse(value);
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
  const entries = payload.registrations?.[hostId];
  const metadata = entries?.[registry];
  if (entries && !metadata) return null;
  const { keys, pending, registrationRevision } = metadata ?? {};
  const pq = payload.pqPins?.[hostId];
  const key = keys?.publicKey ?? payload.pins[hostId] ?? pq?.publicKey;
  if (key === undefined) {
    if (metadata) throw new Error("missing registered host pin");
    return null;
  }
  const publicKey = canonicalHostStaticKey(key);
  const matches = pq && sameHostStaticKey(hostId, pq.publicKey, publicKey);
  const pqPublicKey = keys ? keys.pqPublicKey : matches ? pq.pqPublicKey : null;
  return {
    accepted: { publicKey, pqPublicKey, registrationRevision },
    pending: pending ?? null,
  };
}

function hasLegacyPq(payload: Payload, registry: string, hostId: string) {
  const entries = payload.registrations?.[hostId];
  return (
    !!payload.pqPins?.[hostId] &&
    (!entries || (Object.hasOwn(entries, registry) && !entries[registry].keys))
  );
}

function writeHistory(
  payload: Payload,
  registry: string,
  hostId: string,
  history: RegistrationHistory,
): void {
  const { publicKey, pqPublicKey, registrationRevision } = history.accepted;
  const entries = payload.registrations?.[hostId];
  const separate =
    entries !== undefined &&
    (!Object.hasOwn(entries, registry) || entries[registry].keys !== undefined);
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
      registrationRevision,
      pending: history.pending ?? undefined,
      keys: separate ? { publicKey, pqPublicKey } : undefined,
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

interface Update {
  hostId: string;
  entry: Entry;
  target: RegistrationHistory;
  replaced: boolean;
}

interface Reservation extends Update {
  offer: RegistrationOffer;
}

interface Dispatch {
  registry: string;
  writes: Update[];
  info: (line: string) => void;
  committed: (ids: readonly string[]) => void;
}

function reserve(
  entry: Entry,
  offer: RegistrationOffer,
): Reservation | RegistrationRefusal {
  const { value, hostId } = offer;
  const prior = entry.history?.accepted;
  let target = decideRegistration(entry.history, value);
  if (typeof target === "string") return target;
  const { publicKey, pqPublicKey, registrationRevision } = value;
  // A legacy K under a different static pin sets a minimum, never a binding.
  if (entry.requiresPq && pqPublicKey === null && !target.pending) {
    if (!prior || registrationRevision === undefined) return "missing-key";
    target = { accepted: prior, pending: { registrationRevision, publicKey } };
  }
  const replaced =
    !!prior &&
    !target.pending &&
    (prior.publicKey !== publicKey ||
      (prior.pqPublicKey !== null && prior.pqPublicKey !== pqPublicKey));
  entry.history =
    replaced && registrationRevision !== undefined
      ? {
          accepted: prior,
          pending: { publicKey, registrationRevision, pqPublicKey },
        }
      : target;
  entry.requiresPq ||= pqPublicKey !== null;
  return { hostId, entry, offer, target, replaced };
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
  const file = createJsonFileStore<Payload>(filePath, FALLBACK, parsePayload);
  // Memoised on the PROMISE, not on its result: two registry reads can be in
  // flight at once (the renderer's directory poll and main's own jar-stream
  // resolve), and memoising the settled value let both start a load, both see
  // an empty map, and the second's write clobber the first's first-sight pin.
  let initialized = false;
  let cached = FALLBACK;
  let coldFallback = false;
  let pins: Promise<Payload> | null = null;
  const pendingStaticPins = new Map<string, Promise<string>>();
  // A failed strict save may have renamed an approved replacement. Only that
  // exact pair can complete without another confirmation, after directory sync.
  const pendingReplacements = new Map<string, string>();
  let writes: Promise<void> = Promise.resolve();
  let pendingWrites = 0;
  let writeEpoch = 0;
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    pendingWrites += 1;
    writeEpoch += 1;
    const result = writes.then(action);
    writes = result.then(
      () => {
        pendingWrites -= 1;
      },
      () => {
        pendingWrites -= 1;
      },
    );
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
  const hasRegistration = (id: string) =>
    registrations.has(id) || cached.registrations?.[id] !== undefined;

  function entryFor(registry: string, offer: RegistrationOffer): Entry {
    const { hostId, minimum } = offer;
    const entries = registrations.get(hostId) ?? new Map<string, Entry>();
    const existing = entries.get(registry);
    if (existing) return existing;
    const durable = historyFor(cached, registry, hostId);
    const held = cached.registrations?.[hostId] ? null : minimum;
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
      requiresPq: !!held || hasLegacyPq(cached, registry, hostId),
    };
    entries.set(registry, entry);
    registrations.set(hostId, entries);
    return entry;
  }

  // A renamed batch may still owe sync or verification. Keep its facts
  // until the next strict reread, regardless of the initiating login.
  let dispatched: Dispatch | null = null;

  function verify(disk: Payload) {
    if (!dispatched) return;
    const { writes: saved, registry, info, committed } = dispatched;
    dispatched = null;
    const changed: string[] = [];
    const replacements: string[] = [];
    for (const { entry, hostId, target, replaced } of saved) {
      const actual = historyFor(disk, registry, hostId);
      entry.conflict = !isDeepStrictEqual(actual, target);
      // Even a rollback to the old bytes is an edit after our rename.
      entry.durable = target;
      if (entry.conflict) continue;
      if (target.pending) continue;
      if (replaced) replacements.push(hostId);
      const pending = entry.history?.pending;
      if (!pending) continue;
      // A newer reservation remains fenced even when an older rename won.
      entry.history = {
        accepted: target.accepted,
        pending: isDeepStrictEqual(pending, target.accepted) ? null : pending,
      };
      changed.push(hostId);
    }
    notify(replacements, changed, info, committed);
  }

  function notify(
    replacements: string[],
    changed: string[],
    info: Dispatch["info"],
    committed: Dispatch["committed"],
  ) {
    for (const id of replacements)
      info(
        `[host-key-pin] accepted changed key host=${id.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
      );
    if (changed.length) committed(changed);
  }

  async function compare() {
    await file.syncPendingStrict();
    const disk = await file.loadStrict();
    if (!disk.pqPins) throw new Error("remembered host keys are invalid");
    Object.assign(cached, copyPayload(disk));
    coldFallback = false;
    verify(disk);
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
    const recovered: string[] = [];
    for (const item of batch) {
      const { hostId, entry, offer } = item;
      if (!live(item)) continue;
      const previous = entry.history;
      const saved = historyFor(disk, registry, hostId);
      if (entry.incomplete) {
        entry.incomplete = false;
        if (saved && !isDeepStrictEqual(entry.durable, saved)) {
          // A cold fallback can hide a minimum. Apply it before deciding
          // whether this same observation can be used or written.
          entry.history = saved;
          entry.durable = saved;
          entry.requiresPq ||= hasLegacyPq(disk, registry, hostId);
        }
      }
      entry.conflict = !isDeepStrictEqual(saved, entry.durable);
      if (entry.conflict) continue;
      // A previously dispatched write can change N under the reservation.
      const update = reserve(entry, offer);
      if (!isDeepStrictEqual(previous, entry.history)) revised.push(hostId);
      if (typeof update === "string") {
        receipts.set(hostId, { kind: update });
        continue;
      }
      item.target = update.target;
      item.replaced = update.replaced;
      if (!isDeepStrictEqual(saved, item.target)) pending.push(item);
      else {
        if (item.replaced) {
          entry.history = item.target;
          recovered.push(hostId);
          revised.push(hostId);
        }
        receipts.set(hostId, {
          kind: item.target.pending ? "missing-key" : "unchanged",
        });
      }
    }
    notify(recovered, revised, info, committed);

    while (pending.length) {
      pending = pending.filter(live);
      if (!pending.length) return;
      const next = copyPayload(disk);
      for (const { hostId, target } of pending)
        writeHistory(next, registry, hostId, target);
      const dispatch = {
        registry,
        writes: pending.map(({ hostId, entry, target, replaced }) => ({
          hostId,
          entry,
          target,
          replaced,
        })),
        info,
        committed,
      };
      try {
        if (!(await file.saveChecked(next, () => pending.every(live))))
          continue;
      } catch (error) {
        if (file.hasPendingSync()) dispatched = dispatch;
        throw error;
      }
      dispatched = dispatch;
      await compare();
      for (const { hostId, target } of pending)
        receipts.set(hostId, {
          kind: target.pending ? "missing-key" : "accepted",
        });
      return;
    }
  }

  const ordered: RegistrationStore = {
    get(registry, hostId) {
      const entry = registrations.get(hostId)?.get(registry);
      const state = entry?.history;
      return !entry?.conflict &&
        state &&
        (state.pending ?? state.accepted).registrationRevision !== undefined
        ? state
        : null;
    },
    legacy(registry, hostId) {
      const entry = registrations.get(hostId)?.get(registry);
      const state = entry?.history;
      return !entry?.conflict &&
        state &&
        !state.pending &&
        state.accepted.registrationRevision === undefined
        ? state.accepted
        : null;
    },
    async settle(registry, offers, info, committed, progress) {
      const receipts = new Map<string, Settlement>();
      if (!initialized) {
        try {
          await loaded();
        } catch {
          return new Map(
            offers.map(({ hostId }) => [
              hostId,
              { kind: "unavailable" } as const,
            ]),
          );
        }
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
          const item = reserve(entry, offer);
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
          if (!live(item) || item.entry.conflict || item.replaced) continue;
          ready.set(item.hostId, {
            kind: item.target.pending ? "missing-key" : "dirty",
          });
        }
        progress(ready);
      }
      try {
        await saving;
      } catch (cause) {
        for (const { hostId, target, replaced } of batch) {
          if (receipts.has(hostId)) continue;
          receipts.set(
            hostId,
            target.pending
              ? { kind: "missing-key" }
              : replaced
                ? { kind: "save-failed", cause }
                : { kind: "dirty" },
          );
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
        const disk = copyPayload(await file.loadStrict());
        if (hasRegistration(hostId) || disk.registrations?.[hostId])
          throw new Error("host registration superseded pin");
        const incumbent = disk.pins[hostId];
        if (incumbent !== undefined) {
          // An earlier rename may still owe a directory sync after a failed
          // strict save. Equivalent durable content does not get rewritten.
          await file.syncPendingStrict();
          current.pins[hostId] = incumbent;
          return incumbent;
        }
        if (disk.pqPins === null)
          throw new Error("remembered host keys are invalid");
        delete disk.pqPins[hostId];
        const canonical = canonicalHostStaticKey(publicKey);
        disk.pins[hostId] = canonical;
        await file.saveStrict(disk);
        Object.assign(current.pins, disk.pins);
        current.pqPins = disk.pqPins;
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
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
      const current = await loaded();
      return serialize(async () => {
        const disk = copyPayload(await file.loadStrict());
        if (hasRegistration(hostId) || disk.registrations?.[hostId])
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
          await file.syncPendingStrict();
          return incumbent.pqPublicKey;
        }
        disk.pqPins[hostId] = {
          publicKey: canonicalHostStaticKey(publicKey),
          pqPublicKey,
        };
        await file.saveStrict(disk);
        Object.assign(current.pins, disk.pins);
        current.pqPins = disk.pqPins;
        log.info("[host-key-pin] pinned a host key on first sight", { hostId });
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
    // Ordered reads can also hold an unnumbered pin. Only a registration
    // number or reservation takes that host out of manual review.
    const legacyOnly = () => {
      if (current.registrations?.[hostId]) return false;
      for (const { history } of registrations.get(hostId)?.values() ?? []) {
        if (
          history?.pending ||
          history?.accepted.registrationRevision !== undefined
        )
          return false;
      }
      return true;
    };
    const publish = (key: string, disk: Payload) => {
      current.pins[hostId] = key;
      current.pqPins = disk.pqPins;
      pendingReplacements.delete(hostId);
      if (!legacyOnly()) return;
      for (const [registry, entry] of registrations.get(hostId) ?? []) {
        const approved = historyFor(disk, registry, hostId);
        entry.history = approved;
        entry.durable = approved;
        entry.requiresPq = hasLegacyPq(disk, registry, hostId);
        entry.incomplete = false;
        entry.conflict = false;
      }
    };
    if (!legacyOnly() || typeof incumbent !== "string" || !isCurrent())
      return false;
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
        const key = disk.pins[hostId];
        const pq = disk.pqPins?.[hostId];
        if (
          !legacyOnly() ||
          disk.registrations?.[hostId] ||
          !isCurrent() ||
          current.pins[hostId] !== incumbent
        )
          return false;
        if (
          key === undefined ||
          disk.pqPins === null ||
          (pq !== undefined && pq.publicKey !== key)
        )
          return false;
        const savedCode = hostVerificationCode(
          hostId,
          key,
          pq?.pqPublicKey ?? null,
        );
        // A later first-sight pin can already have published the approved
        // pair in memory. Check the pair before testing for an unchanged key.
        if (savedCode !== pendingReplacements.get(hostId)) {
          if (key !== incumbent) return false;
          pendingReplacements.delete(hostId);
          return null;
        }
        publish(key, disk);
        return savedCode === code;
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
      const canReplace = () => {
        if (!isCurrent() || !legacyOnly()) return false;
        if (host.pqPublicKey != null) return true;
        if (oldPq !== undefined || heldHostPqKey(hostId, incumbent) !== null)
          return false;
        for (const entry of registrations.get(hostId)?.values() ?? [])
          if (entry.requiresPq) return false;
        return true;
      };
      if (
        !canReplace() ||
        disk.registrations?.[hostId] ||
        disk.pqPins === null ||
        current.pins[hostId] !== incumbent ||
        disk.pins[hostId] !== incumbent ||
        (oldPq !== undefined &&
          !sameHostStaticKey(hostId, oldPq.publicKey, incumbent))
      )
        return false;
      const publicKey = canonicalHostStaticKey(host.publicKey);
      const next: Payload = {
        ...disk,
        pins: { ...disk.pins, [hostId]: publicKey },
        pqPins: {
          ...disk.pqPins,
          ...(host.pqPublicKey == null
            ? {}
            : {
                [hostId]: { publicKey, pqPublicKey: host.pqPublicKey },
              }),
        },
      };
      pendingReplacements.set(hostId, code);
      if (!(await file.saveChecked(next, canReplace))) {
        pendingReplacements.delete(hostId);
        return false;
      }
      publish(publicKey, next);
      return true;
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
