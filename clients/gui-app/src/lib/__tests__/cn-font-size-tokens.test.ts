import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";

// Register custom --text-* tokens as font sizes in cn.config.mjs. Otherwise
// a text color can displace the size when the classes merge.
describe("cn custom font-size tokens", () => {
  it("keeps a custom font size alongside a text color", () => {
    expect(cn("text-ui-sm", "text-accent-foreground")).toBe(
      "text-ui-sm text-accent-foreground",
    );
    expect(cn("text-ui-md", "text-foreground")).toBe(
      "text-ui-md text-foreground",
    );
    expect(cn("text-ui-lg", "text-muted-foreground")).toBe(
      "text-ui-lg text-muted-foreground",
    );
    expect(cn("text-ui-base", "text-primary")).toBe(
      "text-ui-base text-primary",
    );
  });

  it("collapses two custom font sizes to the last one", () => {
    expect(cn("text-ui-xs", "text-ui-sm", "text-ui-md")).toBe("text-ui-md");
  });

  it("lets a built-in font size override a custom one", () => {
    expect(cn("text-ui-sm", "text-sm")).toBe("text-sm");
  });

  it("keeps a text color alongside a later custom font size", () => {
    expect(cn("text-muted-foreground", "text-code-xs")).toBe(
      "text-muted-foreground text-code-xs",
    );
  });
});
