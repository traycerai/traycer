import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NewBotsDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import {
  setNewBotsDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye at the top of the New task screen: it shows the view new bots start
 * in, as the eye before it is chosen and as the labelled pill after, and a
 * click flips the default kept on this device.
 */

afterEach(() => {
  cleanup();
  setNewBotsDetailedView(false);
});

function Default(): string {
  return useNewBotsDetailedView() ? "detailed" : "focused";
}

function mount(): void {
  render(
    <>
      <NewBotsDetailedViewToggle />
      <span data-testid="default">
        <Default />
      </span>
    </>,
  );
}

describe("the New task screen's Detailed view eye", () => {
  it("is the eye while new bots start Focused, and goes to Detailed on a click", () => {
    setNewBotsDetailedView(false);
    mount();
    const eye = screen.getByTestId("courier-detailed-view-toggle");
    expect(eye.getAttribute("aria-label")).toBe("Detailed view");

    fireEvent.click(eye);

    expect(screen.getByTestId("default").textContent).toBe("detailed");
  });

  it("is the pill while new bots start Detailed, and goes back to Focused on a click", () => {
    setNewBotsDetailedView(true);
    mount();
    const pill = screen.getByTestId("courier-detailed-view-toggle");
    expect(pill.getAttribute("aria-label")).toBe("Leave detailed view");

    fireEvent.click(pill);

    expect(screen.getByTestId("default").textContent).toBe("focused");
  });
});
