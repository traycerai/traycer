import { createElement, lazy } from "react";
import { History } from "lucide-react";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { historyTabIntent } from "@/lib/tab-navigation/intents";
import type { SystemTab, TabKindModule } from "@/stores/tabs/types";
import { isHistoryPath } from "@/lib/history-search";
import { TAB_KIND_SPLIT_ELIGIBILITY } from "@/stores/tabs/tab-kind-policy";

const HISTORY_TAB_LABEL = "History";
const HISTORY_DEFAULT_PATH = "/epics";

const historySurface = lazy(() =>
  import("@/components/epics/history-surface").then((module) => ({
    default: module.HistorySurface,
  })),
);

/**
 * Module for `kind: "history"` tabs: the phone's History page, and the tab
 * the person opens from the modal ("Open History as a tab", marked
 * `openedAsTab`). A window wider than a phone otherwise shows History as the
 * modal and closes this tab (`showSystemModal` in the tab navigation
 * controller). It never opens in a window of its own. Singleton; no
 * duplication. Route is always `/epics` regardless of last visited sub-path.
 */
export const historyTabModule: TabKindModule<"history", SystemTab> = {
  kind: "history",
  build: (source) => ({
    kind: "history",
    id: "history",
    route: HISTORY_DEFAULT_PATH,
    name: source.name.length > 0 ? source.name : HISTORY_TAB_LABEL,
    icon: History,
    canDuplicate: false,
    canOpenInNewWindow: false,
    lastPath: source.lastPath,
  }),
  descriptor: {
    kind: "history",
    surface: {
      render: () => createElement(historySurface),
      canonicalRoute: (tab) => tab.route,
      splitEligibility: TAB_KIND_SPLIT_ELIGIBILITY.history,
      duplication: "forbidden",
      singleton: "per-window",
      newWindow: "none",
      readinessScope: "default-host",
      durableState: { owner: "tabs-store", eviction: "reconstruct" },
    },
    duplicate: () => null,
    resolveIntent: () => historyTabIntent(),
    routeOptions: () => ({ to: HISTORY_DEFAULT_PATH }),
    activate: () => {
      useLandingDraftStore.getState().clearActiveDraft();
    },
    requestClose: (_tab, close) => {
      close({ kind: "history", id: "history" });
    },
    requiresCloseConfirm: () => false,
    openInNewWindow: () => undefined,
    matchesPath: (_tab, pathname) => isHistoryPath(pathname),
  },
};
export function defaultHistoryTabName(): string {
  return HISTORY_TAB_LABEL;
}

export function historyDefaultPath(): string {
  return HISTORY_DEFAULT_PATH;
}

export { isHistoryPath };
