import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  Outlet,
  RouterProvider,
  useRouter,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import {
  readRulesEditForTests,
  resetRulesEditForTests,
  useRulesEdit,
  useRulesEditLifetime,
} from "@/components/settings/panels/permissions/rules-edit-store";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  activateTabIntent,
  settingsTabIntent,
} from "@/lib/tab-navigation";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { epicPathname } from "@/lib/routes";
import {
  useSystemModalPromotion,
  useSystemTabModalActions,
  useSystemTabModalController,
} from "@/stores/tabs/use-system-tab-modal";
import { restoreWindowWidth, setWindowWidth } from "@/__tests__/window-width";

vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsModalContent: () => <div data-testid="settings-body" />,
}));
vi.mock("@/components/epics/history-modal-content", () => ({
  HistoryModalContent: () => <div data-testid="history-body" />,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: (): string => "viewer-fixture",
}));

function ModalHost(): ReactNode {
  const modal = useSystemTabModalController();
  const settingsTabOpen = useTabsStore(
    (state) => state.systemTabs.settings !== null,
  );
  useRulesEditLifetime(
    modal.active?.kind === "settings" || settingsTabOpen,
    settingsTabOpen,
  );
  const promote = useSystemModalPromotion(modal.active);
  return (
    <DialogPrimitive.Root
      open={modal.active !== null}
      onOpenChange={(open) => {
        if (!open) modal.close();
      }}
    >
      {modal.active === null ? null : (
        <SystemTabModalSurface
          active={modal.active}
          editingTheme={false}
          onClose={modal.close}
          onPromote={promote}
        />
      )}
    </DialogPrimitive.Root>
  );
}

function Controls(): ReactNode {
  const modal = useSystemTabModalActions();
  const { enqueueDraft } = useRulesEdit();
  useEffect(() => {
    enqueueDraft({ section: "allow", text: "fixture rule" });
  }, [enqueueDraft]);
  const router = useRouter();
  return (
    <>
      <button
        type="button"
        data-testid="open-settings"
        onClick={() =>
          modal.openSettings({
            section: "permissions",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          })
        }
      >
        Open Settings
      </button>
      <button
        type="button"
        data-testid="supersede-navigation"
        onClick={() =>
          activateTabIntent(
            router.navigate,
            settingsTabIntent("general"),
            undefined,
          )
        }
      >
        Supersede navigation
      </button>
    </>
  );
}

function seedTask(): { readonly path: string; readonly itemId: string } {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Task A");
  const ref = { kind: "epic" as const, id: tabId };
  const itemId = tabItemId(ref);
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: itemId, ref }],
    activeItemId: itemId,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return { path: epicPathname({ epicId: "epic-a", tabId }), itemId };
}

function buildRouter(initialPath: string) {
  const root = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <ModalHost />
        <Controls />
        <Outlet />
      </>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <div data-testid="home-page" />,
  });
  const permissions = createRoute({
    getParentRoute: () => root,
    path: "/settings/permissions",
    component: () => <div data-testid="permissions-page" />,
  });
  const task = createRoute({
    getParentRoute: () => root,
    path: "/epics/$epicId/$tabId",
    component: () => <div data-testid="task-page" />,
  });
  const general = createRoute({
    getParentRoute: () => root,
    path: "/settings/general",
    component: () => <div data-testid="general-page" />,
  });
  return createRouter({
    routeTree: root.addChildren([home, permissions, general, task]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

beforeEach(() => {
  setWindowWidth(1024);
  setSystemModalsAvailable(true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  __resetTabNavigationControllerForTesting();
});

afterEach(() => {
  cleanup();
  restoreWindowWidth();
  setSystemModalsAvailable(false);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  resetRulesEditForTests();
  __resetTabNavigationControllerForTesting();
});

describe("Settings modal promotion", () => {
  it("promotes the open section into its Settings tab", async () => {
    const task = seedTask();
    const router = buildRouter(task.path);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-settings"));
    await screen.findByRole("dialog");
    fireEvent.click(
      screen.getByRole("button", { name: "Open Settings as a tab" }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/permissions");
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "settings", id: "settings" }),
      );
      expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
        openedAsTab: true,
        lastPath: "/settings/permissions",
      });
    });
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      router.history.back();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(task.path));
    expect(router.state.location.search).not.toHaveProperty("settingsOverlay");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("removes a refused tab and returns the Rules edit to the open modal", async () => {
    __resetTabNavigationHydrationForTesting();
    const task = seedTask();
    const router = buildRouter(task.path);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByTestId("open-settings"));
    await screen.findByRole("dialog");
    fireEvent.click(
      screen.getByRole("button", { name: "Open Settings as a tab" }),
    );
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty(
        "settingsOverlay",
      ),
    );
    fireEvent.click(screen.getByTestId("supersede-navigation"));

    await waitFor(() =>
      expect(useTabsStore.getState().systemTabs.settings).toBeNull(),
    );
    expect(router.state.location.search).toMatchObject({
      settingsOverlay: true,
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(readRulesEditForTests()).toMatchObject({
      handoffPending: false,
      edit: { drafts: [{ draft: { section: "allow", text: "fixture rule" } }] },
    });
  });
});
