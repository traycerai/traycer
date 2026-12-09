import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  MAX_ARTIFACT_IMAGE_BYTES,
  prepareArtifactImageRequestSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_ARTIFACT_IMAGE_BYTES / 3);

// Built once: tens of MB of characters.
const AT_LIMIT = "A".repeat(MAX_BASE64_LENGTH - 4) + "AAA=";
const OVER_LIMIT = AT_LIMIT + "AAAA";

const BASELINE_PATH = join(
  import.meta.dirname,
  "../../__tests__/__fixtures__/released-baseline-surface.json",
);

const RELEASED_PATTERN =
  "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";

const BASE64_LEAF_PATH = [
  "request",
  "properties",
  "source",
  "oneOf",
  0,
  "properties",
  "base64",
] as const;

function readPath(root: unknown, path: readonly (string | number)[]): unknown {
  let node = root;
  for (const key of path) {
    if (typeof node !== "object" || node === null) return undefined;
    node = Reflect.get(node, key);
  }
  return node;
}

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

  it("keeps the released 1.0 JSON Schema leaf, pattern included", () => {
    const baseline: unknown = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
    const live = buildProtocolSurface({
      unary: hostRpcRegistry,
      unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
      stream: hostStreamRpcRegistry,
    });
    const liveSchema =
      live.optionalUnary["epic.prepareArtifactImage"]?.schemas["1.0"];
    const baselineSchema = readPath(baseline, [
      "optionalUnary",
      "epic.prepareArtifactImage",
      "schemas",
      "1.0",
    ]);
    const liveLeaf = readPath(liveSchema, BASE64_LEAF_PATH);
    const baselineLeaf = readPath(baselineSchema, BASE64_LEAF_PATH);
    expect(baselineLeaf).toMatchObject({ pattern: expect.any(String) });
    expect(liveLeaf).toMatchObject({ pattern: RELEASED_PATTERN });
    expect(liveLeaf).toEqual(baselineLeaf);
  });
});
