import { afterEach, describe, expect, it } from "vitest";
import {
  cachedHighlightForTests,
  createHighlightCacheSlot,
  estimatedHighlightBytes,
  HIGHLIGHT_CACHE_BYTE_BUDGET,
  highlightCacheBytesForTests,
  highlightCacheSizeForTests,
  resetHighlightCacheForTests,
  type HighlightCacheSlot,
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

/** A committed block whose markdown is still streaming. */
function streamingSlot(): HighlightCacheSlot {
  const slot = createHighlightCacheSlot();
  slot.setStreaming(true);
  slot.attach();
  return slot;
}

/** A committed block whose markdown has finished. */
function settledSlot(): HighlightCacheSlot {
  const slot = createHighlightCacheSlot();
  slot.setStreaming(false);
  slot.attach();
  return slot;
}

/** Writes through `slot` under theme "t", lang "ts". */
function write(
  slot: HighlightCacheSlot,
  code: string,
  node: string,
  htmlChars: number,
): void {
  slot.write("t", "ts", code, { node, htmlChars });
}

/** Moves `slot` to code nothing has cached. */
function moveOn(slot: HighlightCacheSlot): void {
  void slot.read("t", "ts", "code nothing has cached");
}

function cached(code: string): unknown {
  return cachedHighlightForTests("t", "ts", code);
}

describe("shiki highlight MRU cache", () => {
  it("returns cached nodes by (theme, lang, code) and misses otherwise", () => {
    const node = "highlighted";
    settledSlot().write("github-dark", "ts", "const a = 1;", {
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
    write(settledSlot(), `${base}// a`, "a", 64);
    write(settledSlot(), `${base}// b`, "b", 64);

    expect(highlightCacheSizeForTests()).toBe(2);
    expect(cached(`${base}// a`)).toBe("a");
    expect(cached(`${base}// b`)).toBe("b");
  });

  it("evicts least-recently-used entries once the retained-byte budget overflows", () => {
    // Two entries fit inside the budget; a third overflows it.
    const third = htmlCharsForBudgetFraction(1 / 3) + 1;
    const first = settledSlot();
    write(first, "code-1", "first", third);
    write(settledSlot(), "code-2", "second", third);

    // A slot reading the oldest entry makes it most-recently-used.
    expect(first.read("t", "ts", "code-1")).toBe("first");

    // The third entry overflows the budget; the LRU entry is now the SECOND.
    write(settledSlot(), "code-3", "third", third);

    expect(cached("code-2")).toBe(undefined);
    expect(cached("code-1")).toBe("first");
    expect(cached("code-3")).toBe("third");
  });

  it("budgets by estimated retained bytes, not by html characters", () => {
    const htmlChars = 1_000;
    write(settledSlot(), "sized", "n", htmlChars);

    // The retained React tree is an order of magnitude above the HTML length;
    // budgeting by the character count is what let the cache grow unbounded.
    expect(highlightCacheBytesForTests()).toBe(
      estimatedHighlightBytes(htmlChars),
    );
    expect(highlightCacheBytesForTests()).toBeGreaterThan(htmlChars);
  });

  it("skips entries larger than the whole budget instead of flushing the cache", () => {
    write(settledSlot(), "small", "kept", 5);
    write(
      settledSlot(),
      "huge",
      "oversized",
      htmlCharsForBudgetFraction(1) + 1,
    );

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached("small")).toBe("kept");
  });

  it("replaces an existing key without double-counting its budget", () => {
    const big = htmlCharsForBudgetFraction(1) - 10;
    write(settledSlot(), "same-code", "v1", big);
    write(settledSlot(), "same-code", "v2", big);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached("same-code")).toBe("v2");
  });
});

describe("highlight cache slot ownership", () => {
  it("removes a streamed prefix when its block reads or writes other code", () => {
    const reader = streamingSlot();
    write(reader, "one", "1", 5);
    moveOn(reader);
    expect(cached("one")).toBe(undefined);

    const writer = streamingSlot();
    write(writer, "a", "a", 5);
    write(writer, "b", "b", 5);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached("a")).toBe(undefined);
    expect(cached("b")).toBe("b");
  });

  it("keeps a streamed prefix two blocks own until the second moves on", () => {
    const a = streamingSlot();
    const b = streamingSlot();
    write(a, "shared", "s", 5);
    write(b, "shared", "s2", 5);

    moveOn(a);
    expect(cached("shared")).toBe("s2");

    moveOn(b);
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("keeps a prefix a reader hit until both blocks have moved on", () => {
    const a = streamingSlot();
    const b = streamingSlot();
    write(a, "shared", "s", 5);
    expect(b.read("t", "ts", "shared")).toBe("s");

    moveOn(a);
    expect(cached("shared")).toBe("s");

    moveOn(b);
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("gives up the previous prefix on a read hit of code another block owns", () => {
    const owner = streamingSlot();
    const reader = streamingSlot();
    write(owner, "final", "f", 5);
    write(reader, "prefix", "p", 5);

    expect(reader.read("t", "ts", "final")).toBe("f");

    expect(cached("prefix")).toBe(undefined);
    expect(cached("final")).toBe("f");
    expect(highlightCacheSizeForTests()).toBe(1);
  });

  it("drops the previous prefix and stores nothing for an over-budget render", () => {
    const slot = streamingSlot();
    write(slot, "small", "small", 5);
    write(slot, "huge", "oversized", htmlCharsForBudgetFraction(1) + 1);

    expect(highlightCacheSizeForTests()).toBe(0);
    expect(highlightCacheBytesForTests()).toBe(0);
  });

  it("keeps one entry when the same code is written again", () => {
    const slot = streamingSlot();
    write(slot, "same", "v1", 5);
    write(slot, "same", "v2", 5);

    expect(highlightCacheSizeForTests()).toBe(1);
    expect(cached("same")).toBe("v2");
    expect(highlightCacheBytesForTests()).toBe(estimatedHighlightBytes(5));
  });

  it("does not let a prefix evicted by the budget and stored again be removed by its old owner", () => {
    const old = streamingSlot();
    write(old, "x", "old", htmlCharsForBudgetFraction(0.6));
    write(streamingSlot(), "y", "y", htmlCharsForBudgetFraction(0.6));
    write(streamingSlot(), "x", "new", htmlCharsForBudgetFraction(0.6));

    moveOn(old);

    expect(cached("x")).toBe("new");
    expect(highlightCacheSizeForTests()).toBe(1);
  });

  it("owns nothing before attach, and what it read once attached", () => {
    const owner = streamingSlot();
    const uncommitted = createHighlightCacheSlot();
    uncommitted.setStreaming(true);
    write(owner, "prefix", "p", 5);
    expect(uncommitted.read("t", "ts", "prefix")).toBe("p");

    moveOn(owner);
    expect(cached("prefix")).toBe(undefined);

    write(owner, "prefix-2", "p2", 5);
    expect(uncommitted.read("t", "ts", "prefix-2")).toBe("p2");
    uncommitted.attach();

    moveOn(owner);
    expect(cached("prefix-2")).toBe("p2");
  });

  it("owns its last shown entry again when detached and attached again", () => {
    const slot = streamingSlot();
    write(slot, "shown", "s", 5);
    slot.detach();
    expect(cached("shown")).toBe("s");

    slot.attach();
    moveOn(slot);

    expect(highlightCacheSizeForTests()).toBe(0);
  });
});

describe("highlight cache settled entries", () => {
  it("keeps finished code when its block shows it under another theme", () => {
    const slot = settledSlot();
    write(slot, "const a = 1;\n", "dark", 5);

    slot.write("light", "ts", "const a = 1;\n", {
      node: "light",
      htmlChars: 5,
    });

    expect(cached("const a = 1;\n")).toBe("dark");
    expect(cachedHighlightForTests("light", "ts", "const a = 1;\n")).toBe(
      "light",
    );
  });

  it("keeps finished code a streaming block read and moved on from", () => {
    write(settledSlot(), "finished\n", "f", 5);
    const streaming = streamingSlot();
    expect(streaming.read("t", "ts", "finished\n")).toBe("f");

    moveOn(streaming);

    expect(cached("finished\n")).toBe("f");
  });

  it("keeps an unmounted finished block's code a streaming block read and moved on from", () => {
    const finished = settledSlot();
    write(finished, "finished\n", "f", 5);
    finished.detach();
    const streaming = streamingSlot();
    expect(streaming.read("t", "ts", "finished\n")).toBe("f");

    moveOn(streaming);

    expect(cached("finished\n")).toBe("f");
  });

  it("keeps a finished block's render under the old theme when a streaming block reads it and moves on", () => {
    const finished = settledSlot();
    finished.write("t1", "ts", "finished\n", { node: "t1", htmlChars: 5 });
    finished.write("t2", "ts", "finished\n", { node: "t2", htmlChars: 5 });
    const streaming = streamingSlot();
    expect(streaming.read("t1", "ts", "finished\n")).toBe("t1");

    moveOn(streaming);

    expect(cachedHighlightForTests("t1", "ts", "finished\n")).toBe("t1");
  });

  it("keeps a settled block's entry for its next mount", () => {
    const first = settledSlot();
    write(first, "settled", "s", 5);
    first.detach();

    const second = settledSlot();
    expect(second.read("t", "ts", "settled")).toBe("s");
  });

  it("replaces finished code when its settled block moves to other code", () => {
    const slot = settledSlot();
    write(slot, "c", "c", 5);
    write(slot, "c2", "c2", 5);

    expect(cached("c")).toBe(undefined);
    expect(cached("c2")).toBe("c2");
  });

  it("replaces an entry when its block's streaming ends and it then moves on", () => {
    const slot = streamingSlot();
    write(slot, "done\n", "d", 5);

    slot.setStreaming(false);
    moveOn(slot);

    expect(cached("done\n")).toBe(undefined);
  });
});

describe("highlight cache orphaned prefixes", () => {
  function orphanPrefix(code: string): void {
    const slot = streamingSlot();
    write(slot, code, "prefix", 5);
    slot.detach();
  }

  it("keeps a streaming block's prefix for its return and owns it again", () => {
    orphanPrefix("const a\n");
    expect(cached("const a\n")).toBe("prefix");

    const returning = streamingSlot();
    expect(returning.read("t", "ts", "const a\n")).toBe("prefix");
    // No longer an orphan: it goes with its owner.
    moveOn(returning);
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("does not orphan an entry a settled block showed", () => {
    const settled = settledSlot();
    write(settled, "const a\n", "finished", 5);
    settled.detach();

    void streamingSlot().read("t", "ts", "const a = 1;\n");

    expect(cached("const a\n")).toBe("finished");
  });

  it("drops a prefix when a slot misses on code that extends it", () => {
    orphanPrefix("const a\n");
    expect(streamingSlot().read("t", "ts", "const a\nconst b\n")).toBe(
      undefined,
    );
    expect(highlightCacheSizeForTests()).toBe(0);
  });

  it("drops a mid-line cut when code that extends it past the cut is missed or written", () => {
    orphanPrefix("const a\n");
    void streamingSlot().read("t", "ts", "const a = 1;\n");
    expect(highlightCacheSizeForTests()).toBe(0);

    orphanPrefix("const a\n");
    write(streamingSlot(), "const a = 1;\n", "longer", 5);
    expect(cached("const a\n")).toBe(undefined);
    expect(cached("const a = 1;\n")).toBe("longer");
  });

  it("keeps a prefix when a slot hits code that extends it", () => {
    write(settledSlot(), "const a = 1;\n", "finished", 5);
    orphanPrefix("const a\n");

    expect(streamingSlot().read("t", "ts", "const a = 1;\n")).toBe("finished");

    expect(cached("const a\n")).toBe("prefix");
  });

  it("keeps a prefix for code in another lang or theme that merely starts the same", () => {
    orphanPrefix("const a\n");
    streamingSlot().write("t", "js", "const a = 1;\n", {
      node: "js",
      htmlChars: 5,
    });
    streamingSlot().write("other-theme", "ts", "const a = 1;\n", {
      node: "themed",
      htmlChars: 5,
    });

    expect(cached("const a\n")).toBe("prefix");
  });

  it("keeps only the newest 64 orphaned prefixes", () => {
    const codes = Array.from(
      { length: 65 },
      (_, i) => `block-${String(i).padStart(3, "0")}`,
    );
    for (const code of codes) orphanPrefix(code);

    expect(highlightCacheSizeForTests()).toBe(64);
    expect(cached(codes[0])).toBe(undefined);
    expect(cached(codes[1])).toBe("prefix");
    expect(cached(codes[64])).toBe("prefix");
  });
});
