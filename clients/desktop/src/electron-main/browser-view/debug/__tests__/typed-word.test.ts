import { describe, expect, it } from "vitest";
import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import { FIELD_SAMPLE } from "../../manager/__tests__/input-event-fixtures";
import { TypedWord, type TypedKey } from "../typed-word";

/** A word put on the page by Chromium's command: a composition. */
function composed(text: string): TypedWord {
  const word = new TypedWord();
  word.replace(text, "caret", true, false);
  return word;
}

/** A word typed as keys while a load ran: plain text to the page. */
function typedAsLetters(text: string): TypedWord {
  const word = new TypedWord();
  word.replace(text, "caret", true, true);
  return word;
}

/** The keys as `Backspace` and the letters typed. */
function named(keys: readonly TypedKey[] | "command" | null) {
  if (keys === null || keys === "command") return keys;
  return keys.flatMap((key) => {
    if (key.type === "keyUp") return [];
    return [String(key.type === "char" ? key.text : key.key)];
  });
}

/** A field that holds `text` with the caret behind it. */
function field(
  text: string,
  composingStart: number | null,
): BrowserFieldReaderSample {
  return {
    ...FIELD_SAMPLE,
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
    composingStart,
    composingEnd: composingStart === null ? null : text.length,
  };
}

describe("TypedWord", () => {
  it("refuses a text over what was typed while a composition stands", () => {
    expect(
      composed("n").replace("m", { typedOver: "n" }, false, true),
    ).toBeNull();
  });

  it.each([
    { loading: true, result: null },
    { loading: false, result: "command" },
  ])(
    "gives $result for an open word it does not know, loading: $loading",
    ({ loading, result }) => {
      expect(new TypedWord().replace("a", "open word", true, loading)).toBe(
        result,
      );
    },
  );

  it("takes a composition back and types it again with a text for the caret during a load", () => {
    expect(named(composed("ni").replace("x", "caret", false, true))).toEqual([
      "Backspace",
      "Backspace",
      "n",
      "i",
      "x",
    ]);
  });

  it.each([
    { word: "ab", text: "x ab", start: 2 },
    { word: "a b", text: "x a\u00a0b", start: 2 },
  ])("shows '$word' typed as letters as open", ({ word, text, start }) => {
    expect(typedAsLetters(word).shownOpen(field(text, null))).toEqual(
      field(text, start),
    );
  });

  it("does not show a word typed as letters as open once it may have ended", () => {
    const word = typedAsLetters("ab");

    word.touched();

    expect(word.shownOpen(field("ab", null))).toEqual(field("ab", null));
  });

  it.each([
    {
      what: "after keys took it back",
      then: (_word: TypedWord) => undefined,
      start: null,
    },
    {
      what: "once the next composition is sent",
      then: (word: TypedWord) => {
        word.replace("m", "caret", true, false);
        word.over();
      },
      start: 0,
    },
    {
      what: "once another page is there",
      then: (word: TypedWord) => word.pageGone(),
      start: 0,
    },
  ])("shows the composition of a page $what from $start", ({ then, start }) => {
    const word = composed("n");
    word.replace("", "open word", false, true);

    then(word);

    expect(word.shownOpen(field("n", 0)).composingStart).toBe(start);
  });

  it("ends a composition at a report of none only once a report has shown it", () => {
    const word = composed("n");

    word.reported(false);
    expect(word.placeForPlainText()).toBe("open word");
    word.reported(true);
    word.reported(false);

    expect(word.placeForPlainText()).toBe("caret");
  });

  it("ends a composition at once at an answer of none", () => {
    const word = composed("n");

    word.answered(false);

    expect(word.placeForPlainText()).toBe("caret");
  });

  it.each([
    { what: "a composition", word: () => composed("n") },
    { what: "letters", word: () => typedAsLetters("n") },
  ])("has plain text take the place of $what left open", ({ word }) => {
    expect(word().placeForPlainText()).toBe("open word");
  });

  it("leaves letters that may have ended where they are", () => {
    const word = typedAsLetters("ni");
    word.touched();

    const place = word.placeForPlainText();

    expect(named(word.replace("x", place, false, true))).toEqual(["x"]);
  });
});
