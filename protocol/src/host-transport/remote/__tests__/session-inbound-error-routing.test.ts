import { deflateSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameDecodeError,
  MuxFrameType,
  QosClass,
} from "../../mux";
import {
  ChunkReassembler,
  ChunkReassemblyError,
  MuxFrameOverExpansionError,
} from "../../chunking";
import type { MuxFrame } from "../../mux";

/**
 * `RemoteSession.failStreamOnInboundError` (`../session.ts`) routes an
 * inbound chunk-reassembly fault one of two ways: a `MuxFrameOverExpansionError`
 * - a compressed frame that inflated to MORE bytes than its declared
 * plaintext length - falls through to the caller's re-throw and is routed to
 * `handleConnectionLost(generation, "inbound-decode-failed", ...)`, a SESSION
 * failure. Every other `MuxFrameDecodeError` / `ChunkReassemblyError` (e.g. a
 * payload that inflates to FEWER bytes than declared) is caught and routed
 * per-stream, as a `STREAM_BODY_DECODE_FAILED` fatal on that one stream,
 * leaving the session and every sibling stream untouched. The discriminator
 * is a single `if (error instanceof MuxFrameOverExpansionError) return false;`
 * inside that private method.
 *
 * WHAT THIS FILE DOES NOT DO, AND WHY:
 *
 * Exercise only the error classes from `ChunkReassembler.accept` that the
 * private session routing logic distinguishes. Without a live connection,
 * ordinary stream decode errors hit the stale-generation guard before the
 * stream can be failed. Over-expansion returns false even earlier. See the
 * shared client's `remote-session.test.ts` for end-to-end delivery through
 * `FakeRelayHost`.
 */
describe("session-level vs per-stream inbound decode routing", () => {
  function compressedStreamFrame(
    streamId: number,
    declaredPlainLength: number,
    deflated: Uint8Array,
  ): MuxFrame {
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, declaredPlainLength);
    const payload = new Uint8Array(header.length + deflated.length);
    payload.set(header, 0);
    payload.set(deflated, header.length);
    return decodeMuxFrame(
      encodeMuxFrame({
        type: MuxFrameType.STREAM_FRAME,
        streamId,
        seq: 0,
        qos: QosClass.BULK,
        chunked: false,
        chunkFirst: false,
        chunkLast: false,
        compressed: true,
        json: null,
        binary: payload,
      }),
    );
  }

  it("MuxFrameOverExpansionError is a MuxFrameDecodeError - the recognised-then-narrowed shape failStreamOnInboundError depends on", () => {
    // Both an unknown error and over-expansion reach the rethrow.
    // Check inheritance too, since the outcome alone cannot distinguish them.
    const error = new MuxFrameOverExpansionError("test over-expansion");
    expect(error).toBeInstanceOf(MuxFrameDecodeError);
    expect(error instanceof ChunkReassemblyError).toBe(false);
  });

  it("an over-expanding compressed frame raises MuxFrameOverExpansionError - the class failStreamOnInboundError routes to the SESSION", () => {
    // 1 MiB of zeros deflates to roughly 1 KiB. Declaring a plaintext length
    // just barely larger than the deflated payload - but far, far smaller
    // than the ~1 MiB the payload actually inflates to - is what
    // `inflateFramePayload` catches from ONE bounded `inflateSync` call: the
    // clamped output comes back full (`written > plainLength`), which is the
    // over-expansion verdict.
    const actualPlainLength = 1024 * 1024;
    const deflated = deflateSync(new Uint8Array(actualPlainLength), {
      level: 6,
    });
    const declaredPlainLength = 4 + deflated.length + 1;
    expect(declaredPlainLength).toBeLessThan(actualPlainLength);

    const frame = compressedStreamFrame(21, declaredPlainLength, deflated);
    const reassembler = new ChunkReassembler(undefined);

    let thrown: unknown = null;
    try {
      reassembler.accept(frame);
    } catch (error) {
      thrown = error;
    }
    if (!(thrown instanceof Error)) {
      throw new Error("expected reassembler.accept to throw an Error");
    }
    expect(thrown).toBeInstanceOf(MuxFrameOverExpansionError);
  });

  it("a compressed frame that inflates SHORT of its declaration raises a plain MuxFrameDecodeError - the class failStreamOnInboundError routes to only its STREAM", () => {
    // 1000 zero bytes deflates to well under 1000 bytes; declaring 5000
    // plaintext bytes means the single bounded inflate genuinely produces
    // only 1000 bytes (`written < plainLength`), which is the "declared more
    // than it delivered" verdict - a plain MuxFrameDecodeError, deliberately
    // NOT the over-expansion subclass.
    const actualPlainLength = 1000;
    const declaredPlainLength = 5000;
    const deflated = deflateSync(new Uint8Array(actualPlainLength), {
      level: 6,
    });
    expect(deflated.length).toBeLessThan(actualPlainLength);

    const frame = compressedStreamFrame(22, declaredPlainLength, deflated);
    const reassembler = new ChunkReassembler(undefined);

    let thrown: unknown = null;
    try {
      reassembler.accept(frame);
    } catch (error) {
      thrown = error;
    }
    if (!(thrown instanceof Error)) {
      throw new Error("expected reassembler.accept to throw an Error");
    }
    expect(thrown).toBeInstanceOf(MuxFrameDecodeError);
    expect(thrown).not.toBeInstanceOf(MuxFrameOverExpansionError);
  });
});
