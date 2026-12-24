import { createContext, type RefObject } from "react";

export interface DashboardRequestTarget {
  readonly tool: RefObject<HTMLButtonElement | null>;
  readonly selecting: boolean;
  readonly cancelSelection: () => void;
  /** Kept by the dashboard, so a chart that goes away takes no words with it. */
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  /** Selection began by asking about the whole dashboard. */
  readonly asksWhole: boolean;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly windowDays: number;
  readonly onLeave: (() => void) | null;
}

export const DashboardRequestContext =
  createContext<DashboardRequestTarget | null>(null);
