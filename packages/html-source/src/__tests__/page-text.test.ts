import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HtmlSource } from "../html-source";
import { pageText } from "../page-text";
import { PAGE_TEXT_RULES, textPiecesIn } from "../passages";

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

  it("says where each piece starts in all the text that is read", () => {
    const pieces = piecesOf("<p>one</p><script>no</script><p><b>two</b>3</p>");

    expect(pieces.map(({ start }) => start)).toEqual([0, 3, 6]);
  });
});
