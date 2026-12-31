import type { HostListItem } from "@traycer/protocol/host/host-status";
import { decodeHostPqPublicKey } from "@traycer/protocol/host-transport/remote/noise-channel";
import { showHostKeyPinMismatch } from "@traycer-clients/gui-app";
import {
  canonicalHostStaticKey,
  heldHostPqKey,
  HostKeyPinUnavailableError,
  hostVerificationCode,
  installHostKeyPinStore,
  sameHostStaticKey,
  type HostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";

const DATABASE = "traycer-host-key-pins";
const RECORDS = "hosts";

/** What the browser remembers of one computer. The second key belongs to the first. */
interface PinRecord {
  readonly hostId: string;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  /** Only a successful code check can replace a different key known to another tab. */
  readonly verified: boolean;
}

interface HostKeyApproval {
  readonly hostId: string;
  /** The code `traycer host status` prints on the computer itself. */
  readonly code: string;
  /** Whether the sign-in that asked is still the current one. */
  readonly isCurrent: () => boolean;
  /** The computer as the account lists it now, or `null` when this person may not approve it. */
  readonly readHost: () => Promise<HostListItem | null>;
}

/**
 * First-seen keys survive sign-out. When storage works, a read-write
 * transaction also makes two tabs agree on which key was first.
 */
export class HostKeyPins implements HostKeyPinStore {
  private writes = 0;
  private connection: Promise<IDBDatabase> | null = null;
  private readonly pagePins = new Map<string, PinRecord>();

  private constructor(readonly temporary: boolean) {}

  // Choose once at startup. A later failure must never replace an existing
  // database of trusted keys with an empty map.
  static async open(): Promise<HostKeyPins> {
    const pins = new HostKeyPins(false);
    try {
      await pins.database();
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
          verified: false,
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

  /**
   * Replaces a computer's keys once the person has typed the code that computer
   * shows for the new ones. False, with nothing changed, for anything else.
   */
  async approve(approval: HostKeyApproval): Promise<boolean> {
    const { hostId, code, isCurrent } = approval;
    const incumbent = await this.record(hostId);
    if (incumbent === null) return false;
    const offered = await approval.readHost();
    if (offered === null || !isCurrent()) return false;
    const pqPublicKey = offered.pqPublicKey ?? null;
    if (hostVerificationCode(hostId, offered.publicKey, pqPublicKey) !== code) {
      return false;
    }
    if (sameHostStaticKey(hostId, incumbent.publicKey, offered.publicKey)) {
      return false;
    }
    if (pqPublicKey === null && knowsPqKey(incumbent)) return false;

    let replaced = false;
    await this.update(hostId, (current) => {
      if (current === null) throw new Error("static host key is not pinned");
      if (
        current.publicKey !== incumbent.publicKey ||
        current.pqPublicKey !== incumbent.pqPublicKey ||
        !isCurrent()
      ) {
        return current;
      }
      replaced = true;
      return {
        hostId,
        publicKey: canonicalHostStaticKey(offered.publicKey),
        pqPublicKey,
        verified: true,
      };
    });
    return replaced;
  }

  private async record(hostId: string): Promise<PinRecord | null> {
    if (this.temporary) return this.pagePins.get(hostId) ?? null;
    const value: unknown = await this.readRecords((records) =>
      records.get(hostId),
    );
    if (value === undefined) {
      const known = this.pagePins.get(hostId);
      if (known === undefined) return null;
      // Storage was cleared under this page. Recheck inside the transaction
      // before restoring the known pair in case another tab got there first.
      return this.update(hostId, (current) => current ?? known);
    }
    const pin = this.trustedPin(parseRecord(value));
    this.remember(pin);
    return pin;
  }

  private remember(pin: PinRecord): void {
    // Restoring these keys after storage loss must never replay an old
    // approval over a newer one in another tab.
    this.pagePins.set(pin.hostId, { ...pin, verified: false });
  }

  private trustedPin(stored: PinRecord): PinRecord {
    const known = this.pagePins.get(stored.hostId);
    if (known === undefined) return stored;
    // A new tab's first sight in a recreated database cannot supersede ours.
    if (sameHostStaticKey(stored.hostId, known.publicKey, stored.publicKey)) {
      // The second key can be added later, never dropped or replaced alone.
      return known.pqPublicKey === null ||
        known.pqPublicKey === stored.pqPublicKey
        ? stored
        : known;
    }
    if (!stored.verified || (stored.pqPublicKey === null && knowsPqKey(known)))
      return known;
    return stored;
  }

  private async storedPins(): Promise<Map<string, PinRecord>> {
    const values: unknown[] = await this.readRecords((records) =>
      records.getAll(),
    );
    const byHost = new Map(this.pagePins);
    for (const value of values) {
      const pin = this.trustedPin(parseRecord(value));
      byHost.set(pin.hostId, pin);
    }
    return byHost;
  }

  private async readRecords<T>(
    ask: (records: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const database = await this.database();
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
  ): Promise<PinRecord> {
    this.writes += 1;
    if (this.temporary) {
      // No await between reading and writing, including during approval.
      const next = change(this.pagePins.get(hostId) ?? null);
      this.remember(next);
      return next;
    }
    const database = await this.database();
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
              ? (this.pagePins.get(hostId) ?? null)
              : this.trustedPin(stored);
          const next = change(current);
          // If two tabs disagree after a reset, only an explicit replacement
          // may overwrite the other tab's pin, never a background write.
          if (
            stored === null ||
            stored === current ||
            next.publicKey !== current?.publicKey
          ) {
            records.put(next);
          }
          transaction.oncomplete = () => {
            this.remember(next);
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

  private database(): Promise<IDBDatabase> {
    if (this.connection === null) {
      const connection = openDatabase(() => {
        this.connection = null;
      });
      this.connection = connection;
      connection.catch(() => {
        this.connection = null;
      });
    }
    return this.connection;
  }
}

function refuseUnavailablePin(cause: unknown): never {
  throw new HostKeyPinUnavailableError("Cannot check the computer's keys", {
    cause,
  });
}

function openDatabase(onClosed: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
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

function knowsPqKey(pin: PinRecord): boolean {
  return (
    pin.pqPublicKey !== null ||
    heldHostPqKey(pin.hostId, pin.publicKey) !== null
  );
}

/** A record that cannot be read refuses its computer rather than trusting it anew. */
function parseRecord(value: unknown): PinRecord {
  if (
    typeof value === "object" &&
    value !== null &&
    "hostId" in value &&
    typeof value.hostId === "string" &&
    "publicKey" in value &&
    typeof value.publicKey === "string" &&
    "pqPublicKey" in value &&
    (value.pqPublicKey === null || typeof value.pqPublicKey === "string")
  ) {
    // A corrupt second key must fail the read, not look like an unpinned key.
    if (value.pqPublicKey !== null) decodeHostPqPublicKey(value.pqPublicKey);
    return {
      hostId: value.hostId,
      publicKey: value.publicKey,
      pqPublicKey: value.pqPublicKey,
      verified: "verified" in value && value.verified === true,
    };
  }
  throw new Error("a remembered host key is invalid");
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
    onMismatch: (error, displayName) => {
      console.error(
        "[host-key-pin] refusing a host whose key changed",
        error.hostId,
      );
      showHostKeyPinMismatch(error.hostId, displayName);
    },
  });
  return pins;
}
