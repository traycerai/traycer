/**
 * `ShadowDocumentFindEngine`'s search/paint contract (shadow-document-find.ts): a match may span
 * multiple text nodes (Word runs split a paragraph at every formatting
 * boundary), so the engine flattens each block's text into one string before
 * searching it. Two adjacent blocks (a `<p>`, a table cell) must never read
 * as touching text - the flattened haystack joins blocks with `\n`, so a
 * query can never match across a paragraph boundary. Painting goes through
 * the CSS Custom Highlight API, which jsdom does not implement; `CSS` and
 * `Highlight` are stubbed globally for this file and restored after every
 * test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShadowDocumentFindEngine } from "../shadow-document-find";

class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }

  add(range: Range): void {
    this.ranges.push(range);
  }
}

function installHighlightApi(): Map<string, FakeHighlight> {
  const registry = new Map<string, FakeHighlight>();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal("Highlight", FakeHighlight);
  return registry;
}

describe("shadow-document-find", () => {
  let registry: Map<string, FakeHighlight>;

  beforeEach(() => {
    registry = installHighlightApi();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("search", () => {
    it("finds a match that spans two runs within the same paragraph", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p><span>Hel</span><span>lo world</span></p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("hello world", false)).toBe(1);
      expect(engine.result()).toEqual({ current: 1, total: 1 });
    });

    it("matches case-insensitively", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>Hello World</p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("HELLO world", false)).toBe(1);
    });

    it("never matches across a paragraph boundary", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>hello</p><p>world</p>";
      const engine = new ShadowDocumentFindEngine(root);

      // The flattened text is "hello\nworld" - a phrase spanning the
      // boundary is absent even though the two words look adjacent.
      expect(engine.search("lo wo", false)).toBe(0);
      expect(engine.search("hello", false)).toBe(1);
      expect(engine.search("world", false)).toBe(1);
    });

    it("separates table cells the same way it separates paragraphs", () => {
      const root = document.createElement("div");
      root.innerHTML = "<table><tr><td>alpha</td><td>beta</td></tr></table>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("alphabeta", false)).toBe(0);
      expect(engine.search("alpha", false)).toBe(1);
    });

    it("inserts a boundary between non-block text and a following paragraph", () => {
      const root = document.createElement("div");
      root.innerHTML = "<div>Chart</div><p>Revenue</p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("ChartRevenue", false)).toBe(0);
      expect(engine.search("Chart", false)).toBe(1);
      expect(engine.search("Revenue", false)).toBe(1);
    });

    it("returns 0 and paints nothing for an empty query", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>hello world</p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("", false)).toBe(0);
      expect(engine.result()).toBeNull();
      expect(registry.size).toBe(0);
    });

    it("finds every occurrence across the document", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>cat and cat</p><p>cat again</p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("cat", false)).toBe(3);
      expect(engine.result()).toEqual({ current: 1, total: 3 });
    });

    it("maps a match after an expanding lowercase character to original offsets", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>İstanbul report</p>";
      const engine = new ShadowDocumentFindEngine(root);

      expect(engine.search("report", false)).toBe(1);

      const active = [...registry.values()].find(
        (highlight) => highlight.ranges.length === 1,
      );
      const range = active?.ranges[0];
      expect(range).toBeDefined();
      expect(range?.startOffset).toBe(9);
      expect(range?.endOffset).toBe(15);
      expect(range?.cloneContents().textContent).toBe("report");
    });
  });

  it("keeps split-run search intact when two viewers own separate shadow roots", () => {
    const hostA = document.createElement("div");
    const hostB = document.createElement("div");
    const shadowA = hostA.attachShadow({ mode: "open" });
    const shadowB = hostB.attachShadow({ mode: "open" });
    const rootA = document.createElement("div");
    const rootB = document.createElement("div");
    rootA.innerHTML = "<p><span>Hel</span><span>lo report</span></p>";
    rootB.innerHTML = "<p><span>Go</span><span>odbye world</span></p>";
    shadowA.append(rootA);
    shadowB.append(rootB);
    document.body.append(hostA, hostB);

    const engineA = new ShadowDocumentFindEngine(rootA);
    const engineB = new ShadowDocumentFindEngine(rootB);
    expect(engineA.search("hello report", false)).toBe(1);
    expect(engineB.search("goodbye world", false)).toBe(1);
    const bHighlights = [...registry.values()].filter((highlight) =>
      highlight.ranges.every(
        (range) => range.startContainer.getRootNode() === shadowB,
      ),
    );
    expect(bHighlights.length).toBeGreaterThan(0);

    engineA.dispose();

    expect(
      [...registry.values()].some((highlight) =>
        highlight.ranges.some(
          (range) => range.startContainer.getRootNode() === shadowB,
        ),
      ),
    ).toBe(true);
    expect(
      [...registry.values()].some((highlight) =>
        highlight.ranges.some(
          (range) => range.startContainer.getRootNode() === shadowA,
        ),
      ),
    ).toBe(false);
    engineB.dispose();
    expect(registry.size).toBe(0);
  });

  describe("painting", () => {
    it("paints only the active highlight when there is a single match", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>hello world</p>";
      const engine = new ShadowDocumentFindEngine(root);

      engine.search("hello", false);

      expect(registry.size).toBe(1);
      const [highlight] = [...registry.values()];
      expect(highlight.ranges).toHaveLength(1);
    });

    it("splits matches between the match and active highlights when there are several", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>cat and cat and cat</p>";
      const engine = new ShadowDocumentFindEngine(root);

      engine.search("cat", false);

      expect(registry.size).toBe(2);
      const totalRanges = [...registry.values()].reduce(
        (sum, highlight) => sum + highlight.ranges.length,
        0,
      );
      expect(totalRanges).toBe(3);
    });

    it("clears every highlight on dispose", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>hello world</p>";
      const engine = new ShadowDocumentFindEngine(root);

      engine.search("hello", false);
      expect(registry.size).toBeGreaterThan(0);

      engine.dispose();
      expect(registry.size).toBe(0);
      expect(engine.result()).toBeNull();
    });
  });

  describe("next / previous", () => {
    it("cycles forward and wraps around", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>cat and cat and cat</p>";
      const engine = new ShadowDocumentFindEngine(root);
      engine.search("cat", false);

      expect(engine.result()).toEqual({ current: 1, total: 3 });
      engine.next();
      expect(engine.result()).toEqual({ current: 2, total: 3 });
      engine.next();
      expect(engine.result()).toEqual({ current: 3, total: 3 });
      engine.next();
      expect(engine.result()).toEqual({ current: 1, total: 3 });
    });

    it("cycles backward and wraps around", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>cat and cat and cat</p>";
      const engine = new ShadowDocumentFindEngine(root);
      engine.search("cat", false);

      engine.previous();
      expect(engine.result()).toEqual({ current: 3, total: 3 });
    });

    it("is a no-op with no matches", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>hello world</p>";
      const engine = new ShadowDocumentFindEngine(root);
      engine.search("nothing to find here", false);

      engine.next();
      engine.previous();
      expect(engine.result()).toBeNull();
    });
  });

  describe("scrollActiveIntoView", () => {
    it("scrolls the active match's element into view, centered", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>alpha bravo charlie</p>";
      const engine = new ShadowDocumentFindEngine(root);
      engine.search("bravo", false);

      const scrollSpy = vi
        .spyOn(Element.prototype, "scrollIntoView")
        .mockImplementation(() => undefined);

      engine.scrollActiveIntoView();

      expect(scrollSpy).toHaveBeenCalledWith({
        block: "center",
        inline: "nearest",
      });
      scrollSpy.mockRestore();
    });

    it("does nothing with no active match", () => {
      const root = document.createElement("div");
      root.innerHTML = "<p>alpha bravo charlie</p>";
      const engine = new ShadowDocumentFindEngine(root);
      engine.search("nothing to find", false);

      const scrollSpy = vi
        .spyOn(Element.prototype, "scrollIntoView")
        .mockImplementation(() => undefined);

      engine.scrollActiveIntoView();

      expect(scrollSpy).not.toHaveBeenCalled();
      scrollSpy.mockRestore();
    });
  });
});
