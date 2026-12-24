import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandNoMatch,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NoMatchState } from "@/components/ui/empty-state";

afterEach(cleanup);

function SearchedMenu() {
  const [query, setQuery] = useState("zzz");
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>Profiles</DropdownMenuTrigger>
      <DropdownMenuContent>
        <input
          aria-label="Search profiles"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query === "" ? (
          <DropdownMenuItem>Work</DropdownMenuItem>
        ) : (
          <NoMatchState
            things="profiles"
            query={query}
            note={null}
            onClear={() => setQuery("")}
            size="inline"
            testId={undefined}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe("Clear search from the keyboard", () => {
  it.each(["{Enter}", " "])(
    "empties a command list's field with %j and goes back to it",
    async (key) => {
      const user = userEvent.setup();
      render(
        <Command>
          <CommandInput aria-label="Search tabs" />
          <CommandList>
            <CommandNoMatch things="tabs" empty={null} />
            <CommandItem value="Release notes">Release notes</CommandItem>
          </CommandList>
        </Command>,
      );
      const field = screen.getByRole("combobox");
      await user.type(field, "zzz");
      expect(screen.queryByText("Release notes")).toBeNull();

      // One of them, not the field's icon too.
      const clear = screen.getByRole("button", { name: "Clear search" });
      await user.tab();
      expect(document.activeElement).toBe(clear);
      await user.keyboard(key);

      expect(screen.getByText("Release notes")).toBeTruthy();
      expect(document.activeElement).toBe(field);
      await user.keyboard("rel");
      expect(field).toHaveProperty("value", "rel");
    },
  );

  it.each(["{Enter}", " "])(
    "clears a field with matches with %j on its icon, and picks no row",
    async (key) => {
      const user = userEvent.setup();
      const onSelect = vi.fn();
      render(
        <Command>
          <CommandInput aria-label="Search tabs" />
          <CommandList>
            <CommandItem value="Release notes" onSelect={onSelect}>
              Release notes
            </CommandItem>
          </CommandList>
        </Command>,
      );
      const field = screen.getByRole("combobox");
      await user.type(field, "rel");

      await user.tab();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Clear search" }),
      );
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Clear search",
      );
      await user.keyboard(key);

      expect(field).toHaveProperty("value", "");
      expect(document.activeElement).toBe(field);
      expect(onSelect).not.toHaveBeenCalled();
    },
  );

  it("has a press in the field that does the same, only while there is text", async () => {
    const user = userEvent.setup();
    render(
      <Command>
        <CommandInput aria-label="Search tabs" />
        <CommandList>
          <CommandItem value="Release notes">Release notes</CommandItem>
        </CommandList>
      </Command>,
    );
    const field = screen.getByRole("combobox");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await user.type(field, "rel");

    await user.click(screen.getByRole("button", { name: "Clear search" }));

    expect(field).toHaveProperty("value", "");
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("empties the field on Escape first, and leaves the next one to its surface", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Tabs</DialogTitle>
          <Command>
            <CommandInput aria-label="Search tabs" />
            <CommandList>
              <CommandItem value="Release notes">Release notes</CommandItem>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>,
    );
    const field = screen.getByRole("combobox");
    await user.type(field, "rel");

    await user.keyboard("{Escape}");
    expect(field).toHaveProperty("value", "");
    expect(document.activeElement).toBe(field);
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("takes Tab from Back to the field to its icon, as they are drawn", async () => {
    const user = userEvent.setup();
    render(
      <Command>
        <CommandInput
          aria-label="Search tabs"
          leading={<button type="button">Back</button>}
        />
        <CommandList>
          <CommandItem value="Release notes">Release notes</CommandItem>
        </CommandList>
      </Command>,
    );
    const field = screen.getByRole("combobox");
    await user.type(field, "rel");

    screen.getByRole("button", { name: "Back" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(field);
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Clear search" }),
    );
  });

  it("is a menu's own item, and leaves the menu open", async () => {
    const user = userEvent.setup();
    render(<SearchedMenu />);
    const clear = screen.getByRole("menuitem", { name: "Clear search" });

    clear.focus();
    await user.keyboard("{Enter}");

    expect(screen.getByRole("menuitem", { name: "Work" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Search profiles" }),
    );
  });
});
