import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useState, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";

function MenuTree(props: { readonly container?: HTMLElement }): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent
        data-testid="parent-menu"
        container={props.container}
      >
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
          <DropdownMenuSubContent data-testid="submenu">
            <DropdownMenuItem>Nested item</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A dialog boundary is published; the root menu is told where to portal. */
function MenuWithBoundary(props: {
  readonly rootInBoundary: boolean;
}): ReactNode {
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setBoundary} data-testid="dialog-boundary">
      <DialogOverlayBoundaryContext.Provider value={boundary}>
        <MenuTree
          container={props.rootInBoundary ? (boundary ?? undefined) : undefined}
        />
      </DialogOverlayBoundaryContext.Provider>
    </div>
  );
}

/**
 * A context menu (always portalled to body) opened under a published dialog
 * boundary, holding a submenu and an open popover.
 */
function ContextSubmenuWithBoundary(): ReactNode {
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setBoundary} data-testid="dialog-boundary">
      <DialogOverlayBoundaryContext.Provider value={boundary}>
        <ContextMenu>
          <ContextMenuTrigger data-testid="context-target">
            Right click
          </ContextMenuTrigger>
          <ContextMenuContent data-testid="context-parent-menu">
            <ContextMenuSub>
              <ContextMenuSubTrigger>More</ContextMenuSubTrigger>
              <ContextMenuSubContent data-testid="context-submenu">
                <ContextMenuItem>Nested item</ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
            <Popover open>
              <PopoverTrigger>Pick</PopoverTrigger>
              <PopoverContent data-testid="context-nested-popover">
                Rows
              </PopoverContent>
            </Popover>
          </ContextMenuContent>
        </ContextMenu>
      </DialogOverlayBoundaryContext.Provider>
    </div>
  );
}

/** The node a Radix popper layer was portalled into (its wrapper's parent). */
function portalHost(layer: HTMLElement): HTMLElement | null {
  return (
    layer.closest("[data-radix-popper-content-wrapper]")?.parentElement ?? null
  );
}

async function openSubmenu(): Promise<HTMLElement> {
  const trigger = screen.getByRole("button", { name: "Open" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);
  const submenuTrigger = screen.getByRole("menuitem", { name: "More" });
  submenuTrigger.focus();
  fireEvent.keyDown(submenuTrigger, { key: "ArrowRight" });
  return screen.findByTestId("submenu");
}

afterEach(cleanup);

describe("overlay submenu portal ownership", () => {
  it("lands a submenu in the boundary its root menu portalled into, outside the root's node", async () => {
    render(<MenuWithBoundary rootInBoundary />);

    const submenu = await openSubmenu();
    const boundary = screen.getByTestId("dialog-boundary");
    expect(boundary.contains(screen.getByTestId("parent-menu"))).toBe(true);
    expect(boundary.contains(submenu)).toBe(true);
    expect(screen.getByTestId("parent-menu").contains(submenu)).toBe(false);
  });

  it("lands a submenu in document body beside a root that portalled there, not in the published boundary", async () => {
    render(<MenuWithBoundary rootInBoundary={false} />);

    const submenu = await openSubmenu();
    const boundary = screen.getByTestId("dialog-boundary");
    const parent = screen.getByTestId("parent-menu");
    expect(boundary.contains(parent)).toBe(false);
    expect(boundary.contains(submenu)).toBe(false);
    expect(parent.contains(submenu)).toBe(false);
    expect(portalHost(submenu)).toBe(document.body);
    expect(portalHost(parent)).toBe(document.body);
  });

  it("lands a context menu's submenu and nested popover in document body beside it, not in the published boundary", async () => {
    render(<ContextSubmenuWithBoundary />);

    fireEvent.contextMenu(screen.getByTestId("context-target"));
    const submenuTrigger = screen.getByRole("menuitem", { name: "More" });
    submenuTrigger.focus();
    fireEvent.keyDown(submenuTrigger, { key: "ArrowRight" });

    const submenu = await screen.findByTestId("context-submenu");
    const popover = await screen.findByTestId("context-nested-popover");
    const boundary = screen.getByTestId("dialog-boundary");
    const parent = screen.getByTestId("context-parent-menu");
    expect(portalHost(parent)).toBe(document.body);
    expect(portalHost(submenu)).toBe(document.body);
    expect(parent.contains(submenu)).toBe(false);
    expect(portalHost(popover)).toBe(document.body);
    expect(boundary.contains(popover)).toBe(false);
  });
});
