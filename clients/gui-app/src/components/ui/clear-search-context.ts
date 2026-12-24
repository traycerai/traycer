import { createContext, useCallback, useState } from "react";

/**
 * For a list with a search field: told each time a "Clear search" comes to or
 * leaves the list, so the field's own clear button leaves that one to it.
 */
export const ClearSearchShownContext = createContext<(shown: boolean) => void>(
  () => undefined,
);

/** For the field: whether its list shows one, and what to give the context. */
export function useClearSearchShown(): {
  readonly shown: boolean;
  readonly report: (shown: boolean) => void;
} {
  const [count, setCount] = useState(0);
  const report = useCallback((shown: boolean) => {
    setCount((current) => current + (shown ? 1 : -1));
  }, []);
  return { shown: count > 0, report };
}
