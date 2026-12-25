import { describe, expect, it } from "vitest";
import { previewMessage, previewPage } from "../wireframe/document";

describe("previewMessage", () => {
  it("reads a height and a web link", () => {
    expect(previewMessage('{"type":"height","height":240}')).toEqual({
      type: "height",
      height: 240,
    });
    expect(
      previewMessage('{"type":"link","url":"https://example.com/a"}'),
    ).toEqual({ type: "link", url: "https://example.com/a" });
  });

  it.each([
    "",
    "not json",
    "null",
    "42",
    '"height"',
    "[]",
    "{}",
    '{"type":"other"}',
    '{"type":"height"}',
    '{"type":"height","height":"240"}',
    '{"type":"height","height":null}',
    '{"type":"height","height":NaN}',
    '{"type":"height","height":1e999}',
    '{"type":"link"}',
    '{"type":"link","url":7}',
    '{"type":"link","url":["https://example.com"]}',
    '{"type":"link","url":"javascript:run()"}',
    '{"type":"link","url":" javascript:run()"}',
    '{"type":"link","url":"data:text/html,hello"}',
    '{"type":"link","url":"/relative"}',
  ])("ignores %s", (text) => {
    expect(previewMessage(text)).toBeNull();
  });

  it("cuts a very long address", () => {
    const url = "https://example.com/" + "a".repeat(20_000);

    expect(previewMessage(JSON.stringify({ type: "link", url }))).toEqual({
      type: "link",
      url: url.slice(0, 8192),
    });
  });
});

describe("previewPage", () => {
  const hostile = `"></iframe><script>run("&quot;")</script>' &amp; end`;

  it("keeps the HTML inside the srcdoc attribute", () => {
    const page = previewPage(hostile);
    const [, srcdoc, rest] = /srcdoc="([^"]*)"(.*)$/s.exec(page) ?? [];

    expect(rest).toBe("></iframe></body></html>");
    expect(page.match(/<\/iframe>/g)).toHaveLength(2);
    // What the browser reads back out of the attribute is the HTML as given.
    expect(srcdoc.replace(/&quot;/g, '"').replace(/&amp;/g, "&")).toContain(
      hostile,
    );
  });

  it("sandboxes the frame to scripts and forms only", () => {
    const sandboxes = [...previewPage(hostile).matchAll(/sandbox="([^"]*)"/g)];

    expect(sandboxes.map((match) => match[1])).toEqual([
      "allow-scripts allow-forms",
    ]);
  });
});
