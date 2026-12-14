import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { PaletteItemRow } from "../palette-item-row";
import { useBrowserHostCommandGuard } from "../use-browser-host-command-guard";

afterEach(cleanup);

function HostList(props: {
  readonly first: string;
  readonly second: "enabled" | "disabled" | "removed";
  readonly choose: (value: string) => void;
}) {
  const guard = useBrowserHostCommandGuard("palette");
  return (
    <Command {...guard.handlers}>
      <CommandInput />
      <CommandList>
        <PaletteItemRow
          data-browser-host-choice="true"
          value={props.first}
          onSelect={props.choose}
        >
          {props.first}
        </PaletteItemRow>
        {props.second !== "removed" && (
          <PaletteItemRow
            key={props.second}
            data-browser-host-choice="true"
            value="Beta"
            disabled={props.second === "disabled"}
            onSelect={props.choose}
          >
            Beta
          </PaletteItemRow>
        )}
      </CommandList>
    </Command>
  );
}

it.each([
  ["Alpha sandbox", "removed"],
  ["Follow task host", "disabled"],
] as const)(
  "does not arm %s when the arrow destination is %s before keyup",
  (first, second) => {
    const choose = vi.fn<(value: string) => void>();
    const view = render(
      <HostList first={first} second="enabled" choose={choose} />,
    );
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true }).textContent).toBe(
      "Beta",
    );
    view.rerender(<HostList first={first} second={second} choose={choose} />);
    expect(screen.getByRole("option", { selected: true }).textContent).toBe(
      first,
    );
    fireEvent.keyUp(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(choose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Home" });
    fireEvent.keyUp(input, { key: "Home" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(choose).toHaveBeenCalledWith(first);
  },
);
