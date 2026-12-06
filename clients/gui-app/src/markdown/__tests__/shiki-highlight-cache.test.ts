import { afterEach, describe, expect, it } from "vitest";
import {
  createHighlightCacheSlot,
  estimatedHighlightBytes,
  getCachedHighlight,
  HIGHLIGHT_CACHE_BYTE_BUDGET,
  highlightCacheBytesForTests,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
  setCachedHighlight,
} from "@/markdown/shiki-highlight-cache";

/** Highlighted-HTML length whose estimated retained bytes are `fraction` of
 * the budget - the tests think in the budget's own unit rather than hardcoding
 * the conversion factor. */
function htmlCharsForBudgetFraction(fraction: number): number {
  const bytes = HIGHLIGHT_CACHE_BYTE_BUDGET * fraction;
  return Math.ceil(bytes / estimatedHighlightBytes(1));
}

afterEach(() => {
  resetHighlightCacheForTests();
});

describe("shiki highlight MRU cache", () => {
  it("returns cached nodes by (theme, lang, code) and misses otherwise", () => {
    const node = "highlighted";
    setCachedHighlight("github-dark", "ts", "const a = 1;", {
      node,
      htmlChars: 64,
    });

    expect(getCachedHighlight("github-dark", "ts", "const a = 1;")).toBe(node);
    expect(getCachedHighlight("github-light", "ts", "const a = 1;")).toBe(
      undefined,
    );
    expect(getCachedHighlight("github-dark", "js", "const a = 1;")).toBe(
      undefined,
    );
    expect(getCachedHighlight("github-dark", "ts", "const a = 2;")).toBe(
      undefined,
    );
  });

  it("distinguishes sources that differ only late in a long block", () => {
    // The key hashes the source rather than embedding it, so near-identical
    // long blocks are the case that would expose a weak hash.
    const base = "const value = 1;\n".repeat(2000);
    setCachedHighlight("t", "ts", `${base}// a`, { node: "a", htmlChars: 64 });
    setCachedHighlight("t", "ts", `${base}// b`, { node: "b", htmlChars: 64 });

    expect(highlightCacheSizeForTests()).toBe(2);
    expect(getCachedHighlight("t", "ts", `${base}// a`)).toBe("a");
    expect(getCachedHighlight("t", "ts", `${base}// b`)).toBe("b");
  });

  it("evicts least-recently-used entries once the retained-byte budget overflows", () => {
    // Two entries fit inside the budget; a third overflows it.
    const third = htmlCharsForBudgetFraction(1 / 3) + 1;
    setCachedHighlight("t", "ts", "code-1", {
      node: "first",
      htmlChars: third,
    });
    setCachedHighlight("t", "ts", "code-2", {
      node: "second",
      htmlChars: third,
    });

    // Touch the oldest entry so it becomes most-recently-used.
    expect(getCachedHighlight("t", "ts", "code-1")).toBe("first");

    // The third entry overflows the budget; the LRU entry is now the SECOND.
    setCachedHighlight("t", "ts", "code-3", {
      node: "third",
      htmlChars: third,
    });

    expect(getCachedHighlight("t", "ts", "code-2")).toBe(undefined);
    expect(getCachedHighlight("t", "ts", "code-1")).toBe("first");
    expect(getCachedHighlight("t", "ts", "code-3")).toBe("third");
  });

  it("budgets by estimated retained bytes, not by html characters", () => {
    const htmlChars = 1_000;
    setCachedHighlight("t", "ts", "sized", { node: "n", htmlChars });

    // The retained React tree is an order of magnitude above the HTML length;
    // budgeting by the character count is what let the cache grow unbounded.
    expect(highlightCacheBytesForTests()).toBe(
      estimatedHighlightBytes(htmlChars),
    );
    expect(highlightCacheBytesForTests()).toBeGreaterThan(htmlChars);
  });

  it("skips entries larger than the whole budget instead of flushing the cache", () => {
    setCachedHighlight("t", "ts", "small", { node: "kept", htmlChars: 5 });
    setCachedHighlight("t", "ts", "huge", {
      node: "oversized",
      htmlChars: htmlCharsForBudgetFraction(1) + 1,
    });

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(getCachedHighlight("t", "ts", "small")).toBe("kept");
  });

  it("replaces an existing key without double-counting its budget", () => {
    const big = htmlCharsForBudgetFraction(1) - 10;
    setCachedHighlight("t", "ts", "same-code", { node: "v1", htmlChars: big });
    setCachedHighlight("t", "ts", "same-code", { node: "v2", htmlChars: big });

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(getCachedHighlight("t", "ts", "same-code")).toBe("v2");
  });
});

describe("highlight cache slot", () => {
  it("replaces the slot's previous entry on its next set", () => {
    const slot = createHighlightCacheSlot();
    slot.set("t", "ts", "code-1", { node: "one", htmlChars: 5 });
    slot.set("t", "ts", "code-2", { node: "two", htmlChars: 5 });

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(getCachedHighlight("t", "ts", "code-1")).toBe(undefined);
    expect(getCachedHighlight("t", "ts", "code-2")).toBe("two");
  });

  it("does not drop another slot's or a direct writer's entry", () => {
    const a = createHighlightCacheSlot();
    const b = createHighlightCacheSlot();
    setCachedHighlight("t", "ts", "direct", { node: "d", htmlChars: 5 });
    a.set("t", "ts", "a-1", { node: "a1", htmlChars: 5 });
    b.set("t", "ts", "b-1", { node: "b1", htmlChars: 5 });
    a.set("t", "ts", "a-2", { node: "a2", htmlChars: 5 });

    expect(highlightCacheSizeForTests()).toBe(3);
    expect(getCachedHighlight("t", "ts", "direct")).toBe("d");
    expect(getCachedHighlight("t", "ts", "b-1")).toBe("b1");
    expect(getCachedHighlight("t", "ts", "a-2")).toBe("a2");
  });

  it("drops the previous entry and stores nothing for an over-budget render", () => {
    const slot = createHighlightCacheSlot();
    slot.set("t", "ts", "small", { node: "small", htmlChars: 5 });
    slot.set("t", "ts", "huge", {
      node: "oversized",
      htmlChars: htmlCharsForBudgetFraction(1) + 1,
    });

    expect(highlightCacheSizeForTests()).toBe(0);
    expect(highlightCacheBytesForTests()).toBe(0);
  });

  it("keeps one entry when the same code is set again", () => {
    const slot = createHighlightCacheSlot();
    slot.set("t", "ts", "same", { node: "v1", htmlChars: 5 });
    slot.set("t", "ts", "same", { node: "v2", htmlChars: 5 });

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(getCachedHighlight("t", "ts", "same")).toBe("v2");
    expect(highlightCacheBytesForTests()).toBe(estimatedHighlightBytes(5));
  });
});
