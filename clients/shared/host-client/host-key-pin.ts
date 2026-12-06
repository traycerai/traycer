import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  decodeHostPublicKey,
  decodeHostPqPublicKey,
  PQ_KEY_DIGEST_LABEL,
} from "@traycer/protocol/host-transport/remote/noise-channel";
import type { HostListItem } from "@traycer/protocol/host/host-status";

/**
 * Trust-on-first-use pinning of a host's Noise static key
 * (browser-security-hardening H11).
 *
 * The key a client runs its Noise-NK handshake against is whatever
 * `GET /api/v3/hosts` said it is. That makes the control plane a MITM position
 * by construction: a compromised (or compelled) registry can answer with its
 * own key, terminate the E2E channel, and read every RPC and stream the client
 * believed only its host could see. Nothing in the transport can notice - the
 * handshake succeeds, because it succeeds against whatever key it was handed.
 *
 * The deterministic upgrade is to remember the FIRST key seen for a `hostId`
 * and refuse a later different one. It does not protect the first sight of a
 * host - nothing local can - but it turns a silent, repeatable interception
 * into a one-shot that has to win the enrolment race and is visible forever
 * after.
 *
 * Registry consumers admit rows before publishing them, and the dial gate
 * checks them again before starting a handshake. A post-quantum key is held
 * against the host and its static key, and an absent key cannot erase it.
 */

/** The store a shell backs the pins with; see `installHostKeyPinStore`. */
export interface HostKeyPinStore {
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
  pin(
    hostId: string,
    publicKey: string,
    isCurrent: () => boolean,
  ): Promise<string | null>;
  readPq(hostId: string, publicKey: string): Promise<string | null>;
  /**
   * PQ first-write calls claim synchronously at the serialized mutation. If it
   * succeeds, committed runs once after the mutation is claimed, before the
   * first I/O wait, even if saving fails. Both callbacks must return normally.
   */
  pinPq(
    hostId: string,
    publicKey: string,
    pqPublicKey: string,
    isCurrent: () => boolean,
    claim: () => boolean,
    committed: () => void,
  ): Promise<string | null>;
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
      `Host ${input.hostId} presented key ${input.offeredKey} where ${input.pinnedKey} was pinned. ` +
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
const heldPqKeys = new Map<string, string>();
const heldPqDigests = new Map<string, Uint8Array>();
const keyObservers = new Set<(hostId: string, publicKey: string) => void>();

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

export function observeHostPqKey(
  listener: (hostId: string, publicKey: string) => void,
): () => void {
  keyObservers.add(listener);
  return () => {
    keyObservers.delete(listener);
  };
}

function holdPqKey(hostId: string, publicKey: string, key: string): void {
  const identity = identityKey(hostId, publicKey);
  const first = !heldPqKeys.has(identity);
  heldPqKeys.set(identity, key);
  if (first) notifyPqKeyHeld(hostId, publicKey);
}

function notifyPqKeyHeld(hostId: string, publicKey: string): void {
  for (const observer of keyObservers) {
    try {
      observer(hostId, publicKey);
    } catch (error) {
      console.error("[host-key-pin] key observer failed", error);
    }
  }
}

export function resolveHeldHostPqKey(
  hostId: string,
  publicKey: string,
  offered: string | null,
): string | null {
  return offered ?? heldPqKeys.get(identityKey(hostId, publicKey)) ?? null;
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

export function holdHostPqKeyDigest(
  hostId: string,
  publicKey: string,
  digest: Uint8Array,
): void {
  heldPqDigests.set(identityKey(hostId, publicKey), digest.slice());
}

function pqDigest(key: string): Uint8Array {
  return sha256(
    concatBytes(utf8ToBytes(PQ_KEY_DIGEST_LABEL), decodeHostPqPublicKey(key)),
  );
}

function matchesDigest(key: string, expected: Uint8Array): boolean {
  const actual = pqDigest(key);
  return (
    actual.length === expected.length &&
    actual.every((byte, index) => byte === expected[index])
  );
}

/** Whether a valid offered key conflicts with a digest learned by this process. */
export function hostPqKeyConflictsWithDigest(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): boolean {
  if (pqPublicKey === null) return false;
  const digest = heldPqDigests.get(identityKey(hostId, publicKey));
  if (digest === undefined) return false;
  try {
    return !matchesDigest(pqPublicKey, digest);
  } catch {
    return false;
  }
}

/** The caller validates K before passing it here. */
export function acceptHostPqKeyForDial(
  hostId: string,
  publicKey: string,
  pqPublicKey: string | null,
): boolean {
  const identity = identityKey(hostId, publicKey);
  const held = heldPqKeys.get(identity);
  if (pqPublicKey === null)
    return held === undefined && !heldPqDigests.has(identity);
  try {
    decodeHostPqPublicKey(pqPublicKey);
  } catch {
    return false;
  }
  const digest = heldPqDigests.get(identity);
  if (digest !== undefined && !matchesDigest(pqPublicKey, digest)) return false;
  if (held !== undefined && held !== pqPublicKey) return false;
  holdPqKey(hostId, publicKey, pqPublicKey);
  const after = heldPqDigests.get(identity);
  return (
    heldPqKeys.get(identity) === pqPublicKey &&
    (after === undefined || matchesDigest(pqPublicKey, after))
  );
}
/**
 * Backs pinning with a shell's durable store. Until a shell installs one,
 * {@link applyHostKeyPins} keeps validated keys in memory. A shell that installs
 * a store also retains its first sight across restarts.
 */
export function installHostKeyPinStore(pinning: InstalledPinning): void {
  installed = pinning;
}

/** Drops the installed store. Test seam. */
export function clearHostKeyPinStore(): void {
  installed = null;
  heldPqKeys.clear();
  heldPqDigests.clear();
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
): Promise<{ readonly hosts: HostListItem[]; readonly notify: () => void }> {
  const notices: Array<() => void> = [];
  const pinning = installed;
  const admitted: HostListItem[] = [];
  for (const host of hosts) {
    if (!isCurrent()) return { hosts: [], notify: () => undefined };
    const offered = host.pqPublicKey ?? null;
    const identity = identityKey(host.hostId, host.publicKey);
    let staticPinEstablished = false;
    const report = (pinnedKey: string, offeredKey: string): void => {
      if (pinning === null) {
        notices.push(() =>
          console.warn(
            `[host-key-pin] refusing changed key for host ${host.hostId}: pinned digest ${pinnedKey}, offered digest ${offeredKey}`,
          ),
        );
        return;
      }
      const mismatch = new HostKeyPinMismatchError({
        hostId: host.hostId,
        pinnedKey,
        offeredKey,
        pinLocation: pinning.store.describeLocation(),
      });
      notices.push(() => pinning.onMismatch(mismatch));
    };
    if (pinning !== null) {
      let classical: string | null;
      // An unreadable pin cannot prove this host is safe to admit.
      try {
        classical = await pinning.store.read(host.hostId);
      } catch (cause) {
        notices.push(() => pinning.onPinWriteFailed(host.hostId, cause));
        continue;
      }
      if (classical === null) {
        if (!isCurrent()) return { hosts: [], notify: () => undefined };
        // A failed first write is reported and retried; nothing was pinned.
        try {
          const claimed = await pinning.store.pin(
            host.hostId,
            host.publicKey,
            isCurrent,
          );
          if (claimed === null) return { hosts: [], notify: () => undefined };
          classical = claimed;
        } catch (cause) {
          notices.push(() => pinning.onPinWriteFailed(host.hostId, cause));
        }
      }
      if (!isCurrent()) return { hosts: [], notify: () => undefined };
      if (classical !== null && classical !== host.publicKey) {
        report(classical, host.publicKey);
        continue;
      }
      staticPinEstablished = classical === host.publicKey;
    }
    if (offered !== null) {
      try {
        decodeHostPqPublicKey(offered);
      } catch {
        admitted.push(host);
        continue;
      }
    }
    let durable: string | null = null;
    if (pinning !== null) {
      try {
        durable = await pinning.store.readPq(host.hostId, host.publicKey);
      } catch (cause) {
        notices.push(() => pinning.onPinWriteFailed(host.hostId, cause));
        continue;
      }
      if (durable !== null) {
        try {
          decodeHostPqPublicKey(durable);
        } catch {
          report(
            "invalid",
            offered === null ? "" : bytesToHex(pqDigest(offered)),
          );
          continue;
        }
      }
    }
    // Re-read after the store awaits, then claim synchronously: a concurrent
    // first sight cannot replace a key held by this process.
    if (!isCurrent()) return { hosts: [], notify: () => undefined };
    let held = heldPqKeys.get(identity) ?? durable;
    if (held !== null && offered !== null && held !== offered) {
      report(bytesToHex(pqDigest(held)), bytesToHex(pqDigest(offered)));
      continue;
    }
    const expected = heldPqDigests.get(identity);
    const candidate = offered ?? held;
    if (
      candidate !== null &&
      expected !== undefined &&
      !matchesDigest(candidate, expected)
    ) {
      // Keep the row visible; the dialing process refuses this key.
      admitted.push(host);
      continue;
    }
    held ??= offered;
    if (held === null) {
      admitted.push(host);
      continue;
    }
    if (pinning !== null && staticPinEstablished && durable === null) {
      const claimKey = held;
      let reserved = false;
      if (!isCurrent()) return { hosts: [], notify: () => undefined };
      let effective: string | null;
      try {
        effective = await pinning.store.pinPq(
          host.hostId,
          host.publicKey,
          held,
          isCurrent,
          () => {
            if (!isCurrent()) return false;
            const currentKey = heldPqKeys.get(identity);
            const currentDigest = heldPqDigests.get(identity);
            if (
              (currentKey !== undefined && currentKey !== claimKey) ||
              (currentDigest !== undefined &&
                !matchesDigest(claimKey, currentDigest))
            )
              return false;
            if (currentKey === undefined) {
              heldPqKeys.set(identity, claimKey);
              reserved = true;
            }
            return true;
          },
          () => {
            if (reserved) notifyPqKeyHeld(host.hostId, host.publicKey);
          },
        );
      } catch (cause) {
        if (!isCurrent()) return { hosts: [], notify: () => undefined };
        const currentKey = heldPqKeys.get(identity);
        const currentDigest = heldPqDigests.get(identity);
        if (currentKey !== undefined && currentKey !== held) {
          report(bytesToHex(pqDigest(currentKey)), bytesToHex(pqDigest(held)));
          continue;
        }
        if (
          currentDigest !== undefined &&
          !matchesDigest(held, currentDigest)
        ) {
          admitted.push(host);
          continue;
        }
        holdPqKey(host.hostId, host.publicKey, held);
        notices.push(() => pinning.onPinWriteFailed(host.hostId, cause));
        admitted.push({ ...host, pqPublicKey: held });
        continue;
      }
      if (!isCurrent()) return { hosts: [], notify: () => undefined };
      if (effective === null) {
        const currentKey = heldPqKeys.get(identity);
        if (currentKey !== undefined && currentKey !== held) {
          report(bytesToHex(pqDigest(currentKey)), bytesToHex(pqDigest(held)));
        } else {
          admitted.push(host);
        }
        continue;
      }
      if (effective !== held) {
        try {
          decodeHostPqPublicKey(effective);
        } catch {
          report("invalid", bytesToHex(pqDigest(held)));
          continue;
        }
        report(bytesToHex(pqDigest(effective)), bytesToHex(pqDigest(held)));
        continue;
      }
    }
    if (!isCurrent()) return { hosts: [], notify: () => undefined };
    const currentKey = heldPqKeys.get(identity);
    if (currentKey !== undefined && currentKey !== held) {
      report(bytesToHex(pqDigest(currentKey)), bytesToHex(pqDigest(held)));
      continue;
    }
    const currentDigest = heldPqDigests.get(identity);
    if (currentDigest !== undefined && !matchesDigest(held, currentDigest)) {
      admitted.push(host);
      continue;
    }
    holdPqKey(host.hostId, host.publicKey, held);
    admitted.push({ ...host, pqPublicKey: held });
  }
  if (!isCurrent()) return { hosts: [], notify: () => undefined };
  return {
    hosts: admitted,
    notify: () => {
      for (const notice of notices) {
        if (!isCurrent()) return;
        notice();
      }
    },
  };
}
