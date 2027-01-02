import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import {
  decideRegistration,
  registration,
  newer,
  type RegistrationHistory,
  type RegistrationStore,
  type Settlement,
} from "@traycer-clients/shared/host-client/host-registration";
import {
  canonicalHostStaticKey,
  HostKeyPinUnavailableError,
  installHostKeyPinStore,
  sameHostStaticKey,
  type HostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";

// Older tabs rewrite a key even on an unchanged read, dropping the number.
const DATABASE = "traycer-host-registrations";
const LEGACY = "traycer-host-key-pins";
const RECORDS = "hosts";

/** What the browser remembers of one computer. The second key belongs to the first. */
interface PinRecord {
  readonly hostId: string;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision?: string;
  readonly pending?: RegistrationHistory["pending"];
}

function history(pin: PinRecord): RegistrationHistory {
  return {
    accepted: {
      publicKey: pin.publicKey,
      pqPublicKey: pin.pqPublicKey,
      registrationRevision: pin.registrationRevision,
    },
    pending: pin.pending ?? null,
  };
}

function floor(pin: PinRecord): string | undefined {
  return pin.pending?.registrationRevision ?? pin.registrationRevision;
}

/**
 * First-seen keys survive sign-out. When storage works, a read-write
 * transaction also makes two tabs agree on which key was first.
 */
export class HostKeyPins implements HostKeyPinStore {
  private writes = 0;
  private readonly connections = new Map<string, Promise<IDBDatabase>>();
  // A write may abort after an eligible observation. Keep its number and
  // both keys as a fence in this tab, never as an accepted pin.
  private readonly unsaved = new Map<
    string,
    RegistrationHistory & { readonly requiresPq: boolean }
  >();
  private readonly pagePins = new Map<string, PinRecord>();

  private constructor(readonly temporary: boolean) {}

  // Choose once at startup. A later failure must never replace an existing
  // database of trusted keys with an empty map.
  static async open(): Promise<HostKeyPins> {
    const pins = new HostKeyPins(false);
    try {
      await pins.database(DATABASE);
      return pins;
    } catch (error) {
      console.warn(
        "[host-key-pin] computer keys will only be remembered until this page reloads",
        error,
      );
      return new HostKeyPins(true);
    }
  }

  async read(hostId: string): Promise<string | null> {
    return (await this.record(hostId))?.publicKey ?? null;
  }

  async pin(hostId: string, publicKey: string): Promise<string> {
    const stored = await this.update(
      hostId,
      (current) =>
        current ?? {
          hostId,
          publicKey: canonicalHostStaticKey(publicKey),
          pqPublicKey: null,
        },
    ).catch(refuseUnavailablePin);
    return stored.publicKey;
  }

  async readPq(hostId: string, publicKey: string): Promise<string | null> {
    return pqKeyUnder(
      await this.record(hostId).catch(refuseUnavailablePin),
      publicKey,
    );
  }

  async readAllPq() {
    const writes = this.writes;
    const byHost = this.temporary
      ? new Map(this.pagePins)
      : await this.storedPins();
    return {
      isCurrent: () => this.writes === writes,
      pqKeyFor: (hostId: string, publicKey: string) =>
        pqKeyUnder(byHost.get(hostId) ?? null, publicKey),
    };
  }

  async pinPq(
    hostId: string,
    publicKey: string,
    pqPublicKey: string,
  ): Promise<string> {
    const stored = await this.update(hostId, (current) => {
      if (
        current === null ||
        !sameHostStaticKey(hostId, current.publicKey, publicKey)
      ) {
        throw new Error("static host key is not pinned");
      }
      return { ...current, pqPublicKey: current.pqPublicKey ?? pqPublicKey };
    });
    return stored.pqPublicKey ?? pqPublicKey;
  }

  describeLocation(): string {
    if (this.temporary) return "this tab's memory";
    return `the ${DATABASE} database in this browser's storage`;
  }

  readonly registrations: RegistrationStore = {
    get: (_, id) => {
      const pin = this.pagePins.get(id);
      return this.unsaved.get(id) ?? (pin ? history(pin) : null);
    },
    legacy: (_, id) => {
      const pin = this.pagePins.get(id);
      return pin && !this.unsaved.has(id) && floor(pin) === undefined
        ? history(pin).accepted
        : null;
    },
    settle: async (_registry, offers, info, committed) => {
      const receipts = new Map<string, Settlement>();
      const transitions: string[] = [];
      await Promise.all(
        offers.map(async ({ hostId, value, minimum, current }) => {
          try {
            const known = this.pagePins.get(hostId);
            if (!current()) {
              receipts.set(hostId, { kind: "retired" });
              return;
            }
            // Stop older dials immediately, before even opening the database.
            // The transaction still checks the other tabs’ durable minimum.
            const outstanding = this.unsaved.get(hostId);
            const before = outstanding ?? (known ? history(known) : minimum);
            const reservation = decideRegistration(before, value);
            const revision = value.registrationRevision;
            if (
              revision !== undefined &&
              typeof reservation !== "string" &&
              (!known ||
                newer(revision, floor(known)) ||
                known.pending ||
                known.pqPublicKey !== value.pqPublicKey)
            ) {
              this.unsaved.set(hostId, {
                requiresPq: !!(
                  outstanding?.requiresPq ||
                  before?.accepted.pqPublicKey ||
                  known?.pending ||
                  value.pqPublicKey
                ),
                accepted: before?.accepted ?? value,
                pending: {
                  publicKey: value.publicKey,
                  pqPublicKey: value.pqPublicKey,
                  registrationRevision: revision,
                },
              });
            }
            const reserved = this.unsaved.get(hostId);
            let replaced = false;
            const saved = await this.update(hostId, (pin) => {
              if (!current()) {
                receipts.set(hostId, { kind: "retired" });
                return pin;
              }
              const savedHistory = pin ? history(pin) : minimum;
              // A released pin predates numbering. It bounds a numbered answer
              // at zero, but remains usable against an unnumbered service.
              const prior =
                savedHistory &&
                savedHistory.accepted.registrationRevision === undefined &&
                value.registrationRevision !== undefined
                  ? {
                      ...savedHistory,
                      accepted: {
                        ...savedHistory.accepted,
                        registrationRevision: "0",
                      },
                    }
                  : savedHistory;
              // Neither a failed local write nor a successful write in another
              // tab can overrule the other at an equal number.
              const durable = decideRegistration(prior, value);
              const live = this.unsaved.get(hostId);
              const observed = decideRegistration(live ?? null, value);
              if (typeof durable === "string") {
                if (
                  !outstanding &&
                  reserved &&
                  this.unsaved.get(hostId) === reserved
                )
                  this.unsaved.delete(hostId);
                receipts.set(hostId, { kind: durable });
                return pin;
              }
              if (typeof observed === "string") {
                receipts.set(hostId, { kind: observed });
                return pin;
              }
              // A failed first write of a second key still rules out a
              // later static-only replacement, including across a reload.
              if (
                revision !== undefined &&
                value.pqPublicKey === null &&
                (live?.requiresPq ||
                  pin?.pending ||
                  durable.pending ||
                  observed.pending)
              ) {
                receipts.set(hostId, { kind: "missing-key" });
                if (!pin || !newer(revision, floor(pin))) return pin;
                return {
                  ...pin,
                  pending: {
                    registrationRevision: revision,
                    publicKey: value.publicKey,
                  },
                };
              }
              const next = durable;
              if (
                pin &&
                !next.pending &&
                !pin.pending &&
                pin.publicKey === value.publicKey &&
                pin.pqPublicKey === value.pqPublicKey &&
                pin.registrationRevision === value.registrationRevision
              ) {
                receipts.set(hostId, { kind: "unchanged" });
                return pin;
              }
              replaced =
                !!pin &&
                !next.pending &&
                (pin.publicKey !== value.publicKey ||
                  (pin.pqPublicKey !== null &&
                    pin.pqPublicKey !== value.pqPublicKey));
              receipts.set(hostId, {
                kind: next.pending ? "missing-key" : "accepted",
              });
              return { hostId, ...next.accepted, pending: next.pending };
            });
            if (
              saved &&
              (!known ||
                floor(known) !== floor(saved) ||
                known.publicKey !== saved.publicKey ||
                known.pqPublicKey !== saved.pqPublicKey ||
                !!known.pending !== !!saved.pending)
            )
              transitions.push(hostId);
            if (replaced)
              info(
                `[host-key-pin] accepted changed key host=${hostId.replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
              );
          } catch (cause) {
            if (this.unsaved.has(hostId)) transitions.push(hostId);
            receipts.set(hostId, { kind: "save-failed", cause });
          }
        }),
      );
      committed(transitions);
      return receipts;
    },
  };

  private async record(hostId: string): Promise<PinRecord | null> {
    if (this.temporary) return this.pagePins.get(hostId) ?? null;
    const value: unknown = await this.readRecords(DATABASE, (records) =>
      records.get(hostId),
    );
    if (value === undefined) {
      return this.update(hostId, (current) => current);
    }
    const pin = this.trustedPin(parseRecord(value));
    this.remember(pin);
    return pin;
  }

  private remember(pin: PinRecord): void {
    const saved = this.trustedPin(pin);
    const live = this.unsaved.get(pin.hostId);
    if (
      live &&
      !saved.pending &&
      (!live.requiresPq || saved.pqPublicKey !== null)
    ) {
      const merged = decideRegistration(live, history(saved).accepted);
      if (typeof merged !== "string" && !merged.pending)
        this.unsaved.delete(pin.hostId);
    }
    this.pagePins.set(pin.hostId, saved);
  }

  private trustedPin(stored: PinRecord): PinRecord {
    const known = this.pagePins.get(stored.hostId);
    if (!known) return stored;
    // A read can finish after this tab has seen a newer list. Merge the
    // complete pair with the same comparison used for an incoming offer.
    const prior = history(known);
    const incoming = history(stored);
    // Compare the active floor, including a pending replacement. The
    // accepted pair under a pending replacement belongs to an older list.
    if (incoming.pending) {
      const decision = decideRegistration(prior, {
        ...incoming.pending,
        pqPublicKey: null,
      });
      return typeof decision === "string" ? known : stored;
    }
    const merged = decideRegistration(prior, incoming.accepted);
    if (typeof merged === "string" || merged.pending) return known;
    return stored;
  }

  private async storedPins(): Promise<Map<string, PinRecord>> {
    const values: unknown[] = await this.readRecords(DATABASE, (records) =>
      records.getAll(),
    );
    const byHost = new Map(this.pagePins);
    for (const value of values) {
      const pin = this.trustedPin(parseRecord(value));
      byHost.set(pin.hostId, pin);
    }
    const initial: unknown[] = await this.readRecords(LEGACY, (records) =>
      records.getAll(),
    );
    for (const row of initial) {
      if (
        row &&
        typeof row === "object" &&
        "hostId" in row &&
        typeof row.hostId === "string" &&
        !byHost.has(row.hostId)
      )
        byHost.set(row.hostId, parseRecord(row));
    }
    return byHost;
  }

  private async readRecords<T>(
    name: string,
    ask: (records: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const database = await this.database(name);
    return new Promise((resolve, reject) => {
      const request = ask(
        database.transaction(RECORDS, "readonly").objectStore(RECORDS),
      );
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(storageError(request.error));
    });
  }

  /**
   * Reads one record and stores what `change` makes of it, in one transaction.
   * Answers with the record that is stored afterwards. A `change` that throws
   * leaves the record as it was.
   */
  private async update(
    hostId: string,
    change: (current: PinRecord | null) => PinRecord,
  ): Promise<PinRecord>;
  private async update(
    hostId: string,
    change: (current: PinRecord | null) => PinRecord | null,
  ): Promise<PinRecord | null>;
  private async update(
    hostId: string,
    change: (current: PinRecord | null) => PinRecord | null,
  ): Promise<PinRecord | null> {
    this.writes += 1;
    if (this.temporary) {
      // No await between reading and writing, even on concurrent opens.
      const next = change(this.pagePins.get(hostId) ?? null);
      if (next) this.remember(next);
      return next;
    }
    // Consult the old store only on first use. A legacy outage may
    // withhold an unimported pair, never a known numbered registration.
    const legacy: unknown = this.pagePins.has(hostId)
      ? undefined
      : await this.readRecords(LEGACY, (records) => records.get(hostId)).catch(
          () => null,
        );
    const database = await this.database(DATABASE);
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(RECORDS, "readwrite");
      const records = transaction.objectStore(RECORDS);
      const request: IDBRequest<unknown> = records.get(hostId);
      request.onsuccess = () => {
        try {
          const stored =
            request.result === undefined ? null : parseRecord(request.result);
          const current =
            stored === null
              ? (this.pagePins.get(hostId) ??
                (legacy === undefined ? null : parseRecord(legacy)))
              : this.trustedPin(stored);
          const next = change(current);
          if (
            next &&
            (stored === null ||
              (next !== current &&
                (stored === current || newer(floor(next), floor(stored)))))
          )
            records.put(next);
          transaction.oncomplete = () => {
            if (next) this.remember(next);
            resolve(next);
          };
        } catch (error) {
          reject(error);
          transaction.abort();
        }
      };
      transaction.onabort = () => reject(storageError(transaction.error));
    });
  }

  private database(name: string): Promise<IDBDatabase> {
    const current = this.connections.get(name);
    if (current) return current;
    const clear = () => {
      if (this.connections.get(name) === connection)
        this.connections.delete(name);
    };
    const connection = openDatabase(name, clear);
    this.connections.set(name, connection);
    connection.catch(clear);
    return connection;
  }
}

function refuseUnavailablePin(cause: unknown): never {
  throw new HostKeyPinUnavailableError("Cannot check the computer's keys", {
    cause,
  });
}

function openDatabase(
  name: string,
  onClosed: () => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(RECORDS, { keyPath: "hostId" });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        onClosed();
      };
      database.onclose = onClosed;
      resolve(database);
    };
    request.onerror = () => reject(storageError(request.error));
    request.onblocked = () => {
      // The request can still succeed after this page has stopped waiting.
      request.onsuccess = () => request.result.close();
      reject(storageError(null));
    };
  });
}

function storageError(cause: DOMException | null): Error {
  return new Error("the remembered host keys could not be reached", { cause });
}

function parseRecord(value: unknown): PinRecord {
  if (
    !value ||
    typeof value !== "object" ||
    !("hostId" in value) ||
    typeof value.hostId !== "string" ||
    !("publicKey" in value) ||
    typeof value.publicKey !== "string" ||
    !("pqPublicKey" in value) ||
    (value.pqPublicKey !== null && typeof value.pqPublicKey !== "string")
  )
    throw new Error("a remembered host key is invalid");
  const hostId = value.hostId;
  const accepted = registration({
    hostId,
    publicKey: value.publicKey,
    pqPublicKey: value.pqPublicKey,
    registrationRevision:
      "registrationRevision" in value
        ? registrationRevisionSchema
            .optional()
            .parse(value.registrationRevision)
        : undefined,
  });
  if (!accepted) throw new Error("a remembered host key is invalid");
  if (!("pending" in value) || value.pending == null)
    return { hostId, ...accepted };
  const pending = value.pending;
  if (
    typeof pending !== "object" ||
    !("registrationRevision" in pending) ||
    !("publicKey" in pending) ||
    typeof pending.publicKey !== "string"
  )
    throw new Error("invalid pending registration");
  const revision = registrationRevisionSchema.parse(
    pending.registrationRevision,
  );
  const key = registration({
    hostId,
    publicKey: pending.publicKey,
    pqPublicKey: null,
    registrationRevision: revision,
  });
  if (!key || !newer(revision, accepted.registrationRevision))
    throw new Error("invalid pending registration");
  return {
    hostId,
    ...accepted,
    pending: { registrationRevision: revision, publicKey: key.publicKey },
  };
}

function pqKeyUnder(
  record: PinRecord | null,
  publicKey: string,
): string | null {
  return record !== null &&
    sameHostStaticKey(record.hostId, record.publicKey, publicKey)
    ? record.pqPublicKey
    : null;
}

/**
 * Makes this browser remember every computer's key. Call it before the first
 * computer list is read, including when the pins can only live in this tab.
 */
export async function installHostKeyPins(): Promise<HostKeyPins> {
  const pins = await HostKeyPins.open();
  installHostKeyPinStore({
    store: pins,
    onPinWriteFailed: (hostId, cause) => {
      console.warn("[host-key-pin] could not access remembered keys", {
        hostId,
        cause,
      });
    },
    onMismatch: (error) => {
      console.error(
        "[host-key-pin] refusing a host whose key changed",
        error.hostId,
      );
    },
  });
  return pins;
}
