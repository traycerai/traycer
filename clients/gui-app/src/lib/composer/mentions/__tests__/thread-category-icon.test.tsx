import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { threadCategoryIcon } from "@/lib/composer/mentions/mention-entry-display";

describe("Threads mention category", () => {
  it("renders the thread spool glyph", () => {
    const { container } = render(threadCategoryIcon());
    const icon = container.querySelector("svg");
    if (icon === null) throw new Error("Threads category icon did not render");
    expect(icon.classList.contains("lucide-thread-spool")).toBe(true);
    expect(icon.classList.contains("lucide-messages-square")).toBe(false);
  });
});
