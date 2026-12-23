import { createContext } from "react";

/**
 * For a list with a search field: told whether a "Clear search" is shown in the
 * list, so the field's own clear button leaves that one to it.
 */
export const ClearSearchShownContext = createContext<(shown: boolean) => void>(
  () => undefined,
);
