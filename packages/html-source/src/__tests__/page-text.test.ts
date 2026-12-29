import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findPassage,
  PAGE_TEXT_RULES,
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  textPiecesIn,
} from "../index";

const alone = (quote: string) => ({ quote, before: "", after: "" });

describe("what findPassage reads of a page's file", () => {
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
    const page = `<p>one</p>${markup}<p>two</p>`;

    expect(
      findPassage(page, { quote: "hidden", before: "one", after: "two" }),
    ).toBeNull();
    expect(
      findPassage(page, { quote: "one", before: "", after: "two" })?.passage,
    ).toEqual({ quote: "one", before: "", after: " two" });
  });

  const QUOTED = "<p>one</p><p>Ship today</p><p>two</p>";

  it.each([
    { why: "CDATA in a drawing", markup: "<svg><![CDATA[x]]></svg>" },
    {
      why: "text in a table between its cells",
      markup: "<table><tr><td>a</td>stray</tr></table>",
    },
    { why: "a set of frames", markup: "<frameset></frameset>" },
    {
      why: "a template in a drawing",
      markup: "<svg><template></template></svg>",
    },
    {
      why: "a script in a list to choose from",
      markup: "<select><script>go()</script></select>",
    },
  ])("finds no place anywhere on a page with $why", ({ markup }) => {
    const passage = { quote: "Ship today", before: "one", after: "two" };

    expect(findPassage(QUOTED, passage)).not.toBeNull();
    expect(findPassage(`${QUOTED}${markup}`, passage)).toBeNull();
  });

  it.each([
    {
      what: "paragraphs and list items left open",
      page: "<p>one<p>two<ul><li>three<li>four</ul>",
      quote: "one two three four",
    },
    { what: "a less-than sign", page: "<p>if a < b</p>", quote: "if a < b" },
    { what: "a written less-than", page: "<p>&lt;b></p>", quote: "<b>" },
    {
      what: "white space between cells",
      page: "<table>\n <tbody>\n <tr>\n <td>one</td>\n <td>two</td>\n </tr>\n </tbody>\n </table>",
      quote: "one two",
    },
    {
      what: "a comment that is never closed",
      page: "<p>Ship today</p><!-- hidden",
      quote: "Ship today",
    },
  ])("reads a page with $what", ({ page, quote }) => {
    expect(findPassage(page, alone(quote))).not.toBeNull();
  });
});

describe("a page's file and the page a browser makes of it", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const QUOTE = "the kitchen closes at eleven on Sunday";
  const around = (before: string, after: string) =>
    `${before}<p>${QUOTE}</p>${after}`;

  it.each([
    around("<p>Buy now</p>", "<p>Bye now</p>"),
    around("<p>Fish &amp; chips</p>", "<p>Caf&eacute;s</p>"),
    around("<p>Ship the <b>new</b> flow</p>", "<p><i>now</i>here</p>"),
    around("<p>a<!-- no -->b</p>", "<p>c<!-- no -->d</p>"),
    around("<script>a()</script><style>b{}</style>x", "y<script>c()</script>"),
    around("<!doctype html><head><title>No</title></head>one", "two"),
    around("<template><p>no</p></template>one", "<noscript>no</noscript>two"),
    around("<iframe>no</iframe>one", "<textarea>no</textarea>two"),
    around("<table><tr>\n<td>one</td>\n</tr></table>", "<p>two</p>"),
    around("<p>one<p>two<ul><li>three<li>four</ul>", "<p>five"),
    around("<p>if a < b &lt; c</p>", "<p>done</p><!-- never closed"),
    around("<select><option>one<option>two</select>", "<p>three</p>"),
    around("<svg><text>one</text></svg>", "<p>two<br>three</p>"),
    around("<pre>\none\r\ntwo</pre>", "<p>three&nbsp;four</p>"),
    around('<img alt="no"><div>one</div>', "<div>two</div>three"),
  ])("have the same words beside a quote: %s", (page) => {
    const { window } = new JSDOM(page);
    vi.stubGlobal("Text", window.Text);
    vi.stubGlobal("Element", window.Element);

    const live = passageFinder(
      textPiecesIn(window.document, PAGE_TEXT_RULES),
      SEARCHED_PAGE_MAX_CHARS,
    )(alone(QUOTE), true);

    if (live === null) throw new Error("the live page has no such quote");
    const passage = { quote: QUOTE, before: live.before, after: live.after };
    expect(findPassage(page, passage)?.passage).toEqual(passage);
  });
});

describe("a page that is read in steps of 8 KB", () => {
  const STEP = 8 * 1024;
  const paddings = Array.from({ length: 41 }, (_, index) => STEP - 32 + index);

  it("finds a quote, a tag and an entity at the right place across a step", () => {
    for (const padding of paddings) {
      const first = "<p>Buy: <b>Ship</b> &amp; save today</p>";
      const second = "<p>Get: <b>Send</b> &amp; hold later</p>";
      const open = `<p>${"x".repeat(padding - 7)}</p>`;
      const between = `<p>${"y".repeat(STEP - first.length - 7)}</p>`;
      const page = `${open}${first}${between}${second}`;

      expect(
        findPassage(page, {
          quote: "Ship & save",
          before: "Buy: ",
          after: " today",
        })?.offset,
      ).toBe(page.indexOf("Ship"));
      expect(
        findPassage(page, {
          quote: "Send & hold",
          before: "Get: ",
          after: " later",
        })?.offset,
      ).toBe(page.indexOf("Send"));
    }
  });
});
