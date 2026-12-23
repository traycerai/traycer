import { createContext, useContext } from "react";
import type { StatusBarRateLimitRefreshModel } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";

export interface StatusBarUsageRefresh {
  readonly refresh: StatusBarRateLimitRefreshModel;
  readonly disabled: boolean;
}

interface StatusBarUsageRefreshContextValue {
  readonly current: StatusBarUsageRefresh | null;
  readonly publish: (current: StatusBarUsageRefresh | null) => void;
}

export const StatusBarUsageRefreshContext =
  createContext<StatusBarUsageRefreshContextValue | null>(null);

export function useStatusBarUsageRefreshPublisher():
  | ((current: StatusBarUsageRefresh | null) => void)
  | null {
  return useContext(StatusBarUsageRefreshContext)?.publish ?? null;
}
