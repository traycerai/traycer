import { describe, expect, it } from "vitest";

import {
  findPassage,
  HtmlSource,
  locatePassage,
  SEARCHED_PAGE_MAX_CHARS,
  type Passage,
} from "../index";

const locate = (page: string, passage: Passage) =>
  locatePassage(new HtmlSource(page), passage);

describe("findPassage", () => {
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
    expect(findPassage(page, { quote, before: "", after: "" })?.offset).toBe(
      page.indexOf(from),
    );
  });

  it("starts in the inline tag that a quote starts in", () => {
    const page = "<p>Ship the <b>new</b> flow</p>";

    expect(
      findPassage(page, { quote: "new flow", before: "Ship the ", after: "" }),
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
    expect(findPassage(page, { quote, before: "", after: "" })).toBeNull();
  });

  it.each(["<p>now</p><p>here</p>", "<p>now<br>here</p>"])(
    "finds two words where a line ends between them: %s",
    (page) => {
      expect(
        findPassage(page, { quote: "now here", before: "", after: "" }),
      ).not.toBeNull();
    },
  );

  it("finds sides read from a live page without the space where a line ends", () => {
    const page = "<p>One</p><p>Two</p><p>Order now</p><p>Three</p><p>Four</p>";

    expect(
      findPassage(page, {
        quote: "Order now",
        before: "OneTwo",
        after: "ThreeFour",
      })?.passage,
    ).toEqual({
      quote: "Order now",
      before: "One Two ",
      after: " Three Four",
    });
  });

  it("answers with at most 64 letters of the words on each side", () => {
    const side = "abcdefghij ".repeat(10);

    const found = findPassage(`<p>${side}Order ${side}</p>`, {
      quote: "Order",
      before: side,
      after: side,
    });

    expect(found?.passage.before.replaceAll(" ", "")).toHaveLength(64);
    expect(found?.passage.after.replaceAll(" ", "")).toHaveLength(64);
  });

  const TWICE =
    "<p>Buy it. Order now to save.</p><p>Buy it. Order now to wait.</p>";

  it("tells a quote that is there twice by the side that differs", () => {
    expect(
      findPassage(TWICE, {
        quote: "Order now",
        before: "Buy it.",
        after: "to wait.",
      })?.offset,
    ).toBe(TWICE.lastIndexOf("Order"));
  });

  it("finds no place for the same passage twice", () => {
    expect(
      findPassage("<p>Buy. Order now. Bye.</p>".repeat(2), {
        quote: "Order now",
        before: "Buy.",
        after: ". Bye.",
      }),
    ).toBeNull();
  });

  const ONCE = "<p>Buy. Order now. Bye.</p>";

  it.each([
    { side: "before", quote: "Order now", before: "", after: ". Bye." },
    { side: "after", quote: "Order now", before: "Buy. ", after: "" },
  ])(
    "takes an empty side $side only at that end of the page",
    ({ quote, before, after }) => {
      expect(findPassage(ONCE, { quote, before, after })).toBeNull();
      expect(
        findPassage("<p>Order now</p>", { quote, before: "", after: "" }),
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
      expect(findPassage(PAGE, passage)).toBeNull();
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

  it("finds a long quote that is there once, whatever stands beside it", () => {
    const page = `<p>${ENOUGH}${LONG}${AFTER}</p>`;
    const passage = { quote: LONG, ...CHANGED };

    expect(locate(page, passage)?.offset).toBe(page.indexOf(LONG));
    expect(findPassage(page, passage)).toBeNull();
    expect(locate(page, { quote: LONG.slice(1), ...CHANGED })).toBeNull();
    expect(locate(page + page, passage)).toBeNull();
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
      expect(findPassage(page, passage)).toBeNull();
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
      findPassage(page, { quote: "Ship today", before: "", after: "" }) !==
        null,
    ).toBe(found);
  });
});
