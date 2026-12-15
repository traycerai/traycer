/**
 * Back stays functional around the system modals. On a window wider than a
 * phone, History and Settings open and close in place: neither adds a history
 * entry, so one Back step from the page under the modal goes to the page
 * before it, never to the page repeated or to the modal reopened.
 */
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import {
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import {
  createPersistentMemoryHistory,
  getHistoryController,
} from "@/lib/persistent-history";
import { goBack } from "@/lib/commands/actions/history-navigation";
import { historySearchParamsSchema } from "@/lib/history-search";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";

const modalProbe: { current: SystemTabModalApi | null } = { current: null };

function ModalHostLike() {
  const api = useSystemTabModalController();
  useEffect(() => {
    modalProbe.current = api;
  });
  return null;
}

function buildRouter(windowId: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: () => (
      <>
        <ModalHostLike />
        <Outlet />
      </>
    ),
  });
  const draftRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/draft/$draftId",
    component: () => <div data-testid="draft-route" />,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    validateSearch: (raw) => historySearchParamsSchema.parse(raw),
    component: () => <div data-testid="history-route" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([draftRoute, historyRoute]),
    history: createPersistentMemoryHistory(null, windowId),
  });
}

describe("back stays functional around the system modals", () => {
  beforeEach(() => {
    __resetTabNavigationControllerForTesting();
    window.localStorage.clear();
    modalProbe.current = null;
    publishModalApi();
    useSettingsSectionStore.setState({ section: null });
    useTabsStore.setState({ systemTabs: { history: null, settings: null } });
  });
  afterEach(() => {
    cleanup();
    clearModalApi();
    __resetTabNavigationControllerForTesting();
    window.localStorage.clear();
  });

  it.each(["history", "settings"] as const)(
    "opening and closing the %s modal leaves the stack alone, and Back goes to the page before",
    async (kind) => {
      const windowId = `modal-back-nav-${kind}`;
      window.localStorage.setItem(
        `traycer-gui-app:last-route:${windowId}`,
        JSON.stringify({ entries: ["/draft/d0", "/draft/d1"], index: 1 }),
      );
      const router = buildRouter(windowId);
      render(<RouterProvider router={router} />);
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/draft/d1"),
      );
      await waitFor(() => expect(modalProbe.current).not.toBeNull());
      const controller = getHistoryController(router.history);
      if (controller === null) throw new Error("no controller");
      const overlayKey =
        kind === "history" ? "historyOverlay" : "settingsOverlay";

      act(() => {
        if (kind === "history") modalProbe.current?.openHistory();
        else
          modalProbe.current?.openSettings({
            section: null,
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
      });
      await waitFor(() =>
        expect(router.state.location.search).toMatchObject({
          [overlayKey]: true,
        }),
      );
      expect(controller.getEntries()).toHaveLength(2);

      act(() => {
        modalProbe.current?.close();
      });
      await waitFor(() =>
        expect(router.state.location.search).not.toHaveProperty(overlayKey),
      );
      expect(controller.getEntries()).toEqual(["/draft/d0", "/draft/d1"]);
      expect(controller.getIndex()).toBe(1);

      act(() => {
        goBack(router);
      });
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/draft/d0"),
      );
      expect(router.state.location.search).not.toHaveProperty(overlayKey);
    },
  );
});
