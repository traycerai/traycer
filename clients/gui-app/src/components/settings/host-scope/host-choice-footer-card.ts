import { createContext } from "react";

/**
 * A footer's own details card and a host's details card are never open
 * together: the list closes one when the other opens.
 */
export interface HostChoiceFooterCard {
  /** The footer card opened; `close` shuts it when a host's card opens. */
  readonly opened: (close: () => void) => void;
  readonly closed: (close: () => void) => void;
}

/** `null` outside a host list. */
export const HostChoiceFooterCardContext =
  createContext<HostChoiceFooterCard | null>(null);
