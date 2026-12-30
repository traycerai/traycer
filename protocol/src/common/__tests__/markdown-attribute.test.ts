import { markdownAttribute } from "@traycer/protocol/common/markdown-attribute";
import { extractMarkdownImageSources } from "@traycer/protocol/persistence/chat-transcript/markdown-image-sources";
import MarkdownIt from "markdown-it";
import { expect, it } from "vitest";

it("distinguishes a zero list start, empty attribute and missing attribute", () => {
  const [list] = new MarkdownIt().parse("0. item", {});
  expect(markdownAttribute(list, "start")).toBe("0");
  list.attrSet("title", "");
  expect(markdownAttribute(list, "title")).toBe("");
  expect(markdownAttribute(list, "missing")).toBeNull();
});

it("keeps local and escaped image sources but ignores HTML and code", () => {
  expect(
    extractMarkdownImageSources(
      "![a](<file:///tmp/a b>) ![b](dir/a\\(1\\).png) ![]()\n\n" +
        "<!-- ![](hidden) -->\n\n`![](code)` <img src='html'>",
    ),
  ).toEqual(["file:///tmp/a%20b", "dir/a(1).png", ""]);
});

it("preserves saved image keys for bracketed hosts and paths", () => {
  expect(
    extractMarkdownImageSources("![](http://[::1]:8000/img[1].png)"),
  ).toEqual(["http://%5B::1%5D:8000/img%5B1%5D.png"]);
});
