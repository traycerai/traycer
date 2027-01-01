import { createFileRoute, redirect } from "@tanstack/react-router";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksFirstPageQueryOptions,
  negotiatedListTasksServesLocalFirst,
} from "@/lib/cloud-epic-tasks-query";
import {
  readHistoryPagePeerId,
  registerHistoryPrefetchPeer,
} from "@/lib/cloud-epic-tasks-query/query";
import { buildNestedFocusSearchPatch } from "@/lib/epic-nested-focus-route";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { requireSignedIn } from "@/lib/router-auth";
import { whenBrowserCanvasHydrated } from "@/lib/tab-sync/browser-canvas-hydration";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EpicRoute } from "./epic-tab-route-components";
import {
  normalizeEpicFocusSearch,
  type EpicFocusSearch,
} from "./epic-route-search";

export const Route = createFileRoute("/task/$epicId/$tabId")({
  validateSearch: (search: Record<string, unknown>) =>
    normalizeEpicFocusSearch(search),
  // The tabs draw this page: see `defaultPendingMs` in `router.tsx`.
  codeSplitGroupings: [],
  // The router counts time from navigation, even before this synchronous
  // loader runs. A busy Send can exhaust the deadline while the tab already
  // shows the chat. Leave loading UI to the tab or the direct-link shell.
  pendingMs: Infinity,
  component: EpicRoute,
  beforeLoad: ({ context, params, search }) => {
    requireSignedIn(context);
    if (!isWebApp()) {
      openTaskInItsTab(params, search);
      return;
    }
    // The website's saved tabs come from IndexedDB, after the first route.
    return whenBrowserCanvasHydrated().then(() => {
      requireSignedIn(context);
      openTaskInItsTab(params, search);
    });
  },
  loader: ({ context }) => {
    const client = context.getHostClient();
    const auth = context.getAuthSnapshot();
    if (client === null) return;
    const hostId = readHistoryPagePeerId(
      client,
      client.getActiveHostId(),
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (hostId === null) return;
    // The phone restores this route at launch, where the prefetch put
    // History's first page ahead of the task's first paint. Its drawer warms
    // the same query after that paint or on the first open.
    if (isMobileApp()) return;
    // SURFACE, on the same reading as `/epics`: this warms the History first
    // page so the overlay opens populated from inside an epic tab, and that
    // page is the local-first `initial` leg. `beforeLoad`'s `requireSignedIn`
    // already admits `unverified` onto this route, so leaving the prefetch on
    // the verdict only made the overlay cold for the one cohort whose rows are
    // guaranteed to be sitting on local disk.
    if (!admitsLocalPlane(auth.status)) return;
    // Same version gate as `/epics` and the hook: an unverified prefetch is
    // only admitted on a host that serves the local-first leg. See the
    // `/epics` loader for the mechanism.
    if (
      !authorizesCloudCapability(auth.status) &&
      !negotiatedListTasksServesLocalFirst(
        getNegotiatedHostMethodVersion(hostId, "epic.listTasks"),
      )
    ) {
      return;
    }
    const userId = auth.contextMetadata?.userId ?? null;
    if (userId === null) return;
    if (client.getRequestContextUserId() !== userId) return;
    const prefetchPeer = registerHistoryPrefetchPeer(
      client,
      LIST_CLOUD_TASKS_REQUEST,
    );
    if (prefetchPeer === null) return;
    void context.queryClient.prefetchQuery(
      cloudEpicTasksFirstPageQueryOptions(
        prefetchPeer,
        userId,
        LIST_CLOUD_TASKS_REQUEST,
      ),
    );
  },
});

/** Sends a task opened under a tab this window does not have to the one it has. */
function openTaskInItsTab(
  params: { readonly epicId: string; readonly tabId: string },
  search: EpicFocusSearch,
): void {
  const state = useEpicCanvasStore.getState();
  const tab = state.tabsById[params.tabId];
  if (tab?.epicId === params.epicId) {
    return;
  }
  const fallback = state.resolveTabIdForEpic(params.epicId);
  if (fallback === null) {
    return;
  }
  redirect({
    to: "/task/$epicId/$tabId",
    params: { epicId: params.epicId, tabId: fallback },
    search: {
      ...search,
      ...buildNestedFocusSearchPatch(null),
    },
    throw: true,
  });
}
