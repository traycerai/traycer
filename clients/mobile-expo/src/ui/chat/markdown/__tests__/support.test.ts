import { describe, expect, it } from "vitest";
import { TextCache } from "../cache";
import { columnEms, textEms } from "../columns";
import { highlightLines, languageFor } from "../highlight";
import type { Cell, Table } from "../types";

function cell(text: string): Cell {
  return { text, blocks: [] };
}

function column(text: string): Table {
  return { align: [null], head: [cell("h")], rows: [[cell(text)]] };
}

describe("column widths", () => {
  it("weighs narrow, ordinary, capital and wide letters", () => {
    expect(textEms("il")).toBeCloseTo(0.6);
    expect(textEms("ab")).toBeCloseTo(1.12);
    expect(textEms("AB")).toBeCloseTo(1.36);
    expect(textEms("mW")).toBeCloseTo(1.76);
    expect(textEms("漢😀")).toBeCloseTo(2.1);
  });

  it("is never narrower than the minimum", () => {
    expect(columnEms(column("a"))).toEqual([3]);
  });

  it("fits the longest cell", () => {
    expect(columnEms(column("a".repeat(10)))[0]).toBeCloseTo(6.048);
  });

  it("wraps a long sentence at the comfortable measure", () => {
    expect(columnEms(column("word ".repeat(20)))).toEqual([15]);
  });

  it("widens for a long word, up to a limit", () => {
    expect(columnEms(column("a".repeat(30)))[0]).toBeCloseTo(18.144);
    expect(columnEms(column("a".repeat(60)))).toEqual([22]);
  });
});

describe("code lines", () => {
  it.each([null, "no-such-language"])(
    "splits code in language %s into its lines",
    (language) => {
      const code = "first\n\n  third\n";
      const lines = highlightLines(code, language);

      expect(lines).toEqual([
        [{ text: "first", scope: null }],
        [],
        [{ text: "  third", scope: null }],
        [],
      ]);
      expect(
        lines
          .map((spans) => spans.map((span) => span.text).join(""))
          .join("\n"),
      ).toBe(code);
    },
  );

  it("keeps every line of highlighted code, and scopes that span lines", () => {
    const code = "const a = 1;\n/* over\ntwo */\n";
    const lines = highlightLines(code, "js");

    expect(
      lines.map((spans) => spans.map((span) => span.text).join("")).join("\n"),
    ).toBe(code);
    expect(lines[0][0]).toEqual({ text: "const", scope: "keyword" });
    expect(lines.slice(1)).toEqual([
      [{ text: "/* over", scope: "comment" }],
      [{ text: "two */", scope: "comment" }],
      [],
    ]);
  });

  it("picks a grammar from a file name or path", () => {
    expect(
      [
        "src/app.ts",
        "C:\\work\\Dockerfile",
        "lib/view.mm",
        "settings.toml",
        "notes.unknown",
        "LICENSE",
      ].map(languageFor),
    ).toEqual(["ts", "dockerfile", "cpp", "ini", null, null]);
  });
});

describe("text cache", () => {
  it("drops the least recently used entry when over budget", () => {
    const cache = new TextCache<number>(140);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.get("a");
    cache.set("c", 3);

    expect(["a", "b", "c"].map((key) => cache.get(key))).toEqual([
      1,
      undefined,
      3,
    ]);
  });

  it("does not keep an entry larger than the whole budget", () => {
    const cache = new TextCache<number>(70);
    cache.set("a", 1);
    cache.set("a long key", 2);

    expect(cache.get("a long key")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
  });
});
