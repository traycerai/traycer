import { describe, expect, it } from "vitest";
import * as artifactSubscribeExports from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR,
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV11,
  artifactSubscribeServerFrameSchemaV12,
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV14,
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeV14,
  artifactSubscribeV15,
  artifactSubscribeV16,
  artifactSubscribeV17,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";

const releasedSchemas = [
  ["1.0", artifactSubscribeServerFrameSchemaV10],
  ["1.1", artifactSubscribeServerFrameSchemaV11],
  ["1.2", artifactSubscribeServerFrameSchemaV12],
  ["1.3", artifactSubscribeServerFrameSchemaV13],
  ["1.4", artifactSubscribeServerFrameSchemaV14],
] as const;

const docBase = {
  kind: "doc",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "seed-guid",
  stateVectorBase64: "AQ==",
  hasBinaryPayload: true,
};

const docUpdateBase = {
  kind: "docUpdate",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "seed-guid",
  hasBinaryPayload: true,
};

const docAckBase = {
  kind: "docAck",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "seed-guid",
  coverageStateVectorBase64: "AQ==",
  hasBinaryPayload: false,
};

const validCoverage = {
  docGuid: "producer guid",
  snapshotBase64: "AQ==",
};

const malformedValues = [
  ["zero", 0],
  ["negative", -1],
  ["fractional", 1.5],
  ["above MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER + 1],
  ["numeric string", "7"],
  ["null", null],
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["boolean", true],
  ["object", {}],
] as const;

const validPositions = [1, 7, Number.MAX_SAFE_INTEGER] as const;

const frames = [
  ["doc", docBase],
  ["docUpdate", docUpdateBase],
  ["docAck", docAckBase],
] as const;

describe("artifact.subscribe publishedSeq: released minors", () => {
  describe.each(releasedSchemas)("@%s", (_minor, schema) => {
    it.each(frames)("drops publishedSeq from a %s frame", (_kind, base) => {
      const parsed = schema.parse({ ...base, publishedSeq: 7 });
      expect(parsed).not.toHaveProperty("publishedSeq");
      expect(parsed).toMatchObject(base);
    });
  });

  it("keeps seedCoverage and drops publishedSeq on a @1.4 doc frame", () => {
    const parsed = artifactSubscribeServerFrameSchemaV14.parse({
      ...docBase,
      seedCoverage: validCoverage,
      publishedSeq: 7,
    });
    if (parsed.kind !== "doc") throw new Error("fixture drift: doc");

    expect(parsed.seedCoverage).toEqual(validCoverage);
    expect(parsed).not.toHaveProperty("publishedSeq");
    expect(parsed).toMatchObject(docBase);
  });
});

describe("artifact.subscribe@1.5 publishedSeq", () => {
  describe.each(frames)("%s frame", (kind, base) => {
    it.each(validPositions)("keeps publishedSeq %d", (publishedSeq) => {
      const parsed = artifactSubscribeServerFrameSchemaV15.parse({
        ...base,
        publishedSeq,
      });
      if (parsed.kind !== kind) throw new Error(`fixture drift: ${kind}`);

      expect(parsed.publishedSeq).toBe(publishedSeq);
      expect(parsed).toMatchObject(base);
    });

    it("parses without publishedSeq", () => {
      const parsed = artifactSubscribeServerFrameSchemaV15.parse(base);
      if (parsed.kind !== kind) throw new Error(`fixture drift: ${kind}`);

      expect(parsed.publishedSeq).toBeUndefined();
      expect(parsed).toMatchObject(base);
    });

    it.each(malformedValues)(
      "reads a malformed publishedSeq (%s) as absent without failing the parse",
      (_label, value) => {
        const result = artifactSubscribeServerFrameSchemaV15.safeParse({
          ...base,
          publishedSeq: value,
        });
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data;
        if (parsed.kind !== kind) throw new Error(`fixture drift: ${kind}`);

        expect(parsed.publishedSeq).toBeUndefined();
        expect(parsed).toMatchObject(base);
      },
    );
  });

  it("keeps readOnly and seedCoverage beside publishedSeq on a doc frame", () => {
    const parsed = artifactSubscribeServerFrameSchemaV15.parse({
      ...docBase,
      readOnly: true,
      seedCoverage: validCoverage,
      publishedSeq: 7,
    });
    if (parsed.kind !== "doc") throw new Error("fixture drift: doc");

    expect(parsed.readOnly).toBe(true);
    expect(parsed.seedCoverage).toEqual(validCoverage);
    expect(parsed.publishedSeq).toBe(7);
    expect(parsed).toMatchObject(docBase);
  });
});

describe("artifact.subscribe@1.5 other frames", () => {
  it("reads a docUpdate frame without publishedSeq as @1.4 does", () => {
    const parsed = artifactSubscribeServerFrameSchemaV15.parse(docUpdateBase);

    expect(parsed).toEqual(
      artifactSubscribeServerFrameSchemaV14.parse(docUpdateBase),
    );
  });

  it.each([
    [
      "unavailable",
      {
        kind: "unavailable",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        code: "bodyUnavailable",
        reason: "unavailable",
        terminal: false,
        hasBinaryPayload: false,
      },
    ],
    [
      "awareness",
      {
        kind: "awareness",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        hasBinaryPayload: true,
      },
    ],
    ["pong", { kind: "pong", hasBinaryPayload: false }],
    [
      "bodySync",
      {
        kind: "bodySync",
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        state: "syncing",
        hasBinaryPayload: false,
      },
    ],
  ])("parses a %s frame as @1.4 does", (_kind, frame) => {
    const v14 = artifactSubscribeServerFrameSchemaV14.parse(frame);
    const v15 = artifactSubscribeServerFrameSchemaV15.parse(frame);

    expect(v15).toEqual(v14);
    expect(v15).toMatchObject(frame);
  });
});

describe("artifact.subscribe@1.5 registry", () => {
  const line = hostStreamRpcRegistry["artifact.subscribe"][1];

  it("registers artifactSubscribeV15 at the published-position minor", () => {
    expect(ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR).toBe(5);
    expect(
      line.versions[ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR]?.contract,
    ).toBe(artifactSubscribeV15);
    expect(artifactSubscribeV15.schemaVersion).toEqual({ major: 1, minor: 5 });
  });

  it("keeps @1.4 registered as artifactSubscribeV14", () => {
    expect(line.versions[4]?.contract).toBe(artifactSubscribeV14);
  });
});

describe("artifact.subscribe@1.6 minimum position", () => {
  it("negotiates the request on 1.6 without widening the 1.5 client contract", () => {
    const frame = {
      kind: "needPublishedSeq",
      artifactId: "artifact-1",
      docGuid: "seed-guid",
      minPublishedSeq: 7,
      hasBinaryPayload: false,
    };
    const registry = hostStreamRpcRegistry["artifact.subscribe"][1];
    expect(registry.latestMinor).toBe(7);
    expect(registry.versions[7].contract).toBe(artifactSubscribeV17);
    expect(registry.versions[6].contract).toBe(artifactSubscribeV16);
    expect(artifactSubscribeV16.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(
      artifactSubscribeV15.clientFrameSchema.safeParse(frame).success,
    ).toBe(false);
    expect(
      artifactSubscribeV16.clientFrameSchema.safeParse({
        ...frame,
        minPublishedSeq: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
  });
});

describe("artifact.subscribe@1.6 minimum published sequence", () => {
  const line = hostStreamRpcRegistry["artifact.subscribe"][1];
  const request = {
    kind: "needPublishedSeq",
    artifactId: "artifact-1",
    docGuid: "seed-guid",
    minPublishedSeq: 7,
    hasBinaryPayload: false,
  } as const;

  function contractAtMinor(minor: number) {
    return Object.values(line.versions).find(
      ({ contract }) => contract.schemaVersion.minor === minor,
    )?.contract;
  }

  function minimumPositionContract() {
    const contract = contractAtMinor(6);
    expect(contract).toBeDefined();
    if (contract === undefined)
      throw new Error("artifact.subscribe@1.6 is not registered");
    return contract;
  }

  it("adds a position request without changing the open request or server frames", () => {
    const contract = minimumPositionContract();
    expect(
      Reflect.get(
        artifactSubscribeExports,
        "ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR",
      ),
    ).toBe(6);
    expect(Reflect.get(artifactSubscribeExports, "artifactSubscribeV16")).toBe(
      contract,
    );
    expect(contract.schemaVersion).toEqual({
      major: 1,
      minor: 6,
    });
    expect(line.latestMinor).toBe(7);
    expect(line.versions[7].contract.clientFrameSchema.parse(request)).toEqual(
      request,
    );
    expect(
      contract.openRequestSchema.parse({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      }),
    ).toEqual(
      artifactSubscribeV15.openRequestSchema.parse({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      }),
    );
    expect(contract).toBe(contractAtMinor(6));
    expect(line.versions[5]?.contract).toBe(artifactSubscribeV15);
  });

  it.each(frames)(
    "does not change the %s server frame schema",
    (_kind, base) => {
      const frame = { ...base, publishedSeq: 15 };
      expect(minimumPositionContract().serverFrameSchema.parse(frame)).toEqual(
        artifactSubscribeServerFrameSchemaV15.parse(frame),
      );
    },
  );

  it("parses a non-binary request for the named document and required floor", () => {
    expect(minimumPositionContract().clientFrameSchema.parse(request)).toEqual(
      request,
    );
    expect(
      artifactSubscribeV15.clientFrameSchema.safeParse(request).success,
    ).toBe(false);
  });

  it.each([1, 7, Number.MAX_SAFE_INTEGER])(
    "accepts the positive safe integer floor %d",
    (minPublishedSeq) => {
      expect(
        minimumPositionContract().clientFrameSchema.parse({
          ...request,
          minPublishedSeq,
        }),
      ).toMatchObject({ minPublishedSeq });
    },
  );

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["fractional", 1.5],
    ["above MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER + 1],
  ])("rejects a %s requested position", (_label, minPublishedSeq) => {
    const result = minimumPositionContract().clientFrameSchema.safeParse({
      ...request,
      minPublishedSeq,
    });
    expect(result.success).toBe(false);
  });

  it.each([
    ["empty artifact id", { artifactId: "" }],
    ["empty document guid", { docGuid: "" }],
    ["missing floor", { minPublishedSeq: undefined }],
    ["binary payload", { hasBinaryPayload: true }],
  ])("rejects a request with %s", (_label, invalidField) => {
    const result = minimumPositionContract().clientFrameSchema.safeParse({
      ...request,
      ...invalidField,
    });
    expect(result.success).toBe(false);
  });
});
