import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CourierReactionChoices } from "@/components/courier/courier-reaction-choices";
import {
  COURIER_REACTION_EMOJI,
  courierReactionAfterPick,
} from "@/components/courier/courier-reactions";

describe("courierReactionAfterPick", () => {
  it("sets the picked reaction or clears the same one", () => {
    expect(courierReactionAfterPick("🎉", null)).toBe("🎉");
    expect(courierReactionAfterPick("🎉", "👍")).toBe("🎉");
    expect(courierReactionAfterPick("🎉", "🎉")).toBeNull();
  });
});

describe("CourierReactionChoices", () => {
  it("renders the six choices in shared order with names and reports picks", () => {
    const onPicked = vi.fn();
    render(
      <CourierReactionChoices
        size="row"
        current={null}
        tabIndex={0}
        onPicked={onPicked}
      />,
    );
    const keys = screen.getAllByTestId("courier-reaction-choice");
    expect(
      keys.map((key) => key.getAttribute("data-courier-reaction-choice")),
    ).toEqual([...COURIER_REACTION_EMOJI]);
    expect(keys.map((key) => key.getAttribute("aria-label"))).toEqual([
      "Thumbs up",
      "Eyes",
      "Check mark",
      "Party popper",
      "Heart",
      "Smile",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Eyes" }));
    expect(onPicked).toHaveBeenCalledExactlyOnceWith("👀");
  });

  it("labels and presses the viewer's choice, clearing it on click", () => {
    const onPicked = vi.fn();
    render(
      <CourierReactionChoices
        size="row"
        current="👍"
        tabIndex={-1}
        onPicked={onPicked}
      />,
    );
    const own = screen.getByRole("button", {
      name: "You reacted with thumbs up. Remove",
    });
    expect(own.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(own);
    expect(onPicked).toHaveBeenCalledExactlyOnceWith(null);
  });

  it.each(["row", "touch"] as const)("renders %s targets", (size) => {
    const { container } = render(
      <CourierReactionChoices
        size={size}
        current={null}
        tabIndex={0}
        onPicked={vi.fn()}
      />,
    );
    expect(
      container.querySelectorAll('[data-testid="courier-reaction-choice"]'),
    ).toHaveLength(6);
  });
});
