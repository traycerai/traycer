/**
 * Seeded v2 (hybrid) handshake configs, shared by the hybrid suites. Every call
 * returns fresh buffers: a handshake zeroes the one-time secrets it is given.
 */
import {
  mlKem768Decapsulate,
  mlKem768EncapsulateDerand,
  mlKem768KeyPairFromSeed,
  xwingDecapsulate,
  xwingEncapsulateDerand,
  xwingKeyPairFromSeed,
} from "@traycer/protocol/crypto/pq";
import {
  NoiseHandshakeState,
  type NoiseHybridInitiatorConfig,
  type NoiseHybridResponderConfig,
} from "../handshake-state";
import { dh, publicKeyFromPrivate } from "../primitives";
import type { NoiseKeyPair } from "../types";

export const HYBRID_PROLOGUE = new TextEncoder().encode(
  "traycer-remote-host/mux/v1",
);

/** The recorded secrets of the vector; `vectors/nkhyb/vector.json` holds the same. */
export interface HybridSecrets {
  readonly staticPrivate: number;
  readonly pqSeed: number;
  readonly initiatorEphemeral: number;
  readonly responderEphemeral: number;
  readonly kemEphemeralSeed: number;
  readonly staticEncapsulation: number;
  readonly ephemeralEncapsulation: number;
}

/** Each secret is its byte repeated to the secret's length. */
export const VECTOR_SECRETS: HybridSecrets = {
  staticPrivate: 0x11,
  pqSeed: 0x22,
  initiatorEphemeral: 0x33,
  responderEphemeral: 0x44,
  kemEphemeralSeed: 0x55,
  staticEncapsulation: 0x66,
  ephemeralEncapsulation: 0x77,
};

export function filled(length: number, byte: number): Uint8Array {
  return new Uint8Array(length).fill(byte);
}

export function x25519Pair(byte: number): NoiseKeyPair {
  const privateKey = filled(32, byte);
  return { privateKey, publicKey: publicKeyFromPrivate(privateKey) };
}

export function pqPublicKeyOf(seedByte: number): Uint8Array {
  return xwingKeyPairFromSeed(filled(32, seedByte)).publicKey;
}

export function initiatorHybrid(
  secrets: HybridSecrets,
  remotePqPublicKey: Uint8Array,
): NoiseHybridInitiatorConfig {
  return {
    role: "initiator",
    remotePqPublicKey,
    localEphemeralKemKeyPair: mlKem768KeyPairFromSeed(
      filled(64, secrets.kemEphemeralSeed),
    ),
    dh,
    encapsulateStatic: (publicKey) =>
      xwingEncapsulateDerand(
        publicKey,
        filled(64, secrets.staticEncapsulation),
      ),
    decapsulateEphemeral: mlKem768Decapsulate,
  };
}

export function responderHybrid(
  secrets: HybridSecrets,
): NoiseHybridResponderConfig {
  return {
    role: "responder",
    localPqPublicKey: pqPublicKeyOf(secrets.pqSeed),
    dh,
    decapsulateStatic: (ciphertext) =>
      Promise.resolve(xwingDecapsulate(filled(32, secrets.pqSeed), ciphertext)),
    encapsulateEphemeral: (publicKey) =>
      mlKem768EncapsulateDerand(
        publicKey,
        filled(32, secrets.ephemeralEncapsulation),
      ),
  };
}

export function createInitiator(
  secrets: HybridSecrets,
  remoteStaticPublicKey: Uint8Array,
  hybrid: NoiseHybridInitiatorConfig,
): Promise<NoiseHandshakeState> {
  return NoiseHandshakeState.create({
    role: "initiator",
    prologue: HYBRID_PROLOGUE,
    localStaticKeyPair: null,
    remoteStaticPublicKey,
    localEphemeralKeyPair: x25519Pair(secrets.initiatorEphemeral),
    hybrid,
  });
}

export function createResponder(
  secrets: HybridSecrets,
  staticKeyPair: NoiseKeyPair,
  hybrid: NoiseHybridResponderConfig,
): Promise<NoiseHandshakeState> {
  return NoiseHandshakeState.create({
    role: "responder",
    prologue: HYBRID_PROLOGUE,
    localStaticKeyPair: staticKeyPair,
    remoteStaticPublicKey: null,
    localEphemeralKeyPair: x25519Pair(secrets.responderEphemeral),
    hybrid,
  });
}

export interface HybridPair {
  readonly initiator: NoiseHandshakeState;
  readonly responder: NoiseHandshakeState;
}

export async function seededPair(secrets: HybridSecrets): Promise<HybridPair> {
  const staticKeyPair = x25519Pair(secrets.staticPrivate);
  return {
    initiator: await createInitiator(
      secrets,
      staticKeyPair.publicKey,
      initiatorHybrid(secrets, pqPublicKeyOf(secrets.pqSeed)),
    ),
    responder: await createResponder(
      secrets,
      staticKeyPair,
      responderHybrid(secrets),
    ),
  };
}
