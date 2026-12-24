import { toast } from "sonner";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/** Tasks a delete left behind, to be confirmed again. */
export interface HistoryDeleteRetry {
  readonly ids: readonly string[];
  /** The rows they were chosen from: History may open without them loaded. */
  readonly rows: ReadonlyMap<string, HistoryItem>;
  /** The account that chose them, the only one that may be asked again. */
  readonly userId: string | null;
}

/** Answers whether the confirmation opened. */
type OpenRetry = (retry: HistoryDeleteRetry) => boolean;

/**
 * "Try again" sits on a toast that outlives the page the delete was asked on,
 * and the confirmation belongs to History. History on screen takes the request
 * itself; otherwise it waits here while History opens.
 */
let waiting: HistoryDeleteRetry | null = null;
let openOnScreen: OpenRetry | null = null;

export function retryHistoryDelete(retry: HistoryDeleteRetry): boolean {
  if (openOnScreen !== null) return openOnScreen(retry);
  const modals = getSystemTabModalApi();
  if (modals === null) return false;
  waiting = retry;
  modals.openHistory();
  return true;
}

/** Called by History while it is on screen; answers the unregister. */
export function takeHistoryDeleteRetries(open: OpenRetry): () => void {
  openOnScreen = open;
  if (waiting !== null) {
    const retry = waiting;
    waiting = null;
    // The toast it was pressed on is gone, so nothing else would answer.
    if (!open(retry)) {
      toast.error(
        retry.ids.length === 1
          ? "That task can't be deleted right now"
          : "Those tasks can't be deleted right now",
      );
    }
  }
  return () => {
    if (openOnScreen === open) openOnScreen = null;
  };
}
