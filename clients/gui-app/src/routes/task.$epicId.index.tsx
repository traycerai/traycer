import { createFileRoute, redirect } from "@tanstack/react-router";
import { buildNestedFocusSearchPatch } from "@/lib/epic-nested-focus-route";
import { isWebApp } from "@/lib/mobile-app";
import { requireSignedIn } from "@/lib/router-auth";
import { whenBrowserCanvasHydrated } from "@/lib/tab-sync/browser-canvas-hydration";
import { admitsLocalPlane } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  normalizeEpicFocusSearch,
  type EpicFocusSearch,
} from "./epic-route-search";

/** The task link people share: it opens in this window's own tab. */
export const Route = createFileRoute("/task/$epicId/")({
  validateSearch: (search: Record<string, unknown>) =>
    normalizeEpicFocusSearch(search),
  beforeLoad: ({ context, params, search }) => {
    requireSignedIn(context);
    if (!isWebApp()) {
      openTaskInThisWindow(params.epicId, search);
      return;
    }
    // The hosted sign-in comes back to this address, so it stays as shared.
    if (!admitsLocalPlane(context.getAuthSnapshot().status)) return;
    // The website's saved tabs come from IndexedDB, after the first route.
    return whenBrowserCanvasHydrated().then(() => {
      requireSignedIn(context);
      if (!admitsLocalPlane(context.getAuthSnapshot().status)) return;
      openTaskInThisWindow(params.epicId, search);
    });
  },
});

function openTaskInThisWindow(epicId: string, search: EpicFocusSearch): void {
  redirect({
    to: "/task/$epicId/$tabId",
    params: {
      epicId,
      tabId:
        useEpicCanvasStore.getState().resolveTabIdForEpic(epicId) ?? epicId,
    },
    search: { ...search, ...buildNestedFocusSearchPatch(null) },
    hash: true,
    replace: true,
    throw: true,
  });
}
