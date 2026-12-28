import { describe, expect, it } from "vitest";
import { distinctTabEndings } from "../header-tab-title-display";

const neverClipped = (title: string) => title;
const clippedAfter =
  (limit: number) => (title: string, ending: string | null) =>
    ending ?? title.slice(0, limit);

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

  it("keeps both endings when the active weight hides another letter", () => {
    const names = [
      "Review customer onboarding for Europe",
      "Review customer onboarding for America",
    ];
    const endings = distinctTabEndings(
      names,
      (title, ending) =>
        ending ?? (title === names[0] ? "Review cust…" : "Review custo…"),
    );
    expect(names.map((title) => endings.get(title))).toEqual([
      "Europe",
      "America",
    ]);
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

  it("keeps visible labels distinct across groups of two through six tabs at every width from 80 through 260", () => {
    const longPrefix =
      "Investigate slow deployment in the production environment ";
    const groups = [
      ...pairs,
      [`${longPrefix}1`, `${longPrefix}10`, `${longPrefix}11`],
      ...["Sprint ", "International launch staging ", "Release "].flatMap(
        (stem) =>
          Array.from({ length: 5 }, (_, i) =>
            ["1", "10", "11", "101", "110", "111"]
              .slice(0, i + 2)
              .map((value) => longPrefix + stem + value),
          ),
      ),

      [
        `${longPrefix}Quarterly report Europe-2026-approved.pdf`,
        `${longPrefix}Quarterly report Europe-2026-rejected.pdf`,
      ],
      [
        `${longPrefix}1`,
        `${longPrefix}Europe staging 1`,
        `${longPrefix}Europe staging 2`,
      ],
      [
        `${longPrefix}report Europe.pdf`,
        `${longPrefix}report America.pdf`,
        `${longPrefix}report Asia.pdf`,
        `${longPrefix}report Africa.pdf`,
      ],
      [
        `${longPrefix}Asia`,
        `${longPrefix}Europe operations staging 1`,
        `${longPrefix}Europe operations staging 2`,
        `${longPrefix}USA`,
      ],
      [
        `${longPrefix}Asia operations staging 1`,
        `${longPrefix}Asia operations staging 2`,
        `${longPrefix}Europe operations staging 1`,
        `${longPrefix}Europe operations staging 2`,
        `${longPrefix}USA`,
      ],
      [
        `${longPrefix}🧪 Europe staging 1`,
        `${longPrefix}🧪 Europe staging 2`,
        `${longPrefix}🧫 Europe staging 1`,
        `${longPrefix}café staging 1`,
        `${longPrefix}cafe\u0301 staging 2`,
        `${longPrefix}USA staging 1`,
      ],
    ] as const;
    for (let width = 80; width <= 260; width += 1) {
      for (const group of groups) {
        for (const titles of [group, group.toReversed()]) {
          const endings = distinctTabEndings(titles, (title, ending) =>
            leadingLabel(
              ending ?? title,
              ending === null ? width : width * 0.7,
            ),
          );
          const visibleLabels = titles.map((title) => {
            const ending = endings.get(title);
            return (
              ending === undefined
                ? leadingLabel(title, width)
                : leadingLabel(ending, width * 0.7)
            ).normalize();
          });
          expect(
            new Set(visibleLabels).size,
            `${width}px: ${titles.join(" / ")}`,
          ).toBe(titles.length);
        }
      }
    }
  });
});
