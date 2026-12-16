import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NewBotsDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { setNewBotsDetailedView } from "@/stores/courier/courier-detailed-view-store";

afterEach(() => {
  cleanup();
  setNewBotsDetailedView(false);
});

function expectIcon(button: HTMLElement, expected: string): void {
  expect(button.querySelector(`svg.${expected}`)).not.toBeNull();
  const other = expected === "lucide-eye" ? "lucide-eye-closed" : "lucide-eye";
  expect(button.querySelector(`svg.${other}`)).toBeNull();
}

describe("New task Detailed view eye icon", () => {
  it("tracks Focused and Detailed view across a click", () => {
    setNewBotsDetailedView(false);
    render(<NewBotsDetailedViewToggle />);
    const button = screen.getByTestId("courier-detailed-view-toggle");
    expectIcon(button, "lucide-eye-closed");

    fireEvent.click(button);
    expectIcon(button, "lucide-eye");

    fireEvent.click(button);
    expectIcon(button, "lucide-eye-closed");
  });
});
