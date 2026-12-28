import { describe, expect, it } from "vitest";
import { headerTabTitleForAvailableWidth } from "../header-tab-title-display";

const measureText = (text: string): number => text.length;

describe("headerTabTitleForAvailableWidth", () => {
  it("preserves differing endings when a shared prefix would hide them", () => {
    const titles = [
      "Quarterly report-europe.pdf",
      "Quarterly report-america.pdf",
    ];
    const result = headerTabTitleForAvailableWidth(titles, 12, measureText);

    expect(result).toHaveLength(2);
    expect(result[0]?.endsWith("europe.pdf")).toBe(true);
    expect(result[1]?.endsWith("america.pdf")).toBe(true);
    expect(result.every((title) => measureText(title) <= 12)).toBe(true);
  });

  it("leaves titles alone when their normal truncation already distinguishes them", () => {
    const titles = ["report-europe.pdf", "report-america.pdf"];

    expect(headerTabTitleForAvailableWidth(titles, 12, measureText)).toEqual(
      titles,
    );
  });

  it("leaves titles unchanged when they fit", () => {
    const titles = ["report-europe.pdf", "report-america.pdf"];

    expect(headerTabTitleForAvailableWidth(titles, 32, measureText)).toEqual(
      titles,
    );
  });

  it("keeps differing endings ahead of a long shared tail when clipped", () => {
    const titles = [
      "Quarterly release report Europe-2026-approved.pdf",
      "Quarterly release report America-2026-approved.pdf",
    ];
    const result = headerTabTitleForAvailableWidth(titles, 14, measureText);

    expect(result[0]).toContain("Europe");
    expect(result[1]).toContain("America");
    expect(new Set(result).size).toBe(2);
    expect(result.every((title) => measureText(title) <= 14)).toBe(true);
  });

  it("does not disambiguate exact duplicate titles", () => {
    const titles = [
      "Quarterly report-europe.pdf",
      "Quarterly report-europe.pdf",
    ];

    expect(headerTabTitleForAvailableWidth(titles, 12, measureText)).toEqual(
      titles,
    );
  });
});
