/**
 * A responder that knows one leg of the hybrid handshake's secrets and not the
 * other, as the configs each party's handshake state is made from.
 */
import {
  generateMlKem768KeyPair,
  generateXWingKeyPair,
  mlKem768Decapsulate,
  mlKem768Encapsulate,
  xwingEncapsulate,
  type MlKem768KeyPair,
  type XWingKeyPair,
} from "@traycer/protocol/crypto/pq";
import {
  NoiseHandshakeState,
  type NoiseDh,
  type NoiseHandshakeConfig,
} from "../../crypto/noise/handshake-state";
import { dh, generateKeyPair } from "../../crypto/noise/primitives";
import type { NoiseKeyPair } from "../../crypto/noise/types";
import { NOISE_PROLOGUE } from "../mux";

export type Leg = "X25519" | "KEM";

export const SINGLE_LEGS: readonly {
  readonly leg: Leg;
  readonly missing: string;
}[] = [
  { leg: "X25519", missing: "K's seed" },
  { leg: "KEM", missing: "S's private key" },
];

const KNOWN = 0x5a;
const known = (): Uint8Array => new Uint8Array(32).fill(KNOWN);

export interface SingleLeg {
  readonly staticKeys: NoiseKeyPair;
  readonly pq: XWingKeyPair;
  /** The initiator under test; each call holds its own copy of the one-time keys. */
  honest(): NoiseHandshakeConfig;
  /**
   * The false responder. It hashes the honest message 0's three sealed fields
   * into its transcript without opening them, taking their plaintexts as known,
   * so its transcript hash is the honest one and only its secrets differ.
   */
  adversary(): Promise<NoiseHandshakeState>;
}

/**
 * The adversary knows every public value of message 0, the two encrypted
 * plaintexts, `leg`'s secrets and, with `truth`, the other leg's too.
 */
export function singleLeg(leg: Leg, truth: boolean): SingleLeg {
  const staticKeys = generateKeyPair();
  const pq = generateXWingKeyPair();
  const ephemeral = generateKeyPair();
  const kemEphemeral = generateMlKem768KeyPair();
  // An initiator zeroes its one-time secrets, so each state holds copies.
  const oneTime = (): {
    readonly ephemeral: NoiseKeyPair;
    readonly kemEphemeral: MlKem768KeyPair;
  } => ({
    ephemeral: {
      publicKey: ephemeral.publicKey.slice(),
      privateKey: ephemeral.privateKey.slice(),
    },
    kemEphemeral: {
      publicKey: kemEphemeral.publicKey.slice(),
      secretKey: kemEphemeral.secretKey.slice(),
    },
  });
  const encapsulation = xwingEncapsulate(pq.publicKey);
  const staticSecret = encapsulation.sharedSecret.slice();
  // With the X25519 leg known, every party shares one known `dh`. With the
  // KEM leg known, every KEM secret is the known one and `dh` is real.
  const sharedDh: NoiseDh = leg === "X25519" ? known : dh;
  const kemSecret = (real: Uint8Array): Uint8Array =>
    leg === "KEM" ? known() : real.slice();
  // The private half of S the adversary uses: S's own, or another.
  const heldStatic: NoiseKeyPair =
    leg === "KEM" && !truth
      ? {
          publicKey: staticKeys.publicKey,
          privateKey: generateKeyPair().privateKey,
        }
      : staticKeys;
  const adversaryStaticSecret = (): Uint8Array =>
    leg === "X25519" && !truth
      ? new Uint8Array(32).fill(0x01)
      : kemSecret(staticSecret);
  function initiator(): NoiseHandshakeConfig {
    const keys = oneTime();
    return {
      role: "initiator",
      prologue: NOISE_PROLOGUE,
      localStaticKeyPair: null,
      remoteStaticPublicKey: staticKeys.publicKey,
      localEphemeralKeyPair: keys.ephemeral,
      hybrid: {
        role: "initiator",
        remotePqPublicKey: pq.publicKey,
        localEphemeralKemKeyPair: keys.kemEphemeral,
        dh: sharedDh,
        encapsulateStatic: () => ({
          ciphertext: encapsulation.ciphertext.slice(),
          sharedSecret: kemSecret(staticSecret),
        }),
        decapsulateEphemeral: (secretKey, ciphertext) =>
          kemSecret(mlKem768Decapsulate(secretKey, ciphertext)),
      },
    };
  }

  async function adversary(): Promise<NoiseHandshakeState> {
    const state = await NoiseHandshakeState.create({
      role: "responder",
      prologue: NOISE_PROLOGUE,
      localStaticKeyPair: heldStatic,
      remoteStaticPublicKey: null,
      localEphemeralKeyPair: generateKeyPair(),
      hybrid: {
        role: "responder",
        localPqPublicKey: pq.publicKey,
        dh: sharedDh,
        decapsulateStatic: () => Promise.resolve(adversaryStaticSecret()),
        encapsulateEphemeral: (publicKey) => {
          const real = mlKem768Encapsulate(publicKey);
          return {
            ciphertext: real.ciphertext,
            sharedSecret: kemSecret(real.sharedSecret),
          };
        },
      },
    });
    const symmetric = state["symmetric"];
    const open = symmetric.decryptAndHash.bind(symmetric);
    const known = [
      encapsulation.ciphertext,
      kemEphemeral.publicKey,
      new Uint8Array(0),
    ];
    symmetric.decryptAndHash = async (ciphertext) => {
      const plaintext = known.shift();
      if (plaintext === undefined) return open(ciphertext);
      await symmetric.mixHash(ciphertext);
      return plaintext.slice();
    };
    return state;
  }

  return {
    staticKeys,
    pq,
    honest: initiator,
    adversary,
  };
}
