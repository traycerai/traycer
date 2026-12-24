import { createContext, type RefObject } from "react";

export interface DashboardRequestTarget {
  readonly tool: RefObject<HTMLButtonElement | null>;
  readonly selecting: boolean;
  /** Starts widget selection and moves focus to the tool that toggles it. */
  readonly startSelection: () => void;
  readonly cancelSelection: () => void;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly windowDays: number;
  readonly onLeave: (() => void) | null;
}

export const DashboardRequestContext =
  createContext<DashboardRequestTarget | null>(null);
