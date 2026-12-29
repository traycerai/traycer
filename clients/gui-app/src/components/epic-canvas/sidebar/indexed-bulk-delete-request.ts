import { createContext } from "react";

export const IndexedBulkDeleteRequestContext = createContext<{
  readonly remove: () => void;
  readonly pending: boolean;
} | null>(null);
