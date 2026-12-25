import { beforeEach, describe, expect, it } from "vitest";
import { classifyHref } from "@/markdown/links/classify-href";
import { parse } from "../../parse-markdown";
import { forgetDocuments } from "../document";
import {
  BOLD,
  CODE,
  ITALIC,
  STRIKE,
  UNDERLINE,
  type Inline,
  type Mention,
} from "../types";
import { line, paragraph, plain, words } from "./build";

const TASK = "aaaaaaaa-0000-4000-8000-000000000000";
const AGENT = "11111111-2222-4333-8444-555555555555";

function named(value: Mention, text: string): Inline {
  return { kind: "mention", mention: value, text, marks: 0 };
}

beforeEach(forgetDocuments);

describe("marks", () => {
  it("combines nested marks as bits", () => {
    expect(parse("***a*** ~~**b**~~ <u>*c*</u> **`d`**", false)).toEqual([
      line([
        words("a", BOLD | ITALIC, null),
        plain(" "),
        words("b", STRIKE | BOLD, null),
        plain(" "),
        words("c", UNDERLINE | ITALIC, null),
        plain(" "),
        words("d", BOLD | CODE, null),
      ]),
    ]);
  });
});

describe("links", () => {
  it("links written links and bare addresses", () => {
    expect(
      parse(
        "[Docs](<https://example.com/a b>), https://example.com/x. www.example.org sam@example.com",
        false,
      ),
    ).toEqual([
      line([
        words("Docs", 0, "https://example.com/a%20b"),
        plain(", "),
        words("https://example.com/x", 0, "https://example.com/x"),
        plain(". "),
        words("www.example.org", 0, "http://www.example.org"),
        plain(" "),
        words("sam@example.com", 0, "mailto:sam@example.com"),
      ]),
    ]);
  });

  it("does not link a package version as an email", () => {
    expect(parse("install name@1.2.3 now", false)).toEqual([
      paragraph("install name@1.2.3 now"),
    ]);
  });

  it("keeps the line number on a link to a file", () => {
    expect(parse("[here](src/file.ts:12)", false)).toEqual([
      line([words("here", 0, "src/file.ts:12")]),
    ]);
    expect(classifyHref("src/file.ts:12")).toEqual({
      kind: "file",
      path: "src/file.ts",
      line: 12,
      col: null,
    });
  });

  it("leaves a javascript link with an address nothing opens", () => {
    const [block] = parse('<a href="javascript:run()">go</a>', false);

    expect(block).toEqual(line([words("go", 0, "javascript:run()")]));
    expect(classifyHref("javascript:run()")).toEqual({ kind: "ignore" });
  });

  it("raises a footnote reference and labels its definition", () => {
    expect(parse("Claim[^1].\n\n[^1]: Source.", false)).toMatchObject([
      {
        kind: "paragraph",
        inlines: [plain("Claim"), { text: "1" }, plain(".")],
      },
      { kind: "note", label: "1", blocks: [paragraph("Source.")] },
    ]);
  });
});

describe("mentions", () => {
  it("reads chat, artifact and task tags", () => {
    expect(
      parse(
        `<traycer-chat epicId="${TASK}" chatId="c-1">Helper</traycer-chat> ` +
          `<traycer-spec epicId="${TASK}" specId="s-1">Plan</traycer-spec> ` +
          `<traycer-ticket epicId="${TASK}" ticketId="t-1">Step</traycer-ticket> ` +
          `<traycer-epic epicId="${TASK}">Work</traycer-epic>`,
        false,
      ),
    ).toEqual([
      line([
        named({ kind: "chat", taskId: TASK, chatId: "c-1" }, "Helper"),
        plain(" "),
        named({ kind: "artifact", taskId: TASK, artifactId: "s-1" }, "Plan"),
        plain(" "),
        named({ kind: "artifact", taskId: TASK, artifactId: "t-1" }, "Step"),
        plain(" "),
        named({ kind: "task", taskId: TASK }, "Work"),
      ]),
    ]);
  });

  it("reads an artifact path as a link and as bare text", () => {
    const path = `/home/sample/.traycer/epics/${TASK}/artifacts/plan/index.md`;

    expect(parse(`[Plan](${path}:3:2) or ${path}.`, false)).toEqual([
      line([
        named({ kind: "artifact-path", path, line: 3, column: 2 }, "Plan"),
        plain(" or "),
        named({ kind: "artifact-path", path, line: null, column: null }, path),
        plain("."),
      ]),
    ]);
  });

  it("reads a bare agent id in prose and in inline code", () => {
    expect(parse(`ask ${AGENT} or \`${AGENT}\``, false)).toEqual([
      line([
        plain("ask "),
        named({ kind: "agent", id: AGENT, code: false }, AGENT),
        plain(" or "),
        named({ kind: "agent", id: AGENT, code: true }, AGENT),
      ]),
    ]);
  });

  it("leaves an agent id inside a code block as code", () => {
    expect(parse("```\n" + AGENT + "\n```", false)).toEqual([
      { kind: "code", language: "", text: AGENT, open: false },
    ]);
  });
});
