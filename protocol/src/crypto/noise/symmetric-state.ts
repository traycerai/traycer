import { concatBytes } from "./bytes";
import { HASH_LEN } from "./constants";
import { CipherState } from "./cipher-state";
import { hkdf, sha256 } from "./primitives";

/**
 * Noise SymmetricState (spec §5.2): the running chaining key `ck`, the running
 * transcript hash `h`, and a CipherState that becomes keyed as DH results are
 * mixed in. It is a faithful, un-optimised transcription of the spec so it can
 * be reviewed against it directly.
 */
export class SymmetricState {
  private ck: Uint8Array;
  private h: Uint8Array;
  readonly cipher: CipherState;

  private constructor(ck: Uint8Array, h: Uint8Array, cipher: CipherState) {
    this.ck = ck;
    this.h = h;
    this.cipher = cipher;
  }

  /**
   * InitializeSymmetric: a protocol name of at most HASHLEN (32) bytes is
   * right-padded with zeros (the NK name, 28 bytes); a longer one is hashed
   * (the hybrid name). `ck` starts equal to `h`; the CipherState starts
   * un-keyed.
   */
  static async initialize(protocolName: string): Promise<SymmetricState> {
    const nameBytes = new TextEncoder().encode(protocolName);
    let h: Uint8Array;
    if (nameBytes.length <= HASH_LEN) {
      h = new Uint8Array(HASH_LEN);
      h.set(nameBytes);
    } else {
      h = await sha256(nameBytes);
    }
    return new SymmetricState(h.slice(), h.slice(), new CipherState(null));
  }

  /**
   * MixKey: (ck, tempK) = HKDF(ck, ikm, 2); re-key the CipherState with tempK.
   * The replaced chaining key is zeroed, and tempK goes to the cipher whole:
   * HASHLEN equals the AES-256 key length, so no truncation is needed.
   */
  async mixKey(inputKeyMaterial: Uint8Array): Promise<void> {
    const [nextCk, tempK] = await hkdf(this.ck, inputKeyMaterial, 2);
    this.ck.fill(0);
    this.ck = nextCk;
    this.cipher.initializeKey(tempK);
  }

  /** MixHash: h = SHA-256(h || data). */
  async mixHash(data: Uint8Array): Promise<void> {
    this.h = await sha256(concatBytes([this.h, data]));
  }

  /** The current transcript hash (the Noise handshake hash once complete). */
  getHandshakeHash(): Uint8Array {
    return this.h.slice();
  }

  /** EncryptAndHash: seal `plaintext` with AD = h, then fold the ciphertext into h. */
  async encryptAndHash(plaintext: Uint8Array): Promise<Uint8Array> {
    const ciphertext = await this.cipher.encryptWithAd(this.h, plaintext);
    await this.mixHash(ciphertext);
    return ciphertext;
  }

  /** DecryptAndHash: open `ciphertext` with AD = h, then fold the ciphertext into h. */
  async decryptAndHash(ciphertext: Uint8Array): Promise<Uint8Array> {
    const plaintext = await this.cipher.decryptWithAd(this.h, ciphertext);
    await this.mixHash(ciphertext);
    return plaintext;
  }

  /**
   * Zero the chaining key, the handshake hash and the handshake cipher key.
   * MixKey has already zeroed the chaining and cipher keys it replaced. Earlier
   * transcript hashes are public values and are dropped, not zeroed.
   */
  wipe(): void {
    this.ck.fill(0);
    this.h.fill(0);
    this.cipher.wipe();
  }

  /**
   * Split: derive the two transport keys. (tempK1, tempK2) = HKDF(ck, empty, 2).
   * The caller maps them to send/receive per role. Each output goes to its
   * CipherState whole, as in {@link mixKey}.
   */
  async split(): Promise<[CipherState, CipherState]> {
    try {
      const [tempK1, tempK2] = await hkdf(this.ck, new Uint8Array(0), 2);
      return [new CipherState(tempK1), new CipherState(tempK2)];
    } finally {
      this.ck.fill(0);
      this.cipher.wipe();
    }
  }
}
