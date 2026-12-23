import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { browserSessionsV28 } from "@traycer/protocol/host/browser/contracts";
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
} from "@traycer/protocol/crypto/ml-dsa65";
import { ChunkReassembler, OutboundChunkSource } from "../chunking";
import { decodeMuxFrame, encodeMuxFrame, MuxFrameType, QosClass } from "../mux";

describe("browser.sessions@2.8 hybrid identity transport frame", () => {
  it("encodes and decodes a full approximately 7 KB proof through mux framing", () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    const proof = browserSessionsV28.clientFrameSchema.parse({
      kind: "desktopIdentityHybridAttest",
      hasBinaryPayload: false,
      requestId: "request-hybrid-1",
      publicKey: publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
      keystoreId: "keystore-fixture",
      signature: Buffer.alloc(64, 0x31).toString("base64"),
      mlDsaPublicKey: Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES, 0x41).toString(
        "base64",
      ),
      mlDsaSignature: Buffer.alloc(ML_DSA_65_SIGNATURE_BYTES, 0x52).toString(
        "base64",
      ),
      jarEligible: true,
    });
    const source = new OutboundChunkSource(
      {
        type: MuxFrameType.STREAM_FRAME,
        streamId: 19,
        qos: QosClass.INTERACTIVE,
        json: proof,
        binary: null,
      },
      () => 1,
      false,
    );

    expect(source.totalBodyBytes).toBeGreaterThan(7 * 1024);
    expect(source.chunked).toBe(false);
    const encoded = encodeMuxFrame(source.nextFrame());
    const decoded = decodeMuxFrame(encoded);
    const message = new ChunkReassembler(undefined).accept(decoded);

    expect(message).not.toBeNull();
    expect(message!.type).toBe(MuxFrameType.STREAM_FRAME);
    expect(message!.streamId).toBe(19);
    expect(message!.binary).toBeNull();
    expect(browserSessionsV28.clientFrameSchema.parse(message!.json)).toEqual(
      proof,
    );
  });
});
