import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameCommentsToolbar } from "@/components/comments/frame-comments";

afterEach(cleanup);

describe("<FrameCommentsToolbar />", () => {
  it("reflects whether Comments mode is active and reports a toggle request", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <FrameCommentsToolbar active={false} openCount={0} onToggle={onToggle} />,
    );

    const button = screen.getByRole("button", { name: "Comments" });
    expect(button.getAttribute("aria-pressed")).toBe("false");

    await user.click(button);

    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("shows the pressed state the caller gives it", () => {
    render(
      <FrameCommentsToolbar active openCount={0} onToggle={() => undefined} />,
    );

    expect(
      screen
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
