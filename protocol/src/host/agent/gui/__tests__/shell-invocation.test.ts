import { describe, expect, it } from "vitest";

import { typedCommand } from "@traycer/protocol/host/agent/gui/shell-invocation";

describe("typedCommand", () => {
  it("keeps a backslash that double quotes do not let it escape", () => {
    expect(
      typedCommand("command", {
        command: `bash -lc "printf '%s' '\\d' \\"x\\""`,
      }),
    ).toBe(`printf '%s' '\\d' "x"`);
  });
});
