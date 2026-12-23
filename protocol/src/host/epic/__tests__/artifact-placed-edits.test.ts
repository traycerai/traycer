import { describe, expect, it } from "vitest";
import {
  ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
  MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS,
  MAX_ARTIFACT_SESSION_RECORDS,
  artifactSubscribeV17,
  artifactSubscribeV18,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const session = { docGuid: "earlier-doc", snapshotBase64: "AQ==" };

const placed = {
  placedId: "placing-1",
  onPublishedSeq: 7,
  sessions: [session],
};

const edit = {
  kind: "applyUpdate",
  artifactId: "artifact-1",
  docGuid: "current-doc",
  hasBinaryPayload: true,
};

const refusal = {
  kind: "placedRefused",
  authorityEpoch: "epoch-1",
  artifactId: "artifact-1",
  docGuid: "current-doc",
  placedId: "placing-1",
  hasBinaryPayload: false,
};

function accepts(changed: object): boolean {
  return artifactSubscribeV18.clientFrameSchema.safeParse({
    ...edit,
    placed: { ...placed, ...changed },
  }).success;
}

describe("artifact.subscribe@1.8 placed edits", () => {
  it("adds one field and one frame and leaves the open request alone", () => {
    const line = hostStreamRpcRegistry["artifact.subscribe"][1];

    expect(ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR).toBe(8);
    expect(line.versions[8].contract).toBe(artifactSubscribeV18);
    expect(artifactSubscribeV18.openRequestSchema).toBe(
      artifactSubscribeV17.openRequestSchema,
    );
    expect(
      artifactSubscribeV18.clientFrameSchema.parse({ ...edit, placed }),
    ).toEqual({ ...edit, placed });
    expect(artifactSubscribeV18.serverFrameSchema.parse(refusal)).toEqual(
      refusal,
    );
  });

  it("reads an ordinary edit as @1.7 does", () => {
    expect(artifactSubscribeV18.clientFrameSchema.parse(edit)).toEqual(
      artifactSubscribeV17.clientFrameSchema.parse(edit),
    );
  });

  it("is an ordinary edit to @1.7, which has no refusal", () => {
    expect(
      artifactSubscribeV17.clientFrameSchema.parse({ ...edit, placed }),
    ).toEqual(edit);
    expect(
      artifactSubscribeV17.serverFrameSchema.safeParse(refusal).success,
    ).toBe(false);
  });

  it("limits how many documents one placing names, each once", () => {
    const naming = (count: number) =>
      accepts({
        sessions: Array.from({ length: count }, (_, index) => ({
          ...session,
          docGuid: `doc-${index}`,
        })),
      });

    expect(naming(0)).toBe(false);
    expect(naming(MAX_ARTIFACT_SESSION_RECORDS)).toBe(true);
    expect(naming(MAX_ARTIFACT_SESSION_RECORDS + 1)).toBe(false);
    expect(accepts({ sessions: [session, session] })).toBe(false);
  });

  it("limits the size of one snapshot", () => {
    const sized = (length: number) =>
      accepts({
        sessions: [{ ...session, snapshotBase64: "A".repeat(length) }],
      });

    expect(sized(MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS)).toBe(true);
    expect(sized(MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS + 4)).toBe(false);
  });

  it.each([
    ["no position", { onPublishedSeq: null }],
    ["an empty name", { placedId: "" }],
    ["a name over the limit", { placedId: "x".repeat(129) }],
  ])("refuses a placing with %s", (_, changed) => {
    expect(accepts(changed)).toBe(false);
  });
});
