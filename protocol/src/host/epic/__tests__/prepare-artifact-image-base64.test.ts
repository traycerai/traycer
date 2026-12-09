import { describe, expect, it } from "vitest";

import {
  MAX_ARTIFACT_IMAGE_BYTES,
  prepareArtifactImageRequestSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_ARTIFACT_IMAGE_BYTES / 3);

// Built once: tens of MB of characters.
const AT_LIMIT = "A".repeat(MAX_BASE64_LENGTH - 4) + "AAA=";
const OVER_LIMIT = AT_LIMIT + "AAAA";

function parseBytes(base64: string) {
  return prepareArtifactImageRequestSchema.safeParse({
    epicId: "epic-1",
    source: { kind: "bytes", base64 },
  });
}

describe("prepareArtifactImageRequestSchema bytes base64", () => {
  it("accepts a padded string at the size limit without overflowing the regex stack", () => {
    expect(AT_LIMIT).toHaveLength(MAX_BASE64_LENGTH);
    expect(parseBytes(AT_LIMIT).success).toBe(true);
  });

  it.each(["", "AAAA", "AB==", "ABC=", "+/09"])("accepts %j", (base64) => {
    expect(parseBytes(base64).success).toBe(true);
  });

  it.each([
    "AAA",
    "AAAAA",
    "AA-_",
    "AA A",
    "AAAé",
    "AA\nA",
    "A===",
    "====",
    "AB=C",
    "=AAA",
    "AAAA=AAA",
  ])("rejects %j", (base64) => {
    expect(parseBytes(base64).success).toBe(false);
  });

  it("rejects a string one group over the size limit", () => {
    expect(OVER_LIMIT).toHaveLength(MAX_BASE64_LENGTH + 4);
    expect(parseBytes(OVER_LIMIT).success).toBe(false);
  });
});
