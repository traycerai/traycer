import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "../../parse-markdown";
import { forgetDocuments } from "../document";
import type { Block, ListItem } from "../types";
import { line, paragraph, plain, words } from "./build";
import { BOLD, CODE, LOWERED, RAISED } from "../types";

function item(checked: boolean | null, blocks: readonly Block[]): ListItem {
  return { checked, blocks };
}

function bullets(items: readonly ListItem[]): Block {
  return { kind: "list", start: null, loose: false, rtl: false, items };
}

function numbered(start: number, items: readonly ListItem[]): Block {
  return { kind: "list", start, loose: false, rtl: false, items };
}

beforeEach(forgetDocuments);

describe("lists", () => {
  it("nests numbered and bulleted lists and keeps the first number", () => {
    expect(
      parse("3. three\n   - inner\n     1. deepest\n4. four", false),
    ).toEqual([
      numbered(3, [
        item(null, [
          paragraph("three"),
          bullets([
            item(null, [
              paragraph("inner"),
              numbered(1, [item(null, [paragraph("deepest")])]),
            ]),
          ]),
        ]),
        item(null, [paragraph("four")]),
      ]),
    ]);
  });

  it("records which tasks are done", () => {
    expect(parse("- [x] done\n- [ ] left\n- note", false)).toEqual([
      bullets([
        item(true, [paragraph("done")]),
        item(false, [paragraph("left")]),
        item(null, [paragraph("note")]),
      ]),
    ]);
  });

  it("marks a list with blank lines between its items as loose", () => {
    expect(parse("- one\n\n- two", false)).toEqual([
      {
        kind: "list",
        start: null,
        loose: true,
        rtl: false,
        items: [item(null, [paragraph("one")]), item(null, [paragraph("two")])],
      },
    ]);
  });

  it("records the tasks of a loose list without their brackets", () => {
    expect(parse("- [x] done\n\n- [ ] left", false)).toEqual([
      {
        kind: "list",
        start: null,
        loose: true,
        rtl: false,
        items: [
          item(true, [paragraph("done")]),
          item(false, [paragraph("left")]),
        ],
      },
    ]);
  });

  it("keeps a fence inside its list item", () => {
    expect(parse("- run\n\n  ```sh\n  ls -a\n  ```", false)).toMatchObject([
      {
        kind: "list",
        items: [
          {
            blocks: [
              paragraph("run"),
              { kind: "code", language: "sh", text: "ls -a", open: false },
            ],
          },
        ],
      },
    ]);
  });
});

describe("allowed HTML", () => {
  it("reads details with its summary, body and open state", () => {
    expect(
      parse(
        "<details open>\n<summary>More</summary>\n\nHidden **part**\n\n</details>",
        false,
      ),
    ).toEqual([
      {
        kind: "details",
        open: true,
        summary: [plain("More")],
        blocks: [line([plain("Hidden "), words("part", BOLD, null)])],
      },
    ]);
  });

  it("applies sub, sup, kbd and br to the words", () => {
    expect(
      parse("H<sub>2</sub>O x<sup>2</sup><br>press <kbd>Esc</kbd>", false),
    ).toEqual([
      line([
        plain("H"),
        words("2", LOWERED, null),
        plain("O x"),
        words("2", RAISED, null),
        plain("\npress "),
        words("Esc", CODE, null),
      ]),
    ]);
  });

  it("reads the size of an image", () => {
    expect(
      parse(
        '<img src="https://example.com/a.png" alt="Chart" width="40" height="30">',
        false,
      ),
    ).toEqual([
      {
        kind: "pictures",
        pictures: [
          {
            src: "https://example.com/a.png",
            alt: "Chart",
            href: null,
            width: 40,
            height: 30,
          },
        ],
      },
    ]);
  });
});

describe("HTML that must not run or show", () => {
  it("drops scripts, styles and event handlers", () => {
    expect(
      parse(
        '<script>alert("x")</script>\n\n<style>p { color: red }</style>\n\n<b onclick="run()">safe</b>',
        false,
      ),
    ).toEqual([line([words("safe", BOLD, null)])]);
  });

  it("keeps an unknown tag as literal text", () => {
    expect(parse("<quoted_section>hello</quoted_section>", false)).toEqual([
      paragraph("<quoted_section>hello</quoted_section>"),
    ]);
  });
});

describe("tables", () => {
  it("reads alignment, escaped pipes and pads a short row", () => {
    const [table] = parse(
      "| L | C | R |\n|:--|:-:|--:|\n| a \\| b | two |",
      false,
    );

    expect(table).toMatchObject({
      kind: "table",
      table: {
        align: ["left", "center", "right"],
        head: [{ text: "L" }, { text: "C" }, { text: "R" }],
        rows: [[{ text: "a | b" }, { text: "two" }, { text: "", blocks: [] }]],
      },
    });
  });
});

describe("text direction and encoding", () => {
  it("reads a paragraph right to left when its first letter does", () => {
    expect(
      parse("🎉 שלום world\n\nhello שלום\n\n123 مرحبا\n\n👍🏽", false).map(
        (block) => (block.kind === "paragraph" ? block.rtl : null),
      ),
    ).toEqual([true, false, true, false]);
  });

  it("reads a right-to-left list as right to left", () => {
    expect(parse("- שלום", false)).toMatchObject([{ kind: "list", rtl: true }]);
  });

  it("keeps emoji whole", () => {
    expect(parse("ok 👩‍👩‍👧 done", false)).toEqual([paragraph("ok 👩‍👩‍👧 done")]);
  });

  it("ignores a leading BOM and reads CRLF like LF", () => {
    const windows = parse("\ufeff# T\r\n\r\n```\r\na\r\nb\r\n```", false);
    forgetDocuments();

    expect(windows).toEqual(parse("# T\n\n```\na\nb\n```", false));
    expect(windows).toMatchObject([
      { kind: "heading", depth: 1, inlines: [plain("T")] },
      { kind: "code", text: "a\nb" },
    ]);
  });
});
