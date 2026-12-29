import { isRecord } from "@/lib/editor/prosemirror-json";
import type { NavigateOptions } from "@tanstack/react-router";
import { tabNavigationController } from "@/lib/tab-navigation";

type EpicNavigation = Pick<NavigateOptions, "state" | "replace"> & {
  readonly to?: unknown;
  readonly search?: unknown;
  readonly params?: unknown;
};

/** Report the history entry a test router accepted, independently of navigate's promise. */
export function acceptEpicNavigation(navigation: EpicNavigation): void {
  const { to, params, state, search, replace } = navigation;
  if (
    to !== "/epics/$epicId/$tabId" ||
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
      pathname: `/epics/${params.epicId}/${params.tabId}`,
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
