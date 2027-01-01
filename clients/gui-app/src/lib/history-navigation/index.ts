/** Pure history navigation helpers and the shared persistent controller. */
export {
  getHistoryController,
  type PersistentHistoryController,
} from "@/lib/persistent-history";

export {
  historyNavChromeAvailable,
  useHistoryNavAvailable,
} from "@/lib/history-navigation/use-history-nav-available";
export {
  useHistoryNavState,
  type HistoryNavState,
} from "@/lib/history-navigation/use-history-nav-state";
export {
  isHistoryEntryDead,
  parseEpicTabHref,
  type ParsedEpicTabHref,
} from "@/lib/history-navigation/liveness";
export {
  isHistoryEntryEligible,
  findEligibleOffset,
  type HistoryEligibilityState,
} from "@/lib/history-navigation/eligibility";
export {
  installPruneScheduler,
  type PruneSchedulerOptions,
} from "@/lib/history-navigation/prune-scheduler";
