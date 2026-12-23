import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

function hoverHints(control: HTMLElement): ReadonlyArray<string | null> {
  fireEvent.pointerMove(control, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(1_000);
  });
  return screen.queryAllByRole("tooltip").map((hint) => hint.textContent);
}

describe("<Button /> hints", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says an icon-only button's name on hover", () => {
    render(<Button size="icon-sm" aria-label="Close group" />);

    expect(hoverHints(screen.getByRole("button"))).toEqual(["Close group"]);
  });

  it("leaves an icon button that already has a tooltip with that one", () => {
    render(
      <TooltipWrapper
        label="Refresh diff (F5)"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button size="icon-sm" aria-label="Refresh diff" />
      </TooltipWrapper>,
    );

    expect(hoverHints(screen.getByRole("button"))).toEqual([
      "Refresh diff (F5)",
    ]);
  });

  it("turns off with a reason, still focusable, and says it", () => {
    const onClick = vi.fn();
    render(
      <Button disabledReason="Needs a connected computer" onClick={onClick}>
        Clean up
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Clean up" });

    fireEvent.click(button);

    expect(onClick).not.toHaveBeenCalled();
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const described = { description: "Needs a connected computer" };
    expect(screen.getByRole("button", described)).toBe(button);
    expect(hoverHints(button)).toEqual(["Needs a connected computer"]);
    // Once, not once from the button and again from the open tooltip.
    expect(screen.getByRole("button", described)).toBe(button);
  });

  it("keeps a menu item that is off in the menu, inert, with its reason", () => {
    const onSelect = vi.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabledReason="Already first" onSelect={onSelect}>
            Move up
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const item = screen.getByRole("menuitem", { name: "Move up" });

    fireEvent.click(item);

    expect(onSelect).not.toHaveBeenCalled();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(hoverHints(item)).toEqual(["Already first"]);
  });
});
