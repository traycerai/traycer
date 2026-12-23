import { createContext, useContext } from "react";

export interface StatusBarUsageRefreshSlotValue {
  readonly target: HTMLElement | null;
  readonly setTarget: (target: HTMLElement | null) => void;
}

export const StatusBarUsageRefreshContext =
  createContext<StatusBarUsageRefreshSlotValue | null>(null);

export function useStatusBarUsageRefreshTarget(): HTMLElement | null {
  return useContext(StatusBarUsageRefreshContext)?.target ?? null;
}
