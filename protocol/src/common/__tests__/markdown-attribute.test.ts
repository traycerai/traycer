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
