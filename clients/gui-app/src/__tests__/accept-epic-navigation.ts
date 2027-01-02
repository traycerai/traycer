import { isRecord } from "@/lib/editor/prosemirror-json";
import type { NavigateOptions } from "@tanstack/react-router";
import { tabNavigationController } from "@/lib/tab-navigation";
import { epicPathname } from "@/lib/routes";
import type { FileRouteTypes } from "@/routeTree.gen";

/** Typed against the route tree, so moving the task route fails the type check. */
const TASK_ROUTE: FileRouteTypes["to"] = "/task/$epicId/$tabId";

type EpicNavigation = Pick<NavigateOptions, "state" | "replace"> & {
  readonly to?: unknown;
  readonly search?: unknown;
  readonly params?: unknown;
};

/** Report the history entry a test router accepted, independently of navigate's promise. */
export function acceptEpicNavigation(navigation: EpicNavigation): void {
  const { to, params, state, search, replace } = navigation;
  if (
    to !== TASK_ROUTE ||
    typeof params !== "object" ||
    params === null ||
    !("epicId" in params) ||
    typeof params.epicId !== "string" ||
    !("tabId" in params) ||
    typeof params.tabId !== "string" ||
    typeof state !== "function"
  )
    return;

  tabNavigationController.observeLocation(
    {
      pathname: epicPathname({
        epicId: params.epicId,
        tabId: params.tabId,
      }),
      state: state({
        __TSR_index: 0,
        __TSR_key: "test-navigation",
        key: undefined,
      }),
      search: isRecord(search) ? search : undefined,
    },
    replace ? "REPLACE" : "PUSH",
    () => Promise.resolve(),
  );
}

export function acceptingEpicNavigate(
  navigation: EpicNavigation,
): Promise<void> {
  acceptEpicNavigation(navigation);
  return Promise.resolve();
}
