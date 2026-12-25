import { useMemo } from "react";

/** The ids once each and in order, as the same array until they change. */
export function useIds(ids: Iterable<string>): readonly string[] {
  const key = JSON.stringify([...new Set(ids)].sort());
  return useMemo((): readonly string[] => JSON.parse(key), [key]);
}
