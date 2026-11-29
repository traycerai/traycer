import { describe, expect, it } from "vitest";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV11,
  artifactSubscribeServerFrameSchemaV12,
  artifactSubscribeServerFrameSchemaV13,
} from "@traycer/protocol/host/epic/artifact-subscribe";

const docSchemas = [
  ["1.0", artifactSubscribeServerFrameSchemaV10],
  ["1.1", artifactSubscribeServerFrameSchemaV11],
  ["1.2", artifactSubscribeServerFrameSchemaV12],
  ["1.3", artifactSubscribeServerFrameSchemaV13],
] as const;

const docBase = {
  kind: "doc",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "seed-guid",
  stateVectorBase64: "AQ==",
  hasBinaryPayload: true,
};

const validCoverage = {
  docGuid: "producer-guid",
  snapshotBase64: "AQ==",
};

const unavailableCoverage = [
  { label: "missing", value: null },
  {
    label: "invalid",
    value: { docGuid: "producer-guid", snapshotBase64: "not-base64" },
  },
  {
    label: "oversized",
    value: {
      docGuid: "producer-guid",
      snapshotBase64: "AAAA".repeat(1025),
    },
  },
] as const;

describe("artifact.subscribe doc seedCoverage", () => {
  it.each(docSchemas)("preserves a valid receipt on @%s doc frames", (_minor, schema) => {
    const parsed = schema.parse({ ...docBase, seedCoverage: validCoverage });
    if (parsed.kind !== "doc") throw new Error("fixture drift: doc");

    expect(parsed.seedCoverage).toEqual(validCoverage);
    expect(parsed.docGuid).toBe(docBase.docGuid);
  });

  it.each(docSchemas)("keeps @%s doc seeds when coverage is unavailable", (_minor, schema) => {
    for (const { value } of unavailableCoverage) {
      const input =
        value === null ? docBase : { ...docBase, seedCoverage: value };
      const parsed = schema.parse(input);
      if (parsed.kind !== "doc") throw new Error("fixture drift: doc");

      expect(parsed.seedCoverage).toBeUndefined();
      expect(parsed.docGuid).toBe(docBase.docGuid);
      expect(parsed.stateVectorBase64).toBe(docBase.stateVectorBase64);
      expect(parsed.hasBinaryPayload).toBe(true);
    }
  });

  it("does not add seedCoverage to non-doc frames", () => {
    const frames = [
      {
        kind: "docUpdate",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "seed-guid",
        hasBinaryPayload: true,
      },
      {
        kind: "docAck",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "seed-guid",
        coverageStateVectorBase64: "AQ==",
        hasBinaryPayload: false,
      },
      {
        kind: "awareness",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        hasBinaryPayload: true,
      },
      {
        kind: "unavailable",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        code: "bodyUnavailable",
        reason: "unavailable",
        terminal: false,
        hasBinaryPayload: false,
      },
      { kind: "pong", hasBinaryPayload: false },
      {
        kind: "bodySync",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        state: "syncing",
        hasBinaryPayload: false,
      },
    ];

    for (const frame of frames) {
      const parsed = artifactSubscribeServerFrameSchemaV13.parse({
        ...frame,
        seedCoverage: validCoverage,
      });
      expect(parsed.kind).toBe(frame.kind);
      expect("seedCoverage" in parsed).toBe(false);
    }
  });
});
