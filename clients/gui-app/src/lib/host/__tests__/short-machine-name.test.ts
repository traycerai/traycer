import { describe, expect, it } from "vitest";
import { shortMachineName } from "../short-machine-name";

describe("shortMachineName", () => {
  it("keeps the first DNS label whole and falls back for a leading dot", () => {
    expect(shortMachineName("build-machine.example.org")).toBe("build-machine");
    expect(shortMachineName("laptop")).toBe("laptop");
    expect(shortMachineName(".local")).toBe(".local");
  });
});
