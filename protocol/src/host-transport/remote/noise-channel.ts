import {
  createInitiatorHandshake,
  createInitiatorHandshakeV2,
  NoiseHandshakeError,
  NoiseSession,
  NoiseStateError,
  DEFAULT_REPLAY_WINDOW_SIZE,
  KEY_LEN,
  NOISE_SUITE_V2,
  NOISE_V1_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE1_BYTES,
  type NoiseHandshakeState,
  type NoiseSuite,
} from "@traycer/protocol/crypto/noise";
import {
  PqKeyError,
  XWING_PUBLIC_KEY_BYTES,
  assertXWingPublicKey,
} from "@traycer/protocol/crypto/pq";
import { NOISE_PROLOGUE } from "@traycer/protocol/host-transport/mux";
import type { MuxChannel, MuxChannelHandshake } from "./mux-channel";

/**
 * The client's end-to-end Noise channel (T8 crypto; Architecture §4). A fresh
 * channel is built per session — including per full-attach resume — so each
 * session has its own forward-secret transport keys derived from fresh
 * ephemerals (a later host-static-key compromise cannot decrypt past sessions).
 *
 * The crypto state machine itself lives in `@traycer/protocol/crypto/noise`; this
 * class is only the client-side wiring: run the initiator handshake, then
 * seal/open mux frames over the resulting `NoiseSession`.
 *
 * NK handshake (2 messages): initiator → `msg0 (e, es)`, responder → `msg1 (e,
 * ee)`. With the host's X-Wing key `K` the hybrid handshake runs instead:
 * `msg0 (e, es, skem, e1)`, `msg1 (e, ee, ekem1)`. Which one is decided by
 * whether the caller holds `K`, never by a failure: there is no fallback.
 * The initiator is anonymous at the Noise layer; identity is proven later
 * in-channel via the mux `open{bearer}` frame (R4-A2), which is sent only after
 * `msg1` authenticates. Associated data is empty
 * on the client leg — the relay owns/stamps `sid`, so there is no outer routing
 * metadata for the client to bind (the monotonic counter + replay window already
 * defeat replay). Pinned by
 * `@traycer/protocol/host-transport/__tests__/associated-data-invariant.test.ts`
 * — a future mux field externalized outside the ciphertext must be bound via
 * AD there, not left unbound like `sid`.
 */

const EMPTY_ASSOCIATED_DATA = new Uint8Array(0);
/** The handshake carries no payload; kept distinct from the AD on transport frames. */
const EMPTY_HANDSHAKE_PAYLOAD = new Uint8Array(0);

/** Domain label of the key digest a registered host puts in an NK `msg1`. */
export const PQ_KEY_DIGEST_LABEL = "traycer-pq-key-digest-v1";

/** The 32-byte key digest an NK `msg1` carries: the digest of the label and `K`. */
const PQ_KEY_DIGEST_BYTES = 32;

/** An NK `msg1` that carries the host's key digest as its payload. */
const NOISE_V1_MESSAGE1_WITH_DIGEST_BYTES =
  NOISE_V1_MESSAGE0_BYTES + PQ_KEY_DIGEST_BYTES;

/** SHA-256(`PQ_KEY_DIGEST_LABEL` ‖ K): what a registered host tells an NK initiator. */
export async function hostPqKeyDigest(
  pqPublicKey: Uint8Array,
): Promise<Uint8Array> {
  const label = new TextEncoder().encode(PQ_KEY_DIGEST_LABEL);
  const input = new Uint8Array(label.length + pqPublicKey.length);
  input.set(label);
  input.set(pqPublicKey, label.length);
  return new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", input),
  );
}

/**
 * The client-local terminal fatal code of a session that ended on
 * {@link HostHasPqKeyError}. It never crosses the wire.
 */
export const HOST_HAS_PQ_KEY_FATAL_CODE = "HOST_HAS_PQ_KEY";

/**
 * An NK handshake authenticated a `msg1` that carries the host's key digest:
 * the host has a registered X-Wing key this initiator was not given. The
 * session ends before `OPEN`; nothing was sent under its keys.
 */
export class HostHasPqKeyError extends Error {
  readonly keyDigest: Uint8Array;

  constructor(keyDigest: Uint8Array) {
    super("The host has a post-quantum key this connection was not given");
    this.name = "HostHasPqKeyError";
    this.keyDigest = keyDigest;
  }
}

export class NoiseChannel implements MuxChannel, MuxChannelHandshake {
  private readonly noiseHandshake: NoiseHandshakeState;
  private session: NoiseSession | null = null;
  private closed = false;

  private constructor(handshake: NoiseHandshakeState) {
    this.noiseHandshake = handshake;
  }

  /** The initiator half is this channel's own. */
  get handshake(): MuxChannelHandshake {
    return this;
  }

  /**
   * Begins a handshake against the host's registry-published keys: the hybrid
   * one exactly when `hostPqPublicKey` is not null, NK otherwise.
   */
  static async begin(
    hostStaticPublicKey: Uint8Array,
    hostPqPublicKey: Uint8Array | null,
  ): Promise<NoiseChannel> {
    const handshake =
      hostPqPublicKey === null
        ? await createInitiatorHandshake(hostStaticPublicKey, NOISE_PROLOGUE)
        : await createInitiatorHandshakeV2(
            hostStaticPublicKey,
            hostPqPublicKey,
            NOISE_PROLOGUE,
          );
    return new NoiseChannel(handshake);
  }

  /** Produces the initiator's `msg0` to forward to the host through the relay. */
  async writeInitiatorMessage(): Promise<Uint8Array> {
    try {
      const msg0 = await this.noiseHandshake.writeMessage(
        EMPTY_HANDSHAKE_PAYLOAD,
      );
      this.assertOpen();
      return msg0;
    } catch (error) {
      this.wipe();
      throw error;
    }
  }

  /**
   * Consumes the responder's `msg1`, completing the handshake + deriving keys.
   * Its length is checked before any key operation: a hybrid `msg1` is 1,152
   * bytes; an NK `msg1` is 48 bytes, or 80 when a registered host appends its
   * key digest, which ends this channel with {@link HostHasPqKeyError}.
   */
  async readResponderMessage(msg1: Uint8Array): Promise<void> {
    try {
      this.assertResponderMessageLength(msg1.length);
      const payload = await this.noiseHandshake.readMessage(msg1);
      // Closed while the read ran: neither a session nor the digest is
      // published.
      this.assertOpen();
      if (payload.length === PQ_KEY_DIGEST_BYTES) {
        throw new HostHasPqKeyError(payload);
      }
      this.session = NoiseSession.fromHandshake(
        this.noiseHandshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
    } finally {
      this.noiseHandshake.wipe();
    }
  }

  /** The suite of the established session; `null` before the handshake completes. */
  noiseSuite(): NoiseSuite | null {
    return this.session === null ? null : this.session.suite;
  }

  /** True once the transport session keys are established. */
  isEstablished(): boolean {
    return this.session !== null;
  }

  /** Seals a mux frame into a Noise transport frame for the relay to forward. */
  async encrypt(muxFrame: Uint8Array): Promise<Uint8Array> {
    const session = this.requireSession();
    return session.encrypt(muxFrame, EMPTY_ASSOCIATED_DATA);
  }

  /** Opens an inbound Noise transport frame back into a mux frame. */
  async decrypt(transportFrame: Uint8Array): Promise<Uint8Array> {
    const session = this.requireSession();
    return session.decrypt(transportFrame, EMPTY_ASSOCIATED_DATA);
  }

  /**
   * Zeroes the handshake's secrets and the transport keys; the channel is
   * unusable afterwards, and a handshake turn still running ends in an error.
   */
  wipe(): void {
    this.closed = true;
    this.noiseHandshake.wipe();
    if (this.session !== null) {
      this.session.wipe();
      this.session = null;
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new NoiseStateError("the Noise channel was closed");
    }
  }

  private assertResponderMessageLength(length: number): void {
    const accepted =
      this.noiseHandshake.suite === NOISE_SUITE_V2
        ? length === NOISE_V2_MESSAGE1_BYTES
        : length === NOISE_V1_MESSAGE0_BYTES ||
          length === NOISE_V1_MESSAGE1_WITH_DIGEST_BYTES;
    if (!accepted) {
      throw new NoiseHandshakeError(
        `a handshake message 1 of ${length} bytes is refused`,
      );
    }
  }

  private requireSession(): NoiseSession {
    if (this.session === null) {
      throw new NoiseChannelNotReadyError(
        "Noise transport used before the handshake completed",
      );
    }
    return this.session;
  }
}

export class NoiseChannelNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoiseChannelNotReadyError";
  }
}

/** Thrown when a registry-published host public key is not a valid X25519 key. */
export class InvalidHostPublicKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidHostPublicKeyError";
  }
}

/**
 * Decodes the host's static public key from its `GET /hosts` DTO string form
 * (Architecture §5). The encoding authn-v3 publishes is not pinned in the
 * client contract, so this accepts hex (64 chars) or base64/base64url and
 * validates the decoded length is a 32-byte X25519 key — a wrong encoding is a
 * hard, surfaced failure (never a silent MITM-shaped mismatch).
 *
 * ⚠️ Reconcile the exact publish encoding with T3/T5 (authn-v3 registry).
 */
export function decodeHostPublicKey(published: string): Uint8Array {
  const bytes = /^[0-9a-fA-F]+$/.test(published)
    ? hexToBytesStrict(published)
    : base64ToBytes(published);
  if (bytes.length !== KEY_LEN) {
    throw new InvalidHostPublicKeyError(
      `host public key must be ${KEY_LEN} bytes, got ${bytes.length}`,
    );
  }
  return bytes;
}

function hexToBytesStrict(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new InvalidHostPublicKeyError("host public key hex has odd length");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) {
      throw new InvalidHostPublicKeyError("host public key hex is malformed");
    }
    out[i] = byte;
  }
  return out;
}

function base64ToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  );
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new InvalidHostPublicKeyError("host public key is not valid base64");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

const CANONICAL_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Decodes the host's X-Wing public key `K` from its `GET /hosts` DTO string
 * form: canonical standard base64 of exactly 1,216 bytes whose ML-KEM part
 * passes the FIPS 203 encapsulation key check. Any other value throws
 * {@link PqKeyError}: it is unusable, so the host is not dialled, and it is
 * never read as no key.
 */
export function decodeHostPqPublicKey(published: string): Uint8Array {
  if (!CANONICAL_BASE64.test(published)) {
    throw new PqKeyError("host X-Wing public key is not standard base64");
  }
  let binary: string;
  try {
    binary = atob(published);
  } catch {
    throw new PqKeyError("host X-Wing public key is not valid base64");
  }
  if (btoa(binary) !== published) {
    throw new PqKeyError("host X-Wing public key is not canonical base64");
  }
  if (binary.length !== XWING_PUBLIC_KEY_BYTES) {
    throw new PqKeyError(
      `host X-Wing public key must be ${XWING_PUBLIC_KEY_BYTES} bytes, got ${binary.length}`,
    );
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  assertXWingPublicKey(out);
  return out;
}
