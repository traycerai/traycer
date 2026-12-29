import { useState, type ReactElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouterState: (options: { readonly select: (state: unknown) => unknown }) =>
    options.select({ location: { pathname: "/epics/e1/t1", search: {} } }),
}));

import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TileFindOwnerBridge } from "@/components/epic-canvas/tile-find/tile-find-owner-bridge";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { subscribeDialogSurfaces } from "@/components/ui/dialog-surfaces";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useTileFindStore } from "@/stores/tile-find";

function ownerBlockerReason(): string | undefined {
  return useTileFindStore.getState().ownerBlocker?.reason;
}

function renderBridge(popover: (open: boolean) => ReactElement) {
  const tree = (open: boolean): ReactElement => (
    <>
      <TileFindOwnerBridge />
      {popover(open)}
    </>
  );
  const view = render(tree(true));
  return {
    setOpen: (open: boolean): void => view.rerender(tree(open)),
    unmountPopover: (): void => view.rerender(<TileFindOwnerBridge />),
  };
}

describe("TileFindOwnerBridge's DOM dialog blocker", () => {
  beforeEach(() => {
    useTileFindStore.getState().resetForTests();
  });

  afterEach(() => {
    cleanup();
    useTileFindStore.getState().resetForTests();
  });

  it("is blocked by an open popover outside a find scope, until it closes or unmounts", () => {
    const view = renderBridge((open) => (
      <Popover open={open}>
        <PopoverContent>Body</PopoverContent>
      </Popover>
    ));
    expect(ownerBlockerReason()).toBeDefined();

    view.setOpen(false);
    expect(ownerBlockerReason()).toBeUndefined();

    view.setOpen(true);
    expect(ownerBlockerReason()).toBeDefined();
    view.unmountPopover();
    expect(ownerBlockerReason()).toBeUndefined();
  });

  it("is not blocked by an open popover inside a find scope", () => {
    function ScopedPopover(props: { readonly open: boolean }): ReactElement {
      const [scope, setScope] = useState<HTMLDivElement | null>(null);
      return (
        <div data-tile-find-scope="" ref={setScope}>
          <Popover open={props.open ? scope !== null : false}>
            <PopoverContent container={scope ?? undefined}>Body</PopoverContent>
          </Popover>
        </div>
      );
    }
    renderBridge((open) => <ScopedPopover open={open} />);

    const body = screen.getByText("Body");
    expect(body.closest("[data-tile-find-scope]")).not.toBeNull();
    expect(ownerBlockerReason()).toBeUndefined();
  });

  it("is not blocked by an artifact expanding and collapsing in place", () => {
    render(
      <>
        <TileFindOwnerBridge />
        <TooltipProvider>
          <ArtifactExpansion title="Doc" commentsInline>
            <ArtifactExpandButton appearance="icon" />
          </ArtifactExpansion>
        </TooltipProvider>
      </>,
    );
    expect(ownerBlockerReason()).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByRole("dialog", { name: "Doc" })).toBeTruthy();
    expect(ownerBlockerReason()).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(ownerBlockerReason()).toBeUndefined();
  });

  it("tells a subscriber when the expansion's surface changes state in place", async () => {
    render(
      <TooltipProvider>
        <ArtifactExpansion title="Doc" commentsInline>
          <ArtifactExpandButton appearance="icon" />
        </ArtifactExpansion>
      </TooltipProvider>,
    );
    const heard = vi.fn();
    const unsubscribe = subscribeDialogSurfaces(heard);
    const surface = document.querySelector("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
    expect(document.querySelector("dialog")).toBe(surface);
    unsubscribe();
  });

  it("is released once a drawer, whose ref is detached with null, closes", () => {
    const tree = (open: boolean): ReactElement => (
      <>
        <TileFindOwnerBridge />
        <Drawer open={open}>
          <DrawerContent>
            <DrawerTitle>T</DrawerTitle>
            <DrawerDescription>D</DrawerDescription>
          </DrawerContent>
        </Drawer>
      </>
    );
    const view = render(tree(true));
    expect(ownerBlockerReason()).toBeDefined();

    view.rerender(tree(false));
    expect(ownerBlockerReason()).toBeUndefined();
  });
});
