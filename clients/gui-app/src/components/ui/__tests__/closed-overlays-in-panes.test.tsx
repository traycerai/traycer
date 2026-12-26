import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { ComposerMenu } from "@/components/chat/composer/menu/composer-menu";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard } from "@/components/ui/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { mentionProviderRegistry } from "@/lib/composer/mentions";

/**
 * A chat holds hundreds of closed overlays, and a task switch hides one pane
 * and shows another. Counted inside the wrappers, through what each asks once
 * a draw: a `Profiler` misses a draw that only a context caused.
 */
const draws = vi.hoisted(() => ({ contents: 0, roots: 0 }));
vi.mock(
  "@/components/ui/portal-concealment-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/ui/portal-concealment-context")
      >();
    return {
      ...actual,
      usePortalConcealed: () => {
        draws.contents += 1;
        return actual.usePortalConcealed();
      },
    };
  },
);
vi.mock("radix-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("radix-ui")>();
  const { Root } = actual.Select;
  return {
    ...actual,
    Select: {
      ...actual.Select,
      Root: (props: Parameters<typeof Root>[0]) => {
        draws.roots += 1;
        return <Root {...props} />;
      },
    },
  };
});

beforeEach(() => {
  draws.contents = 0;
  draws.roots = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A pane that is hidden and shown around the same children, as a task switch does. */
function SwitchedPane(props: { readonly children: ReactNode }) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(!shown)}>
        switch
      </button>
      <SurfacePresentationBoundary visible={shown} focused={shown}>
        {props.children}
      </SurfacePresentationBoundary>
    </>
  );
}

function switchTask(): void {
  fireEvent.click(screen.getByRole("button", { name: "switch", hidden: true }));
}

const CLOSED = [
  {
    name: "dialog",
    overlay: (
      <Dialog open={false}>
        <DialogContent>
          <DialogTitle>content</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: "dropdown menu",
    overlay: (
      <DropdownMenu>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>content</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ),
  },
  {
    name: "context menu",
    overlay: (
      <ContextMenu>
        <ContextMenuTrigger>open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>content</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    ),
  },
  {
    name: "popover",
    overlay: (
      <Popover>
        <PopoverTrigger>open</PopoverTrigger>
        <PopoverContent>content</PopoverContent>
      </Popover>
    ),
  },
  {
    name: "select",
    overlay: (
      <Select>
        <SelectTrigger>open</SelectTrigger>
        <SelectContent>
          <SelectItem value="content">content</SelectItem>
        </SelectContent>
      </Select>
    ),
  },
  {
    name: "hover card",
    overlay: (
      <HoverCard
        trigger={<button type="button">open</button>}
        content="content"
        appearance="preview"
        semantics={{ role: "tooltip" }}
        side="top"
        align="start"
        sideOffset={4}
        enabled
        open={null}
        onOpenChange={null}
        testId={null}
        className={null}
      />
    ),
  },
] as const;

describe("a closed overlay in a pane", () => {
  for (const { name, overlay } of CLOSED) {
    it(`is not drawn as its pane is hidden and shown: ${name}`, () => {
      render(<SwitchedPane>{overlay}</SwitchedPane>);
      const drawn = { ...draws };
      expect(drawn.contents).toBeGreaterThan(0);
      switchTask();
      switchTask();
      switchTask();
      expect(draws).toEqual(drawn);
    });
  }

  it("is not drawn as its pane is hidden and shown: the composer's menu", () => {
    const store = createComposerPickerStore();
    const read = vi.spyOn(store, "getState");
    render(
      <SwitchedPane>
        <ComposerMenu
          pickerStore={store}
          replyRow={null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />
      </SwitchedPane>,
    );
    expect(read).toHaveBeenCalled();
    read.mockClear();
    switchTask();
    switchTask();
    switchTask();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("an open overlay in a pane", () => {
  it("is on screen only while its pane is, and stays open through that", () => {
    render(
      <SwitchedPane>
        <Dialog open>
          <DialogContent>
            <DialogTitle>content</DialogTitle>
          </DialogContent>
        </Dialog>
      </SwitchedPane>,
    );
    expect(screen.getByText("content")).toBeTruthy();
    switchTask();
    expect(screen.queryByText("content")).toBeNull();
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    switchTask();
    expect(screen.getByText("content")).toBeTruthy();
  });

  it("stays through its exit animation, which Radix reads off the content's node", async () => {
    // Radix holds on to the node's computed style. A browser keeps that one up
    // to date; jsdom hands out a copy of the moment it was asked for.
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element) =>
        new Proxy(computed(element), {
          get: (_asked, name): unknown => {
            const now = computed(element);
            const value: unknown = Reflect.get(now, name);
            return typeof value === "function" ? value.bind(now) : value;
          },
        }),
    );
    render(
      <>
        <style>{`[data-slot="popover-content"][data-state="open"] { animation-name: in } [data-slot="popover-content"][data-state="closed"] { animation-name: out }`}</style>
        <Popover>
          <PopoverTrigger>open</PopoverTrigger>
          <PopoverContent>content</PopoverContent>
        </Popover>
      </>,
    );
    const trigger = screen.getByText("open");
    fireEvent.click(trigger);
    const content = await screen.findByText("content");
    fireEvent.click(trigger);
    await waitFor(() => expect(content.dataset.state).toBe("closed"));
    expect(content.isConnected).toBe(true);
    const ended = new Event("animationend", { bubbles: true });
    Reflect.set(ended, "animationName", "out");
    fireEvent(content, ended);
    await waitFor(() => expect(content.isConnected).toBe(false));
  });
});
