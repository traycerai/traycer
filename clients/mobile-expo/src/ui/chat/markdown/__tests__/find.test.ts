import { describe, expect, it } from "vitest";
import { foundPieces, markFound, type Piece } from "../find";
import { BOLD, FOUND, type Inline } from "../types";
import { plain, words } from "./build";

function piece(text: string, found: boolean): Piece {
  return { text, found };
}

const anyCase = (query: string) => ({ query, matchCase: false });

function joined(cut: readonly (readonly Piece[])[] | null) {
  return cut?.map((pieces) => pieces.map((part) => part.text).join(""));
}

describe("foundPieces", () => {
  it("cuts one text around a match, whatever its case", () => {
    expect(foundPieces(["a Pear tree"], anyCase("pear"))).toEqual([
      [piece("a ", false), piece("Pear", true), piece(" tree", false)],
    ]);
  });

  it("marks only the same case when asked to", () => {
    const search = { query: "pear", matchCase: true };
    expect(foundPieces(["Pear, pear"], search)).toEqual([
      [piece("Pear, ", false), piece("pear", true)],
    ]);
  });

  it("follows a match that runs over two texts", () => {
    const texts = ["green pe", "ar now"];
    const cut = foundPieces(texts, anyCase("pear"));

    expect(cut).toEqual([
      [piece("green ", false), piece("pe", true)],
      [piece("ar", true), piece(" now", false)],
    ]);
    expect(joined(cut)).toEqual(texts);
  });

  it("marks every match, including neighbours", () => {
    const texts = ["abab", " x ab"];
    const cut = foundPieces(texts, anyCase("ab"));

    expect(cut).toEqual([
      [piece("ab", true), piece("ab", true)],
      [piece(" x ", false), piece("ab", true)],
    ]);
    expect(joined(cut)).toEqual(texts);
  });

  it.each(["kiwi", "", "   "])("finds nothing for %j", (query) => {
    expect(foundPieces(["a pear"], anyCase(query))).toBeNull();
  });
});

describe("markFound", () => {
  it("keeps every character and each piece's own style", () => {
    const inlines: readonly Inline[] = [
      plain("big "),
      words("pe", BOLD, null),
      words("ar tree", 0, "https://example.com"),
      plain(" end"),
    ];

    expect(markFound(inlines, anyCase("pear"))).toEqual([
      plain("big "),
      words("pe", BOLD | FOUND, null),
      words("ar", FOUND, "https://example.com"),
      words(" tree", 0, "https://example.com"),
      plain(" end"),
    ]);
  });

  it("marks a mention as a whole", () => {
    const mention: Inline = {
      kind: "mention",
      mention: { kind: "task", taskId: "task-1" },
      text: "Pear work",
      marks: 0,
    };

    expect(markFound([mention], anyCase("pear"))).toEqual([
      { ...mention, marks: FOUND },
    ]);
  });
});
