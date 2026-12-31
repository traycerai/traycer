import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { HtmlSource } from "../html-source";
import { locatePassage } from "../passage";
import { pageText } from "../page-text";
import {
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  shownText,
  textDigest,
  type Passage,
  type PassageWords,
} from "../passages";
import { stampPositions } from "../source";

const locate = (page: string, passage: Passage) =>
  locatePassage(new HtmlSource(page), passage);

/** The one place of a passage in a page's file, as `wordsAre` reads it. */
function find(html: string, passage: Passage, wordsAre: PassageWords) {
  const pieces = pageText(new HtmlSource(html).document);
  const found = passageFinder(pieces, SEARCHED_PAGE_MAX_CHARS)(
    passage,
    wordsAre,
  );
  return (
    found && {
      offset: found.start.piece.node.range.start + found.start.at,
      passage: {
        quote: passage.quote,
        before: found.before,
        after: found.after,
      },
    }
  );
}

describe("finding a passage in a page", () => {
  it.each([
    {
      what: "entities",
      page: "<p>Fish &amp; chips</p>",
      quote: "Fish & chips",
      from: "Fish",
    },
    {
      what: "inline tags inside the quote",
      page: "<p>the <b>new</b> flow</p>",
      quote: "the new flow",
      from: "the",
    },
    {
      what: "a quote over two blocks",
      page: "<main><h2>Launch</h2><p>in May</p></main>",
      quote: "Launch\nin May",
      from: "Launch",
    },
    {
      what: "upper case that a style gave",
      page: "<p>Straße</p>",
      quote: "STRASSE",
      from: "Straße",
    },
    {
      what: "soft hyphens and line breaks in the file",
      page: "<p>co\u00ADoper\nate\n  now</p>",
      quote: "cooper ate now",
      from: "co\u00AD",
    },
  ])("finds a quote past $what", ({ page, quote, from }) => {
    expect(find(page, { quote, before: "", after: "" }, "told")?.offset).toBe(
      page.indexOf(from),
    );
  });

  it("starts in the inline tag that a quote starts in", () => {
    const page = "<p>Ship the <b>new</b> flow</p>";

    expect(
      find(page, { quote: "new flow", before: "Ship the ", after: "" }, "told"),
    ).toEqual({
      offset: page.indexOf("new"),
      passage: { quote: "new flow", before: "Ship the ", after: "" },
    });
  });

  it.each([
    { quote: "now here", page: "<p>nowhere</p>" },
    { quote: "now here", page: "<p><b>now</b>here</p>" },
    { quote: "nowhere", page: "<p>now</p><p>here</p>" },
  ])("does not find $quote in $page", ({ quote, page }) => {
    expect(find(page, { quote, before: "", after: "" }, "told")).toBeNull();
  });

  it.each(["<p>now</p><p>here</p>", "<p>now<br>here</p>"])(
    "finds two words where a line ends between them: %s",
    (page) => {
      expect(
        find(page, { quote: "now here", before: "", after: "" }, "told"),
      ).not.toBeNull();
    },
  );

  it("finds sides a browser told without the space where a line ends", () => {
    const page = "<p>One</p><p>Two</p><p>Order now</p><p>Three</p><p>Four</p>";

    const told = {
      quote: "Order now",
      before: "OneTwo",
      after: "ThreeFour",
    };

    expect(find(page, told, "told")?.passage).toEqual({
      quote: "Order now",
      before: "One Two ",
      after: " Three Four",
    });
    expect(find(page, told, "edited")).toBeNull();
  });

  it.each([
    { where: "inside a line", page: "<p>Order now today</p>", found: false },
    {
      where: "where a line ends",
      page: "<p>Order</p><p>now</p><p>today</p>",
      found: true,
    },
  ])(
    "takes a side told without its space $where: $found",
    ({ page, found }) => {
      const told = { quote: "now", before: "Order", after: "today" };

      expect(find(page, told, "told") !== null).toBe(found);
    },
  );

  const ONLINE = "<p>Everyone is online today.</p>";
  const readings = [
    {
      as: "told",
      read: (passage: Passage) => find(ONLINE, passage, "told"),
    },
    { as: "located", read: (passage: Passage) => locate(ONLINE, passage) },
  ];

  it.each(readings)(
    "does not find a word that had a space before it inside another, $as",
    ({ read }) => {
      const onLine = {
        quote: "line",
        before: "Everyone is on ",
        after: " today.",
      };

      expect(read(onLine)).toBeNull();
    },
  );

  it.each(readings)(
    "finds a quote that was part of a word, $as",
    ({ read }) => {
      const part = {
        quote: "line",
        before: "Everyone is on",
        after: " today.",
      };

      expect(read(part)?.offset).toBe(ONLINE.indexOf("line"));
    },
  );

  it("answers with at most 64 letters of the words on each side", () => {
    const side = "abcdefghij ".repeat(10);

    const found = find(
      `<p>${side}Order ${side}</p>`,
      { quote: "Order", before: side, after: ` ${side}` },
      "told",
    );

    expect(found?.passage.before.replaceAll(" ", "")).toHaveLength(64);
    expect(found?.passage.after.replaceAll(" ", "")).toHaveLength(64);
  });

  const TWICE =
    "<p>Buy it. Order now to save.</p><p>Buy it. Order now to wait.</p>";

  it("tells a quote that is there twice by the side that differs", () => {
    expect(
      find(
        TWICE,
        { quote: "Order now", before: "Buy it. ", after: " to wait." },
        "told",
      )?.offset,
    ).toBe(TWICE.lastIndexOf("Order"));
  });

  it("finds no place for the same passage twice", () => {
    expect(
      find(
        "<p>Buy. Order now. Bye.</p>".repeat(2),
        { quote: "Order now", before: "Buy. ", after: ". Bye." },
        "told",
      ),
    ).toBeNull();
  });

  const ONCE = "<p>Buy. Order now. Bye.</p>";

  it.each([
    { side: "before", quote: "Order now", before: "", after: ". Bye." },
    { side: "after", quote: "Order now", before: "Buy. ", after: "" },
  ])(
    "takes an empty side $side only at that end of the page",
    ({ quote, before, after }) => {
      expect(find(ONCE, { quote, before, after }, "told")).toBeNull();
      expect(
        find("<p>Order now</p>", { quote, before: "", after: "" }, "told"),
      ).not.toBeNull();
    },
  );

  it.each([
    { what: "only part of the quote on the page", quote: "Ship tomorrow" },
    { what: "an empty quote", quote: "" },
    { what: "a quote of white space", quote: " \n " },
  ])("finds no place for $what", ({ quote }) => {
    expect(
      locate("<p>Ship today</p>", { quote, before: "Ship", after: "today" }),
    ).toBeNull();
  });
});

describe("locatePassage on a page edited since", () => {
  // A side read from a page ends, or starts, with the space beside the quote.
  // Sixteen characters without their spaces, and one fewer.
  const ENOUGH = "abcdefgh ijklmnop ";
  const SHORT = "bcdefgh ijklmnop ";
  const AFTER = " qrstuvwx yzabcdef";
  const EDITED_BEFORE = "something else entirely ";
  const EDITED_AFTER = " something else entirely";
  const PAGE = `<p>${ENOUGH}Order${AFTER}</p>`;

  it.each([
    { kept: "before", before: ENOUGH, after: EDITED_AFTER },
    { kept: "after", before: EDITED_BEFORE, after: AFTER },
  ])(
    "finds the quote when the words $kept it still stand",
    ({ before, after }) => {
      const passage = { quote: "Order", before, after };

      expect(locate(PAGE, passage)?.offset).toBe(PAGE.indexOf("Order"));
      expect(find(PAGE, passage, "told")).toBeNull();
    },
  );

  it.each([
    { what: "too few words before", before: SHORT, after: EDITED_AFTER },
    {
      what: "too few words after",
      before: EDITED_BEFORE,
      after: AFTER.slice(0, -1),
    },
    { what: "both sides edited", before: EDITED_BEFORE, after: EDITED_AFTER },
    {
      what: "words that are not beside it",
      before: `${AFTER} `,
      after: ` ${ENOUGH}`,
    },
  ])("finds no place for a short quote with $what", ({ before, after }) => {
    expect(locate(PAGE, { quote: "Order", before, after })).toBeNull();
  });

  // Thirty-two characters without their spaces.
  const LONG = "the kitchen closes at eleven on Sunday";
  const CHANGED = { before: EDITED_BEFORE, after: EDITED_AFTER };

  it("finds a long quote unique on both the saved and edited page", () => {
    const page = `<p>${ENOUGH}${LONG}${AFTER}</p>`;
    const passage = { quote: LONG, ...CHANGED };

    expect(locate(page, passage)?.offset).toBe(page.indexOf(LONG));
    expect(find(page, passage, "told")).toBeNull();
    expect(locate(page, { quote: LONG.slice(1), ...CHANGED })).toBeNull();
    expect(locate(page + page, passage)).toBeNull();
  });

  it.each([
    {
      why: "the first copy is outside the saved words",
      quote: LONG,
      first: `<p>At the airport ${LONG} during the summer.</p><p>${"More details. ".repeat(6)}</p>`,
      before: "At the station ",
      after: " throughout the year.",
    },
    {
      why: "both copies have the same words after them",
      quote: "Order",
      first: `<p>First: Order${AFTER}</p>`,
      before: "Second: ",
      after: AFTER,
    },
  ])(
    "does not move a comment to the remaining copy when $why",
    ({ quote, first, before, after }) => {
      const second = `<p>${before}${quote}${after}</p>`;
      const page = first + second;
      const saved = find(page, { quote, before, after }, "told");
      if (saved === null) throw new Error("the second quote was not found");

      expect(locate(page, saved.passage)?.offset).toBe(page.lastIndexOf(quote));
      const edited = first + second.replace(quote, "closed");
      expect(locate(edited, saved.passage)).toBeNull();
      expect(locate(first, saved.passage)).toBeNull();
    },
  );

  it("requires both sides when later copies could be beyond the saved text", () => {
    const after = ` ${"x".repeat(64)}`;
    const passage = { quote: "Order", before: ENOUGH, after };
    const first = `<p>${ENOUGH}Order${after}</p>`;
    const second = `<p>${ENOUGH}Order tomorrow</p>`;

    expect(locate(first + second, passage)?.offset).toBe(
      first.indexOf("Order"),
    );
    expect(locate(second, passage)).toBeNull();
  });

  const JOINED = "sold goods in the shop window stay on show";

  it.each([
    { edge: "start", page: `<p>All un${JOINED} here</p>` },
    { edge: "end", page: `<p>All ${JOINED}ed here</p>` },
  ])(
    "finds no place for a long quote with a letter now joined to its $edge",
    ({ page }) => {
      const passage = { quote: JOINED, before: "Some ", after: " there" };

      expect(locate(page, passage)).toBeNull();
      expect(find(page, passage, "told")).toBeNull();
    },
  );

  it.each([
    { count: 16, found: false },
    { count: 32, found: true },
  ])(
    "counts $count emoji as that many characters of a long quote",
    ({ count, found }) => {
      const quote = "🙂".repeat(count);

      expect(
        locate(`<p>Old ${quote} new</p>`, { quote, ...CHANGED }) !== null,
      ).toBe(found);
    },
  );

  it("reads the page once for many comments", () => {
    const source = new HtmlSource("<p>Ship today</p>");
    const passage = { quote: "today", before: "Ship ", after: "" };
    const first = locatePassage(source, passage);

    expect(first).not.toBeNull();
    expect(locatePassage(source, { ...passage })).toBe(first);
  });
});

describe("where a quote stands for a page on show", () => {
  /** The place of a quote, told by the stretch of the page's text it is in. */
  const placeIn = (text: string, element: string, quote: string) => ({
    length: text.length,
    digest: textDigest(text),
    elementStart: text.indexOf(element),
    elementEnd: text.indexOf(element) + element.length,
    start: text.indexOf(quote),
    end: text.indexOf(quote) + quote.length,
  });

  const INLINE = "<p>Plans <b>start at $10</b> a month</p><p>Cancel</p>";
  const RECONSTRUCTED = "<p><b>one<p>two";
  const LIST = "<ul><li>Basic $10<li>Teams $20</ul>";
  const PARAGRAPHS = "<p>one</p><p>two</p>";
  /** As many letters as are read on one side of a quote. */
  const WORD = "abcdefgh".repeat(8);

  it.each([
    {
      what: "the smallest element around it, with the words beside outside",
      page: INLINE,
      passage: {
        quote: "$10",
        before: "Plans start at ",
        after: " a month Cancel",
      },
      tag: "<b>",
      text: "\nPlans start at $10 a month\nCancel\n",
      element: "start at $10",
    },
    {
      what: "its paragraph, where it crosses an inline tag",
      page: "<p>Plans <b>start</b> today</p>",
      passage: { quote: "start today", before: "Plans ", after: "" },
      tag: "<p>",
      text: "\nPlans start today\n",
      element: "Plans start today",
    },
    {
      what: "the paragraph around a tag that the parser repeated",
      page: RECONSTRUCTED,
      passage: { quote: "two", before: "one ", after: "" },
      tag: "<p>two",
      text: "\none\ntwo\n",
      element: "two",
    },
    {
      what: "a list item that has no end tag",
      page: LIST,
      passage: { quote: "$20", before: "Teams ", after: "" },
      tag: "<li>Teams",
      text: "\nBasic $10\nTeams $20\n",
      element: "Teams $20",
    },
    {
      what: "past all that nobody sees after it, to the end of the line",
      page: "<p>Due <b>June 1</b>&#8203;&shy;<i>&#8205;</i></p>",
      passage: { quote: "June 1", before: "Due ", after: "" },
      tag: "<b>",
      text: "\nDue June 1\u200B\u00AD\u200D\n",
      element: "June 1",
    },
    {
      what: "past all that nobody sees before it, to a space",
      page: "<p>&nbsp;&#8288;<i>&#xFEFF;</i><b>$10</b> a month</p>",
      passage: { quote: "$10", before: "", after: " a month" },
      tag: "<b>",
      text: "\u00A0\u2060\uFEFF$10 a month\n",
      element: "$10",
    },
    {
      what: "with a whole emoji at each of its ends",
      page: `<p>🙂&#8203;<i>${WORD}</i><b>Order</b><i>${WORD}</i>&#8203;🙃</p>`,
      passage: { quote: "Order", before: WORD, after: WORD },
      tag: "<b>",
      text: `🙂\u200B${WORD}Order${WORD}\u200B🙃`,
      element: "Order",
    },
  ])("is $what", ({ page, passage, tag, text, element }) => {
    expect(locate(page, passage)?.place).toEqual({
      marker: page.indexOf(tag),
      ...placeIn(text, element, passage.quote),
    });
  });

  it.each([
    { count: 1000, found: true },
    { count: 1001, found: false },
  ])(
    "is told past $count characters nobody sees: $found",
    ({ count, found }) => {
      const unseen = "&#8203;".repeat(count);
      const passage = { quote: "June 1", before: "Due ", after: "" };

      for (const page of [
        `<p>Due <b>June 1</b>${unseen}</p>`,
        `<p>${unseen}<b>Due June 1</b></p>`,
      ])
        expect(locate(page, passage) !== null).toBe(found);
    },
  );

  it.each([PARAGRAPHS, `<body>${PARAGRAPHS}</body>`])(
    "is the page's body for a quote across two paragraphs: %s",
    (page) => {
      const passage = { quote: "one two", before: "", after: "" };

      expect(locate(page, passage)?.place).toEqual({
        marker: null,
        ...placeIn("\none\ntwo\n", "one\ntwo", "one\ntwo"),
      });
    },
  );

  it.each([
    {
      page: INLINE,
      passage: {
        quote: "$10",
        before: "Plans start at ",
        after: " a month Cancel",
      },
      element: "start at $10",
    },
    {
      page: RECONSTRUCTED,
      passage: { quote: "two", before: "one ", after: "" },
      element: "two",
    },
    {
      page: LIST,
      passage: { quote: "$20", before: "Teams ", after: "" },
      element: "Teams $20",
    },
  ])(
    "names the element by the position a served page stamps on it: $page",
    ({ page, passage, element }) => {
      const place = locate(page, passage)?.place;
      if (place === undefined) throw new Error("the file has no such quote");
      const served = stampPositions(page, { attributeName: "data-pos" }).text;
      const { document } = new JSDOM(served).window;
      const stamped = document.querySelectorAll(`[data-pos="${place.marker}"]`);

      expect(Array.from(stamped, ({ textContent }) => textContent)).toEqual([
        element,
      ]);
    },
  );
});

describe("a character nobody sees beside a quote", () => {
  const LONG_AFTER = ` ${"and more words stand here ".repeat(4)}`;
  const PAGE = `<p>on&#xFEFF;line${LONG_AFTER}</p><p>on line${LONG_AFTER}</p>`;

  it.each([
    { before: "on", paragraph: PAGE.indexOf("<p>") },
    { before: "on ", paragraph: PAGE.lastIndexOf("<p>") },
  ])(
    "tells the joined word from two words: before $before",
    ({ before, paragraph }) => {
      const passage = { quote: "line", before, after: LONG_AFTER };

      expect(locate(PAGE, passage)?.place.marker).toBe(paragraph);
      const told = find(PAGE, passage, "told");
      if (told === null) throw new Error("the file has no such passage");
      expect(PAGE.lastIndexOf("<p>", told.offset)).toBe(paragraph);
    },
  );
});

describe("the words of a page as they are shown", () => {
  const NO_BREAK_MARK = "\uFEFF";
  const characters = Array.from({ length: 0x110000 }, (_, code) =>
    String.fromCodePoint(code),
  );
  const unseen = characters.filter(
    (c) =>
      /[\p{Cc}\p{Default_Ignorable_Code_Point}\u2800\uFFF9-\uFFFB]/u.test(c) &&
      (c === NO_BREAK_MARK || !/\s/.test(c)),
  );
  const white = characters.filter((c) => c !== NO_BREAK_MARK && /\s/.test(c));
  const notShownAs = (
    all: readonly string[],
    text: (character: string) => string,
    shown: string,
  ) =>
    all
      .filter((c) => shownText(text(c)) !== shown)
      .map((c) => c.codePointAt(0)?.toString(16));

  it("drop every character nobody sees", () => {
    expect(unseen).toContain(NO_BREAK_MARK);
    expect(notShownAs(unseen, (c) => `a${c}b`, "ab")).toEqual([]);
  });

  it("have one space for any other white space", () => {
    expect(white).toContain("\u00A0");
    expect(notShownAs(white, (c) => `a${c}b`, "a b")).toEqual([]);
    expect(notShownAs([...unseen, ...white], (c) => `a ${c} b`, "a b")).toEqual(
      [],
    );
  });
});

describe("a source that lets go of its tree", () => {
  it("has none left behind by a search", async () => {
    setFlagsFromString("--expose-gc");
    const collectGarbage: unknown = runInNewContext("gc");
    if (typeof collectGarbage !== "function") throw new Error("no gc");
    const source = new HtmlSource("<p>Ship today</p>");
    const search = () =>
      locatePassage(source, { quote: "Ship today", before: "", after: "" });
    const searchedElement = () => {
      expect(search()?.offset).toBe(3);
      return new WeakRef(source.document.elements[0]);
    };

    const element = searchedElement();
    source.release();
    // A weak reference holds on to its target until the turn it was made in ends.
    await new Promise((resolve) => setImmediate(resolve));
    collectGarbage();

    expect(element.deref()).toBeUndefined();
    expect(search()?.offset).toBe(3);
  });
});

describe("the longest page that is searched", () => {
  const WORDS = "<p>Ship today</p>";
  const pageOf = (length: number) =>
    `${WORDS}<!--${"x".repeat(length - WORDS.length - 7)}-->`;

  it.each([
    { length: SEARCHED_PAGE_MAX_CHARS, found: true },
    { length: SEARCHED_PAGE_MAX_CHARS + 1, found: false },
  ])("has $length characters, found: $found", ({ length, found }) => {
    const page = pageOf(length);

    expect(page).toHaveLength(length);
    expect(
      locate(page, { quote: "Ship today", before: "", after: "" }) !== null,
    ).toBe(found);
  });
});
