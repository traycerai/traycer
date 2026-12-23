import { describe, expect, it } from "vitest";
import {
  ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
  MAX_ARTIFACT_SEED_SNAPSHOT_BASE64_CHARS,
  MAX_ARTIFACT_SESSION_RECORDS,
  artifactSubscribeV16,
  artifactSubscribeV17,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const question = {
  kind: "needSessionRecords",
  artifactId: "artifact-1",
  docGuid: "current-doc",
  requestId: "question-1",
  sessions: [{ docGuid: "earlier-doc", sinceSeq: 4 }, { docGuid: "older-doc" }],
  hasBinaryPayload: false,
};

const record = {
  result: "record",
  docGuid: "earlier-doc",
  publishedSeq: 7,
  snapshotBase64: "AQ==",
};

const none = { result: "none", docGuid: "older-doc" };

const answer = {
  kind: "sessionRecords",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "current-doc",
  requestId: "question-1",
  records: [record, none],
  hasBinaryPayload: false,
};

describe("artifact.subscribe@1.7 session records", () => {
  it("adds one frame each way and leaves the open request alone", () => {
    const line = hostStreamRpcRegistry["artifact.subscribe"][1];

    expect(ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR).toBe(7);
    expect(line.versions[7].contract).toBe(artifactSubscribeV17);
    expect(artifactSubscribeV17.openRequestSchema).toBe(
      artifactSubscribeV16.openRequestSchema,
    );
    expect(artifactSubscribeV17.clientFrameSchema.parse(question)).toEqual(
      question,
    );
    expect(artifactSubscribeV17.serverFrameSchema.parse(answer)).toEqual(
      answer,
    );
  });

  it("keeps both frames out of @1.6", () => {
    expect(
      artifactSubscribeV16.clientFrameSchema.safeParse(question).success,
    ).toBe(false);
    expect(
      artifactSubscribeV16.serverFrameSchema.safeParse(answer).success,
    ).toBe(false);
  });

  it("parses every other frame as @1.6 does", () => {
    const need = {
      kind: "needPublishedSeq",
      artifactId: "artifact-1",
      docGuid: "current-doc",
      minPublishedSeq: 3,
      hasBinaryPayload: false,
    };
    const doc = {
      kind: "doc",
      authorityEpoch: "epoch-1",
      artifactId: "artifact-1",
      docGuid: "current-doc",
      stateVectorBase64: "AQ==",
      publishedSeq: 3,
      hasBinaryPayload: true,
    };

    expect(artifactSubscribeV17.clientFrameSchema.parse(need)).toEqual(
      artifactSubscribeV16.clientFrameSchema.parse(need),
    );
    expect(artifactSubscribeV17.serverFrameSchema.parse(doc)).toEqual(
      artifactSubscribeV16.serverFrameSchema.parse(doc),
    );
  });

  it("limits how many documents one question names", () => {
    const naming = (count: number) =>
      artifactSubscribeV17.clientFrameSchema.safeParse({
        ...question,
        sessions: Array.from({ length: count }, (_, index) => ({
          docGuid: `doc-${index}`,
        })),
      }).success;

    expect(naming(0)).toBe(false);
    expect(naming(MAX_ARTIFACT_SESSION_RECORDS)).toBe(true);
    expect(naming(MAX_ARTIFACT_SESSION_RECORDS + 1)).toBe(false);
  });

  it.each([
    ["an unknown result", { ...record, result: "partial" }],
    ["no position", { ...record, publishedSeq: undefined }],
    [
      "a record over the limit",
      {
        ...record,
        snapshotBase64: "A".repeat(MAX_ARTIFACT_SEED_SNAPSHOT_BASE64_CHARS + 4),
      },
    ],
    ["a record cut short", { ...record, snapshotBase64: "AQ=" }],
  ])("reads an entry with %s as no entry, and keeps the others", (_, bad) => {
    const parsed = artifactSubscribeV17.serverFrameSchema.parse({
      ...answer,
      records: [bad, none],
    });

    expect(parsed).toMatchObject({ records: [null, none] });
  });
});
