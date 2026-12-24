import "@/components/settings/__tests__/settings-page-test-mocks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import {
  matchDigitAction,
  registerBaseLeaderScope,
} from "@/lib/keybindings/dispatch";
import { LEADER_SCOPE_SETTINGS } from "@/lib/keybindings/leader-scope";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { setMobileApp } from "@/lib/mobile-app";
import { LeaderHeldContext } from "@/providers/keybinding-context";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  render as testingRender,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  return testingRender(ui, { wrapper: Wrapper });
}

const soundtrackOfferedMock = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/soundtrack/manifest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundtrack/manifest")>()),
  soundtrackOffered: () => soundtrackOfferedMock.value,
}));

/** Alt held, and owned by the settings scope, so the rail draws its digits. */
const ALT_OWNED_BY_SETTINGS = {
  modHeld: false,
  altHeld: true,
  modShiftHeld: false,
  modOwnerScopeId: null,
  altOwnerScopeId: LEADER_SCOPE_SETTINGS,
  modShiftOwnerScopeId: null,
} as const;

function ModalRail(): ReactNode {
  const section = useSettingsSectionStore(
    (state) => state.section ?? "general",
  );
  return (
    <LeaderHeldContext.Provider value={ALT_OWNED_BY_SETTINGS}>
      <SettingsSidebar
        mode={{
          kind: "modal",
          activeSection: section,
          onSelect: (next) => {
            useSettingsSectionStore.getState().setSection(next);
          },
        }}
        variant="rail"
      />
    </LeaderHeldContext.Provider>
  );
}

function buildRouter(initialPath: string): AnyRouter {
  const rootRoute = createRootRoute({
    component: ModalRail,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <div data-testid="settings-body" />,
  });
  const routeTree = rootRoute.addChildren([settingsRoute]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
    writable: true,
  });
}

async function renderRail(): Promise<AnyRouter> {
  const router = buildRouter("/settings/general");
  render(<RouterProvider router={router} />);
  await screen.findByTestId("settings-sidebar-item-general");
  return router;
}

function rowIds(): string[] {
  return screen
    .getAllByTestId(/^settings-sidebar-item-/)
    .map((row) => row.getAttribute("data-testid") ?? "");
}

/** The row whose badge shows `digit`, which is the row the digit opens. */
function rowShowingDigit(digit: number): HTMLElement {
  const badge = screen.getByTestId(`settings-section-digit-${digit}`);
  const row = badge.closest("[data-testid^='settings-sidebar-item-']");
  if (!(row instanceof HTMLElement)) {
    throw new Error(`digit ${digit} is not drawn on a section row`);
  }
  return row;
}

function pressDigit(router: AnyRouter, digit: number): boolean {
  const unregister = registerBaseLeaderScope(routerAdapterFor(router));
  try {
    const match = matchDigitAction(
      new KeyboardEvent("keydown", {
        code: digit === 0 ? "Digit0" : `Digit${digit}`,
        altKey: true,
      }),
    );
    if (match === null) return false;
    let handled = false;
    act(() => {
      handled = match.run();
    });
    return handled;
  } finally {
    unregister();
  }
}

describe("Customization in the settings rail", () => {
  beforeEach(() => {
    soundtrackOfferedMock.value = true;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useSettingsSectionStore.setState({ section: "general" });
    publishSettingsSurface((section) => {
      useSettingsSectionStore.getState().setSection(section);
    });
  });

  afterEach(() => {
    cleanup();
    setSystemTabModalApi(null);
    setMobileApp(false);
    setWidth(1024);
    soundtrackOfferedMock.value = true;
    useSettingsSectionStore.setState({ section: null });
  });

  it.each([
    { mobile: false, width: 1024 },
    { mobile: false, width: 500 },
    { mobile: true, width: 390 },
  ])(
    "lists Customization second in Application (mobile $mobile, $width)",
    async ({ mobile, width }) => {
      setMobileApp(mobile);
      setWidth(width);
      await renderRail();

      const ids = rowIds();
      const general = ids.indexOf("settings-sidebar-item-general");
      expect(ids[general + 1]).toBe("settings-sidebar-item-appearance");
      expect(ids).not.toContain("settings-sidebar-item-layout");
      expect(
        screen.getByTestId("settings-sidebar-item-appearance").textContent,
      ).toContain("Customization");
    },
  );

  it.each([
    { sounds: true, digit: 9, section: "app-diagnostics" },
    { sounds: true, digit: 0, section: "devices" },
    { sounds: false, digit: 8, section: "app-diagnostics" },
    { sounds: false, digit: 9, section: "devices" },
    { sounds: false, digit: 0, section: "link-phone" },
  ] as const)(
    "opens the row that shows digit $digit (sounds $sounds)",
    async ({ sounds, digit, section }) => {
      soundtrackOfferedMock.value = sounds;
      const router = await renderRail();

      const row = rowShowingDigit(digit);
      expect(row.getAttribute("data-testid")).toBe(
        `settings-sidebar-item-${section}`,
      );

      expect(pressDigit(router, digit)).toBe(true);
      expect(useSettingsSectionStore.getState().section).toBe(section);
      expect(
        screen
          .getByTestId(`settings-sidebar-item-${section}`)
          .classList.contains("bg-accent"),
      ).toBe(true);
    },
  );
});
