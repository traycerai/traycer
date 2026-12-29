import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HtmlSource } from "../html-source";
import { pageText } from "../page-text";
import {
  joinText,
  PAGE_TEXT_RULES,
  textDigest,
  textPiecesIn,
} from "../passages";

const piecesOf = (html: string) =>
  Array.from(pageText(new HtmlSource(html).document));
const textsOf = (html: string) => piecesOf(html).map(({ text }) => text);

describe("what is read of a page's file", () => {
  it.each([
    { where: "a script", markup: "<script>hidden()</script>" },
    { where: "a style", markup: "<style>.hidden{}</style>" },
    { where: "a title", markup: "<title>hidden</title>" },
    { where: "a text box", markup: "<textarea>hidden</textarea>" },
    { where: "a template", markup: "<template><p>hidden</p></template>" },
    { where: "a noscript", markup: "<noscript>hidden</noscript>" },
    { where: "an iframe", markup: "<iframe>hidden</iframe>" },
    { where: "a comment", markup: "<!-- hidden -->" },
    { where: "an attribute", markup: '<img alt="hidden">' },
  ])("leaves out the text of $where", ({ markup }) => {
    expect(textsOf(`<p>one</p>${markup}<p>two</p>`)).toEqual(["one", "two"]);
  });

  it("has text that is misplaced in a table before the table, as a browser does", () => {
    expect(
      textsOf("<p>one</p><table><tr><td>cell</td>stray</tr></table>"),
    ).toEqual(["one", "stray", "cell"]);
  });
});

describe("a page's file and the page a browser makes of it", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    "<p>Buy now</p><p>Bye now</p>",
    "<p>Fish &amp; chips</p><p>Caf&eacute;s</p>",
    "<p>Ship the <b>new</b> flow</p><p><i>now</i>here</p>",
    "<p>a<!-- no -->b</p><p>c<!-- no -->d</p>",
    "<script>a()</script><style>b{}</style>x<p>one</p>y<script>c()</script>",
    "<!doctype html><head><title>No</title></head>one<p>two</p>",
    "<template><p>no</p></template>one<noscript>no</noscript>two",
    "<iframe>no</iframe>one<textarea>no</textarea>two",
    "<xmp>no</xmp><noembed>no</noembed><noframes>no</noframes>one",
    "<p>one</p><plaintext><p>no</p>",
    "<table><tr>\n<td>one</td>\n</tr></table><p>two</p>",
    "<table><tr><td>a</td>stray</tr></table><p>two</p>",
    "<table><b>one<tr><td>two</td></tr>three</table>",
    "<p>one<p>two<ul><li>three<li>four</ul><p>five",
    "<p><b>one<p>two",
    "<b>one<p>two</b>three</p>",
    "<p>if a < b &lt; c</p><p>done</p><!-- never closed",
    "<select><option>one<option>two</select><p>three</p>",
    "<select><script>go()</script><option>one</select>",
    "<svg><text>one</text></svg><p>two<br>three</p>",
    "<svg><![CDATA[x]]></svg><p>one</p>",
    "<svg><template></template><text>one</text></svg>two",
    "<svg><style>no</style><script>no</script></svg>one",
    `${"<svg>".repeat(40)}${"</svg>".repeat(40)}<p>one</p>`,
    "<frameset></frameset>",
    "<pre>\none\r\ntwo</pre><p>three&nbsp;four</p>",
    '<img alt="no"><div>one</div><div>two</div>three',
    "one</p>two</br>three</body>four</html>five",
  ])("is read the same: %s", (page) => {
    const { window } = new JSDOM(page);
    vi.stubGlobal("Text", window.Text);
    vi.stubGlobal("Element", window.Element);
    const live = Array.from(
      textPiecesIn(window.document, PAGE_TEXT_RULES),
      ({ text, onNewLine }) => ({ text, onNewLine }),
    );

    expect(
      piecesOf(page).map(({ text, onNewLine }) => ({ text, onNewLine })),
    ).toEqual(live);
  });
});

describe("a page's text as one string", () => {
  const joined = (page: string) => joinText(piecesOf(page), 100);

  it("has a line end wherever a line ends, and says where each piece starts", () => {
    const { text, starts } = joined(
      "<p>one</p><script>no</script><p><b>two</b>3</p>",
    );

    expect(text).toBe("\none\ntwo3\n");
    expect(Array.from(starts.values())).toEqual([1, 5, 8]);
  });

  it.each([
    { page: "<p>on<br>line</p>", text: "\non\nline\n" },
    { page: "<p>on<b>line</b></p>", text: "\nonline\n" },
    { page: "", text: "\n" },
  ])("is $text for $page", ({ page, text }) => {
    expect(joined(page).text).toBe(text);
  });

  it("keeps the line end before a text that has no characters", () => {
    const piece = (text: string, onNewLine: boolean) => ({ text, onNewLine });

    expect(
      joinText([piece("one", true), piece("", true), piece("two", false)], 100)
        .text,
    ).toBe(joinText([piece("one", true), piece("two", true)], 100).text);
  });

  it("stops once it has more characters than it may read, and ends no line there", () => {
    const pieces = piecesOf("<p>one</p><p>two</p><p>three</p>");

    expect(joinText(pieces, 4).text).toBe("\none\ntwo");
  });

  it("has a digest that tells every one of many texts apart", () => {
    const texts = Array.from({ length: 50_000 }, (_, index) => `$${index}`);

    expect(new Set(texts.map(textDigest)).size).toBe(texts.length);
    expect(texts.map(textDigest).every(Number.isSafeInteger)).toBe(true);
  });
});
