import { expect, it } from "vitest";
import {
  estimatedArrayShellBytes,
  estimatedMapShellBytes,
  estimatedObjectShellBytes,
  estimatedStringBytesFromWidth,
  retainedValueSize,
  v8StringWidth,
} from "../retained-value-size";

function oldWidth(text: string): 1 | 2 {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0xff) return 2;
  }
  return 1;
}

function compare(text: string): void {
  const shared = { text };
  const graph = [
    shared,
    { nested: shared },
    new Map([[text, shared]]),
    new Set([shared]),
  ];
  // The original measurement expands collections, including every repeat of
  // the same object in JSON, but budgets each heap object only once.
  const original = JSON.stringify(graph, (_key, entry: unknown): unknown => {
    if (entry instanceof Map) return [...entry.entries()];
    if (entry instanceof Set) return [...entry];
    return entry;
  });
  const width = oldWidth(text);
  expect(v8StringWidth(text)).toBe(width);
  expect(retainedValueSize(graph)).toEqual({
    rawBytes: new TextEncoder().encode(original).byteLength,
    estimatedHeapBytes:
      estimatedArrayShellBytes(4) +
      2 * estimatedObjectShellBytes(1) +
      estimatedMapShellBytes(1) +
      48 +
      24 +
      2 * estimatedStringBytesFromWidth(text.length, width),
  });
}

it("matches full serialization and width accounting even at an escape or a half pair", () => {
  compare("");
  compare("a".repeat(2_000_000));
  const prefix = "q".repeat(65_536);
  for (const suffix of [
    "",
    "\\",
    '"',
    "\n",
    "\u0000",
    "\u001f",
    "\u007f",
    "é",
    "ÿ",
    "Ā",
    "字",
    "😀",
    "\ud800",
    "\udfff",
  ]) {
    compare(prefix + suffix);
  }
});

it("preserves both sizes over reproducible random strings and shared references", () => {
  let seed = 72849;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * limit);
  };
  for (const limit of [32, 127, 256, 65536]) {
    for (let trial = 0; trial < 24; trial++) {
      const body = Array.from({ length: 83 }, () =>
        String.fromCharCode(35 + random(57)),
      ).join("");
      const length = 65536 + random(513) - 256;
      const text = body
        .repeat(Math.ceil(length / body.length))
        .slice(0, length);
      const at = random(length);
      const unit = String.fromCharCode(random(limit));
      compare(text.slice(0, at) + unit + text.slice(at + 1));
    }
  }
});
