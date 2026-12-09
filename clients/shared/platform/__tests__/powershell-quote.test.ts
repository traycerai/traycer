import { describe, expect, it } from "vitest";
import { powershellSingleQuoted } from "../powershell-quote";

describe("powershellSingleQuoted", () => {
  it("doubles ASCII and U+2018-U+201B single quotes and leaves U+201C single", () => {
    const quotes = "'‘’‚‛";

    expect(powershellSingleQuoted(`a${quotes}b“c`)).toBe(
      `'a${[...quotes].map((quote) => quote + quote).join("")}b“c'`,
    );
  });
});
