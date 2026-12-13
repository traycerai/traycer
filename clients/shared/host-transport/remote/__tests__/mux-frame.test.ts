import { describe, expect, it } from "vitest";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MAX_MUX_FRAME_BYTES,
  MuxFrameDecodeError,
  MuxFrameSizeError,
  MuxFrameType,
  QosClass,
  hostCredentialProvisionPayloadSchema,
  hostCredentialStatePayloadSchema,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkReassembler,
  encodeMuxMessageBody,
} from "@traycer/protocol/host-transport/chunking";

describe("mux-frame codec", () => {
  it("round-trips a control frame with a json payload and no binary", () => {
    const bytes = encodeMuxFrame({
      type: MuxFrameType.OPEN,
      streamId: 0,
      seq: 0,
      qos: QosClass.INTERACTIVE,
      chunked: false,
      chunkFirst: false,
      chunkLast: false,
      compressed: false,
      json: { bearer: "tok", muxVersion: 1 },
      binary: null,
    });
    const frame = decodeMuxFrame(bytes);
    expect(frame.type).toBe(MuxFrameType.OPEN);
    expect(frame.streamId).toBe(0);
    expect(frame.qos).toBe(QosClass.INTERACTIVE);
    expect(frame.chunked).toBe(false);
    expect(frame.json).toEqual({ bearer: "tok", muxVersion: 1 });
    expect(frame.binary).toBeNull();
  });

  it("keeps a text envelope byte-adjacent to its binary payload in one frame", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const bytes = encodeMuxFrame({
      type: MuxFrameType.STREAM_FRAME,
      streamId: 7,
      seq: 3,
      qos: QosClass.INTERACTIVE,
      chunked: false,
      chunkFirst: false,
      chunkLast: false,
      compressed: false,
      json: { kind: "data", hasBinaryPayload: true },
      binary: payload,
    });
    const frame = decodeMuxFrame(bytes);
    expect(frame.streamId).toBe(7);
    expect(frame.seq).toBe(3);
    expect(frame.json).toEqual({ kind: "data", hasBinaryPayload: true });
    expect(frame.binary).toEqual(payload);
  });

  it("carries the bulk class + chunk flags", () => {
    const bytes = encodeMuxFrame({
      type: MuxFrameType.STREAM_FRAME,
      streamId: 2,
      seq: 9,
      qos: QosClass.BULK,
      chunked: true,
      chunkFirst: false,
      chunkLast: true,
      compressed: false,
      json: null,
      binary: new Uint8Array([9]),
    });
    const frame = decodeMuxFrame(bytes);
    expect(frame.qos).toBe(QosClass.BULK);
    expect(frame.chunked).toBe(true);
    expect(frame.chunkLast).toBe(true);
    expect(frame.json).toBeNull();
  });

  it("rejects a truncated frame and a bad version fail-closed", () => {
    expect(() => decodeMuxFrame(new Uint8Array(4))).toThrow(
      MuxFrameDecodeError,
    );
    const good = encodeMuxFrame({
      type: MuxFrameType.CREDIT,
      streamId: 0,
      seq: 0,
      qos: QosClass.INTERACTIVE,
      chunked: false,
      chunkFirst: false,
      chunkLast: false,
      compressed: false,
      json: { credits: 1 },
      binary: null,
    });
    good[0] = 99; // corrupt the version byte
    expect(() => decodeMuxFrame(good)).toThrow(MuxFrameDecodeError);
  });

  it("rejects a locally oversized encoded frame before send", () => {
    expect(() =>
      encodeMuxFrame({
        type: MuxFrameType.REQUEST,
        streamId: 10,
        seq: 0,
        qos: QosClass.INTERACTIVE,
        chunked: false,
        chunkFirst: false,
        chunkLast: false,
        compressed: false,
        json: { payload: "x".repeat(MAX_MUX_FRAME_BYTES) },
        binary: null,
      }),
    ).toThrow(MuxFrameSizeError);
  });

  it("round-trips local host credential controls on stream zero", () => {
    const controls = [
      {
        type: MuxFrameType.HOST_CREDENTIAL_STATE,
        json: { state: "needs-reauth" },
        parse: hostCredentialStatePayloadSchema,
      },
      {
        type: MuxFrameType.HOST_CREDENTIAL_PROVISION,
        json: {
          token: "access-token",
          refreshToken: "opaque-refresh-token",
          familyId: "family-1",
          provisionedAt: "2026-12-12T10:00:00.000Z",
        },
        parse: hostCredentialProvisionPayloadSchema,
      },
    ] as const;

    for (const control of controls) {
      const bytes = encodeMuxFrame({
        type: control.type,
        streamId: 0,
        seq: 0,
        qos: QosClass.INTERACTIVE,
        chunked: false,
        chunkFirst: false,
        chunkLast: false,
        compressed: false,
        json: null,
        binary: encodeMuxMessageBody(control.json, null),
      });
      const message = new ChunkReassembler(undefined).accept(
        decodeMuxFrame(bytes),
      );

      expect(message).toMatchObject({
        type: control.type,
        streamId: 0,
        json: control.json,
        binary: null,
      });
      expect(control.parse.safeParse(message?.json).success).toBe(true);
    }

    expect(
      hostCredentialProvisionPayloadSchema.safeParse({
        token: "access-token",
        familyId: "family-1",
        provisionedAt: "2026-12-12T10:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("encodes local carrier keepalive controls without a payload", () => {
    for (const type of [MuxFrameType.LOCAL_PING, MuxFrameType.LOCAL_PONG]) {
      const frame = decodeMuxFrame(
        encodeMuxFrame({
          type,
          streamId: 0,
          seq: 0,
          qos: QosClass.INTERACTIVE,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody(null, null),
        }),
      );
      const message = new ChunkReassembler(undefined).accept(frame);

      expect(frame.type).toBe(type);
      expect(frame.streamId).toBe(0);
      expect(frame.json).toBeNull();
      expect(frame.binary).not.toBeNull();
      expect(message).toMatchObject({
        type,
        streamId: 0,
        json: null,
        binary: null,
      });
    }
  });
});
