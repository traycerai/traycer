import {
  KEM_SHARED_SECRET_BYTES,
  MLKEM768_CIPHERTEXT_BYTES,
  MLKEM768_PUBLIC_KEY_BYTES,
  PqKeyError,
  XWING_CIPHERTEXT_BYTES,
  XWING_PUBLIC_KEY_BYTES,
  assertMlKem768PublicKey,
  assertXWingPublicKey,
  type KemEncapsulation,
  type MlKem768KeyPair,
  type StaticKemDecapsulate,
} from "@traycer/protocol/crypto/pq";
import { concatBytes } from "./bytes";
import {
  DH_LEN,
  NOISE_PROTOCOL_NAME,
  NOISE_PROTOCOL_NAME_V2,
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  NOISE_V2_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE1_BYTES,
  TAG_LEN,
  type NoiseSuite,
} from "./constants";
import { CipherState } from "./cipher-state";
import { NoiseHandshakeError, NoiseStateError } from "./errors";
import { dh } from "./primitives";
import { SymmetricState } from "./symmetric-state";
import type { NoiseKeyPair, NoiseRole } from "./types";

type NoiseToken = "e" | "es" | "ee" | "skem" | "e1" | "ekem1";

/**
 * The NK message pattern (Noise spec §7.5):
 *
 *   NK:
 *     <- s          (pre-message: initiator already holds the responder static)
 *     ...
 *     -> e, es      (message 0, written by the initiator)
 *     <- e, ee      (message 1, written by the responder)
 *
 * The responder's static key authenticates the host; the initiator is anonymous
 * at the Noise layer (it carries no static key) and authenticates in-channel
 * later with a bearer — that in-channel step is out of scope here.
 */
const NK_MESSAGE_PATTERNS: readonly (readonly NoiseToken[])[] = [
  ["e", "es"],
  ["e", "ee"],
];

/**
 * The hybrid pattern: every NK token unchanged, plus three KEM tokens that
 * only add inputs to the same key chain.
 *
 *   NKhyb:
 *     <- s, skey             (pre-messages: the responder's X25519 `S`, then
 *                             its X-Wing `K`, both mixed into `h`)
 *     ...
 *     -> e, es, skem, e1     (message 0: 32 | 1,136 | 1,200 | 16)
 *     <- e, ee, ekem1        (message 1: 32 | 1,104 | 16)
 *
 *  - `skem`: the initiator encapsulates to `K` with X-Wing, sends the
 *    ciphertext through EncryptAndHash and MixKeys the shared secret. Only the
 *    holder of `K` reaches the same chain, which message 1's payload tag
 *    proves to the initiator.
 *  - `e1`: the initiator's one-time ML-KEM-768 public key, through
 *    EncryptAndHash.
 *  - `ekem1`: the responder encapsulates to `e1`, sends the ciphertext through
 *    EncryptAndHash and MixKeys the shared secret, so a later theft of `K`
 *    does not open the session.
 *
 * Hybrid messages carry no payload: both have one exact length, checked
 * before any key operation, and a non-empty write is refused.
 */
const NK_HYBRID_MESSAGE_PATTERNS: readonly (readonly NoiseToken[])[] = [
  ["e", "es", "skem", "e1"],
  ["e", "ee", "ekem1"],
];

const NK_HYBRID_MESSAGE_BYTES: readonly number[] = [
  NOISE_V2_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE1_BYTES,
];

/** X25519 for the `es` and `ee` tokens. */
export type NoiseDh = (
  keyPair: NoiseKeyPair,
  publicKey: Uint8Array,
) => Uint8Array;

/** The initiator's hybrid inputs. */
export interface NoiseHybridInitiatorConfig {
  readonly role: "initiator";
  /** The responder's X-Wing public key `K` (1,216 bytes), from the registry. */
  readonly remotePqPublicKey: Uint8Array;
  /** `e1`: this session's one-time ML-KEM-768 key pair. */
  readonly localEphemeralKemKeyPair: MlKem768KeyPair;
  readonly dh: NoiseDh;
  /** `skem`: X-Wing encapsulation to `K`. */
  readonly encapsulateStatic: (publicKey: Uint8Array) => KemEncapsulation;
  /** `ekem1`: ML-KEM-768 decapsulation with `e1`'s secret key. */
  readonly decapsulateEphemeral: (
    secretKey: Uint8Array,
    ciphertext: Uint8Array,
  ) => Uint8Array;
}

/** The responder's hybrid inputs. */
export interface NoiseHybridResponderConfig {
  readonly role: "responder";
  /** This responder's own X-Wing public key `K`. */
  readonly localPqPublicKey: Uint8Array;
  readonly dh: NoiseDh;
  /**
   * `skem`: X-Wing decapsulation with `K`'s seed. Its result is handed over:
   * an owned 32-byte buffer that the handshake zeroes once mixed.
   */
  readonly decapsulateStatic: StaticKemDecapsulate;
  /** `ekem1`: ML-KEM-768 encapsulation to the initiator's `e1`. */
  readonly encapsulateEphemeral: (publicKey: Uint8Array) => KemEncapsulation;
}

/**
 * The hybrid suite's inputs for one role: the one-time keys and every
 * function that consumes randomness. The factory helpers in `index.ts` fill
 * them with real randomness; tests pass seeded ones, and this config is the
 * only way a test reaches the randomness.
 */
export type NoiseHybridConfig =
  | NoiseHybridInitiatorConfig
  | NoiseHybridResponderConfig;

/**
 * Fully-explicit handshake configuration. Nothing is optional or defaulted: the
 * factory helpers in `index.ts` fill the production values (random ephemeral),
 * and tests pass fixed ephemerals to reproduce official vectors.
 */
export interface NoiseHandshakeConfig {
  readonly role: NoiseRole;
  /** Noise prologue mixed into `h` before the first message (may be empty). */
  readonly prologue: Uint8Array;
  /** Responder's static key pair; `null` for the initiator (anonymous in NK). */
  readonly localStaticKeyPair: NoiseKeyPair | null;
  /** Responder static public key known to the initiator; `null` for responder. */
  readonly remoteStaticPublicKey: Uint8Array | null;
  /** This party's ephemeral key pair (generated fresh per session). */
  readonly localEphemeralKeyPair: NoiseKeyPair;
  /** `null`: the NK suite (v1). Otherwise the hybrid suite (v2) for this role. */
  readonly hybrid: NoiseHybridConfig | null;
}

/** Send/receive transport ciphers produced when the handshake completes. */
export interface NoiseTransportCiphers {
  readonly send: CipherState;
  readonly receive: CipherState;
}

/**
 * One Noise handshake, for either suite.
 *
 * Turns: each `writeMessage` / `readMessage` claims its turn synchronously,
 * before its first await, and a turn is consumed once. A failed turn, or
 * {@link wipe}, closes the handshake for good: a later call is refused, and a
 * turn still awaiting (a decapsulation, an AEAD open) ends in an error when it
 * resumes rather than completing.
 */
export class NoiseHandshakeState {
  /** The transport suite this handshake's session runs. */
  readonly suite: NoiseSuite;
  private readonly symmetric: SymmetricState;
  private readonly role: NoiseRole;
  private readonly s: NoiseKeyPair | null;
  private readonly e: NoiseKeyPair;
  private readonly rs: Uint8Array | null;
  private readonly hybrid: NoiseHybridConfig | null;
  /** `K`, copied at creation for the hybrid suite. */
  private readonly responderPq: Uint8Array | null;
  private readonly patterns: readonly (readonly NoiseToken[])[];
  private re: Uint8Array | null = null;
  private re1: Uint8Array | null = null;
  private messageIndex = 0;
  private turnInFlight = false;
  private closed = false;
  private transport: NoiseTransportCiphers | null = null;
  private transportHandedOff = false;
  /**
   * DH and KEM outputs a turn holds across an await before mixing them, so
   * that {@link wipe} reaches them too.
   */
  private readonly pendingSecrets = new Set<Uint8Array>();

  private constructor(
    config: NoiseHandshakeConfig,
    symmetric: SymmetricState,
    responderPq: Uint8Array | null,
  ) {
    this.role = config.role;
    this.s = config.localStaticKeyPair;
    this.e = config.localEphemeralKeyPair;
    this.rs = config.remoteStaticPublicKey;
    this.hybrid = config.hybrid;
    this.responderPq = responderPq;
    this.suite = config.hybrid === null ? NOISE_SUITE_V1 : NOISE_SUITE_V2;
    this.patterns =
      config.hybrid === null ? NK_MESSAGE_PATTERNS : NK_HYBRID_MESSAGE_PATTERNS;
    this.symmetric = symmetric;
  }

  /**
   * Initialize the handshake: hash the prologue, then apply the pre-messages
   * by mixing the responder's static public keys into the transcript (both
   * parties know them — the responder from its own keys, the initiator from
   * the registry): `S` always, then `K` for the hybrid suite. A malformed key
   * is refused here, before any key operation. On any failure the one-time
   * keys handed in are zeroed.
   */
  static async create(
    config: NoiseHandshakeConfig,
  ): Promise<NoiseHandshakeState> {
    let handshake: NoiseHandshakeState | null = null;
    try {
      const responderStatic = requireResponderStatic(config);
      const responderPq = requireResponderPq(config);
      const symmetric = await SymmetricState.initialize(
        config.hybrid === null ? NOISE_PROTOCOL_NAME : NOISE_PROTOCOL_NAME_V2,
      );
      handshake = new NoiseHandshakeState(config, symmetric, responderPq);
      await symmetric.mixHash(config.prologue);
      await symmetric.mixHash(responderStatic);
      if (responderPq !== null) {
        await symmetric.mixHash(responderPq);
      }
      return handshake;
    } catch (error) {
      if (handshake === null) {
        wipeOneTimeSecrets(config.localEphemeralKeyPair, config.hybrid);
      } else {
        handshake.wipe();
      }
      throw error;
    }
  }

  /** True once both messages are processed, until the handshake is closed. */
  isHandshakeComplete(): boolean {
    return !this.closed && this.transport !== null;
  }

  getHandshakeHash(): Uint8Array {
    return this.symmetric.getHandshakeHash();
  }

  /**
   * Hands the transport ciphers over, once, after the handshake completes and
   * before it is closed. From then on they belong to the caller (a
   * `NoiseSession`), and {@link wipe} leaves them alone.
   */
  getTransportCiphers(): NoiseTransportCiphers {
    this.assertOpen();
    if (this.transport === null) {
      throw new NoiseStateError("handshake is not complete");
    }
    if (this.transportHandedOff) {
      throw new NoiseStateError("transport ciphers were already handed over");
    }
    this.transportHandedOff = true;
    return this.transport;
  }

  /**
   * Closes the handshake and zeroes what it holds: the X25519 and ML-KEM
   * one-time secrets, DH and KEM outputs a turn has not mixed yet, the chaining
   * key, the handshake hash and the handshake cipher key, and transport
   * ciphers nobody took. Idempotent. Borrowed
   * long-lived keys (the responder's static pair, `K`'s decapsulation) are not
   * touched. The chaining and cipher keys an earlier MixKey replaced were
   * zeroed then. Zeroing JavaScript buffers is best effort: copies the runtime
   * makes inside WebCrypto are not reachable here.
   */
  wipe(): void {
    this.closed = true;
    wipeOneTimeSecrets(this.e, this.hybrid);
    for (const secret of this.pendingSecrets) {
      secret.fill(0);
    }
    this.pendingSecrets.clear();
    this.symmetric.wipe();
    if (this.transport !== null && !this.transportHandedOff) {
      this.transport.send.wipe();
      this.transport.receive.wipe();
    }
  }

  /**
   * Write the next handshake message: process each pattern token, then append
   * the (possibly-encrypted) payload. Returns the bytes to send. A hybrid
   * message carries no payload; a non-empty one is refused before anything
   * changes. Any other failure closes the handshake.
   */
  async writeMessage(payload: Uint8Array): Promise<Uint8Array> {
    if (this.hybrid !== null && payload.length !== 0) {
      throw new NoiseHandshakeError(
        "a hybrid handshake message has no payload",
      );
    }
    const tokens = this.claimTurn("write");
    return this.failClosed(async () => {
      const parts: Uint8Array[] = [];
      for (const token of tokens) {
        parts.push(await this.writeToken(token));
        this.assertOpen();
      }
      parts.push(await this.symmetric.encryptAndHash(payload));
      this.assertOpen();
      await this.finishMessage();
      return concatBytes(parts);
    });
  }

  /**
   * Read the next handshake message: consume each pattern token from the wire
   * bytes, then decrypt the trailing payload. Returns the decrypted payload.
   * A hybrid message is refused unless it has its exact length, before any
   * key operation. Any failure closes the handshake.
   */
  async readMessage(message: Uint8Array): Promise<Uint8Array> {
    const tokens = this.claimTurn("read");
    return this.failClosed(async () => {
      if (this.hybrid !== null) {
        const expected = NK_HYBRID_MESSAGE_BYTES[this.messageIndex];
        if (message.length !== expected) {
          throw new NoiseHandshakeError(
            `hybrid handshake message ${this.messageIndex} must be ${expected} bytes, got ${message.length}`,
          );
        }
      }
      let offset = 0;
      const take = (length: number, field: string): Uint8Array => {
        if (message.length - offset < length) {
          throw new NoiseHandshakeError(
            `handshake message truncated at ${field}`,
          );
        }
        const bytes = message.slice(offset, offset + length);
        offset += length;
        return bytes;
      };
      for (const token of tokens) {
        await this.readToken(token, take);
        this.assertOpen();
      }
      const payload = await this.symmetric.decryptAndHash(
        message.slice(offset),
      );
      this.assertOpen();
      await this.finishMessage();
      return payload;
    });
  }

  private async writeToken(token: NoiseToken): Promise<Uint8Array> {
    switch (token) {
      case "e":
        await this.symmetric.mixHash(this.e.publicKey);
        return this.e.publicKey;
      case "es":
      case "ee":
        await this.mixSecret(this.computeDh(token));
        return new Uint8Array(0);
      case "skem": {
        const initiator = this.requireHybridInitiator();
        const responderPq = this.requireResponderPq();
        return this.sendKemCiphertext(
          kemStep("responder X-Wing public key", () =>
            initiator.encapsulateStatic(responderPq),
          ),
        );
      }
      case "e1":
        return this.symmetric.encryptAndHash(
          this.requireHybridInitiator().localEphemeralKemKeyPair.publicKey,
        );
      case "ekem1": {
        const responder = this.requireHybridResponder();
        const remoteEphemeralKem = this.requireRemoteEphemeralKem();
        return this.sendKemCiphertext(
          kemStep("initiator ML-KEM-768 public key", () =>
            responder.encapsulateEphemeral(remoteEphemeralKem),
          ),
        );
      }
    }
  }

  private async readToken(
    token: NoiseToken,
    take: (length: number, field: string) => Uint8Array,
  ): Promise<void> {
    switch (token) {
      case "e":
        this.re = take(DH_LEN, "ephemeral");
        await this.symmetric.mixHash(this.re);
        return;
      case "es":
      case "ee":
        await this.mixSecret(this.computeDh(token));
        return;
      case "skem": {
        const responder = this.requireHybridResponder();
        const ciphertext = await this.symmetric.decryptAndHash(
          take(XWING_CIPHERTEXT_BYTES + TAG_LEN, "skem"),
        );
        this.assertOpen();
        const sharedSecret = await responder.decapsulateStatic(ciphertext);
        if (this.closed) {
          sharedSecret.fill(0);
          this.assertOpen();
        }
        if (sharedSecret.length !== KEM_SHARED_SECRET_BYTES) {
          sharedSecret.fill(0);
          throw new NoiseHandshakeError(
            "static decapsulation returned a secret of the wrong length",
          );
        }
        await this.mixSecret(sharedSecret);
        return;
      }
      case "e1": {
        const publicKey = await this.symmetric.decryptAndHash(
          take(MLKEM768_PUBLIC_KEY_BYTES + TAG_LEN, "e1"),
        );
        this.assertOpen();
        kemStep("initiator ML-KEM-768 public key", () => {
          assertMlKem768PublicKey(publicKey);
        });
        this.re1 = publicKey;
        return;
      }
      case "ekem1": {
        const initiator = this.requireHybridInitiator();
        const ciphertext = await this.symmetric.decryptAndHash(
          take(MLKEM768_CIPHERTEXT_BYTES + TAG_LEN, "ekem1"),
        );
        this.assertOpen();
        // A ciphertext of the right length always decapsulates (implicit
        // rejection); a wrong one shows up as the payload tag failing.
        await this.mixSecret(
          initiator.decapsulateEphemeral(
            initiator.localEphemeralKemKeyPair.secretKey,
            ciphertext,
          ),
        );
        return;
      }
    }
  }

  /** EncryptAndHash(ciphertext), then MixKey(shared secret). */
  private async sendKemCiphertext(
    encapsulation: KemEncapsulation,
  ): Promise<Uint8Array> {
    const secret = encapsulation.sharedSecret;
    this.pendingSecrets.add(secret);
    let sealed: Uint8Array;
    try {
      sealed = await this.symmetric.encryptAndHash(encapsulation.ciphertext);
      this.assertOpen();
    } catch (error) {
      this.pendingSecrets.delete(secret);
      secret.fill(0);
      throw error;
    }
    await this.mixSecret(secret);
    return sealed;
  }

  /** MixKey(secret), then zero the secret: a DH or KEM output is used once. */
  private async mixSecret(secret: Uint8Array): Promise<void> {
    this.pendingSecrets.add(secret);
    try {
      await this.symmetric.mixKey(secret);
    } finally {
      this.pendingSecrets.delete(secret);
      secret.fill(0);
    }
  }

  /** Synchronously claims the next turn, before any await. */
  private claimTurn(operation: "read" | "write"): readonly NoiseToken[] {
    if (this.closed) {
      throw new NoiseStateError("handshake is closed");
    }
    if (this.turnInFlight) {
      throw new NoiseStateError("a handshake turn is already in progress");
    }
    if (this.transport !== null) {
      throw new NoiseStateError("handshake already complete");
    }
    if (this.messageIndex >= this.patterns.length) {
      throw new NoiseStateError("no further handshake messages");
    }
    const writerIsInitiator = this.messageIndex % 2 === 0;
    const iAmWriter = (this.role === "initiator") === writerIsInitiator;
    if (operation === "write" && !iAmWriter) {
      throw new NoiseStateError("it is not this party's turn to write");
    }
    if (operation === "read" && iAmWriter) {
      throw new NoiseStateError("it is not this party's turn to read");
    }
    this.turnInFlight = true;
    return this.patterns[this.messageIndex];
  }

  /**
   * Runs one claimed turn; any failure closes the handshake. A wipe while the
   * step was settling fails the turn here, so a closed state returns no bytes.
   */
  private async failClosed<T>(step: () => Promise<T>): Promise<T> {
    try {
      const result = await step();
      this.assertOpen();
      return result;
    } catch (error) {
      this.wipe();
      throw error;
    } finally {
      this.turnInFlight = false;
    }
  }

  /** A turn that resumes after {@link wipe} ends here. */
  private assertOpen(): void {
    if (this.closed) {
      throw new NoiseStateError("handshake was closed during its turn");
    }
  }

  private async finishMessage(): Promise<void> {
    this.messageIndex += 1;
    if (this.messageIndex < this.patterns.length) {
      return;
    }
    const [c1, c2] = await this.symmetric.split();
    // c1 carries initiator->responder traffic, c2 the reverse (spec §5.3).
    this.transport =
      this.role === "initiator"
        ? { send: c1, receive: c2 }
        : { send: c2, receive: c1 };
    // Forward secrecy: the one-time privates are no longer needed once the
    // transport keys are derived, so zero them (transport keys are wiped via
    // NoiseSession.wipe). The long-lived static keys are deliberately left
    // intact.
    wipeOneTimeSecrets(this.e, this.hybrid);
    this.assertOpen();
  }

  /** Resolve the DH for a token given this party's role. */
  private computeDh(token: "es" | "ee"): Uint8Array {
    const dhFor = this.hybrid === null ? dh : this.hybrid.dh;
    switch (token) {
      case "ee":
        return dhFor(this.e, this.requireRemoteEphemeral());
      case "es":
        return this.role === "initiator"
          ? dhFor(this.e, this.requireRemoteStatic())
          : dhFor(this.requireLocalStatic(), this.requireRemoteEphemeral());
    }
  }

  private requireLocalStatic(): NoiseKeyPair {
    if (this.s === null) {
      throw new NoiseHandshakeError("local static key pair is required");
    }
    return this.s;
  }

  private requireRemoteStatic(): Uint8Array {
    if (this.rs === null) {
      throw new NoiseHandshakeError("remote static public key is required");
    }
    return this.rs;
  }

  private requireRemoteEphemeral(): Uint8Array {
    if (this.re === null) {
      throw new NoiseHandshakeError("remote ephemeral public key is required");
    }
    return this.re;
  }

  private requireRemoteEphemeralKem(): Uint8Array {
    if (this.re1 === null) {
      throw new NoiseHandshakeError(
        "remote one-time ML-KEM-768 public key is required",
      );
    }
    return this.re1;
  }

  private requireResponderPq(): Uint8Array {
    if (this.responderPq === null) {
      throw new NoiseHandshakeError("responder X-Wing public key is required");
    }
    return this.responderPq;
  }

  private requireHybridInitiator(): NoiseHybridInitiatorConfig {
    if (this.hybrid === null || this.hybrid.role !== "initiator") {
      throw new NoiseHandshakeError(
        "hybrid initiator configuration is required",
      );
    }
    return this.hybrid;
  }

  private requireHybridResponder(): NoiseHybridResponderConfig {
    if (this.hybrid === null || this.hybrid.role !== "responder") {
      throw new NoiseHandshakeError(
        "hybrid responder configuration is required",
      );
    }
    return this.hybrid;
  }
}

function requireResponderStatic(config: NoiseHandshakeConfig): Uint8Array {
  const responderStatic =
    config.role === "responder"
      ? (config.localStaticKeyPair?.publicKey ?? null)
      : config.remoteStaticPublicKey;
  if (responderStatic === null) {
    throw new NoiseHandshakeError(
      "NK requires the responder static public key",
    );
  }
  if (responderStatic.length !== DH_LEN) {
    throw new NoiseHandshakeError(
      "responder static public key must be 32 bytes",
    );
  }
  return responderStatic;
}

/**
 * A copy of the responder's `K` for the `<- skey` pre-message and `skem`;
 * `null` for the NK suite. The initiator runs the X-Wing key check on it
 * (FIPS 203 §7.2 on its ML-KEM part) before any key operation.
 */
function requireResponderPq(config: NoiseHandshakeConfig): Uint8Array | null {
  const hybrid = config.hybrid;
  if (hybrid === null) {
    return null;
  }
  if (hybrid.role !== config.role) {
    throw new NoiseHandshakeError("hybrid configuration is for the other role");
  }
  const responderPq =
    hybrid.role === "initiator"
      ? hybrid.remotePqPublicKey
      : hybrid.localPqPublicKey;
  if (responderPq.length !== XWING_PUBLIC_KEY_BYTES) {
    throw new NoiseHandshakeError(
      `responder X-Wing public key must be ${XWING_PUBLIC_KEY_BYTES} bytes`,
    );
  }
  if (hybrid.role === "initiator") {
    kemStep("responder X-Wing public key", () => {
      assertXWingPublicKey(responderPq);
    });
  }
  // A copy, not a view (a Buffer's `slice` is one): the transcript and the
  // encapsulation both read the bytes validated here.
  return Uint8Array.from(responderPq);
}

/** Zero this party's one-time private keys: X25519 `e` and, for a hybrid initiator, ML-KEM `e1`. */
function wipeOneTimeSecrets(
  ephemeral: NoiseKeyPair,
  hybrid: NoiseHybridConfig | null,
): void {
  ephemeral.privateKey.fill(0);
  if (hybrid?.role === "initiator") {
    hybrid.localEphemeralKemKeyPair.secretKey.fill(0);
  }
}

/** A malformed key refused by the KEM is a handshake failure. */
function kemStep<T>(field: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof PqKeyError) {
      throw new NoiseHandshakeError(`malformed ${field}`);
    }
    throw error;
  }
}
