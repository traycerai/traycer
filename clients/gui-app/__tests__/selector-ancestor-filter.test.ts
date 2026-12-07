// @vitest-environment node
import { describe, expect, it } from "vitest";
import { spreadWrappedSelectors } from "../vite/selector-ancestor-filter";

/** The stylesheet `css` spreads to, on one line per rule, for comparing. */
function spread(css: string): string {
  const out = spreadWrappedSelectors(css, "fixture.css");
  if (out === null) throw new Error("lightningcss could not parse the fixture");
  return out.replace(/\s+/g, " ").trim();
}

/** `selector { x: 1 }` spread, with the declaration block taken off. */
function spreadSelector(selector: string): string {
  return spread(`${selector} { x: 1 }`).replace(/ \{ x: 1 \}$/, "");
}

describe("spreadWrappedSelectors: lists", () => {
  it.each([
    // `:where()` has zero specificity whatever it holds: always split.
    [".a :where(b, c)", ".a :where(b), .a :where(c)"],
    [".a :where(.b, #c)", ".a :where(.b), .a :where(#c)"],
    // Equal specificity: split, and a single-argument `:is()` of a simple
    // selector is that selector.
    [".a :is(b, i)", ".a :is(b), .a :is(i)"],
    [".a :is(.b, .c)", ".a .b, .a .c"],
    ["a:is(.b, .c)", "a.b, a.c"],
  ])("splits %s", (input, expected) => {
    expect(spreadSelector(input)).toBe(expected);
  });

  it("splits every list of a selector into the product of their arguments", () => {
    expect(spreadSelector(":where(a, b) :where(c, d)")).toBe(
      ":where(a) :where(c), :where(a) :where(d), :where(b) :where(c), :where(b) :where(d)",
    );
  });

  it("splits a typography list inside nesting, each argument staying one wrapped selector behind its `:not()`", () => {
    expect(
      spread(
        '.prose { & :where(ul ul, ol ol):not(:where([class~="not-prose"] *)) { margin: 0 } }',
      ),
    ).toBe(
      '.prose { & :where(ul ul):not(:where([class~="not-prose"] *)), & :where(ol ol):not(:where([class~="not-prose"] *)) { margin: 0 } }',
    );
  });
});

describe("spreadWrappedSelectors: single complex arguments", () => {
  it.each([
    // `:is()` of one argument has that argument's specificity: unwrapped.
    [":is(.a > .b)", ".a > .b"],
    [":is(.a b)", ".a b"],
    // `:where()` keeps zero specificity on every part.
    [":where(.a > .b)", ":where(.a) > :where(.b)"],
    [":where(a > b, c > d)", ":where(a) > :where(b), :where(c) > :where(d)"],
  ])("spreads %s over its compounds", (input, expected) => {
    expect(spreadSelector(input)).toBe(expected);
  });

  it.each([
    // Simple selectors beside the wrapper apply to its subject.
    [":is(.a > *):last-child", ".a > :last-child"],
    [".x:is(.a > b)", ".a > b.x"],
    [".t:where(.a > *, .b > *)", ":where(.a) > .t, :where(.b) > .t"],
    // A type beside the wrapper leads the subject compound.
    ["div:is(.a > *)", ".a > div"],
    [":is(.a > b):is(.c)", ".a > b.c"],
    // A pseudo-element and what follows it keep their written order.
    [":is(.a > b)::after:hover", ".a > b:after:hover"],
    [
      ":is(.a > b)::-webkit-scrollbar-thumb:hover",
      ".a > b::-webkit-scrollbar-thumb:hover",
    ],
    [":where(.a b)::after", ":where(.a) :where(b):after"],
  ])("joins what sits beside the wrapper to the subject: %s", (input, out) => {
    expect(spreadSelector(input)).toBe(out);
  });
});

describe("spreadWrappedSelectors: Tailwind's shapes", () => {
  // As Tailwind writes them in a built sheet: nesting already flattened.
  it.each([
    // `focus:**:`: `**:` is `:is(& *)`.
    [
      ":is(.focus\\:\\*\\*\\:text-red:focus *)",
      ".focus\\:\\*\\*\\:text-red:focus *",
    ],
    // `not-data-[x]:focus:**:`, the same behind a `:not()`.
    [
      ":is(.not-data-\\[x\\]\\:focus\\:\\*\\*\\:t:not(*[data-x]):focus *)",
      ".not-data-\\[x\\]\\:focus\\:\\*\\*\\:t:not([data-x]):focus *",
    ],
    // `*:[span]:last:flex`: `*:` is `:is(& > *)`.
    [
      ":is(.\\*\\:\\[span\\]\\:last\\:flex > *):is(span):last-child",
      ".\\*\\:\\[span\\]\\:last\\:flex > :is(span):last-child",
    ],
    // `space-y-1` and `divide-y`: `:where(& > :not(:last-child))`.
    [
      ":where(.space-y-1 > :not(:last-child))",
      ":where(.space-y-1) > :where(:not(:last-child))",
    ],
    [
      ":where(.divide-y > :not(:last-child))",
      ":where(.divide-y) > :where(:not(:last-child))",
    ],
    // `group-hover:`: the group's ancestor test becomes a plain compound.
    [
      ".group-hover\\:x:is(:where(.group):hover *)",
      ":where(.group):hover .group-hover\\:x",
    ],
  ])("rewrites %#", (input, expected) => {
    expect(spreadSelector(input)).toBe(expected);
  });
});

describe("spreadWrappedSelectors: selectors left as written", () => {
  // Each skip is shown against the nearest selector that is rewritten, so a
  // rewrite that did nothing at all fails here too.
  it.each([
    {
      why: "sibling combinators only name no ancestor",
      kept: ":where(hr + *):not(:where(.x *))",
      rewritten: ":where(hr > .k):not(:where(.x *))",
      to: ":where(hr) > :where(.k):not(:where(.x *))",
    },
    {
      why: "a subject with no key beside a pseudo-class that walks other elements",
      kept: ":where(.p > :first-child):not(:where(.x *))",
      rewritten: ":where(.p > .k):not(:where(.x *))",
      to: ":where(.p) > :where(.k):not(:where(.x *))",
    },
    {
      why: "an `:is()` list of mixed specificity, which one argument would lower",
      kept: ".a :is(.b, #c)",
      rewritten: ".a :is(.b, .c)",
      to: ".a .b, .a .c",
    },
    {
      why: "an `:is()` list of complex selectors of mixed specificity",
      kept: ":is(.a b, .c > #d)",
      rewritten: ":is(.a b, .c d)",
      to: ".a b, .c d",
    },
    {
      why: "a wrapper that is not in the first compound: `X` could be `A` itself",
      kept: ".x :is(.a > .b)",
      rewritten: ":is(.a > .b)",
      to: ".a > .b",
    },
    {
      why: "a wrapper after a sibling combinator, which would gain matches",
      kept: ".x + :is(.a > .b)",
      rewritten: ":is(.a > .b)",
      to: ".a > .b",
    },
    {
      why: "a wrapped selector whose descendant combinators are all written after the first compound",
      kept: ".prose-sm :where(.prose-sm > ul > li p)",
      rewritten: ":where(.prose-sm > ul > li p)",
      to: ":where(.prose-sm) > :where(ul) > :where(li) :where(p)",
    },
    {
      why: "an `:is()` list holding a pseudo-class not every engine knows",
      kept: ".open\\:x:is([open], :popover-open, :open)",
      rewritten: ".open\\:x:is([open], .y)",
      to: ".open\\:x[open], .open\\:x.y",
    },
    {
      why: "a wrapped selector holding a vendor pseudo-class, which an `:is()` would drop and a list would not",
      kept: ":is(.a > b:-moz-foo), .c",
      rewritten: ":is(.a > b:hover), .c",
      to: ".a > b:hover, .c",
    },
    {
      why: "two wrapped complex selectors in one compound",
      kept: ":is(.a > b):is(.c d)",
      rewritten: ":is(.a > b):is(.c)",
      to: ".a > b.c",
    },
    {
      why: "a type beside a wrapper whose subject names another",
      kept: "span:is(.a > div)",
      rewritten: "span:is(.a > .d)",
      to: ".a > span.d",
    },
    {
      why: "a `:not()` argument",
      kept: ".x:not(:is(.a > b))",
      rewritten: ".x:is(.a > b)",
      to: ".a > b.x",
    },
    {
      why: "a `:has()` argument",
      kept: ".x:has(:where(a, b))",
      rewritten: ".x:where(a, b)",
      to: ".x:where(a), .x:where(b)",
    },
  ])("$why", ({ kept, rewritten, to }) => {
    expect(spreadSelector(kept)).toBe(kept);
    expect(spreadSelector(rewritten)).toBe(to);
  });

  it("keeps an `:is()` list whose specificity depends on `&`", () => {
    expect(spread(".a { &:is(.b, #c) { x: 1 } }")).toBe(
      ".a { &:is(.b, #c) { x: 1 } }",
    );
    expect(spread(".a { &:is(.b, .c) { x: 1 } }")).toBe(
      ".a { &.b, &.c { x: 1 } }",
    );
  });

  it("splits a selector into at most 64, and keeps one that would need more", () => {
    const pairs = (count: number): string =>
      Array.from(
        { length: count },
        (_, index) => `:where(.a${index}, .b${index})`,
      ).join(" ");
    expect(spreadSelector(pairs(6)).split(", ")).toHaveLength(64);
    expect(spreadSelector(pairs(7))).toBe(pairs(7));
  });
});

describe("spreadWrappedSelectors: everything but the selector is left as written", () => {
  /** The stylesheet as spread, exactly, not whitespace-folded. */
  function exact(css: string): string | null {
    return spreadWrappedSelectors(css, "fixture.css");
  }

  it("keeps declarations, vendor prefixes, comments and spacing byte for byte", () => {
    const untouched =
      ".plain  >  .kept{-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}\n/* c */\n";
    const rewritten =
      ":is(.b > .c)   {  color:red;  -webkit-backdrop-filter:blur(2px) ;/* hi */ }";
    expect(exact(`${untouched}${rewritten}${untouched}`)).toBe(
      `${untouched}.b > .c {  color:red;  -webkit-backdrop-filter:blur(2px) ;/* hi */ }${untouched}`,
    );
  });

  it("finds the rule after a non-ASCII value earlier on the same minified line", () => {
    // Positions are UTF-16 columns, not bytes.
    expect(
      exact('.k{content:"\u00e9\u2014\u2026"}.a :where(b,c){x:1}.d{y:2}'),
    ).toBe(
      '.k{content:"\u00e9\u2014\u2026"}.a :where(b), .a :where(c) {x:1}.d{y:2}',
    );
  });

  it("replaces a selector that has a comment in its prelude, and keeps the comment before it", () => {
    expect(exact("/* c */ .a /* mid */ :where(b, c) /* end */ {x:1}")).toBe(
      "/* c */ .a :where(b), .a :where(c) {x:1}",
    );
  });

  it.each([
    ["\\r", "\r"],
    ["\\f", "\f"],
    ["\\r\\n", "\r\n"],
  ])("finds the rule after %s line breaks", (_name, lineBreak) => {
    // The tokenizer counts a form feed and a lone carriage return as line
    // breaks; the splice must count them the same way.
    expect(exact(`.k{y:1}${lineBreak}.a :where(b,c){x:1}`)).toBe(
      `.k{y:1}${lineBreak}.a :where(b), .a :where(c) {x:1}`,
    );
  });

  it("leaves a stylesheet that holds `@scope` whole", () => {
    const scoped = "@scope (.a) { :is(.b > .c){x:1} } .d :where(b,c){y:1}";
    expect(exact(scoped)).toBe(scoped);
    expect(exact(".d :where(b,c){y:1}")).toBe(
      ".d :where(b), .d :where(c) {y:1}",
    );
  });

  it("leaves a stylesheet that starts with a byte-order mark whole", () => {
    const marked = "\uFEFF.a :where(b,c){x:1}";
    expect(exact(marked)).toBe(marked);
  });

  it("rewrites two rules with identical selector lists in one sheet", () => {
    expect(exact(".a :where(b, c){x:1}\n.a :where(b, c){y:2}")).toBe(
      ".a :where(b), .a :where(c) {x:1}\n.a :where(b), .a :where(c) {y:2}",
    );
  });
});

describe("spreadWrappedSelectors: input", () => {
  it("returns null for a stylesheet lightningcss cannot parse, even beside a rule it would spread", () => {
    expect(spread(".a:is(.b > .c) { x: 1 }")).toBe(".b > .c.a { x: 1 }");
    expect(
      spreadWrappedSelectors(
        ".a:is(.b > .c) { x: 1 } .d[ { x: 1 }",
        "broken.css",
      ),
    ).toBeNull();
  });
});
