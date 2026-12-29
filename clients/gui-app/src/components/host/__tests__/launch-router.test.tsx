import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { LaunchRouter } from "@/components/host/launch-router";

afterEach(cleanup);

it("keeps the logo until the first page is drawn, and never beside it", async () => {
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>Saved task</p>,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([index]),
  });
  render(
    <LaunchRouter
      router={router}
      launchSurface={<HostBootSurface testId="launch" />}
    />,
  );
  expect(screen.getByTestId("launch")).toBeTruthy();
  expect(screen.queryByText("Saved task")).toBeNull();

  expect(await screen.findByText("Saved task")).toBeTruthy();
  expect(screen.queryByTestId("launch")).toBeNull();
});
