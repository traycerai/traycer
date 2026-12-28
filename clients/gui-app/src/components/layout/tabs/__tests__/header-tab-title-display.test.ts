import { describe, expect, it } from "vitest";
import { distinctTabEndings } from "../header-tab-title-display";

const neverClipped = (_title: string, _offset: number): boolean => false;
const clippedAfter =
  (limit: number) =>
  (title: string, offset: number): boolean =>
    offset >= limit && offset < title.length;

describe("distinctTabEndings", () => {
  it("returns distinguishing endings when a shared prefix is clipped", () => {
    const titles = [
      "Quarterly report-europe.pdf",
      "Quarterly report-america.pdf",
    ];

    expect(distinctTabEndings(titles, clippedAfter(12))).toEqual(
      new Map([
        [titles[0], "europe.pdf"],
        [titles[1], "america.pdf"],
      ]),
    );
  });

  it("does not add endings when the ordinary clipped prefixes already differ", () => {
    const titles = ["report-europe.pdf", "report-america.pdf"];

    expect(distinctTabEndings(titles, clippedAfter(12))).toEqual(new Map());
  });

  it("does not add endings when titles are not clipped", () => {
    const titles = ["report-europe.pdf", "report-america.pdf"];

    expect(distinctTabEndings(titles, neverClipped)).toEqual(new Map());
  });

  it("leaves exact duplicate titles unchanged", () => {
    const titles = [
      "Quarterly report-europe.pdf",
      "Quarterly report-europe.pdf",
    ];

    expect(distinctTabEndings(titles, clippedAfter(12))).toEqual(new Map());
  });

  it("only adds suffixes for colliding members among multiple tabs", () => {
    const titles = [
      "Quarterly report-europe.pdf",
      "Quarterly report-america.pdf",
      "Daily notes.txt",
      "Budget 2026.xlsx",
    ];

    expect(distinctTabEndings(titles, clippedAfter(12))).toEqual(
      new Map([
        [titles[0], "europe.pdf"],
        [titles[1], "america.pdf"],
      ]),
    );
  });

  it("keeps the differing word before a long shared suffix", () => {
    const titles = [
      "Quarterly release report Europe-2026-approved.pdf",
      "Quarterly release report America-2026-approved.pdf",
    ];

    expect(distinctTabEndings(titles, clippedAfter(14))).toEqual(
      new Map([
        [titles[0], "Europe-2026-approved.pdf"],
        [titles[1], "America-2026-approved.pdf"],
      ]),
    );
  });

  it("preserves a complete emoji in a distinguishing ending", () => {
    const titles = ["Quarterly 🌍 report.pdf", "Quarterly 🌎 report.pdf"];

    expect(distinctTabEndings(titles, clippedAfter(10))).toEqual(
      new Map([
        [titles[0], "🌍 report.pdf"],
        [titles[1], "🌎 report.pdf"],
      ]),
    );
  });
});
describe("distinctTabEndings across measured widths", () => {
  const pairs = [
    [
      "Investigate slow deployment in the production environment 1",
      "Investigate slow deployment in the production environment 11",
    ],
    ["Quarterly report-europe.pdf", "Quarterly report-america.pdf"],
    ["release-europe.tar.gz", "release-america.tar.gz"],
    ["notes-2025-final.txt", "notes-2025-draft.txt"],
    ["summary.v1.json", "summary.v2.json"],
    ["build-2026-approved.log", "build-2026-rejected.log"],
    ["task 8: compile package", "task 11: compile package"],
    ["draft-final.md", "draft-review.md"],
    [
      "Monthly engineering review for Q1.pdf",
      "Monthly engineering review for Q2.pdf",
    ],
    ["Documentation thread Asia", "Documentation thread Europe"],
    ...[
      "Weekly report ",
      "Review the latest production deployment for ",
      "Log-",
    ].flatMap((prefix) =>
      ["", ".md", ".2026.pdf", "-long-shared-ending.log"].flatMap((tail) => [
        [prefix + "1" + tail, prefix + "11" + tail] as const,
        [prefix + "11" + tail, prefix + "12" + tail] as const,
        [prefix + "Europe" + tail, prefix + "America" + tail] as const,
        [prefix + "Alpha" + tail, prefix + "Alphabet" + tail] as const,
      ]),
    ),
  ] as const;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const parts = new Map<string, string[]>();
  function graphemes(text: string) {
    const cached = parts.get(text);
    if (cached) return cached;
    const split = Array.from(segmenter.segment(text), (part) => part.segment);
    parts.set(text, split);
    return split;
  }
  const widthOf = (text: string): number =>
    graphemes(text).reduce((width, part) => {
      if (part === "…") return width + 9;
      if (/\s/u.test(part)) return width + 5;
      if (/^[il.,]$/u.test(part)) return width + 4;
      if (/^[MW]$/u.test(part)) return width + 11;
      return width + 8;
    }, 0);
  const leadingLabel = (title: string, width: number): string => {
    if (widthOf(title) <= width) return title;
    let left = width - widthOf("…");
    let visible = "";
    for (const part of graphemes(title)) {
      left -= widthOf(part);
      if (left < 0) break;
      visible += part;
    }
    return visible + "…";
  };

  it("keeps rendered labels distinct at every pixel width from 80 through 260", () => {
    for (let width = 80; width <= 260; width += 1) {
      for (const [left, right] of pairs) {
        const titles = [left, right];
        const clippedAt = (title: string, offset: number): boolean => {
          if (widthOf(title) <= width) return false;
          return widthOf(`${title.slice(0, offset)}…`) > width;
        };
        const suffixes = distinctTabEndings(titles, clippedAt);
        const visible = (title: string): string => {
          const suffix = suffixes.get(title);
          return suffix === undefined
            ? leadingLabel(title, width)
            : leadingLabel(suffix, width * 0.7);
        };

        expect(visible(left), `${width}px: ${left} / ${right}`).not.toBe(
          visible(right),
        );
      }
    }
  });
});
