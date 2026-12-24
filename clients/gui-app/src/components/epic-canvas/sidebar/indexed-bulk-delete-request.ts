import { createContext } from "react";

export const IndexedBulkDeleteRequestContext = createContext<
  ((opener: HTMLElement) => void) | null
>(null);
