/**
 * Noise_NK_25519_AESGCM_SHA256 and its hybrid extension
 * Noise_NKhyb_25519+XWing+MLKEM768_AESGCM_SHA256 (see `handshake-state.ts`) —
 * the shared end-to-end crypto primitive for the remote-host transport. The client (initiator) and host (responder) both
 * consume this module via the deep subpath `@traycer/protocol/crypto/noise`.
 *
 * Handshake shape (NK): the responder's static X25519 key authenticates the
 * host; the initiator is anonymous at the Noise layer and authenticates
 * in-channel later with a bearer (that bearer step lives above this module).
 *
 * Suite choices, spelled out for review:
 *  - DH: X25519 via @noble/curves (the ONLY @noble usage; WebCrypto lacks a
 *    portable X25519 across all target surfaces).
 *  - Cipher: AES-256-GCM via native WebCrypto (no pure-JS AES — it is
 *    timing-unsafe).
 *  - Hash: SHA-256 via native WebCrypto; HKDF is the Noise HMAC construction
 *    built on native HMAC-SHA256.
 *
 * Typical use:
 *   // host static key (persisted; public half published in the registry)
 *   const hostStatic = generateStaticKeyPair();
 *
 *   // initiator (client)
 *   const init = await createInitiatorHandshake(hostStatic.publicKey, prologue);
 *   const msg0 = await init.writeMessage(new Uint8Array(0));   // -> relay -> host
 *   // ...receive msg1...
 *   await init.readMessage(msg1);
 *   const clientSession = NoiseSession.fromHandshake(init, DEFAULT_REPLAY_WINDOW_SIZE);
 *
 *   // responder (host)
 *   const resp = await createResponderHandshake(hostStatic, prologue);
 *   await resp.readMessage(msg0);
 *   const msg1 = await resp.writeMessage(new Uint8Array(0));   // -> relay -> client
 *   const hostSession = NoiseSession.fromHandshake(resp, DEFAULT_REPLAY_WINDOW_SIZE);
 */

import {
  generateMlKem768KeyPair,
  mlKem768Decapsulate,
  mlKem768Encapsulate,
  xwingEncapsulate,
  type StaticKemDecapsulate,
} from "@traycer/protocol/crypto/pq";
import {
  NoiseHandshakeState,
  type NoiseHandshakeConfig,
} from "./handshake-state";
import { dh, generateKeyPair } from "./primitives";
import { NOISE_V1_MESSAGE0_BYTES, NOISE_V2_MESSAGE0_BYTES } from "./constants";
import { NoiseHandshakeError } from "./errors";
import type { NoiseKeyPair } from "./types";

export {
  NOISE_PROTOCOL_NAME,
  NOISE_PROTOCOL_NAME_V2,
  NOISE_SUITE_V1,
  NOISE_SUITE_V2,
  NOISE_V1_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE0_BYTES,
  NOISE_V2_MESSAGE1_BYTES,
  type NoiseSuite,
  DEFAULT_REPLAY_WINDOW_SIZE,
  DH_LEN,
  KEY_LEN,
  MAX_NONCE,
} from "./constants";
export {
  NoiseError,
  NoiseHandshakeError,
  NoiseDecryptError,
  NoiseNonceError,
  NoiseReplayError,
  NoiseStateError,
} from "./errors";
export { CipherState } from "./cipher-state";
export { ReplayWindow } from "./replay-window";
export { NoiseSession } from "./session";
export {
  NoiseHandshakeState,
  type NoiseHandshakeConfig,
  type NoiseDh,
  type NoiseHybridConfig,
  type NoiseHybridInitiatorConfig,
  type NoiseHybridResponderConfig,
  type NoiseTransportCiphers,
} from "./handshake-state";
export type { NoiseKeyPair, NoiseRole } from "./types";
export { generateKeyPair, publicKeyFromPrivate } from "./primitives";
export { bytesToHex, hexToBytes } from "./bytes";

/**
 * Generate a fresh static X25519 key pair for a host. The public half is
 * published in the registry; the private half is custodied on the box (0600 /
 * OS keystore — that custody is the host daemon's responsibility, not this
 * module's).
 */
export function generateStaticKeyPair(): NoiseKeyPair {
  return generateKeyPair();
}

/**
 * Start an NK handshake as the initiator (client). The initiator is anonymous:
 * it holds no static key, only the responder's published static public key.
 */
export function createInitiatorHandshake(
  remoteStaticPublicKey: Uint8Array,
  prologue: Uint8Array,
): Promise<NoiseHandshakeState> {
  const config: NoiseHandshakeConfig = {
    role: "initiator",
    prologue,
    localStaticKeyPair: null,
    remoteStaticPublicKey,
    localEphemeralKeyPair: generateKeyPair(),
    hybrid: null,
  };
  return NoiseHandshakeState.create(config);
}

/**
 * Start an NK handshake as the responder (host), authenticating with the host's
 * static key pair.
 */
export function createResponderHandshake(
  staticKeyPair: NoiseKeyPair,
  prologue: Uint8Array,
): Promise<NoiseHandshakeState> {
  const config: NoiseHandshakeConfig = {
    role: "responder",
    prologue,
    localStaticKeyPair: staticKeyPair,
    remoteStaticPublicKey: null,
    localEphemeralKeyPair: generateKeyPair(),
    hybrid: null,
  };
  return NoiseHandshakeState.create(config);
}

/**
 * Start a hybrid handshake as the initiator: NK against the responder's
 * X25519 `S`, plus X-Wing to its `K` and a one-time ML-KEM-768 exchange.
 */
export function createInitiatorHandshakeV2(
  remoteStaticPublicKey: Uint8Array,
  remotePqPublicKey: Uint8Array,
  prologue: Uint8Array,
): Promise<NoiseHandshakeState> {
  const localEphemeralKemKeyPair = generateMlKem768KeyPair();
  let localEphemeralKeyPair: NoiseKeyPair;
  try {
    localEphemeralKeyPair = generateKeyPair();
  } catch (error) {
    localEphemeralKemKeyPair.secretKey.fill(0);
    throw error;
  }
  const config: NoiseHandshakeConfig = {
    role: "initiator",
    prologue,
    localStaticKeyPair: null,
    remoteStaticPublicKey,
    localEphemeralKeyPair,
    hybrid: {
      role: "initiator",
      remotePqPublicKey,
      localEphemeralKemKeyPair,
      dh,
      encapsulateStatic: xwingEncapsulate,
      decapsulateEphemeral: mlKem768Decapsulate,
    },
  };
  return NoiseHandshakeState.create(config);
}

/**
 * Start a hybrid handshake as the responder. `pq.decapsulate` opens `skem`
 * with the seed of `K`, whose public half is `pq.publicKey`; it returns an
 * owned 32-byte secret, which the handshake zeroes once mixed.
 */
export function createResponderHandshakeV2(
  staticKeyPair: NoiseKeyPair,
  pq: {
    readonly publicKey: Uint8Array;
    readonly decapsulate: StaticKemDecapsulate;
  },
  prologue: Uint8Array,
): Promise<NoiseHandshakeState> {
  const config: NoiseHandshakeConfig = {
    role: "responder",
    prologue,
    localStaticKeyPair: staticKeyPair,
    remoteStaticPublicKey: null,
    localEphemeralKeyPair: generateKeyPair(),
    hybrid: {
      role: "responder",
      localPqPublicKey: pq.publicKey,
      dh,
      decapsulateStatic: pq.decapsulate,
      encapsulateEphemeral: mlKem768Encapsulate,
    },
  };
  return NoiseHandshakeState.create(config);
}

/** Choose the responder suite from an empty-payload first message. */
export async function createResponderHandshakeForMessage(
  staticKeyPair: NoiseKeyPair,
  pq: {
    readonly publicKey: Uint8Array;
    readonly decapsulate: StaticKemDecapsulate;
  } | null,
  prologue: Uint8Array,
  firstMessage: Uint8Array,
): Promise<NoiseHandshakeState> {
  if (firstMessage.length === NOISE_V1_MESSAGE0_BYTES) {
    return createResponderHandshake(staticKeyPair, prologue);
  }
  if (firstMessage.length === NOISE_V2_MESSAGE0_BYTES && pq !== null) {
    return createResponderHandshakeV2(staticKeyPair, pq, prologue);
  }
  throw new NoiseHandshakeError("Unsupported handshake first message");
}
