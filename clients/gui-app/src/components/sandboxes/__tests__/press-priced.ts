import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";

/**
 * A press on a wake, then a second one once its price has been seen: the guard
 * reads `Date.now`, so only the second press's clock is moved.
 */
export function pressPriced(control: () => HTMLElement): void {
  fireEvent.click(control());
  pressSeenOffer(control);
}

/** The press that answers an offer already on screen. */
export function pressSeenOffer(control: () => HTMLElement): void {
  const later = Date.now() + 501;
  const clock = vi.spyOn(Date, "now").mockReturnValue(later);
  fireEvent.click(control());
  clock.mockRestore();
}
