import { createContext, type RefObject } from "react";

export interface DashboardRequestTarget {
  readonly tool: RefObject<HTMLButtonElement | null>;
  readonly selecting: boolean;
  readonly cancelSelection: () => void;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly windowDays: number;
  readonly onLeave: (() => void) | null;
}

export const DashboardRequestContext =
  createContext<DashboardRequestTarget | null>(null);
