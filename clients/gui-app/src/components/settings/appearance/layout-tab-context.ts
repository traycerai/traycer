import { createContext, use } from "react";

/** What the Layout tab's sections share, above any one of them. */
export interface LayoutTabState {
  /** The rows whose details are open, in every section. */
  readonly openRows: ReadonlyArray<string>;
  readonly toggleRow: (rowId: string) => void;
  /** Brings Layout presets on screen, for the apply toast's View changes. */
  readonly showPresets: () => void;
}

export const LayoutTabContext = createContext<LayoutTabState | null>(null);

export function useLayoutTab(): LayoutTabState {
  const state = use(LayoutTabContext);
  if (state === null) throw new Error("a layout section outside its tab");
  return state;
}
