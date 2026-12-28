import { describe, expect, it } from "vitest";

import { HtmlSource, locatePassage, type Passage } from "../index";

/** The element's tag and where it starts, with the range found in it. */
function placeIn(page: string, passage: Passage) {
  const located = locatePassage(page, passage);
  if (located === null) return null;
  const { element, start, end, text } = located;
  return {
    tag: element.tagName,
    at: element.startTag?.start,
    start,
    end,
    text,
  };
}

const alone = (quote: string): Passage => ({ quote, before: "", after: "" });

describe("locatePassage", () => {
  it.each([
    {
      what: "entities",
      page: "<p>Fish &amp; chips</p>",
      quote: "Fish & chips",
      place: { tag: "p", at: 0, start: 0, end: 12, text: "Fish & chips" },
    },
    {
      what: "inline tags inside the quote",
      page: "<p>Ship the <b>new</b> flow</p>",
      quote: "the new flow",
      place: { tag: "p", at: 0, start: 5, end: 17, text: "the new flow" },
    },
    {
      what: "a quote that starts inside an inline tag",
      page: "<p>Ship the <b>new</b> flow</p>",
      quote: "new flow",
      place: { tag: "b", at: 12, start: 0, end: 3, text: "new" },
    },
    {
      what: "a quote that runs across two blocks",
      page: "<main><h2>Launch</h2><p>in May</p></main>",
      quote: "Launch\nin May",
      place: { tag: "h2", at: 6, start: 0, end: 6, text: "Launch" },
    },
    {
      what: "upper case that a style gave",
      page: "<p>Straße</p>",
      quote: "STRASSE",
      place: { tag: "p", at: 0, start: 0, end: 6, text: "Straße" },
    },
    {
      what: "line breaks and soft hyphens",
      page: "<p>\n  co\u00ADoperate\n  now</p>",
      quote: "cooperate now",
      place: {
        tag: "p",
        at: 0,
        start: 0,
        end: 14,
        text: "co\u00ADoperate now",
      },
    },
    {
      what: "a script between two words of the quote",
      page: "<p>Ship <script>go()</script>today</p>",
      quote: "Ship today",
      place: { tag: "p", at: 0, start: 0, end: 14, text: "Ship go()today" },
    },
    {
      what: "a script before the quote, which counts in its start",
      page: "<p>Ship <script>go()</script>today</p>",
      quote: "today",
      place: { tag: "p", at: 0, start: 9, end: 14, text: "today" },
    },
  ])("finds a quote past $what", ({ page, quote, place }) => {
    expect(placeIn(page, alone(quote))).toEqual(place);
  });

  const TWICE =
    "<p>Buy it today. Order now to save.</p><p>Sold out again. Order now to wait.</p>";

  it.each([
    { before: "Buy it today.", after: "to save.", at: 0 },
    {
      before: "Sold out again.",
      after: "to wait.",
      at: TWICE.lastIndexOf("<p>"),
    },
  ])(
    "tells a quote that is there twice by the words beside it: $before",
    ({ before, after, at }) => {
      expect(placeIn(TWICE, { quote: "Order now", before, after })?.at).toBe(
        at,
      );
    },
  );

  const SAME = "<p>Buy. Order now. Bye.</p>".repeat(2);

  it.each([
    { what: "no words beside it", page: TWICE, before: "", after: "" },
    {
      what: "the same words beside both",
      page: SAME,
      before: "Buy.",
      after: ". Bye.",
    },
    {
      what: "right words on one side only",
      page: TWICE,
      before: "Buy it today.",
      after: "to leave.",
    },
  ])(
    "finds no place for a quote that is there twice with $what",
    ({ page, before, after }) => {
      expect(
        locatePassage(page, { quote: "Order now", before, after }),
      ).toBeNull();
    },
  );

  // Sixteen characters without their spaces, and one fewer.
  const ENOUGH = "abcdefgh ijklmnop";
  const SHORT = "bcdefgh ijklmnop";
  const AFTER = "qrstuvwx yzabcdef";
  const EDITED = "something else entirely";

  it.each([
    { kept: "before", before: ENOUGH, after: EDITED },
    { kept: "after", before: EDITED, after: AFTER },
  ])(
    "finds the quote when the words $kept it still stand",
    ({ before, after }) => {
      const page = `<p>${ENOUGH} Order ${AFTER}</p>`;

      expect(placeIn(page, { quote: "Order", before, after })).toMatchObject({
        start: 18,
        text: "Order",
      });
    },
  );

  it.each([
    { what: "too few words before", before: SHORT, after: EDITED },
    { what: "too few words after", before: EDITED, after: AFTER.slice(0, -1) },
    { what: "both sides edited", before: EDITED, after: EDITED },
    { what: "words that are not beside it", before: AFTER, after: ENOUGH },
  ])("finds no place with $what", ({ before, after }) => {
    const page = `<p>${ENOUGH} Order ${AFTER}</p>`;

    expect(locatePassage(page, { quote: "Order", before, after })).toBeNull();
  });

  // Thirty-two characters without their spaces.
  const LONG = "the kitchen closes at eleven on Sunday";

  it("finds a long quote whose words on both sides were edited", () => {
    const page = `<p>${ENOUGH} ${LONG} ${AFTER}</p>`;
    const beside = { before: EDITED, after: EDITED };

    expect(placeIn(page, { quote: LONG, ...beside })).toMatchObject({
      start: ENOUGH.length + 1,
      text: LONG,
    });
    expect(locatePassage(page, { quote: LONG.slice(1), ...beside })).toBeNull();
    expect(locatePassage(page + page, { quote: LONG, ...beside })).toBeNull();
  });

  it("does not take the first of two quotes for the second once that is gone", () => {
    const page = "<p>Order now, before the kitchen closes.</p>";
    const second = {
      quote: "Order now",
      before: "Order now, before the kitchen closes.",
      after: "to save.",
    };

    expect(placeIn(`${page}<p>Order now to save.</p>`, second)?.at).toBe(
      page.length,
    );
    expect(locatePassage(page, second)).toBeNull();
  });

  it.each([
    { what: "only part of the quote on the page", quote: "Ship tomorrow" },
    { what: "an empty quote", quote: "" },
    { what: "a quote of white space", quote: " \n " },
  ])("finds no place for $what", ({ quote }) => {
    const beside = { before: "Ship", after: "today" };

    expect(locatePassage("<p>Ship today</p>", { quote, ...beside })).toBeNull();
  });

  it("gives the same answer object when one tree is asked twice", () => {
    const source = new HtmlSource("<p>Ship today</p>");
    const first = locatePassage(source, alone("today"));

    expect(first).not.toBeNull();
    expect(locatePassage(source, alone("today"))).toBe(first);
  });
});
