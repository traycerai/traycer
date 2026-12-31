import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { AppHeader } from "@/components/layout/header/app-header";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DEFAULT_ARRANGEMENT,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { sourceBridge } from "@/lib/soundtrack/__tests__/source-bridge";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * The header's two clusters (L-156).
 *
 * The desktop header's own children need host, query and auth providers, so
 * they are stubbed to the markers this suite is about: what is asserted is
 * WHERE each reading is drawn and under whose name, which is the header's own
 * decision, not what the gauge or the monitor draw inside it.
 */
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
  isMobileViewport: () => false,
}));
vi.mock("@/components/layout/tabs/tab-strip", () => ({
  TabStrip: () => <div role="tablist" aria-label="Open tabs" />,
}));
vi.mock("@/hooks/appearance/use-header-tab-appearance", () => ({
  useHeaderTabAppearance: () => null,
}));
vi.mock("@/components/layout/header/history-nav-buttons", () => ({
  HistoryNavButtons: () => null,
}));
vi.mock("@/components/layout/header/app-update-button", () => ({
  AppUpdateHeaderButton: () => null,
}));
vi.mock("@/components/layout/header/history-button", () => ({
  HistoryButton: () => <button type="button" aria-label="History" />,
}));
vi.mock("@/components/notifications/notifications-bell", () => ({
  NotificationsBell: () => null,
}));
vi.mock("@/components/auth/user-menu", () => ({ UserMenu: () => null }));
vi.mock("@/components/layout/header/sign-in-button", () => ({
  SignInButton: () => null,
}));
const menuBar = vi.hoisted(() => ({ active: false }));
vi.mock("@/components/layout/header/use-desktop-menu-bar-active", () => ({
  useDesktopMenuBarActive: () => menuBar.active,
}));
vi.mock("@/components/layout/header/desktop-menu-bar", () => ({
  DesktopMenuBar: () => null,
}));
/**
 * The two live triggers, stubbed at their own boundary.
 *
 * Both reach for the host runtime, the query client and the rate-limit
 * subscription the moment they mount, which is a provider stack this suite
 * has no business standing up to answer a question about WHERE the header
 * draws them. What the stubs keep is the two props the header decides:
 * `claimsOpenAction` (the header's claim on `app.resources.open`) and `form`
 * (the Compact `"strip"` form, or Detailed `"inline"` - not the
 * glyph either trigger drew here before).
 */
vi.mock("@/components/layout/header/rate-limit-icon", () => ({
  RateLimitIconButton: (props: { readonly form: string }) => (
    <button
      type="button"
      data-testid="header-usage-trigger"
      data-form={props.form}
    />
  ),
}));
vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: (props: {
    readonly claimsOpenAction: boolean;
    readonly form: string;
  }) => (
    <button
      type="button"
      data-testid="header-resource-trigger"
      data-claims-open-action={props.claimsOpenAction ? "true" : "false"}
      data-form={props.form}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

function place(patch: Partial<LayoutArrangement>): void {
  useLayoutStore
    .getState()
    .setArrangement({ ...DEFAULT_ARRANGEMENT, ...patch });
}

/** The region names the header is carrying, in document order. */
function headerRegions(): ReadonlyArray<string> {
  return [
    ...screen
      .getByTestId("app-header")
      .querySelectorAll("[data-layout-region]"),
  ].map((node) => node.getAttribute("data-layout-region") ?? "");
}

/** The header control right after `node`'s last button, by its name. */
function controlAfter(node: Element): string | null {
  const buttons = [
    ...screen.getByTestId("app-header").querySelectorAll("button"),
  ];
  const own = node.matches("button")
    ? node
    : [...node.querySelectorAll("button")].at(-1);
  const index = own === undefined ? -1 : buttons.indexOf(own);
  return buttons[index + 1]?.getAttribute("aria-label") ?? null;
}

describe("the header's bar clusters (L-156)", () => {
  it("draws neither reading while both are in the strip", () => {
    render(<AppHeader variant="app" />);

    expect(headerRegions()).toEqual([]);
    expect(screen.queryByTestId("header-usage-trigger")).toBeNull();
    expect(screen.queryByTestId("header-resource-trigger")).toBeNull();
  });

  it.each(["left", "right"] as const)(
    "draws the reading that named the header directly before History, whatever side it saved (%s)",
    (usageSide) => {
      place({ usageHost: "header", usageSide });
      render(<AppHeader variant="app" />);

      // The saved side is only the status bar's. In the header the reading
      // sits with the other controls, directly before History.
      expect(headerRegions()).toEqual(["usageLimits"]);
      const trigger = screen.getByTestId("header-usage-trigger");
      expect(controlAfter(trigger)).toBe("History");
    },
  );

  it("hands a lone reading its Compact strip form", () => {
    place({ usageHost: "header" });
    render(<AppHeader variant="app" />);

    expect(screen.getByTestId("header-usage-trigger").dataset.form).toBe(
      "strip",
    );
    expect(screen.queryByTestId("activity-button")).toBeNull();
  });

  describe("the activity button", () => {
    function activity(): HTMLElement | null {
      return screen.queryByTestId("activity-button");
    }

    it("groups both readings when both are shown, in the strip and Compact", () => {
      place({ usageHost: "header", resourceHost: "header" });
      render(<AppHeader variant="app" />);

      const group = screen.getByRole("group", { name: "Activity" });
      expect(group).toBe(activity());
      // Both halves are their own buttons, usage first, in the one group.
      const halves = [
        ...group.querySelectorAll("[data-testid$='-trigger']"),
      ].map((node) => node.getAttribute("data-testid"));
      expect(halves).toEqual([
        "header-usage-trigger",
        "header-resource-trigger",
      ]);
      expect(group.querySelector("[aria-hidden]")).not.toBeNull();
      expect(controlAfter(group)).toBe("History");
      expect(screen.getByTestId("header-usage-trigger").dataset.form).toBe(
        "strip",
      );
      expect(screen.getByTestId("header-resource-trigger").dataset.form).toBe(
        "strip",
      );
    });

    it("does not group when only one reading is in the strip", () => {
      place({ resourceHost: "header" });
      render(<AppHeader variant="app" />);

      expect(activity()).toBeNull();
      expect(screen.getByTestId("header-resource-trigger")).not.toBeNull();
    });

    it("does not group when one reading is hidden", () => {
      place({ usageHost: "header", resourceHost: "header" });
      useLayoutStore
        .getState()
        .setRegionValues("resourceMonitor", { shown: "hidden" });
      render(<AppHeader variant="app" />);

      expect(activity()).toBeNull();
      expect(screen.getByTestId("header-usage-trigger").dataset.form).toBe(
        "strip",
      );
    });

    it("does not group when either reading is Detailed by choice", () => {
      place({ usageHost: "header", resourceHost: "header" });
      useLayoutStore
        .getState()
        .setRegionValues("usageLimits", { density: "detailed" });
      render(<AppHeader variant="app" />);

      expect(activity()).toBeNull();
      expect(screen.getByTestId("header-usage-trigger").dataset.form).toBe(
        "inline",
      );
      expect(screen.getByTestId("header-resource-trigger").dataset.form).toBe(
        "strip",
      );
    });
  });

  it("moves the resource monitor up on its own, leaving usage in the strip", () => {
    place({ resourceHost: "header" });
    render(<AppHeader variant="app" />);

    // The monitor's trigger is here and the gauge is not: before L-156 this
    // state was unreachable, because one field moved both.
    expect(headerRegions()).toEqual(["resourceMonitor"]);
    expect(screen.queryByTestId("header-usage-trigger")).toBeNull();
    // One handler slot, two possible owners, and they are exclusive by
    // placement on a desktop viewport: the strip draws the monitor only while
    // `resourceHost` names the strip, so the header's claim is unconditional
    // wherever the header is the one drawing it.
    expect(
      screen.getByTestId("header-resource-trigger").dataset.claimsOpenAction,
    ).toBe("true");
  });

  it("keeps a hidden reading pointable in the header, under its own name", () => {
    place({ resourceHost: "header" });
    useLayoutStore
      .getState()
      .setRegionValues("resourceMonitor", { shown: "hidden" });
    render(<AppHeader variant="app" />);

    // The region is still the header's, named by its own id, so a right-click
    // lands on it and the editor can point at it (L-129) - and the live
    // control, which streams, is not mounted (L-62).
    expect(headerRegions()).toEqual(["resourceMonitor"]);
    expect(screen.queryByTestId("header-resource-trigger")).toBeNull();
  });
});

describe("the header while a call runs", () => {
  afterEach(() => {
    menuBar.active = false;
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  /** A window `width` px wide, as far as a `width <` media query asks. */
  function sizeWindow(width: number): void {
    vi.stubGlobal("matchMedia", (query: string) => {
      const below = /^\(width < (\d+)px\)$/.exec(query);
      return {
        matches: below !== null && width < Number(below[1]),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
    });
  }

  it.each([
    { menus: true, width: 1152, place: "header" },
    { menus: true, width: 1151, place: "row" },
    { menus: false, width: 900, place: "header" },
  ])(
    "draws the call once, as the $place, at $width px (own menu bar: $menus)",
    async ({ menus, width, place }) => {
      menuBar.active = menus;
      sizeWindow(width);
      useVoiceSessionStore
        .getState()
        .sessionConnecting(
          { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
          "CI bot",
        );
      render(
        <TestRouterProvider>
          <TooltipProvider>
            <AppHeader variant="app" />
          </TooltipProvider>
        </TestRouterProvider>,
      );

      const control = await screen.findByTestId("header-call-control");

      expect(control.dataset.place).toBe(place);
      expect(screen.getByTestId("app-header").contains(control)).toBe(
        place === "header",
      );
    },
  );
});

describe("the header in a build that offers the soundtrack", () => {
  it("draws no soundtrack or music control", () => {
    vi.stubGlobal("runnerHost", sourceBridge(null));
    render(
      <TooltipProvider>
        <AppHeader variant="app" />
      </TooltipProvider>,
      { wrapper: WithTestQueryClient },
    );

    expect(
      screen.queryByRole("button", { name: /soundtrack|music/i }),
    ).toBeNull();
  });
});
