import { beforeEach, describe, expect, it, vi } from "vitest";
import { drawnMarkdownTree } from "@/markdown/drawn-markdown";
import {
  DrawnMarkdownTexts,
  drawnMarkdownText,
} from "@/markdown/drawn-markdown-text";

// The real parser, counted: parsing is what `DrawnMarkdownTexts` saves.
vi.mock("../drawn-markdown", async (importActual) => {
  const actual = await importActual<typeof import("../drawn-markdown")>();
  return {
    drawnMarkdownBlocks: vi.fn(actual.drawnMarkdownBlocks),
    drawnMarkdownTree: vi.fn(actual.drawnMarkdownTree),
  };
});

describe("drawnMarkdownText", () => {
  it("projects markdown links and code as rendered text, not markdown syntax", () => {
    const text = drawnMarkdownText(
      [
        "Read [Traycer docs](https://example.test/docs) and `inlineCode`.",
        "",
        "```ts",
        "const answer = 42;",
        "```",
      ].join("\n"),
    );

    expect(text).toContain("Traycer docs");
    expect(text).toContain("inlineCode");
    expect(text).toContain("const answer = 42;");
    expect(text).not.toContain("https://example.test/docs");
    expect(text).not.toContain("```");
    expect(text).not.toContain("[Traycer docs]");
  });

  it("indexes every occurrence in a wireframe fence's raw source", () => {
    const text = drawnMarkdownText(
      [
        "```wireframe",
        '<button class="primary">Save</button><script>track("Save")</script>',
        "```",
      ].join("\n"),
    );

    expect(text).toContain("Save");
    expect(text.match(/Save/g)).toHaveLength(2);
    expect(text).toContain('<button class="primary">');
    expect(text).toContain('<script>track("Save")</script>');
  });

  it("keeps a wireframe fence's source when its info string carries metadata", () => {
    const text = drawnMarkdownText(
      [
        '```wireframe title="Checkout"',
        '<button class="primary">Save</button><script>track("Save")</script>',
        "```",
      ].join("\n"),
    );

    expect(text).toContain("Save");
    expect(text.match(/Save/g)).toHaveLength(2);
    expect(text).toContain('<button class="primary">');
    expect(text).toContain('<script>track("Save")</script>');
  });

  it("keeps a wireframes or wireframe-json fence's raw body, not promoted to a wireframe", () => {
    const pluralText = drawnMarkdownText(
      ["```wireframes", '<div class="card">Save</div>', "```"].join("\n"),
    );
    const jsonText = drawnMarkdownText(
      ["```wireframe-json", '<div class="card">Save</div>', "```"].join("\n"),
    );

    expect(pluralText).toContain('<div class="card">');
    expect(jsonText).toContain('<div class="card">');
  });

  it("keeps a capitalised Wireframe fence's raw body, since the match is case-sensitive", () => {
    const text = drawnMarkdownText(
      ["```Wireframe", '<div class="card">Save</div>', "```"].join("\n"),
    );

    expect(text).toContain('<div class="card">');
  });

  it("keeps a mermaid fence's full source, including labels", () => {
    const text = drawnMarkdownText(
      ["```mermaid", "graph TD", "  A[Save] --> B[Save]", "```"].join("\n"),
    );

    expect(text).toContain("graph TD");
    expect(text).toContain("A[Save] --> B[Save]");
    expect(text.match(/Save/g)).toHaveLength(2);
  });

  it("keeps a plain fence's body as-is", () => {
    const text = drawnMarkdownText(
      ["```ts", 'const label = "Save";', "```"].join("\n"),
    );

    expect(text).toContain('const label = "Save";');
  });

  it("joins a word and a phrase that bold runs into", () => {
    expect(drawnMarkdownText("A part**ly** bold, a whole *phrase* here")).toBe(
      "A partly bold, a whole phrase here",
    );
  });

  it.each([
    ["a soft line break", "over the\nbreak"],
    ["two trailing spaces", "over the  \nbreak"],
    ["a trailing backslash", "over the\\\nbreak"],
  ])("reads %s inside a paragraph as one space", (_name, markdown) => {
    expect(drawnMarkdownText(markdown)).toBe("over the break");
  });

  it("reads character references and escapes as the characters drawn", () => {
    expect(drawnMarkdownText("Vec&lt;T&gt; &amp; \\*stars\\*")).toBe(
      "Vec<T> & *stars*",
    );
  });

  // Only the last block is repaired, as one still being written.
  it("keeps an unfinished link as written where more follows it", () => {
    expect(
      drawnMarkdownText("[label](https://example.test/partial\n\nnext"),
    ).toBe("[label](https://example.test/partial\nnext");
  });

  it("leaves out a footnote definition that stands alone, which draws nothing", () => {
    expect(drawnMarkdownText("Claim[^a].\n\n[^a]: the source")).not.toContain(
      "the source",
    );
    expect(drawnMarkdownText("Claim[^a].\n[^a]: the source")).toContain(
      "the source",
    );
  });

  it("leaves out script text", () => {
    expect(drawnMarkdownText("shown <script>hidden()</script> here")).toBe(
      "shown here",
    );
  });

  it("never runs two paragraphs, cells or list items into one line", () => {
    expect(
      drawnMarkdownText(
        "one\n\ntwo\n\n| three | four |\n|---|---|\n| five | six |\n\n- seven\n- eight",
      ),
    ).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight");
  });

  it("leaves out the words inside a chat reference, whose chip draws the chat's title", () => {
    expect(
      drawnMarkdownText(
        'Ask <traycer-chat epicId="e1" chatId="c1">old name</traycer-chat> today',
      ),
    ).toBe("Ask\ntoday");
  });
});

describe("DrawnMarkdownTexts", () => {
  const parse = vi.mocked(drawnMarkdownTree);
  const parsedBlocks = (): ReadonlyArray<string> =>
    parse.mock.calls.map(([block]) => block.trim());

  beforeEach(() => {
    parse.mockClear();
  });

  it("parses only the blocks that can hold the query's words", () => {
    const read = new DrawnMarkdownTexts().forSearch("beta");

    expect(read("alpha text\n\nbeta text")).toBe("beta text");
    expect(parsedBlocks()).toEqual(["beta text"]);
  });

  it("parses a block once over several searches", () => {
    const texts = new DrawnMarkdownTexts();

    texts.forSearch("al")("alpha text");
    texts.forSearch("alp")("alpha text");
    expect(texts.forSearch("alpha")("alpha text")).toBe("alpha text");

    expect(parsedBlocks()).toEqual(["alpha text"]);
  });

  it("parses only the block that changed while a message grows", () => {
    const texts = new DrawnMarkdownTexts();

    texts.forSearch("s")("settled words\n\nstill");
    parse.mockClear();
    expect(texts.forSearch("s")("settled words\n\nstill streaming")).toBe(
      "settled words\nstill streaming",
    );

    expect(parsedBlocks()).toEqual(["still streaming"]);
  });

  it.each([
    ["is partly bold", "part**ly** so", "partly", "partly so"],
    [
      "a link ends inside of",
      "[plug-in](https://example.com)s",
      "plug-ins",
      "plug-ins",
    ],
    [
      "a titled link ends inside of",
      '[Java](https://example.com "site")Script',
      "JavaScript",
      "JavaScript",
    ],
    [
      "a link and bold text share",
      "[Java](https://example.com)**Script**",
      "JavaScript",
      "JavaScript",
    ],
    [
      "a reference link ends inside of",
      "> [Java][ref]Script\n>\n> [ref]: https://example.com",
      "JavaScript",
      "JavaScript",
    ],
  ])("finds a word that %s", (_name, markdown, query, drawn) => {
    expect(new DrawnMarkdownTexts().forSearch(query)(markdown)).toBe(drawn);
  });
});
