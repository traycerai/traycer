/**
 * The pane opener's contract with the shared row views in `palette-cmdk.tsx`.
 * The opener turns cmdk's own filtering off and owns its selection, so while
 * this context is present a view ranks its rows in React (`rankRows`), gives
 * every row its stable id as the cmdk value, and each row reports when it
 * renders. The global command palette provides no context and keeps cmdk's
 * filtering.
 */
import { createContext, useContext } from "react";

export interface OpenerRows {
  /**
   * The query rows are ranked by; `null` on pages whose rows arrive already
   * ranked (host file results) and are shown in the order given.
   */
  readonly rankQuery: string | null;
  /** Called whenever an opener row renders or unmounts. */
  readonly rowsChanged: () => void;
}

const OpenerRowsContext = createContext<OpenerRows | null>(null);

export const OpenerRowsProvider = OpenerRowsContext.Provider;

export function useOpenerRows(): OpenerRows | null {
  return useContext(OpenerRowsContext);
}

/** The opener's query while it filters this page, `null` otherwise. */
export function openerFilterQuery(rows: OpenerRows | null): string | null {
  if (rows === null || rows.rankQuery === null) return null;
  return rows.rankQuery.trim() === "" ? null : rows.rankQuery;
}
