import { createContext } from "react";

/**
 * Where an update control puts its status and failure text when the control
 * sits in a header of fixed height. `null` keeps the text beside the control.
 */
export const HostUpdateStatusSlotContext = createContext<HTMLElement | null>(
  null,
);
