import { describe, expect, it } from "vitest";
import {
  commentAnchorStatus,
  HtmlSource,
  locateElement,
  parseHtmlSource,
  setAttribute,
  stampPositions,
} from "..";

const IMAGE = `data:image/png;base64,${"iVBORw0KGgo".repeat(300_000)}`;

describe("reading a large source", () => {
  it("reads a long inline image in pieces without moving a position", () => {
    const text = `\ufeff<p>é</p><img alt="&lt;" src="${IMAGE}"><p data-tid="b">x &amp; y</p>`;
    const [image, after] = parseHtmlSource(text).elements.slice(1);
    expect(text.slice(image.startTag?.start, image.startTag?.end)).toBe(
      `<img alt="&lt;" src="${IMAGE}">`,
    );
    expect(image.attrs.map((attr) => attr.value)).toEqual(["<", IMAGE]);
    expect(after.effectiveTid).toBe("b");
    expect(after.children).toMatchObject([{ kind: "text", value: "x & y" }]);
  });

  it("reads a long inline image in a style element in pieces", () => {
    const css = `.a{background:url(${IMAGE})}\r\n`;
    const text = `<style>${css}</style><i data-tid="a">z</i>`;
    const [style, after] = parseHtmlSource(text).elements.filter(
      (element) => element.startTag !== null,
    );
    expect(style.children).toMatchObject([
      { value: css.replace("\r\n", "\n"), range: { end: 7 + css.length } },
    ]);
    expect(after.startTag?.start).toBe(text.indexOf("<i"));
  });
});

const TARGET = `<p data-tid="a">x</p>`;
const lineBreaks = (count: number) => "<br>".repeat(count);
const nestedDivs = (count: number) =>
  `${"<div>".repeat(count)}${"</div>".repeat(count)}`;
const attributedDiv = (count: number) =>
  `<div${Array.from({ length: count }, (_, index) => ` a${index}="v"`).join("")}></div>`;

describe("a tree that is too large", () => {
  const anchor = { kind: "element" as const, elementId: "a" };

  it.each([
    { what: "too many elements", rest: () => lineBreaks(100_001) },
    { what: "too deep a nesting", rest: () => nestedDivs(513) },
    { what: "a tag with too many attributes", rest: () => attributedDiv(257) },
  ])("is not read for $what", ({ rest }) => {
    const text = `${TARGET}${rest()}`;
    const source = new HtmlSource(text);
    expect(source.tooLarge).toBe(true);
    expect(commentAnchorStatus(source, anchor)).toBe("unavailable");
    expect(
      setAttribute(source, { kind: "tid", tid: "a" }, "title", "t").ok,
    ).toBe(false);
    expect(stampPositions(text, { attributeName: "pos" })).toEqual({
      text,
      splices: [],
      isMarked: false,
    });
  });

  it.each([
    { what: "many elements", rest: () => lineBreaks(99_000) },
    { what: "a deep nesting", rest: () => nestedDivs(500) },
    { what: "a tag with many attributes", rest: () => attributedDiv(256) },
  ])("does not stop $what below the limit", ({ rest }) => {
    const source = new HtmlSource(`${TARGET}${rest()}`);
    expect(source.tooLarge).toBe(false);
    expect(commentAnchorStatus(source, anchor)).toBe("present");
  });

  // Equal <i> tags reopen at most three times over; marked ones all reopen.
  const paragraph = `<p>${"<i>".repeat(300)}x`;

  it.each([
    { what: "its tree", page: `${paragraph}${paragraph}` },
    { what: "one of its tags", page: attributedDiv(256) },
  ])(
    "serves a page without markers when they would make $what too large",
    ({ page }) => {
      expect(new HtmlSource(page).tooLarge).toBe(false);
      expect(stampPositions(page, { attributeName: "pos" })).toEqual({
        text: page,
        splices: [],
        isMarked: false,
      });
    },
  );
});

describe("the tree", () => {
  it("knows the parent, also through a template's content", () => {
    const { elements } = parseHtmlSource(
      `<main><template><p>x</p></template></main>`,
    );
    const [main, template, paragraph] = elements;
    expect(paragraph.parent).toBe(template);
    expect(paragraph.children[0].parent).toBe(paragraph);
    expect(template.parent).toBe(main);
  });

  it("compares closed formatting elements by their attributes", () => {
    // Three equal ones may be open at once; a fourth replaces the first.
    const b = `<p><b class="x&amp;y">`;
    const text = `${b}${b}${b}${b}${b.replace("x", "z")}<p>end`;
    const last = parseHtmlSource(text).elements.filter(
      (element) => element.tagName === "b",
    );
    expect(last.length).toBe(1 + 2 + 3 + 4 + 4 + 4);
    expect(last.every((element) => !element.isUniqueSource)).toBe(true);
  });
});

describe("HtmlSource", () => {
  it("gives the next step the tree the edit was checked on", () => {
    const source = new HtmlSource(`<p data-tid="a">x</p>`);
    const locator = { kind: "tid" as const, tid: "a" };
    const edited = setAttribute(source, locator, "title", "t");
    if (!edited.ok) throw new Error(edited.reason);
    expect(edited.after.text).toBe(edited.text);
    expect(locateElement(edited.after, locator)).toEqual(
      locateElement(edited.text, locator),
    );
    source.release();
    expect(locateElement(source, locator).ok).toBe(true);
  });

  it("stamps an element by the attribute asked for, not only data-tid", () => {
    expect(
      stampPositions(`<i pos="9">x</i>`, { attributeName: "pos" }).text,
    ).toBe(`<i pos="0">x</i>`);
  });
});
