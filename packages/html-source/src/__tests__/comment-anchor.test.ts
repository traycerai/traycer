import { describe, expect, it } from "vitest";

import { commentAnchorStatus, HtmlSource, setTextContent } from "../index";

// A comment anchor outlives edits to the file it points into, so the status is
// recomputed from the current bytes: it answers whether the thing the comment
// was written about can still be found, never where it moved to.

const SOURCE = [
  `<main data-tid="root">`,
  `<h1 data-tid="title">Launch  plan</h1>`,
  `<p data-tid="body">Ship &amp; measure the <b>new</b>\n   onboarding flow.</p>`,
  `</main>`,
].join("");

describe("commentAnchorStatus", () => {
  it("treats an artifact anchor as present whatever the source holds", () => {
    expect(commentAnchorStatus("", { kind: "artifact" })).toBe("present");
    expect(commentAnchorStatus(SOURCE, { kind: "artifact" })).toBe("present");
  });

  describe("element anchors", () => {
    it("is present when exactly one element carries the tid", () => {
      expect(
        commentAnchorStatus(SOURCE, { kind: "element", elementId: "title" }),
      ).toBe("present");
    });

    it("is missing when no element carries the tid", () => {
      expect(
        commentAnchorStatus(SOURCE, { kind: "element", elementId: "gone" }),
      ).toBe("missing");
    });

    it("is missing when the tid is duplicated, because it no longer names one element", () => {
      const duplicated = `<p data-tid="dup">a</p><p data-tid="dup">b</p>`;
      expect(
        commentAnchorStatus(duplicated, { kind: "element", elementId: "dup" }),
      ).toBe("missing");
    });
  });

  describe("text anchors", () => {
    function textAnchor(elementId: string, quotedText: string) {
      return { kind: "text", elementId, quotedText } as const;
    }

    it("is present when the element's text contains the quote", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "measure the")),
      ).toBe("present");
    });

    it("compares decoded text, so an entity in the source matches its character", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "Ship & measure")),
      ).toBe("present");
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "Ship &amp; measure")),
      ).toBe("missing");
    });

    it("matches a quote that spans inline elements", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "the new onboarding")),
      ).toBe("present");
    });

    it("ignores differences in whitespace runs on both sides and trims the quote", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("title", "Launch plan")),
      ).toBe("present");
      expect(
        commentAnchorStatus(SOURCE, textAnchor("title", "  Launch \n plan  ")),
      ).toBe("present");
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "new onboarding")),
      ).toBe("present");
    });

    it("is missing when the quote is empty or only whitespace", () => {
      expect(commentAnchorStatus(SOURCE, textAnchor("body", ""))).toBe(
        "missing",
      );
      expect(commentAnchorStatus(SOURCE, textAnchor("body", " \n\t "))).toBe(
        "missing",
      );
    });

    it("is missing when the quote is no longer in the element's text", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("body", "retire the flow")),
      ).toBe("missing");
    });

    it("is missing when the element is gone or its tid is duplicated", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("gone", "Launch plan")),
      ).toBe("missing");
      const duplicated = `<p data-tid="dup">same words</p><p data-tid="dup">same words</p>`;
      expect(
        commentAnchorStatus(duplicated, textAnchor("dup", "same words")),
      ).toBe("missing");
    });

    it("stays present when the quote moves to another place inside the element", () => {
      const before = `<p data-tid="p">Alpha beta gamma</p>`;
      const after = `<p data-tid="p">Gamma first, then <i>alpha</i> and beta, ending with Alpha beta gamma</p>`;
      const quote = textAnchor("p", "Alpha beta gamma");
      expect(commentAnchorStatus(before, quote)).toBe("present");
      expect(commentAnchorStatus(after, quote)).toBe("present");
    });

    it("does not look for the quote outside its own element", () => {
      expect(
        commentAnchorStatus(SOURCE, textAnchor("title", "onboarding flow")),
      ).toBe("missing");
    });

    it.each([
      {
        what: "words across several inline elements and uneven whitespace",
        page: `<p data-tid="t"><em>One</em>  \n  <b>two  <i>three</i></b>\n<span>  four</span></p>`,
        quote: "One two three four",
        expected: "present",
      },
      {
        what: "entities and a non-breaking space, quoted as plain characters",
        page: `<p data-tid="t">Price&nbsp;&lt;&nbsp;10 &mdash; caf&eacute; &#x263a;</p>`,
        quote: "Price < 10 \u2014 caf\u00e9 \u263a",
        expected: "present",
      },
      {
        what: "an emoji of several code points and a combining accent",
        page: `<p data-tid="t">\u{1F469}\u{1F3FD}\u200D\u{1F4BB} cafe\u0301</p>`,
        quote: "\u{1F469}\u{1F3FD}\u200D\u{1F4BB} cafe\u0301",
        expected: "present",
      },
      {
        what: "the single-character form of a letter written with a combining accent",
        page: `<p data-tid="t">cafe\u0301</p>`,
        quote: "caf\u00e9",
        expected: "missing",
      },
      {
        what: "the text of a style and a script inside the element",
        page: `<div data-tid="t"><style>p { color: red }</style>\n<script>let total = 1;</script></div>`,
        quote: "color: red } let total",
        expected: "present",
      },
      {
        what: "the text of a template inside the element",
        page: `<div data-tid="t">Shown <template><p>Kept aside</p></template></div>`,
        quote: "Kept aside",
        expected: "missing",
      },
      {
        what: "an element inside a template",
        page: `<div><template><p data-tid="t">Kept aside</p></template></div>`,
        quote: "Kept aside",
        expected: "present",
      },
      {
        what: "a template itself",
        page: `<div><template data-tid="t"><p>Kept aside</p></template></div>`,
        quote: "Kept aside",
        expected: "present",
      },
      {
        what: "an SVG text element",
        page: `<svg><text data-tid="t" x="0" y="10">Axis label</text></svg>`,
        quote: "Axis label",
        expected: "present",
      },
      {
        what: "words that go on in the element after it",
        page: `<p data-tid="t">Alpha beta</p>\n<p>gamma</p>`,
        quote: "beta gamma",
        expected: "missing",
      },
    ])("answers $expected for $what", ({ page, quote, expected }) => {
      expect(commentAnchorStatus(page, textAnchor("t", quote))).toBe(expected);
    });

    it("answers for the old words before an edit and the new words after it", () => {
      const before = new HtmlSource(`<p data-tid="t">Old words</p>`);
      const oldWords = textAnchor("t", "Old words");
      const newWords = textAnchor("t", "New words");
      expect(commentAnchorStatus(before, oldWords)).toBe("present");
      const edit = setTextContent(
        before,
        { kind: "tid", tid: "t" },
        "New words",
      );
      if (!edit.ok) throw new Error(`edit refused: ${edit.reason}`);

      expect(commentAnchorStatus(edit.after, oldWords)).toBe("missing");
      expect(commentAnchorStatus(edit.after, newWords)).toBe("present");
      expect(commentAnchorStatus(before, oldWords)).toBe("present");
      expect(commentAnchorStatus(before, newWords)).toBe("missing");
    });

    it("answers the same after the source is released", () => {
      const source = new HtmlSource(SOURCE);
      const held = textAnchor("body", "measure the");
      const absent = textAnchor("body", "retire the flow");
      expect(commentAnchorStatus(source, held)).toBe("present");
      expect(commentAnchorStatus(source, absent)).toBe("missing");

      source.release();

      expect(commentAnchorStatus(source, held)).toBe("present");
      expect(commentAnchorStatus(source, absent)).toBe("missing");
    });
  });
});
