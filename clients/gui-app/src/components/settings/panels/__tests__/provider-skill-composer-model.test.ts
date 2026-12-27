import { describe, expect, it } from "vitest";
import { parentDir } from "@/components/settings/panels/provider-skill-composer-model";

describe("parentDir", () => {
  it("returns the parent of a POSIX skill path", () => {
    expect(parentDir("/Users/dev/.agents/skills/find-skills")).toBe(
      "/Users/dev/.agents/skills",
    );
  });

  it("honours a Windows-style backslash path", () => {
    expect(parentDir("C:\\Users\\dev\\.codex\\skills\\deploy")).toBe(
      "C:\\Users\\dev\\.codex\\skills",
    );
  });

  it("returns null when there is no parent segment", () => {
    expect(parentDir("find-skills")).toBeNull();
    expect(parentDir("/find-skills")).toBeNull();
  });
});
