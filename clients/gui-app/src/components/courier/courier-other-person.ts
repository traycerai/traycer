import { createContext, useContext } from "react";

/**
 * Whether the person's message below was written by someone other than the
 * viewer: drawn on the left, as only the viewer's own messages are on the
 * right.
 */
export const CourierOtherPersonContext = createContext(false);

export function useCourierOtherPerson(): boolean {
  return useContext(CourierOtherPersonContext);
}
