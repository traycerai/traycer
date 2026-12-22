import { createContext } from "react";

export interface DashboardRequestTarget {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly windowDays: number;
  readonly onLeave: (() => void) | null;
}

export const DashboardRequestContext =
  createContext<DashboardRequestTarget | null>(null);
