/**
 * `epic.prepareArtifactImage` carries the image as one base64 string. Every
 * peer parses that request, so the check on the string must never throw at a
 * size the contract allows, must accept exactly the strings the published
 * pattern accepts, and must leave the published contract as released.
 */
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

/** The published pattern, kept here as the reference for the accepted set. */
const PUBLISHED_PATTERN_TEXT =
  "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";
const REFERENCE_PATTERN = new RegExp(PUBLISHED_PATTERN_TEXT);

const BASELINE_PATH = join(
  import.meta.dirname,
  "../../__tests__/__fixtures__/released-baseline-surface.json",
);

type ParseOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "rejected" }
  | { readonly kind: "threw"; readonly message: string };

/** A throw is an outcome here, so one over the limit never ends the run. */
function parseBytesSource(base64: string): ParseOutcome {
  try {
    const result = prepareArtifactImageRequestSchema.safeParse({
      epicId: "epic-1",
      source: { kind: "bytes", base64 },
    });
    return result.success ? { kind: "accepted" } : { kind: "rejected" };
  } catch (error) {
    return {
      kind: "threw",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function base64OfLength(characters: number): string {
  if (characters % 4 !== 0) throw new Error("base64 comes in groups of 4");
  const bytes = Buffer.alloc((characters / 4) * 3);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (index * 131 + 17) & 0xff;
  }
  return bytes.toString("base64");
}

/** mulberry32: the same strings on every run. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

describe("prepareArtifactImageRequestSchema base64 source", () => {
  it("parses valid base64 of 4,480,000 characters without throwing", () => {
    expect(parseBytesSource(base64OfLength(4_480_000))).toEqual({
      kind: "accepted",
    });
  });

  it("parses the full 30 MiB image without throwing", () => {
    const base64 = Buffer.alloc(MAX_ARTIFACT_IMAGE_BYTES, 0x5a).toString(
      "base64",
    );
    expect(base64).toHaveLength(41_943_040);
    expect(parseBytesSource(base64)).toEqual({ kind: "accepted" });
  });

  it("still rejects, never throws, on a bad character after 4,480,000 characters", () => {
    const valid = base64OfLength(4_480_000);
    expect(parseBytesSource(`${valid.slice(0, -4)}AA!A`)).toEqual({
      kind: "rejected",
    });
  });

  it("still rejects, never throws, on bad padding after 4,480,000 characters", () => {
    const valid = base64OfLength(4_480_000);
    expect(parseBytesSource(`${valid.slice(0, -4)}A===`)).toEqual({
      kind: "rejected",
    });
    expect(parseBytesSource(`${valid.slice(0, -4)}AA=A`)).toEqual({
      kind: "rejected",
    });
    expect(parseBytesSource(valid.slice(0, -1))).toEqual({
      kind: "rejected",
    });
  });

  it("rejects, never throws, on a string over the contract maximum", () => {
    expect(parseBytesSource(base64OfLength(41_943_044))).toEqual({
      kind: "rejected",
    });
  });

  it("accepts and rejects the same strings as the published pattern under the old ceiling", () => {
    const random = seededRandom(0x40a);
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const outsideAlphabet = ["-", "_", " ", "\n", "\r", "é", "\u0000", "*"];
    const pick = <T>(items: ReadonlyArray<T>): T =>
      items[Math.floor(random() * items.length)];
    const randomBase64 = (byteLength: number): string => {
      const bytes = Buffer.alloc(byteLength);
      for (let index = 0; index < byteLength; index += 1) {
        bytes[index] = Math.floor(random() * 256);
      }
      return bytes.toString("base64");
    };
    const splice = (text: string, at: number, replacement: string): string =>
      `${text.slice(0, at)}${replacement}${text.slice(at + 1)}`;

    const samples: string[] = [
      "",
      "=",
      "==",
      "===",
      "====",
      "A",
      "AA",
      "AAA",
      "AAAA",
      "AA==",
      "AAA=",
      "A===",
      "AA=A",
      "A=AA",
      "AAAA=",
      "AAAA==",
      "AAAA===",
      "AA==AAAA",
      "AAA=AAAA",
      "AAAA\n",
      "AAAA ",
      "AAAA\r\n",
      "AA-A",
      "AA_A",
      "AAAA\nAAAA",
      "+/+/",
      "+/+=",
      "+/==",
    ];
    for (let round = 0; round < 400; round += 1) {
      const valid = randomBase64(Math.floor(random() * 600));
      samples.push(valid);
      if (valid.length > 0) {
        samples.push(
          splice(
            valid,
            Math.floor(random() * valid.length),
            pick(outsideAlphabet),
          ),
        );
        samples.push(splice(valid, Math.floor(random() * valid.length), "="));
        samples.push(
          valid.slice(0, valid.length - 1 - Math.floor(random() * 3)),
        );
      }
      samples.push(
        `${valid}${pick(["=", "==", "===", "A", "AA", "AAA", "\n"])}`,
      );
      let noisy = "";
      const length = Math.floor(random() * 40);
      for (let index = 0; index < length; index += 1) {
        noisy +=
          random() < 0.1
            ? pick(["=", ...outsideAlphabet])
            : pick([...alphabet]);
      }
      samples.push(noisy);
    }
    for (const byteLength of [0, 1, 2, 3, 4, 5, 1000, 1001, 1002]) {
      samples.push(randomBase64(byteLength));
    }
    const large = randomBase64(1_000_000);
    samples.push(
      large,
      `${large}!`,
      `${large.slice(0, -4)}AA=A`,
      large.slice(0, -2),
    );

    const disagreements = samples.flatMap((sample) => {
      const expected = REFERENCE_PATTERN.test(sample);
      const outcome = parseBytesSource(sample);
      const actual = outcome.kind === "accepted";
      return outcome.kind === "threw" || actual !== expected
        ? [
            {
              sample:
                sample.length > 60
                  ? `${sample.slice(0, 60)}… (${sample.length})`
                  : sample,
              expected,
              outcome,
            },
          ]
        : [];
    });
    expect(disagreements).toEqual([]);
  });

  it("publishes the contract exactly as released", () => {
    const baseline: unknown = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
    const live = buildProtocolSurface({
      unary: hostRpcRegistry,
      unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
      stream: hostStreamRpcRegistry,
    });
    const method = "epic.prepareArtifactImage";
    const released = JSON.stringify(
      (baseline as { optionalUnary: Record<string, unknown> }).optionalUnary[
        method
      ],
    );
    const current = JSON.stringify(live.optionalUnary[method]);
    expect(current).toBe(released);
    expect(current).toContain(JSON.stringify(PUBLISHED_PATTERN_TEXT));
  });
});
