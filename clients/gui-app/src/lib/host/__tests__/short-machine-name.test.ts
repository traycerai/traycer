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
  });

  it.each([
    "192.168.1.2",
    "192.168.1.2.nip.io",
    "1234.host.internal",
    "fe80::1",
    "2001:db8::ff00:42:8329",
    "::ffff:192.168.1.2",
    "[2001:db8::1].example.org",
  ])("keeps %s whole", (name) => {
    expect(shortMachineName(name)).toBe(name);
  });

  it("still shortens a name that only begins with a digit", () => {
    expect(shortMachineName("3d-printer.lab.example.org")).toBe("3d-printer");
  });
});
