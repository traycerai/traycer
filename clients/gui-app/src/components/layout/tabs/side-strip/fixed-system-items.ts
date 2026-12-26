import { createContext, use } from "react";

const NO_ITEMS: ReadonlySet<string> = new Set();

/**
 * The strip items the desktop list draws as fixed rows above it (Tracy's, and
 * the person's Settings and History tabs, `fixedSystemTabItemId`), which its
 * rail tiles and sections therefore leave out. Empty for the phone's open-tab
 * rows, which walk the strip themselves. Rows are left out by id, so every other row
 * keeps its strip index for drags and drops.
 */
export const FixedSystemItemsContext =
  createContext<ReadonlySet<string>>(NO_ITEMS);

export function useFixedSystemItems(): ReadonlySet<string> {
  return use(FixedSystemItemsContext);
}

export { NO_ITEMS as NO_FIXED_SYSTEM_ITEMS };
