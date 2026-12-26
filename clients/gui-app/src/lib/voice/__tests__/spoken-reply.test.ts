import { describe, expect, it } from "vitest";
import { MORE_ON_SCREEN_LINE, spokenReply } from "@/lib/voice/spoken-reply";

const CODE = "```ts\nconst x = 1;\n```";
const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";

describe("spokenReply", () => {
  it("reads headings, list items, link labels and inline code without their marks", () => {
    expect(
      spokenReply(
        "## Result\n\n- **All** checks _passed_\n- see [the run](https://example.com/run)\n\nRun `bun test` again.",
      ),
    ).toBe("Result\nAll checks passed\nsee the run\nRun bun test again.");
  });

  it.each([
    ["a code block", CODE],
    ["a table", TABLE],
  ])("says one fixed line in place of %s", (_name, markdown) => {
    expect(spokenReply(`Before.\n\n${markdown}\n\nAfter.`)).toBe(
      `Before.\n${MORE_ON_SCREEN_LINE}\nAfter.`,
    );
  });

  it("says the line once where two such blocks stand together", () => {
    expect(spokenReply(`Before.\n\n${CODE}\n\n${TABLE}\n\nAfter.`)).toBe(
      `Before.\n${MORE_ON_SCREEN_LINE}\nAfter.`,
    );
  });

  it("says the line for a reply that is only a code block", () => {
    expect(spokenReply(CODE)).toBe(MORE_ON_SCREEN_LINE);
  });

  it.each([
    ["only HTML", "<div>chart</div>"],
    ["only an encoded space", "&#32;"],
  ])(
    "says the line for a reply with nothing to read aloud: %s",
    (_name, md) => {
      expect(spokenReply(md)).toBe(MORE_ON_SCREEN_LINE);
    },
  );
});
