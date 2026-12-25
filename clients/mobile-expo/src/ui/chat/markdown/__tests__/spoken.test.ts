import { beforeEach, describe, expect, it } from "vitest";
import { forgetDocuments } from "../document";
import { spokenParagraphs } from "../spoken";

beforeEach(forgetDocuments);

describe("spokenParagraphs", () => {
  it("reads headings, paragraphs and quotes without their syntax", () => {
    expect(
      spokenParagraphs("# Title\n\nSome **bold**\nwords.\n\n> Quoted `code`"),
    ).toEqual(["Title", "Some bold words.", "Quoted code"]);
  });

  it("skips code, diagrams, pictures and rules", () => {
    expect(
      spokenParagraphs(
        "Before\n\n```ts\nrun()\n```\n\n```mermaid\ngraph TD\n```\n\n```wireframe\n<p>x</p>\n```\n\n![Chart](https://example.com/c.png)\n\n---\n\nAfter",
      ),
    ).toEqual(["Before", "After"]);
  });

  it("reads only the summary of a closed section and all of an open one", () => {
    expect(
      spokenParagraphs(
        "<details>\n<summary>Closed</summary>\n\nhidden\n\n</details>\n\n<details open>\n<summary>Open</summary>\n\nshown\n\n</details>",
      ),
    ).toEqual(["Closed", "Open", "shown"]);
  });

  it("gives one entry an item, nested ones included", () => {
    expect(spokenParagraphs("- one\n  1. inner\n- [x] two")).toEqual([
      "one",
      "inner",
      "two",
    ]);
  });

  it("gives one entry a table row", () => {
    expect(
      spokenParagraphs("| Name | Count |\n|---|---|\n| pear | 2 |\n| fig | |"),
    ).toEqual(["Name, Count", "pear, 2", "fig"]);
  });
});
