import type { PrState } from "@traycer/protocol/host/pr-schemas";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";

/** Which pull requests the panel lists: one wire state, or every row. */
export type PrStateFilter = PrState | "all";

/** Every filter, in the order the panel's menu offers them. */
export const PR_STATE_FILTERS: readonly PrStateFilter[] = [
  "open",
  "merged",
  "closed",
  "all",
];

export const DEFAULT_PR_STATE_FILTER: PrStateFilter = "open";

/** v2 replaces v1's `openOnly` boolean - see `migrateOpenOnly`. */
const PR_PANEL_PERSIST_VERSION = 2;

export interface PrPanelPersistedState {
  readonly stateFilter: PrStateFilter;
}

export function coercePrPanelPersistedState(
  persisted: unknown,
): PrPanelPersistedState {
  if (
    typeof persisted !== "object" ||
    persisted === null ||
    !("stateFilter" in persisted)
  ) {
    return { stateFilter: DEFAULT_PR_STATE_FILTER };
  }
  const stored = persisted.stateFilter;
  return {
    stateFilter:
      PR_STATE_FILTERS.find((filter) => filter === stored) ??
      DEFAULT_PR_STATE_FILTER,
  };
}

/**
 * A v1 blob kept `openOnly`: on hid merged and closed rows, off listed every
 * state, so each becomes the filter that lists the same rows.
 */
function migrateOpenOnly(persisted: unknown): PrPanelPersistedState {
  const openOnly =
    typeof persisted === "object" &&
    persisted !== null &&
    "openOnly" in persisted
      ? persisted.openOnly
      : undefined;
  if (openOnly === true) return { stateFilter: "open" };
  if (openOnly === false) return { stateFilter: "all" };
  return { stateFilter: DEFAULT_PR_STATE_FILTER };
}

export const PR_PANEL_MIGRATION = {
  version: PR_PANEL_PERSIST_VERSION,
  migrate: (persisted: unknown, version: number) =>
    version < PR_PANEL_PERSIST_VERSION
      ? migrateOpenOnly(persisted)
      : coercePrPanelPersistedState(persisted),
} satisfies PersistMigration;
