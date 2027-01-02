/**
 * The move sheet's setup-script link on a window wider than a phone, through
 * the real Settings modal: the section reaches it by the store alone, so no
 * route redirect runs on the way.
 */
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { preloadSettingsModalContent } from "@/stores/tabs/overlays/settings";
import { SystemTabModalHost } from "@/components/layout/dialogs/system-tab-modal-host";
import { RetrospectiveSheet } from "@/components/settings/move/retrospective-sheet";
import { sharedInUseFromItems } from "@/components/settings/move/review-inventory";
import { TooltipProvider } from "@/components/ui/tooltip";
import { itemStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";

vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
vi.mock("@/components/settings/environment/local-move-page", () => ({
  LocalMovePageOr: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: () => null,
}));
// The page's own tab state, without the reads its sections make.
vi.mock("@/components/settings/environment/sandboxes-page-slot", async () => {
  const { useSandboxesTab } =
    await import("@/components/settings/panels/sandboxes-tab-state");
  return {
    SandboxesSettingsPanel: () => (
      <div data-testid="sandboxes-tab">{useSandboxesTab("personal").tab}</div>
    ),
  };
});

const SETUP_SCRIPT = itemStatusFixture({
  kind: "setup_script",
  key: "setup",
});

function MoveSheet(): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <RetrospectiveSheet
      open={open}
      inventoryReady
      hostName="MacBook Pro"
      evidence={{ version: null, at: null }}
      sharedInUse={sharedInUseFromItems([SETUP_SCRIPT])}
      roomShared={null}
      appliedOn={[]}
      stillLocal={[]}
      inventoryRead={null}
      onOpenChange={setOpen}
      onShown={() => undefined}
      onAcknowledged={() => undefined}
      onMoveToPersonal={null}
      onStopSharing={null}
    />
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <SystemTabModalHost />
        <MoveSheet />
        <Outlet />
      </>
    ),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

// The app's idle warm-up has loaded the window's body.
beforeAll(async () => {
  await preloadSettingsModalContent();
});

beforeEach(() => {
  setWindowWidth(DESKTOP_WIDTH);
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  useSettingsSectionStore.setState({ section: null });
  useSettingsSearchStore.setState({ pendingReveal: null });
});

it("opens Settings on the Setup tab of Sandboxes", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <RouterProvider router={buildRouter()} />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole("button", { name: /setup script/i }));

  expect((await screen.findByTestId("sandboxes-tab")).textContent).toBe(
    "setup",
  );
});
