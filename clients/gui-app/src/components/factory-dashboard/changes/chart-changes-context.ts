import { createContext, type RefObject } from "react";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard";
import type { ChartSpan } from "@/lib/factory-dashboard/dashboard-chart-edits";
import type { PreviewMark } from "@/lib/factory-dashboard/dashboard-preview";

/** "Added by Release notes, Dec 21", in its parts. */
export interface ChartLastChange {
  readonly did: string;
  /** It came with a layout copied here from another task, not by an agent. */
  readonly copied: boolean;
  readonly agentId: string | null;
  readonly at: number;
}

/** What a person can do to one chart from its menu; `null` leaves an entry out. */
export interface ChartMenuActions {
  readonly widget: FactoryWidgetV2;
  /** Another change is being saved, so the entries that save one are off. */
  readonly saving: boolean;
  readonly onChange: (() => void) | null;
  readonly onPin: { readonly pinned: boolean; readonly pin: () => void } | null;
  readonly onHide: (() => void) | null;
  readonly onMoveEarlier: (() => void) | null;
  readonly onMoveLater: (() => void) | null;
  readonly onResize: ((span: ChartSpan) => void) | null;
  /** `null` when nobody is on record. */
  readonly lastChange: ChartLastChange | null;
}

/** What the open tab's charts read of the changes made to it. */
export interface ChartChanges {
  /** `null` while no chart is being picked. */
  readonly picking: {
    readonly widgetId: string | null;
    readonly onPick: (widgetId: string, title: string) => void;
  } | null;
  readonly marks: ReadonlyMap<string, PreviewMark>;
  /** The form's field, which takes the focus from the menu that opened it. */
  readonly formField: RefObject<HTMLElement | null>;
  readonly actionsFor: (widgetId: string) => ChartMenuActions | null;
}

export const ChartChangesContext = createContext<ChartChanges | null>(null);

/** Whether the chart is read as a table, for this visit. */
export const ChartAsTableContext = createContext(false);
