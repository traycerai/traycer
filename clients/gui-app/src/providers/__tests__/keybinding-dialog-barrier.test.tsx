import type { ReactElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlatformMock } from "@/__tests__/create-platform-mock";

const platformMock = vi.hoisted(() => ({ mac: false }));

vi.mock("@/lib/keybindings/platform", () => createPlatformMock(platformMock));

import { createAppRouter } from "@/router";
import { Dialog as DialogPrimitive } from "radix-ui";
import { MigrationBlockingModalHost } from "@/components/layout/dialogs/migration-blocking-modal-host";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import { useMigrationRunStore } from "@/stores/migration/migration-run-store";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Popover, PopoverContent } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";

const router = createAppRouter("/", null);

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

const CHORD: KeyboardEventInit = {
  code: "KeyJ",
  key: "j",
  metaKey: true,
  altKey: true,
};

interface SurfaceProps {
  readonly open: boolean;
  readonly leaderScope: boolean;
}

function scopeAttr(leaderScope: boolean): Record<string, string> {
  return leaderScope ? { "data-leader-scope": "" } : {};
}

const SURFACES: ReadonlyArray<{
  readonly name: string;
  readonly render: (props: SurfaceProps) => ReactElement;
}> = [
  {
    name: "Dialog",
    render: ({ open, leaderScope }) => (
      <Dialog open={open}>
        <DialogContent {...scopeAttr(leaderScope)}>
          <DialogTitle>T</DialogTitle>
          <DialogDescription>D</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: "Sheet",
    render: ({ open, leaderScope }) => (
      <Sheet open={open}>
        <SheetContent {...scopeAttr(leaderScope)}>
          <SheetTitle>T</SheetTitle>
          <SheetDescription>D</SheetDescription>
        </SheetContent>
      </Sheet>
    ),
  },
  {
    name: "Drawer",
    render: ({ open, leaderScope }) => (
      <Drawer open={open}>
        <DrawerContent {...scopeAttr(leaderScope)}>
          <DrawerTitle>T</DrawerTitle>
          <DrawerDescription>D</DrawerDescription>
        </DrawerContent>
      </Drawer>
    ),
  },
  {
    name: "Popover",
    render: ({ open, leaderScope }) => (
      <Popover open={open}>
        <PopoverContent {...scopeAttr(leaderScope)}>Body</PopoverContent>
      </Popover>
    ),
  },
];

function mount(children: ReactElement): RenderResult {
  return render(
    <KeybindingProvider router={router}>{children}</KeybindingProvider>,
  );
}

describe("the keyboard's dialog barrier", () => {
  let calls: Array<string>;
  let unregister: () => void;

  beforeEach(() => {
    platformMock.mac = false;
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    calls = [];
    unregister = registerDynamicActionHandler("app.terminal.maximize", () =>
      calls.push("maximize"),
    );
  });

  afterEach(() => {
    unregister();
    cleanup();
    vi.restoreAllMocks();
  });

  it("answers a plain key and an app chord without walking the document", () => {
    mount(
      <div>
        {Array.from({ length: 200 }, (_, index) => (
          <div key={index} role="presentation">
            <span>row {index}</span>
          </div>
        ))}
      </div>,
    );
    const all = vi.spyOn(document, "querySelectorAll");
    const one = vi.spyOn(document, "querySelector");

    press({ code: "KeyA", key: "a" });
    press(CHORD);

    expect(calls).toEqual(["maximize"]);
    expect(all).not.toHaveBeenCalled();
    expect(one).not.toHaveBeenCalled();
  });

  describe.each(SURFACES)("$name", ({ render: surface }) => {
    it("holds an app chord back while open and lets it through once closed", () => {
      const view = mount(surface({ open: true, leaderScope: false }));
      press(CHORD);
      expect(calls).toEqual([]);

      view.rerender(
        <KeybindingProvider router={router}>
          {surface({ open: false, leaderScope: false })}
        </KeybindingProvider>,
      );
      press(CHORD);
      expect(calls).toEqual(["maximize"]);
    });

    it("lets an app chord through again once it unmounts", () => {
      const view = mount(surface({ open: true, leaderScope: false }));
      press(CHORD);
      expect(calls).toEqual([]);

      view.rerender(
        <KeybindingProvider router={router}>{null}</KeybindingProvider>,
      );
      press(CHORD);
      expect(calls).toEqual(["maximize"]);
    });

    it("does not block while it carries data-leader-scope", () => {
      mount(surface({ open: true, leaderScope: true }));
      press(CHORD);
      expect(calls).toEqual(["maximize"]);
    });
  });

  it("holds an app chord back while an artifact is expanded, and not once collapsed", () => {
    mount(
      <TooltipProvider>
        <ArtifactExpansion title="Doc" commentsInline>
          <ArtifactExpandButton />
        </ArtifactExpansion>
      </TooltipProvider>,
    );
    press(CHORD);
    expect(calls).toEqual(["maximize"]);

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    press(CHORD);
    expect(calls).toEqual(["maximize"]);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    press(CHORD);
    expect(calls).toEqual(["maximize", "maximize"]);
  });

  describe("modals built on Radix's dialog directly", () => {
    afterEach(() => {
      useMigrationRunStore.setState({ runs: new Map(), remoteRunning: false });
    });

    it("holds an app chord back while the migration modal is open, and not once it closes", () => {
      mount(<MigrationBlockingModalHost />);
      press(CHORD);
      expect(calls).toEqual(["maximize"]);

      act(() => {
        useMigrationRunStore.getState().setRemoteRunning(true);
      });
      expect(screen.getByTestId("migration-blocking-modal")).toBeTruthy();
      press(CHORD);
      expect(calls).toEqual(["maximize"]);

      act(() => {
        useMigrationRunStore.getState().setRemoteRunning(false);
      });
      press(CHORD);
      expect(calls).toEqual(["maximize", "maximize"]);
    });

    it("does not hold an app chord back for the settings frame carrying data-leader-scope", () => {
      mount(
        <DialogPrimitive.Root open>
          <PromotableModalFrame
            icon={null}
            title="Settings"
            contentClassName="h-[80vh] w-[80vw]"
            dataAttributes={{ "data-leader-scope": "" }}
            headerActions={null}
            promoteAriaLabel="Open Settings as a tab"
            promoteTestId="promote"
            closeTestId="close"
            onPromote={() => {}}
            onClose={() => {}}
            onEscapeKeyDown={() => {}}
            focusOnOpen
          >
            <div>body</div>
          </PromotableModalFrame>
        </DialogPrimitive.Root>,
      );
      expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
      press(CHORD);
      expect(calls).toEqual(["maximize"]);
    });
  });
});
