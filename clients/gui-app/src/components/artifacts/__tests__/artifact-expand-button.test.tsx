import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { domMax, LazyMotion } from "motion/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { useArtifactExpansion } from "@/components/artifacts/artifact-expanded-context";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { holdFullscreenBlocker } from "@/lib/sandbox/overlay-owner";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const route = vi.hoisted(() => vi.fn());

// Where Return goes is the chat's suite's to show; here it is what gets out
// of the way first.
vi.mock("@/lib/notifications", () => ({ routeNotificationForHost: route }));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-1",
}));

const mobileViewport = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobileViewport.value,
  isMobileViewport: () => mobileViewport.value,
}));

const coarsePointer = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => coarsePointer.value,
  isCoarsePointer: () => coarsePointer.value,
}));

function expandable(appearance: "icon" | "outline"): ReactNode {
  return (
    <TooltipProvider>
      <ArtifactExpansion title="Doc" commentsInline>
        <ArtifactExpandButton appearance={appearance} />
      </ArtifactExpansion>
    </TooltipProvider>
  );
}

function renderButton(): void {
  render(expandable("icon"));
}

function pressExpand(): void {
  fireEvent.click(screen.getByRole("button", { name: "Expand" }));
}

/** The shell's always-mounted menu beside a surface, as the phone has them. */
function shellWithDrawer(drawerOpen: boolean): ReactNode {
  return (
    <LazyMotion features={domMax}>
      <MobileNavDrawerSurface
        open={drawerOpen}
        onOpenChange={() => undefined}
        widthClassName="w-3/4"
        label="Menu"
        followsOpenDrag={false}
      >
        <div>Menu</div>
      </MobileNavDrawerSurface>
      {expandable("icon")}
    </LazyMotion>
  );
}

function surfaceWithDialog(dialogOpen: boolean): ReactNode {
  return (
    <>
      {expandable("icon")}
      <Dialog open={dialogOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Approve</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("ArtifactExpandButton", () => {
  afterEach(() => {
    cleanup();
    mobileViewport.value = false;
  });

  it("offers Expand in the mobile layout too", () => {
    mobileViewport.value = true;
    renderButton();
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
  });

  it("is an outlined, labelled button when asked for that appearance", () => {
    render(expandable("outline"));

    const expand = screen.getByRole("button", { name: "Expand" });
    expect(expand.dataset.variant).toBe("outline");
    expect(expand.textContent).toBe("Expand");
  });

  it("raises the surface beside a closed navigation drawer, and yields when the drawer opens", async () => {
    const { rerender } = render(shellWithDrawer(false));

    pressExpand();
    const surface = screen.getByRole("dialog", { name: "Doc" });

    rerender(shellWithDrawer(true));

    await waitFor(() => expect(surface.dataset.state).toBe("closed"));
  });

  it("yields the raised surface to an app dialog that opens over it", async () => {
    const { rerender } = render(surfaceWithDialog(false));
    pressExpand();
    const surface = screen.getByRole("dialog", { name: "Doc" });

    rerender(surfaceWithDialog(true));

    await waitFor(() => expect(surface.dataset.state).toBe("closed"));
    expect(screen.getByRole("dialog", { name: "Approve" })).toBeTruthy();
  });

  it("refuses Expand while a Radix Dialog has an open Select that marks the Dialog aria-hidden", () => {
    render(
      <>
        {expandable("icon")}
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Pick bot</DialogTitle>
            <Select open defaultValue="a">
              <SelectTrigger aria-label="Bot">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="a">Bot A</SelectItem>
              </SelectContent>
            </Select>
          </DialogContent>
        </Dialog>
      </>,
    );
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    expect(dialog?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Expand", hidden: true }),
    );

    expect(document.querySelector('dialog[data-state="open"]')).toBeNull();
  });

  // On iOS a tap on a button leaves the editor focused until after `click`;
  // `fireEvent.click` moves no focus either.
  it("takes focus out of the composer and raises the surface when the composer is the sole blocker", () => {
    render(
      <>
        <div data-composer-editor="">
          <textarea aria-label="Message" defaultValue="draft" />
        </div>
        {expandable("icon")}
      </>,
    );
    const message = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message",
    });
    message.focus();

    pressExpand();

    expect(screen.getByRole("dialog", { name: "Doc" })).toBeTruthy();
    expect(document.activeElement).not.toBe(message);
  });

  it("keeps composer focus and text when another blocker refuses Expand", () => {
    const release = holdFullscreenBlocker();
    try {
      render(
        <>
          <div data-composer-editor="">
            <textarea aria-label="Message" defaultValue="unsent draft" />
          </div>
          {expandable("icon")}
        </>,
      );
      const message = screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Message",
      });
      message.focus();

      pressExpand();

      expect(screen.queryByRole("dialog", { name: "Doc" })).toBeNull();
      expect(document.activeElement).toBe(message);
      expect(message.value).toBe("unsent draft");
    } finally {
      release();
    }
  });

  it("never blurs a focused composer on a programmatic reveal", () => {
    const results: boolean[] = [];
    function RevealProbe(): ReactNode {
      const expansion = useArtifactExpansion();
      return (
        <button
          type="button"
          onClick={() => {
            results.push(expansion?.expand("reveal") ?? true);
          }}
        >
          Reveal
        </button>
      );
    }
    render(
      <>
        <div data-composer-editor="">
          <textarea aria-label="Message" defaultValue="unsent draft" />
        </div>
        <TooltipProvider>
          <ArtifactExpansion title="Doc" commentsInline>
            <RevealProbe />
          </ArtifactExpansion>
        </TooltipProvider>
      </>,
    );
    const message = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message",
    });
    message.focus();

    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));

    expect(results).toEqual([false]);
    expect(screen.queryByRole("dialog", { name: "Doc" })).toBeNull();
    expect(document.activeElement).toBe(message);
    expect(message.value).toBe("unsent draft");
  });
});

describe("<ArtifactExpansion /> Close", () => {
  afterEach(() => {
    cleanup();
    coarsePointer.value = false;
  });

  it.each([
    { pointer: "coarse", coarse: true, size: "icon-sm-touch" },
    { pointer: "fine", coarse: false, size: "icon-sm" },
  ])("is sized $size on a $pointer pointer", ({ coarse, size }) => {
    coarsePointer.value = coarse;
    renderButton();

    pressExpand();

    const surface = screen.getByRole("dialog", { name: "Doc" });
    expect(
      within(surface).getByRole("button", { name: "Close" }).dataset.size,
    ).toBe(size);
  });
});

describe("<ArtifactExpansion /> during a call", () => {
  afterEach(() => {
    cleanup();
    route.mockReset();
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  it("comes down when Return is pressed on it, showing the conversation under it", () => {
    renderButton();
    act(() =>
      useVoiceSessionStore
        .getState()
        .sessionConnecting(
          { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
          "CI bot",
        ),
    );
    pressExpand();

    fireEvent.click(screen.getByTestId("header-call-return"));

    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
    expect(screen.queryByTestId("header-call-control")).toBeNull();
    expect(route).toHaveBeenCalledOnce();
  });
});

describe("<ArtifactExpansion /> transcript containment", () => {
  afterEach(() => {
    cleanup();
  });

  it("reserves inline height inside a transcript row while expanded, and clears it on Close", () => {
    render(
      <div data-message-id="m-1">
        <figure data-testid="card-figure">
          <ArtifactExpansion title="Doc" commentsInline={false}>
            <ArtifactExpandButton appearance="icon" />
          </ArtifactExpansion>
        </figure>
      </div>,
    );
    const figure = screen.getByTestId("card-figure");
    vi.spyOn(figure, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 1800),
    );

    pressExpand();
    const placeholder = figure.querySelector<HTMLElement>(
      '[data-slot="artifact-expansion-placeholder"]',
    );
    expect(placeholder?.style.height).toBe("1800px");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(
      figure.querySelector('[data-slot="artifact-expansion-placeholder"]'),
    ).toBeNull();
  });

  it("adds no placeholder outside a transcript row", () => {
    const { container } = render(
      <div data-testid="tile-box">
        <ArtifactExpansion title="Doc" commentsInline={false}>
          <ArtifactExpandButton appearance="icon" />
        </ArtifactExpansion>
      </div>,
    );
    vi.spyOn(
      screen.getByTestId("tile-box"),
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 600, 800));

    pressExpand();
    expect(
      container.querySelector('[data-slot="artifact-expansion-placeholder"]'),
    ).toBeNull();
  });

  it("contains overscroll on the raised dialog", () => {
    renderButton();

    pressExpand();
    const surface = screen.getByRole("dialog", { name: "Doc" });
    expect(surface.className).toContain("overflow-auto");
    expect(surface.className).toContain("overscroll-contain");
  });
});
