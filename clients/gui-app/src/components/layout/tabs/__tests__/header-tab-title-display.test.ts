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
