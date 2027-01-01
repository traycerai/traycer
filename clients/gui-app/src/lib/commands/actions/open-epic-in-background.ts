import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsSource,
} from "@/lib/analytics";

/**
 * Opens an epic in a background header tab without leaving the current
 * surface - the active tab and route are untouched, so the History overlay
 * stays open and the `/epics` / home lists keep their place. Reuses an
 * existing tab for the epic when one is already open.
 */
export function openEpicInBackground(
  epicId: string,
  title: string | undefined,
  source: AnalyticsSource,
): void {
  Analytics.getInstance().track(AnalyticsEvent.TaskOpened, { source });
  useEpicCanvasStore.getState().openEpicTabInBackground(epicId, title);
}
