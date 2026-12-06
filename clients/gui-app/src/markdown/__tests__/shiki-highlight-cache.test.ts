import { afterEach, describe, expect, it } from "vitest";
import {
  createHighlightCacheSlot,
  type HighlightCacheSlot,
  estimatedHighlightBytes,
  cachedHighlightForTests,
  HIGHLIGHT_CACHE_BYTE_BUDGET,
  highlightCacheBytesForTests,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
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

/** Writes through `slot` under theme "t", lang "ts". */
function write(
  slot: HighlightCacheSlot,
  code: string,
  node: string,
  htmlChars: number,
): void {
  slot.write("t", "ts", code, { node, htmlChars });
}

/** Writes through a slot of its own, for an entry no other test slot touches. */
function writeIndependent(code: string, node: string, htmlChars: number): void {
  write(createHighlightCacheSlot(), code, node, htmlChars);
}

describe("shiki highlight MRU cache", () => {
  it("returns cached nodes by (theme, lang, code) and misses otherwise", () => {
    const node = "highlighted";
    createHighlightCacheSlot().write("github-dark", "ts", "const a = 1;", {
      node,
      htmlChars: 64,
    });

    expect(cachedHighlightForTests("github-dark", "ts", "const a = 1;")).toBe(
      node,
    );
    expect(cachedHighlightForTests("github-light", "ts", "const a = 1;")).toBe(
      undefined,
    );
    expect(cachedHighlightForTests("github-dark", "js", "const a = 1;")).toBe(
      undefined,
    );
    expect(cachedHighlightForTests("github-dark", "ts", "const a = 2;")).toBe(
      undefined,
    );
  });

  it("distinguishes sources that differ only late in a long block", () => {
    // The key hashes the source rather than embedding it, so near-identical
    // long blocks are the case that would expose a weak hash.
    const base = "const value = 1;\n".repeat(2000);
    writeIndependent(`${base}// a`, "a", 64);
    writeIndependent(`${base}// b`, "b", 64);

    expect(highlightCacheSizeForTests()).toBe(2);
    expect(cachedHighlightForTests("t", "ts", `${base}// a`)).toBe("a");
    expect(cachedHighlightForTests("t", "ts", `${base}// b`)).toBe("b");
  });

  it("evicts least-recently-used entries once the retained-byte budget overflows", () => {
    // Two entries fit inside the budget; a third overflows it.
    const third = htmlCharsForBudgetFraction(1 / 3) + 1;
    writeIndependent("code-1", "first", third);
    writeIndependent("code-2", "second", third);

    // A block reading the oldest entry makes it most-recently-used.
    expect(createHighlightCacheSlot().read("t", "ts", "code-1")).toBe("first");

    // The third entry overflows the budget; the LRU entry is now the SECOND.
    writeIndependent("code-3", "third", third);

    expect(cachedHighlightForTests("t", "ts", "code-2")).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", "code-1")).toBe("first");
    expect(cachedHighlightForTests("t", "ts", "code-3")).toBe("third");
  });

  it("budgets by estimated retained bytes, not by html characters", () => {
    const htmlChars = 1_000;
    writeIndependent("sized", "n", htmlChars);

    // The retained React tree is an order of magnitude above the HTML length;
    // budgeting by the character count is what let the cache grow unbounded.
    expect(highlightCacheBytesForTests()).toBe(
      estimatedHighlightBytes(htmlChars),
    );
    expect(highlightCacheBytesForTests()).toBeGreaterThan(htmlChars);
  });

  it("skips entries larger than the whole budget instead of flushing the cache", () => {
    writeIndependent("small", "kept", 5);
    writeIndependent("huge", "oversized", htmlCharsForBudgetFraction(1) + 1);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cachedHighlightForTests("t", "ts", "small")).toBe("kept");
  });

  it("replaces an existing key without double-counting its budget", () => {
    const big = htmlCharsForBudgetFraction(1) - 10;
    writeIndependent("same-code", "v1", big);
    writeIndependent("same-code", "v2", big);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cachedHighlightForTests("t", "ts", "same-code")).toBe("v2");
  });
});

describe("highlight cache slot ownership", () => {
  it("gives up its entry when it reads or writes other code", () => {
    const reader = createHighlightCacheSlot();
    write(reader, "one", "1", 5);
    expect(reader.read("t", "ts", "two")).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", "one")).toBe(undefined);

    const writer = createHighlightCacheSlot();
    write(writer, "a", "a", 5);
    write(writer, "b", "b", 5);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cachedHighlightForTests("t", "ts", "a")).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", "b")).toBe("b");
  });

  it("keeps an entry two slots own until the second one moves on", () => {
    const a = createHighlightCacheSlot();
    const b = createHighlightCacheSlot();
    write(a, "shared", "s", 5);
    write(b, "shared", "s2", 5);

    void a.read("t", "ts", "other");
    expect(cachedHighlightForTests("t", "ts", "shared")).toBe("s2");

    void b.read("t", "ts", "other");
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("keeps an entry a reader hit until both slots have moved on", () => {
    const a = createHighlightCacheSlot();
    const b = createHighlightCacheSlot();
    write(a, "shared", "s", 5);
    expect(b.read("t", "ts", "shared")).toBe("s");

    void a.read("t", "ts", "a-other");
    expect(cachedHighlightForTests("t", "ts", "shared")).toBe("s");

    void b.read("t", "ts", "b-other");
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("gives up the previous entry on a read hit of code another slot owns", () => {
    const owner = createHighlightCacheSlot();
    const reader = createHighlightCacheSlot();
    write(owner, "final", "f", 5);
    write(reader, "prefix", "p", 5);

    expect(reader.read("t", "ts", "final")).toBe("f");

    expect(cachedHighlightForTests("t", "ts", "prefix")).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", "final")).toBe("f");
    expect(highlightCacheSizeForTests()).toBe(1);
  });

  it("drops the previous entry and stores nothing for an over-budget render", () => {
    const slot = createHighlightCacheSlot();
    write(slot, "small", "small", 5);
    write(slot, "huge", "oversized", htmlCharsForBudgetFraction(1) + 1);

    expect(highlightCacheSizeForTests()).toBe(0);
    expect(highlightCacheBytesForTests()).toBe(0);
  });

  it("keeps one entry when the same code is written again", () => {
    const slot = createHighlightCacheSlot();
    write(slot, "same", "v1", 5);
    write(slot, "same", "v2", 5);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cachedHighlightForTests("t", "ts", "same")).toBe("v2");
    expect(highlightCacheBytesForTests()).toBe(estimatedHighlightBytes(5));
  });

  it("keeps a settled block's entry for its next mount", () => {
    const first = createHighlightCacheSlot();
    write(first, "settled", "s", 5);
    first.detach(false);

    const second = createHighlightCacheSlot();
    expect(second.read("t", "ts", "settled")).toBe("s");

    // The new slot owns the entry now, so moving on removes it.
    void second.read("t", "ts", "other");
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("does not let an entry evicted by the budget and stored again be removed by its old owner", () => {
    const old = createHighlightCacheSlot();
    write(old, "x", "old", htmlCharsForBudgetFraction(0.6));
    writeIndependent("y", "y", htmlCharsForBudgetFraction(0.6));
    writeIndependent("x", "new", htmlCharsForBudgetFraction(0.6));

    void old.read("t", "ts", "elsewhere");

    expect(cachedHighlightForTests("t", "ts", "x")).toBe("new");
    expect(highlightCacheSizeForTests()).toBe(1);
  });
});

describe("highlight cache orphaned prefixes", () => {
  function orphanPrefix(code: string): void {
    const slot = createHighlightCacheSlot();
    write(slot, code, "prefix", 5);
    slot.detach(true);
  }

  it("keeps a streaming block's entry for the block's return and owns it again", () => {
    orphanPrefix("const a");
    expect(cachedHighlightForTests("t", "ts", "const a")).toBe("prefix");

    const returning = createHighlightCacheSlot();
    expect(returning.read("t", "ts", "const a")).toBe("prefix");
    // No longer an orphan: it goes with its owner.
    void returning.read("t", "ts", "other");
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("drops it when a slot reads code that extends it", () => {
    orphanPrefix("const a");
    expect(createHighlightCacheSlot().read("t", "ts", "const a = 1")).toBe(
      undefined,
    );
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("drops it when a slot writes code that extends it", () => {
    orphanPrefix("const a");
    write(createHighlightCacheSlot(), "const a = 1", "longer", 5);

    expect(cachedHighlightForTests("t", "ts", "const a")).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", "const a = 1")).toBe("longer");
  });

  it("keeps it for code in another lang or theme that merely starts the same", () => {
    orphanPrefix("const a");
    createHighlightCacheSlot().write("t", "js", "const a = 1", {
      node: "js",
      htmlChars: 5,
    });
    createHighlightCacheSlot().write("other-theme", "ts", "const a = 1", {
      node: "themed",
      htmlChars: 5,
    });

    expect(cachedHighlightForTests("t", "ts", "const a")).toBe("prefix");
  });

  it("keeps only the newest 64 orphaned prefixes", () => {
    const codes = Array.from(
      { length: 65 },
      (_, i) => `block-${String(i).padStart(3, "0")}`,
    );
    for (const code of codes) orphanPrefix(code);

    expect(highlightCacheSizeForTests()).toBe(64);
    expect(cachedHighlightForTests("t", "ts", codes[0])).toBe(undefined);
    expect(cachedHighlightForTests("t", "ts", codes[1])).toBe("prefix");
    expect(cachedHighlightForTests("t", "ts", codes[64])).toBe("prefix");
  });
});
