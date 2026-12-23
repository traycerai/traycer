import { describe, expect, it } from "vitest";
import { shortMachineName } from "../short-machine-name";

describe("shortMachineName", () => {
  it("keeps the first DNS label whole and falls back for a leading dot", () => {
    expect(shortMachineName("build-machine.example.org")).toBe("build-machine");
    expect(shortMachineName("studio.local")).toBe("studio");
    expect(shortMachineName("studio.example")).toBe("studio.example");
    expect(shortMachineName("laptop")).toBe("laptop");
    expect(shortMachineName(".local")).toBe(".local");
    expect(shortMachineName("Studio 2. Editing")).toBe("Studio 2. Editing");
    expect(shortMachineName("192.168.1.2")).toBe("192.168.1.2");
  });
});
