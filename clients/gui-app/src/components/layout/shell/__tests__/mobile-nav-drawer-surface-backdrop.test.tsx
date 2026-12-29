import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { domMax, LazyMotion } from "motion/react";
import { Toaster } from "@/components/ui/sonner";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { setMobileApp } from "@/lib/mobile-app";

const nativeOffsetWidth = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetWidth",
);

afterEach(() => {
  cleanup();
  setMobileApp(false);
  if (nativeOffsetWidth === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
    return;
  }
  Object.defineProperty(
    HTMLElement.prototype,
    "offsetWidth",
    nativeOffsetWidth,
  );
});

function Harness(props: { readonly open: boolean }) {
  return (
    <LazyMotion features={domMax}>
      <MobileNavDrawerSurface
        open={props.open}
        onOpenChange={() => undefined}
        widthClassName="w-3/4"
        groundClassName="bg-popover"
        label="Menu"
        followsOpenDrag={false}
      >
        <div>Menu</div>
      </MobileNavDrawerSurface>
    </LazyMotion>
  );
}

describe("MobileNavDrawerSurface scrim backdrop blur", () => {
  it("has no blur while closed, gains it when open, and loses it again on close", () => {
    const { rerender } = render(<Harness open={false} />);
    const scrim = screen.getByTestId("mobile-nav-drawer-scrim");
    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(false);

    // jsdom reports offsetWidth 0 for the unstubbed panel, so the settle
    // target equals the current position and settledOpen flips synchronously
    // (same reasoning as mobile-nav-drawer.test.tsx's "platform branch").
    rerender(<Harness open />);
    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(true);

    rerender(<Harness open={false} />);
    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(false);
  });

  it("keeps blur during opening and closing settles", async () => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      value: 300,
      configurable: true,
    });

    const { rerender } = render(<Harness open={false} />);
    const scrim = screen.getByTestId("mobile-nav-drawer-scrim");

    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(false);

    rerender(<Harness open />);
    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(true);

    await waitFor(() => {
      expect(scrim.style.opacity).not.toBe("0");
    });

    rerender(<Harness open={false} />);
    expect(
      scrim.classList.contains("supports-backdrop-filter:backdrop-blur-xs"),
    ).toBe(true);
  });
});

describe("MobileNavDrawerSurface document marker", () => {
  const isMarked = () =>
    document.documentElement.hasAttribute("data-mobile-menu-open");

  it("marks the document only while the menu is open, and clears it on unmount", () => {
    const { rerender, unmount } = render(<Harness open={false} />);
    expect(isMarked()).toBe(false);

    rerender(<Harness open />);
    expect(isMarked()).toBe(true);

    rerender(<Harness open={false} />);
    expect(isMarked()).toBe(false);

    rerender(<Harness open />);
    unmount();
    expect(isMarked()).toBe(false);
  });
});

describe("MobileNavDrawerSurface notice containment", () => {
  it("keeps the installed app toaster reachable while the app is inert", async () => {
    setMobileApp(true);
    const { container } = render(
      <>
        <div data-testid="app-content">App</div>
        <Toaster />
        <Harness open />
      </>,
    );

    await waitFor(() => {
      expect(container.inert).toBe(true);
      const toaster = document.querySelector<HTMLElement>(
        '[data-slot="toaster-branch"]',
      );
      if (toaster === null) throw new Error("the toaster is not mounted");
      expect(container.contains(toaster)).toBe(false);
      expect(toaster.inert).toBeFalsy();
    });
  });
});
