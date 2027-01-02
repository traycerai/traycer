/**
 * `/settings/delete-account` was its own page. Account deletion is now the end
 * of Profile and sign-in, so a bookmark, a remembered tab path or an old link
 * lands there on every build.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { setMobileApp } from "@/lib/mobile-app";
import { Route as DeleteAccountRoute } from "@/routes/settings.delete-account";

// The route's own `beforeLoad`, mounted into a throwaway route tree so the
// router honors the redirect (see the link-phone redirect suite).
const beforeLoad = DeleteAccountRoute.options.beforeLoad as (args: {
  context: object;
}) => void;

function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute();
  const deleteAccountRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/delete-account",
    beforeLoad: () => beforeLoad({ context: {} }),
    component: () => <div data-testid="delete-account-panel" />,
  });
  const profileRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/profile",
    component: () => <div data-testid="profile-panel" />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([deleteAccountRoute, profileRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

afterEach(() => {
  setMobileApp(false);
});

describe("/settings/delete-account route", () => {
  it.each([false, true])(
    "lands on Profile and sign-in, replacing the entry (mobile app: %s)",
    async (mobile) => {
      setMobileApp(mobile);
      const router = buildRouter("/settings/delete-account");
      await router.load();

      expect(router.state.location.pathname).toBe("/settings/profile");
      expect(router.history.length).toBe(1);
    },
  );
});
