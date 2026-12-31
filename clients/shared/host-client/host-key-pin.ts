import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  decodeHostPublicKey,
  decodeHostPqPublicKey,
} from "@traycer/protocol/host-transport/remote/noise-channel";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { TimerHandle } from "../host-transport/timer-handle";
import {
  clearRegistrations,
  memoryRegistrations,
  settleRegistrations,
  type RegistrationOffer,
  type RegistrationProgress,
  type Settlement,
  type RegistrationHistory,
  type RegistrationStore,
} from "./host-registration";

/**
 * Prepared readers compare complete authenticated registrations. Unsequenced
 * readers and direct dials retain their first-sight checks. A missing K never
 * cancels a previous observation, including when the static key changes.
 */

/** Every remembered PQ pin, from one reading of the store. */
export interface HostPqPinReading {
  /**
   * Whether no pin write has begun since the reading. Ask in the same turn as
   * the answer is used: a pin written later may differ from it.
   */
  isCurrent(): boolean;
  /** What `readPq` answered for this host when the reading was made. */
  pqKeyFor(hostId: string, publicKey: string): string | null;
}

/** The store a shell backs the pins with; see `installHostKeyPinStore`. */
export interface HostKeyPinStore {
  /** Ordered readers must have strict pair storage when this shell persists pins. */
  readonly registrations?: RegistrationStore;
  /** A loaded K under another S can forbid a downgrade, never supply K. */
  hasPqPin?(hostId: string): boolean;
  /** The key pinned for `hostId`, or `null` when this host has never been seen. */
  read(hostId: string): Promise<string | null>;
  /**
   * Records `publicKey` as `hostId`'s pin on FIRST SIGHT, and answers with the
   * key that is pinned once it returns - which is `publicKey` only when this
   * call is the one that established it.
   *
   * Read-and-first-write in one store operation, rather than a `read` here and
   * a `pin` there, because two registry reads run concurrently (the renderer's
   * directory poll and main's own jar-stream resolve). Split in two, both see
   * an unpinned host and both write, and the second key silently replaces the
   * first - which is precisely the enrolment race this pin exists to make
   * one-shot. A store that loses the race returns the winner's key and the
   * caller refuses the host.
   */
  pin(hostId: string, publicKey: string): Promise<string>;
  /** PQ pin access follows the same atomic first-write rule as the static pin. */
  readPq(hostId: string, publicKey: string): Promise<string | null>;
  /** One durable reading for a pass over many hosts. Rejects when `readPq` may. */
  readAllPq(): Promise<HostPqPinReading>;
  pinPq(
    hostId: string,
    publicKey: string,
    pqPublicKey: string,
  ): Promise<string>;
  /**
   * Where the pins live, for the recovery instruction. There is no UI for
   * un-pinning a host and this deliberately does not invent one: a key change
   * is either a host that was rebuilt or an interception, and only the person
   * can tell those apart. The honest remedy is to delete the record by hand.
   */
  describeLocation(): string;
}

/**
 * A host answered with a different key or key digest than the one pinned.
 *
 * Carries the host it names and both keys - a public key is public, and the
 * pair is exactly what a person needs to decide whether they rebuilt that
 * machine or someone is standing in the middle of it.
 */
export class HostKeyPinMismatchError extends Error {
  readonly hostId: string;
  readonly pinnedKey: string;
  readonly offeredKey: string;

  constructor(input: {
    readonly hostId: string;
    readonly pinnedKey: string;
    readonly offeredKey: string;
    readonly pinLocation: string;
  }) {
    super(
      `Host ${input.hostId} presented Noise static key ${input.offeredKey} where ${input.pinnedKey} was pinned. ` +
        `The host is being refused rather than dialed. If you rebuilt or re-enrolled that machine, remove its entry from ${input.pinLocation} and reconnect; ` +
        `if you did not, the key change is not the host's.`,
    );
    this.name = "HostKeyPinMismatchError";
    this.hostId = input.hostId;
    this.pinnedKey = input.pinnedKey;
    this.offeredKey = input.offeredKey;
  }
}

interface InstalledPinning {
  readonly store: HostKeyPinStore;
  readonly onMismatch: (error: HostKeyPinMismatchError) => void;
  /**
   * A first-sight pin the store could not write. Reported rather than thrown,
   * because the caller is a registry read whose contract is a `{ kind }` union
   * and one unwritable pin must not fail every host in the answer.
   */
  readonly onPinWriteFailed: (hostId: string, cause: unknown) => void;
}

let installed: InstalledPinning | null = null;
// By `identityKey`; each value is the signal that announced it.
const heldPqKeys = new Map<
  string,
  Extract<HostPqKeySignal, { readonly kind: "held" }>
>();
const conflictingPqKeys = new Map<
  string,
  Extract<HostPqKeySignal, { readonly kind: "conflict" }>
>();
const rejectedStaticKeys = new Set<string>();
interface FirstPqRead {
  readonly read: Promise<string | null>;
  readonly start: () => void;
  readonly settled: Promise<void>;
  readonly resolve: () => void;
  readers: number;
}
const pqReadsInFlight = new Map<string, FirstPqRead>();
const attemptedPqReads = new Set<string>();
const validatedPqReads = new Set<string>();
interface PqPinAttempt {
  timer: TimerHandle | null;
  delayMs: number;
  cancelled: boolean;
  isCurrent: () => boolean;
}
const pqPinAttempts = new Map<string, PqPinAttempt>();

function cancelPqPinAttempts(): void {
  for (const attempt of pqPinAttempts.values()) {
    attempt.cancelled = true;
    if (attempt.timer !== null) clearTimeout(attempt.timer);
  }
  pqPinAttempts.clear();
}

/** A failed disk write leaves the in-memory pin in force. If the process then
 * restarts and the directory omits K, that first later dial can use NK.
 * A concurrent writer may win with a different K after a dial starts; report
 * that mismatch and fence future dials as soon as its result arrives. */
function persistPqKey(
  pinning: InstalledPinning,
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
  isCurrent: () => boolean,
): void {
  const identity = identityKey(hostId, publicKey);
  const existing = pqPinAttempts.get(identity);
  if (existing !== undefined) {
    existing.isCurrent = isCurrent;
    return;
  }
  const attempt: PqPinAttempt = {
    timer: null,
    delayMs: 1000,
    cancelled: false,
    isCurrent,
  };
  pqPinAttempts.set(identity, attempt);
  const finish = (): void => {
    if (pqPinAttempts.get(identity) === attempt) pqPinAttempts.delete(identity);
  };
  const active = (): boolean =>
    !attempt.cancelled &&
    installed === pinning &&
    attempt.isCurrent() &&
    !conflictingPqKeys.has(identity);
  const schedule = (): void => {
    attempt.timer = setTimeout(() => {
      attempt.timer = null;
      void run();
    }, attempt.delayMs);
    if (
      attempt.timer !== null &&
      typeof attempt.timer === "object" &&
      "unref" in attempt.timer
    )
      attempt.timer.unref();
    attempt.delayMs = Math.min(attempt.delayMs * 2, 60_000);
  };
  const run = async (): Promise<void> => {
    if (!active()) {
      finish();
      return;
    }
    try {
      if (!validatedPqReads.has(identity)) {
        const stored = await pinning.store.readPq(hostId, publicKey);
        if (!active()) {
          finish();
          return;
        }
        const held = heldPqKeys.get(identity)?.pqPublicKey;
        if (stored !== null) {
          decodeHostPqPublicKey(stored);
          if (held !== undefined && held !== stored) {
            fenceHostPqKeyConflict(hostId, publicKey);
            finish();
            try {
              pinning.onMismatch(
                new HostKeyPinMismatchError({
                  hostId,
                  pinnedKey: bytesToHex(pqDigest(stored)),
                  offeredKey: bytesToHex(pqDigest(held)),
                  pinLocation: pinning.store.describeLocation(),
                }),
              );
            } catch {
              console.error("[host-key-pin] could not report a key mismatch");
            }
            return;
          }
          holdPqKey(hostId, publicKey, stored);
        }
        validatedPqReads.add(identity);
        if (stored !== null) {
          finish();
          return;
        }
      }
      const key = heldPqKeys.get(identity)?.pqPublicKey ?? pqPublicKey;
      if (key === null) {
        finish();
        return;
      }
      // The desktop's PQ store is bound to S; retry the classical pin first
      // when its earlier first-write failed.
      const staticPin = await pinning.store.pin(hostId, publicKey);
      if (!active()) {
        finish();
        return;
      }
      if (!sameHostStaticKey(hostId, staticPin, publicKey)) {
        fenceHostPqKeyConflict(hostId, publicKey);
        finish();
        try {
          pinning.onMismatch(
            new HostKeyPinMismatchError({
              hostId,
              pinnedKey: staticPin,
              offeredKey: publicKey,
              pinLocation: pinning.store.describeLocation(),
            }),
          );
        } catch {
          console.error("[host-key-pin] could not report a key mismatch");
        }
        return;
      }
      const effective = await pinning.store.pinPq(hostId, publicKey, key);
      if (!active()) {
        finish();
        return;
      }
      if (effective !== key) {
        fenceHostPqKeyConflict(hostId, publicKey);
        let pinnedKey = "invalid";
        try {
          pinnedKey = bytesToHex(pqDigest(effective));
        } catch {
          /* invalid stored key */
        }
        finish();
        try {
          pinning.onMismatch(
            new HostKeyPinMismatchError({
              hostId,
              pinnedKey,
              offeredKey: bytesToHex(pqDigest(key)),
              pinLocation: pinning.store.describeLocation(),
            }),
          );
        } catch {
          console.error("[host-key-pin] could not report a key mismatch");
        }
        return;
      }
      finish();
    } catch {
      if (!active()) {
        finish();
        return;
      }
      console.warn(
        "[host-key-pin] unable to persist a post-quantum pin; retrying",
      );
      schedule();
    }
  };
  if (validatedPqReads.has(identity)) void run();
  else schedule();
}
/**
 * What this process learned about the K for one `(hostId, S)`, once each:
 *  - `held`: it holds K for the first time, from a row, a dial or a stored pin.
 *  - `conflict`: two different K were seen, so that host is refused here.
 */
export type HostPqKeySignal =
  | {
      readonly kind: "held";
      readonly hostId: string;
      readonly publicKey: string;
      readonly pqPublicKey: string;
    }
  | {
      readonly kind: "conflict";
      readonly hostId: string;
      readonly publicKey: string;
    };

const signalObservers = new Set<(signal: HostPqKeySignal) => void>();

function emitHostPqKeySignal(signal: HostPqKeySignal): void {
  for (const observer of signalObservers) {
    try {
      observer(signal);
    } catch {
      console.error("[host-key-pin] key observer failed");
    }
  }
}

/**
 * Every {@link HostPqKeySignal} this process produces, including those it
 * applies from another process. A shell with several processes forwards them,
 * and each receiver passes them to {@link applyHostPqKeySignal}.
 */
export function observeHostPqKeySignals(
  listener: (signal: HostPqKeySignal) => void,
): () => void {
  signalObservers.add(listener);
  return () => {
    signalObservers.delete(listener);
  };
}

function fenceHostPqKeyConflict(hostId: string, publicKey: string): void {
  const identity = identityKey(hostId, publicKey);
  if (conflictingPqKeys.has(identity)) return;
  const signal = { kind: "conflict", hostId, publicKey } as const;
  conflictingPqKeys.set(identity, signal);
  // No K is pinned for a fenced host, so a pending write or read retry stops.
  const attempt = pqPinAttempts.get(identity);
  if (attempt !== undefined) {
    attempt.cancelled = true;
    if (attempt.timer !== null) clearTimeout(attempt.timer);
    pqPinAttempts.delete(identity);
  }
  emitHostPqKeySignal(signal);
}

/**
 * Every K this process holds, then every host it has fenced, as the signals
 * that announced them. A process that starts later applies them in this order
 * with {@link applyHostPqKeySignal} before its first dial, and then admits and
 * refuses exactly as this one does.
 */
export function snapshotHostPqKeySignals(): readonly HostPqKeySignal[] {
  return [...heldPqKeys.values(), ...conflictingPqKeys.values()];
}

/**
 * Takes a signal another process observed as this process's own: `held`
 * holds that K here, or fences the host when this process already holds a
 * different one, and `conflict` fences it. Rows and dials then follow the same
 * rules as for a K learned here: a missing or different K is refused.
 */
export function applyHostPqKeySignal(signal: HostPqKeySignal): void {
  if (signal.kind === "conflict") {
    fenceHostPqKeyConflict(signal.hostId, signal.publicKey);
    return;
  }
  // Every held K decodes, which the digests in a mismatch report rely on.
  try {
    decodeHostPqPublicKey(signal.pqPublicKey);
  } catch {
    return;
  }
  const identity = identityKey(signal.hostId, signal.publicKey);
  if (conflictingPqKeys.has(identity)) return;
  const held = heldPqKeys.get(identity)?.pqPublicKey;
  if (held !== undefined && held !== signal.pqPublicKey) {
    fenceHostPqKeyConflict(signal.hostId, signal.publicKey);
    return;
  }
  holdPqKey(signal.hostId, signal.publicKey, signal.pqPublicKey);
}

function identityKey(hostId: string, publicKey: string): string {
  try {
    return JSON.stringify([
      hostId,
      "decoded",
      bytesToHex(decodeHostPublicKey(publicKey)),
    ]);
  } catch {
    return JSON.stringify([hostId, "invalid", publicKey]);
  }
}

/** Bind the out-of-band comparison to the computer and the complete key suite.
 * Decode first so a base64 enrollment and a hex directory row compare alike. */
export function hostVerificationCode(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): string {
  const digest = sha256(
    concatBytes(
      utf8ToBytes(JSON.stringify(["traycer-host-verification-v1", hostId])),
      decodeHostPublicKey(publicKey),
      pqPublicKey === null
        ? new Uint8Array()
        : decodeHostPqPublicKey(pqPublicKey),
    ),
  );
  return bytesToHex(digest)
    .toUpperCase()
    .replace(/(.{8})(?=.)/g, "$1-");
}

export function canonicalHostStaticKey(publicKey: string): string {
  try {
    return bytesToHex(decodeHostPublicKey(publicKey));
  } catch {
    return publicKey;
  }
}

export function sameHostStaticKey(
  hostId: string,
  first: string,
  second: string,
): boolean {
  return identityKey(hostId, first) === identityKey(hostId, second);
}

/** Every caller has checked that no other K is held for this identity. */
function holdPqKey(hostId: string, publicKey: string, key: string): void {
  const identity = identityKey(hostId, publicKey);
  if (heldPqKeys.has(identity)) return;
  const signal = { kind: "held", hostId, publicKey, pqPublicKey: key } as const;
  heldPqKeys.set(identity, signal);
  emitHostPqKeySignal(signal);
}

/** A stable, process-admitted identity; unusable offers stay distinct from keyless ones. */
export function admittedHostKeyIdentity(
  hostId: string,
  publicKey: string,
  offered: string | null,
): string {
  return admittedHostKeyState(hostId, publicKey, offered).identity;
}

export function admittedHostKeySuite(
  hostId: string,
  publicKey: string,
  offered: string | null,
): 1 | 2 | null {
  return admittedHostKeyState(hostId, publicKey, offered).suite;
}

function admittedHostKeyState(
  hostId: string,
  publicKey: string,
  offered: string | null,
): { readonly identity: string; readonly suite: 1 | 2 | null } {
  const unusable = {
    identity: JSON.stringify(["unusable", hostId, publicKey, offered]),
    suite: null,
  };
  try {
    const staticKey = bytesToHex(decodeHostPublicKey(publicKey));
    const key = offered;
    if (key !== null) decodeHostPqPublicKey(key);
    const suite = key === null ? 1 : 2;
    return {
      identity: JSON.stringify(["admitted", hostId, staticKey, key, suite]),
      suite,
    };
  } catch {
    return unusable;
  }
}

function pqDigest(key: string): Uint8Array {
  return sha256(
    concatBytes(
      utf8ToBytes("traycer-pq-key-digest-v1"),
      decodeHostPqPublicKey(key),
    ),
  );
}

function legacyKey(
  hostId: string,
): Extract<HostPqKeySignal, { kind: "held" }> | null {
  for (const held of heldPqKeys.values()) {
    if (held.hostId === hostId) return held;
  }
  return null;
}

function legacyHistory(hostId: string): RegistrationHistory | null {
  const held = legacyKey(hostId);
  if (!held) return null;
  return {
    accepted: {
      publicKey: canonicalHostStaticKey(held.publicKey),
      pqPublicKey: held.pqPublicKey,
      registrationRevision: undefined,
    },
    pending: null,
  };
}

function requiresPq(hostId: string): boolean {
  return (
    installed?.store.hasPqPin?.(hostId) === true || legacyKey(hostId) !== null
  );
}

/** The caller validates K before passing it here. */
export function acceptHostPqKeyForDial(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): boolean {
  return acceptPqKey(hostId, publicKey, pqPublicKey, false);
}

/** Only for a session that waits for firstHostPqRead before requesting a grant. */
export function acceptHostPqKeyForPendingDial(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): boolean {
  return acceptPqKey(hostId, publicKey, pqPublicKey, true);
}

function acceptPqKey(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
  allowPendingRead: boolean,
): boolean {
  const identity = identityKey(hostId, publicKey);
  if (
    conflictingPqKeys.has(identity) ||
    (rejectedStaticKeys.has(identity) &&
      !(allowPendingRead && pqReadsInFlight.has(identity))) ||
    (!allowPendingRead && pqReadsInFlight.has(identity))
  )
    return false;
  if (pqPublicKey === null) return !requiresPq(hostId);
  const held = heldPqKeys.get(identity)?.pqPublicKey;
  try {
    decodeHostPqPublicKey(pqPublicKey);
  } catch {
    return false;
  }
  if (held !== undefined && held !== pqPublicKey) return false;
  if (allowPendingRead && pqReadsInFlight.has(identity)) return true;
  holdPqKey(hostId, publicKey, pqPublicKey);
  // Asked again after the `held` signal: a listener may fence the host.
  return (
    !conflictingPqKeys.has(identity) &&
    heldPqKeys.get(identity)?.pqPublicKey === pqPublicKey
  );
}

/**
 * Whether a row admitted earlier still agrees with this process's pins, with
 * no effect on them: its host and S are neither fenced nor refused, and it
 * carries exactly the K held for them, or none where none is held.
 */
export function isHostKeyRowAdmitted(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): boolean {
  const identity = identityKey(hostId, publicKey);
  if (conflictingPqKeys.has(identity) || rejectedStaticKeys.has(identity))
    return false;
  if (pqPublicKey === null) return !requiresPq(hostId);
  const held = heldPqKeys.get(identity)?.pqPublicKey;
  return held === undefined || held === pqPublicKey;
}

/**
 * The K this process holds for `hostId` under S, fenced or not, read with no
 * effect on the pins; `null` where none is held. S is matched by its decoded
 * bytes, so hex and base64 name the same key.
 */
export function heldHostPqKey(
  hostId: string,
  publicKey: string,
): string | null {
  return heldPqKeys.get(identityKey(hostId, publicKey))?.pqPublicKey ?? null;
}

/** The first durable comparison, shared by all dials for this identity. */
export function firstHostPqRead(
  hostId: string,
  publicKey: string,
): Promise<void> | null {
  return pqReadsInFlight.get(identityKey(hostId, publicKey))?.settled ?? null;
}
/**
 * Backs pinning with a shell's durable store. Until a shell installs one,
 * {@link applyHostKeyPins} keeps validated keys in memory. A shell that installs
 * a store also retains its first sight across restarts.
 */
export function installHostKeyPinStore(pinning: InstalledPinning): void {
  cancelPqPinAttempts();
  validatedPqReads.clear();
  attemptedPqReads.clear();
  installed = pinning;
}

/** Drops the installed store. Test seam. */
export function clearHostKeyPinStore(): void {
  installed = null;
  clearRegistrations();
  heldPqKeys.clear();
  conflictingPqKeys.clear();
  rejectedStaticKeys.clear();
  pqReadsInFlight.clear();
  attemptedPqReads.clear();
  validatedPqReads.clear();
  cancelPqPinAttempts();
}

/** A shell that persists pins must also supply the ordered adapter. */
export function directoryRegistrationStore(): RegistrationStore | undefined {
  return installed === null
    ? memoryRegistrations
    : installed.store.registrations;
}

/** Initial legacy reads can discover a minimum. Never start another read
 * here or allow a late result to switch to a different profile's store. */
export async function applyDirectoryRegistrations(
  store: RegistrationStore,
  registry: string,
  offers: readonly RegistrationOffer[],
  info: (line: string) => void,
  progress: RegistrationProgress | undefined,
): Promise<ReadonlyMap<string, Settlement>> {
  const batch = (
    rows: readonly RegistrationOffer[],
    publish: RegistrationProgress | undefined,
  ) =>
    settleRegistrations(
      store,
      registry,
      rows.map((offer) => ({
        ...offer,
        current: () =>
          store === directoryRegistrationStore() && offer.current(),
        minimum: legacyHistory(offer.hostId),
      })),
      info,
      publish,
    );
  if (!pqReadsInFlight.size) return batch(offers, progress);
  // A legacy read fences just its own identity. Keep the common case a
  // single strict read, and publish each independent group as it settles.
  const groups = Map.groupBy(offers, ({ hostId, value }) =>
    firstHostPqRead(hostId, value.publicKey),
  );
  if (groups.size === 1) {
    const [wait] = groups.keys();
    const settle = () => batch(offers, progress);
    return wait ? wait.then(settle) : settle();
  }
  const done = new Map<string, Settlement>();
  const publish = (ready: ReadonlyMap<string, Settlement>) => {
    for (const [id, receipt] of ready) done.set(id, receipt);
    progress?.(new Map(done));
  };
  await Promise.all(
    Array.from(groups, async ([wait, rows]) => {
      if (wait) await wait;
      try {
        publish(await batch(rows, publish));
      } catch (cause) {
        publish(
          new Map(
            rows
              .filter((row) => !done.has(row.hostId))
              .map((row) => [row.hostId, { kind: "save-failed", cause }]),
          ),
        );
      }
    }),
  );
  return done;
}

/**
 * The rows of a registry answer this client is willing to act on.
 *
 * A host whose key changed is REMOVED rather than flagged: the whole point is
 * that no consumer may dial it, and every consumer downstream of here reads
 * the list, not a flag. It reappears the moment the registry answers with the
 * pinned key again, or once the person removes the pin.
 */
export async function applyHostKeyPins(
  hosts: readonly HostListItem[],
): Promise<HostListItem[]> {
  const result = await applyHostKeyPinsDeferred(hosts);
  result.notify();
  return result.hosts;
}

export async function applyHostKeyPinsDeferred(
  hosts: readonly HostListItem[],
): Promise<{ readonly hosts: HostListItem[]; readonly notify: () => void }> {
  return applyHostKeyPinsGuarded(hosts, () => true);
}

export async function applyHostKeyPinsGuarded(
  hosts: readonly HostListItem[],
  isCurrent: () => boolean,
): Promise<{
  readonly hosts: HostListItem[];
  readonly changedStaticKeys?: ReadonlySet<string>;
  readonly notify: () => void;
}> {
  const changedStaticKeys = new Set<string>();
  const notices: Array<() => void> = [];
  const pinning = installed;
  const admitted: HostListItem[] = [];
  // Shared by the hosts compared before; a first comparison reads for itself.
  // Started inside the loop: awaited ahead of it, a cached row could be dialed
  // before the first-read fence below is up.
  let sharedPqReading: Promise<HostPqPinReading | null> | null = null;
  for (const host of hosts) {
    if (!isCurrent()) return { hosts: [...hosts], notify: () => undefined };
    if (host.registrationRevision !== undefined) continue;
    const offered = host.pqPublicKey ?? null;
    const identity = identityKey(host.hostId, host.publicKey);
    // A fenced host is refused here as at the dial gate, whatever K the row
    // offers; its alert was raised when the fence tripped. Asked again after
    // every store await below.
    if (conflictingPqKeys.has(identity)) continue;
    // Install the shared fence before awaiting the classical store: a dial
    // using a previously cached row can arrive while that read is pending.
    let firstRead: FirstPqRead | null = null;
    if (pinning !== null && !attemptedPqReads.has(identity)) {
      firstRead = pqReadsInFlight.get(identity) ?? null;
      if (firstRead === null) {
        const deferred = Promise.withResolvers<void>();
        const result = Promise.withResolvers<string | null>();
        let started = false;
        firstRead = {
          read: result.promise,
          start: () => {
            if (started) return;
            started = true;
            void Promise.resolve()
              .then(() => pinning.store.readPq(host.hostId, host.publicKey))
              .then(result.resolve, result.reject);
          },
          settled: deferred.promise,
          resolve: deferred.resolve,
          readers: 0,
        };
        pqReadsInFlight.set(identity, firstRead);
      }
      firstRead.readers += 1;
    }
    const finishFirstRead = (): void => {
      if (firstRead !== null && --firstRead.readers === 0) {
        if (pqReadsInFlight.get(identity) === firstRead)
          pqReadsInFlight.delete(identity);
        firstRead.resolve();
      }
    };
    const report = (pinnedKey: string, offeredKey: string): void => {
      if (pinning === null) {
        console.warn(
          `[host-key-pin] refusing changed key for host ${host.hostId}: pinned digest ${pinnedKey}, offered digest ${offeredKey}`,
        );
        return;
      }
      const mismatch = new HostKeyPinMismatchError({
        hostId: host.hostId,
        pinnedKey,
        offeredKey,
        pinLocation: pinning.store.describeLocation(),
      });
      notices.push(() => {
        pinning.onMismatch(mismatch);
      });
    };
    if (pinning !== null) {
      let classical: string | null = null;
      let unreadable: { readonly cause: unknown } | null = null;
      try {
        classical = await pinning.store.read(host.hostId);
      } catch (cause) {
        unreadable = { cause };
      }
      // A refresh that went stale while the store answered changes no pin
      // state, a rejection included: only a current one speaks for the row.
      if (!isCurrent()) {
        finishFirstRead();
        return { hosts: [...hosts], notify: () => undefined };
      }
      // An unreadable pin cannot prove this host is safe to admit.
      if (unreadable !== null) {
        const { cause } = unreadable;
        notices.push(() => {
          pinning.onPinWriteFailed(host.hostId, cause);
        });
        rejectedStaticKeys.add(identity);
        finishFirstRead();
        continue;
      }
      if (conflictingPqKeys.has(identity)) {
        finishFirstRead();
        continue;
      }
      if (classical === null) {
        // A failed first write is reported and retried; nothing was pinned.
        try {
          classical = await pinning.store.pin(host.hostId, host.publicKey);
        } catch (cause) {
          notices.push(() => {
            pinning.onPinWriteFailed(host.hostId, cause);
          });
        }
        if (!isCurrent()) {
          finishFirstRead();
          return { hosts: [...hosts], notify: () => undefined };
        }
      }
      if (conflictingPqKeys.has(identity)) {
        finishFirstRead();
        continue;
      }
      if (
        classical !== null &&
        !sameHostStaticKey(host.hostId, classical, host.publicKey)
      ) {
        rejectedStaticKeys.add(identity);
        changedStaticKeys.add(host.hostId);
        report(classical, host.publicKey);
        finishFirstRead();
        continue;
      }
      rejectedStaticKeys.delete(identity);
    }
    let offeredValid = true;
    if (offered !== null) {
      try {
        decodeHostPqPublicKey(offered);
      } catch {
        offeredValid = false;
      }
    }
    let durable: string | null = null;
    let readFailed = false;
    if (pinning !== null) {
      try {
        let reading: HostPqPinReading | null = null;
        if (firstRead === null) {
          sharedPqReading ??= pinning.store.readAllPq().catch(() => null);
          reading = await sharedPqReading;
        }
        if (reading !== null && reading.isCurrent()) {
          durable = reading.pqKeyFor(host.hostId, host.publicKey);
        } else {
          // A failed or overtaken reading decides nothing for this host.
          firstRead?.start();
          durable = await (firstRead?.read ??
            pinning.store.readPq(host.hostId, host.publicKey));
        }
        if (durable !== null) {
          decodeHostPqPublicKey(durable);
          // Held before the first-read gate opens, even by a refresh that has
          // gone stale: a readable stored K is never dropped, so no keyless
          // row dials NK past it. A different K this process already holds
          // stays, for the current path to fence and report, and a fenced
          // identity holds nothing: its fence already refuses every dial.
          if (!conflictingPqKeys.has(identity) && !heldPqKeys.has(identity))
            holdPqKey(host.hostId, host.publicKey, durable);
        }
        validatedPqReads.add(identity);
      } catch {
        durable = null;
        readFailed = true;
        validatedPqReads.delete(identity);
        console.warn(
          "[host-key-pin] unable to read a post-quantum pin; retrying",
        );
      } finally {
        attemptedPqReads.add(identity);
        finishFirstRead();
      }
    }
    // Re-read after the store awaits, then claim synchronously: a concurrent
    // first sight cannot replace a key held by this process.
    if (!isCurrent()) return { hosts: [...hosts], notify: () => undefined };
    if (conflictingPqKeys.has(identity)) continue;
    const memoryHeld = heldPqKeys.get(identity)?.pqPublicKey;
    if (
      memoryHeld !== undefined &&
      durable !== null &&
      memoryHeld !== durable
    ) {
      fenceHostPqKeyConflict(host.hostId, host.publicKey);
      report(bytesToHex(pqDigest(durable)), bytesToHex(pqDigest(memoryHeld)));
      continue;
    }
    let held = memoryHeld ?? durable;
    if (!offeredValid) {
      if (held === null) admitted.push(host);
      else {
        holdPqKey(host.hostId, host.publicKey, held);
        report(bytesToHex(pqDigest(held)), "invalid");
      }
      continue;
    }
    if (held !== null && offered === null) {
      holdPqKey(host.hostId, host.publicKey, held);
      report(bytesToHex(pqDigest(held)), "missing");
      continue;
    }
    if (held !== null && offered !== null && held !== offered) {
      holdPqKey(host.hostId, host.publicKey, held);
      report(bytesToHex(pqDigest(held)), bytesToHex(pqDigest(offered)));
      continue;
    }
    held ??= offered;
    if (held === null) {
      if (pinning !== null && readFailed)
        persistPqKey(pinning, host.hostId, host.publicKey, null, isCurrent);
      admitted.push(host);
      continue;
    }
    holdPqKey(host.hostId, host.publicKey, held);
    // A `held` listener may have fenced the host: no K of it is persisted.
    if (conflictingPqKeys.has(identity)) continue;
    if (pinning !== null && durable === null) {
      persistPqKey(pinning, host.hostId, host.publicKey, held, isCurrent);
    }
    admitted.push({ ...host, pqPublicKey: held });
  }
  // A row admitted early in this answer can be overtaken by a fence or a K
  // learned while a later row's store reads were pending.
  return {
    changedStaticKeys,
    hosts: admitted.filter((host) =>
      isHostKeyRowAdmitted(
        host.hostId,
        host.publicKey,
        host.pqPublicKey ?? null,
      ),
    ),
    notify: () => {
      for (const notice of notices) {
        if (!isCurrent()) return;
        notice();
      }
    },
  };
}
