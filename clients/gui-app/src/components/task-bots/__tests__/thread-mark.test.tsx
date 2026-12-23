import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ThreadMark } from "@/components/task-bots/thread-mark";

describe("ThreadMark", () => {
  it("wears the thread spool glyph", () => {
    render(<ThreadMark className="size-4" />);
    const mark = screen.getByTestId("thread-mark");
    expect(mark.classList.contains("lucide-thread-spool")).toBe(true);
    expect(mark.classList.contains("lucide-messages-square")).toBe(false);
  });
});
