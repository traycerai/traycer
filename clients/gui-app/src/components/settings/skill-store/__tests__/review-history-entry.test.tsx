import "../../../../../__tests__/test-browser-apis";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { ReviewHistoryEntry } from "../review-history-entry";

afterEach(() => {
  cleanup();
});

/** Settings on a narrow window, where a section stands one step behind its list. */
async function openReviewOver(history: RouterHistory) {
  const onBack = vi.fn<() => void>();
  let close = (): void => {
    throw new Error("The section is not on screen.");
  };
  function Section() {
    const [open, setOpen] = useState(true);
    close = () => setOpen(false);
    return open ? <ReviewHistoryEntry onBack={onBack} /> : null;
  }
  const root = createRootRoute();
  const router = createRouter({
    history,
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/settings" }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/skills",
        component: Section,
      }),
    ]),
  });
  render(<RouterProvider router={router} />);
  await act(() => router.navigate({ to: "/settings/skills" }));
  await waitFor(() => expect(close).not.toThrow());
  return { router, onBack };
}

it.each([
  {
    shell: "the desktop and the phone app",
    history: () => createPersistentMemoryHistory("/settings", null),
  },
  {
    shell: "a browser",
    history: () => createMemoryHistory({ initialEntries: ["/settings"] }),
  },
])(
  "leaves the page that a closed review stood over where it is, in $shell",
  async ({ history }) => {
    const { router, onBack } = await openReviewOver(history());

    await act(async () => {
      await Promise.resolve();
    });

    expect(router.state.location.pathname).toBe("/settings/skills");
    expect(onBack).not.toHaveBeenCalled();
  },
);
