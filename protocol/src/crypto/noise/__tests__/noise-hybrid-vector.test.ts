import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NOISE_PROLOGUE } from "../../../host-transport/mux";
import { bytesToHex, hexToBytes } from "../bytes";
import { aesGcmEncrypt, importAesGcmKey, sha256 } from "../primitives";
import {
  filled,
  seededPair,
  VECTOR_SECRETS,
  type HybridPair,
} from "./hybrid-fixtures";

// Read at run time, not imported, so a program that type-checks the
// protocol's sources needs no JSON in its file list.
const vectorDirectory = join(import.meta.dirname, "vectors", "nkhyb");
const vector = z
  .object({
    prologue: z.string(),
    secrets: z.record(z.string(), z.string()),
    message0: z.string(),
    message1: z.string(),
  })
  .parse(
    JSON.parse(readFileSync(join(vectorDirectory, "vector.json"), "utf8")),
  );
const expected = z
  .object({
    handshakeHash: z.string(),
    initiatorSendKey: z.string(),
    message0Sha256: z.string(),
    message1Sha256: z.string(),
    responderSendKey: z.string(),
  })
  .parse(
    JSON.parse(readFileSync(join(vectorDirectory, "expected.json"), "utf8")),
  );

/**
 * The deterministic v2 handshake. `vectors/nkhyb/expected.json` is what an
 * independent Go program computes from `vector.json`'s secrets and messages
 * (see `main.go`), so a mistake made on both TypeScript sides does not pass.
 */
interface Transcript extends HybridPair {
  readonly message0: Uint8Array;
  readonly message1: Uint8Array;
}

async function runVector(): Promise<Transcript> {
  const { initiator, responder } = await seededPair(VECTOR_SECRETS);
  const message0 = await initiator.writeMessage(new Uint8Array(0));
  await responder.readMessage(message0);
  const message1 = await responder.writeMessage(new Uint8Array(0));
  await initiator.readMessage(message1);
  return { initiator, responder, message0, message1 };
}

/** AES-256-GCM under `keyHex` with the all-zero first nonce. */
async function sealFirst(keyHex: string): Promise<Uint8Array> {
  return aesGcmEncrypt(
    await importAesGcmKey(hexToBytes(keyHex)),
    new Uint8Array(12),
    new Uint8Array(0),
    filled(8, 1),
  );
}

describe("Noise_NKhyb vector", () => {
  it("records the production prologue and the secrets the fixtures use", () => {
    expect(new TextEncoder().encode(vector.prologue)).toEqual(NOISE_PROLOGUE);
    expect(vector.secrets).toMatchObject({
      staticPrivate: bytesToHex(filled(32, VECTOR_SECRETS.staticPrivate)),
      pqSeed: bytesToHex(filled(32, VECTOR_SECRETS.pqSeed)),
      kemEphemeralSeed: bytesToHex(filled(64, VECTOR_SECRETS.kemEphemeralSeed)),
    });
  });

  it("produces the recorded messages at their exact lengths", async () => {
    const { message0, message1 } = await runVector();

    expect(message0).toHaveLength(2384);
    expect(message1).toHaveLength(1152);
    expect(bytesToHex(message0)).toBe(vector.message0);
    expect(bytesToHex(message1)).toBe(vector.message1);
    expect(bytesToHex(await sha256(message0))).toBe(expected.message0Sha256);
    expect(bytesToHex(await sha256(message1))).toBe(expected.message1Sha256);
  });

  it("reaches the independently computed transcript hash and split keys", async () => {
    const { initiator, responder } = await runVector();
    expect(bytesToHex(initiator.getHandshakeHash())).toBe(
      expected.handshakeHash,
    );
    expect(bytesToHex(responder.getHandshakeHash())).toBe(
      expected.handshakeHash,
    );

    const initiatorSend = initiator.getTransportCiphers().send;
    const responderSend = responder.getTransportCiphers().send;

    expect(
      await initiatorSend.sealWithNonce(0n, new Uint8Array(0), filled(8, 1)),
    ).toEqual(await sealFirst(expected.initiatorSendKey));
    expect(
      await responderSend.sealWithNonce(0n, new Uint8Array(0), filled(8, 1)),
    ).toEqual(await sealFirst(expected.responderSendKey));
  });
});
