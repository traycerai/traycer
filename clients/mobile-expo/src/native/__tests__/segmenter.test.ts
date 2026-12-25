import { describe, expect, test } from "vitest";

import { Segmenter } from "../segmenter";

const graphemes = new Segmenter(undefined, { granularity: "grapheme" });

const CLUSTERS = [
  { kind: "emoji joined by zero-width joiners", cluster: "👩‍👩‍👧‍👦" },
  { kind: "a flag", cluster: "🇮🇳" },
  { kind: "an emoji with a skin tone", cluster: "👍🏽" },
  { kind: "a letter with combining accents", cluster: "e\u0301\u0302" },
  { kind: "Hindi consonants joined by a virama", cluster: "क्षि" },
  { kind: "Khmer consonants joined by a coeng", cluster: "ខ្មែ" },
  { kind: "a Thai consonant and its sara am", cluster: "กำ" },
];

describe("Segmenter graphemes", () => {
  test.each(CLUSTERS)("keeps $kind whole", ({ cluster }) => {
    const text = `a${cluster}${cluster}b`;
    expect(Array.from(graphemes.segment(text), (s) => s.segment)).toEqual([
      "a",
      cluster,
      cluster,
      "b",
    ]);
  });

  const text = `Hi ${CLUSTERS.map(({ cluster }) => cluster).join("")}!\r\n ok`;

  test("indexes each segment in the input, and the segments rebuild it", () => {
    const found = [...graphemes.segment(text)];
    expect(found.map((s) => s.segment).join("")).toBe(text);
    for (const { segment, index, input } of found) {
      expect(input).toBe(text);
      expect(text.slice(index, index + segment.length)).toBe(segment);
    }
  });

  test("finds the whole cluster from any code unit inside it", () => {
    const segments = graphemes.segment(text);
    for (const found of segments) {
      for (let offset = 0; offset < found.segment.length; offset += 1) {
        expect(segments.containing(found.index + offset)).toEqual(found);
      }
    }
    expect(segments.containing(-1)).toBeUndefined();
    expect(segments.containing(text.length)).toBeUndefined();
  });
});
