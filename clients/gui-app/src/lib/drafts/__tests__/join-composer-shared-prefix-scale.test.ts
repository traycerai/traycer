import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it } from "vitest";
import { joinComposerEdits } from "../join-composer-edits";

const plainDoc = (text: string): JsonContent => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: text.length > 0 ? [{ type: "text", text }] : [],
    },
  ],
});

function textOf(content: JsonContent): string {
  return (content.content ?? [])
    .map((block) =>
      (block.content ?? [])
        .map((node) => node.text ?? (node.type === "hardBreak" ? "\n" : ""))
        .join(""),
    )
    .join("\n");
}

const sizes = [
  { n: 20_000, limit: 1_000 },
  { n: 200_000, limit: 5_000 },
];

it.each(sizes)("joins repeated letters linearly at n=$n", ({ n, limit }) => {
  const base = plainDoc("a".repeat(n));
  const one = plainDoc("a".repeat(2 * n));
  const two = plainDoc("a".repeat(3 * n));

  const start = performance.now();
  const joined = joinComposerEdits(base, one, null, two);
  const elapsed = performance.now() - start;

  expect(textOf(joined.content)).toBe("a".repeat(4 * n));
  expect(
    elapsed,
    `n=${n} repeated letters took ${elapsed.toFixed(1)}ms`,
  ).toBeLessThan(limit);
});

it.each(sizes)("joins repeated words linearly at n=$n", ({ n, limit }) => {
  const count = Math.floor(n / 3);
  const base = plainDoc("go ".repeat(count));
  const one = plainDoc("go ".repeat(2 * count));
  const two = plainDoc("go ".repeat(3 * count));

  const start = performance.now();
  const joined = joinComposerEdits(base, one, null, two);
  const elapsed = performance.now() - start;

  expect(textOf(joined.content)).toBe("go ".repeat(3 * count));
  expect(
    elapsed,
    `n=${n} repeated words took ${elapsed.toFixed(1)}ms`,
  ).toBeLessThan(limit);
});
