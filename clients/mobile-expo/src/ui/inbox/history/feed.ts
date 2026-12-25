import type { HistorySearchState } from "@/lib/history-search";
import type { ComputerClient } from "../../../client";
import {
  historyFeed,
  type HistorySource,
} from "../../../live/directory/history";
import { sampleHistory } from "./sample";

export type {
  HistoryFeed,
  HistorySource,
} from "../../../live/directory/history";

/** The tasks that match one search, live. */
export function historyOf(
  computer: ComputerClient,
  search: HistorySearchState,
): HistorySource {
  return computer.remote
    ? historyFeed(computer, search)
    : sampleHistory(computer, search);
}
