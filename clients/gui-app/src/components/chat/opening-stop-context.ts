import { createContext, type RefObject } from "react";
export const OpeningStopContext = createContext<{
  readonly request: () => string | null;
  readonly offerChildren: RefObject<((messageId: string) => boolean) | null>;
} | null>(null);
