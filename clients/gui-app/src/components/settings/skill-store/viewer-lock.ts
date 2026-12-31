import { createContext, useContext } from "react";

/**
 * Why the controls every other member may use are off on this page: the
 * person's seat in the team only reads. Null for everyone else, in Personal,
 * and while their seat is not known. The store refuses a viewer either way.
 */
export const ViewerLock = createContext<string | null>(null);

export function useViewerLock(): string | null {
  return useContext(ViewerLock);
}
