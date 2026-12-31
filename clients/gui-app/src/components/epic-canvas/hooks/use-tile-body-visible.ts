import { use, useState } from "react";
import {
  TabBodySelectedContext,
  useTabBodySelected,
} from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  PaneVisibilityContext,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";

/**
 * Whether a tile body is actually on screen: its pane is the shown pane AND its
 * tab is the front (selected) tab. Mounted-but-concealed keep-alive bodies
 * (`display:none`) read `false`. Single source of truth for the
 * scroll-restoration hooks; `ChatMessages` derives the same value from its
 * `surfaceVisible` prop because it sits one level above this context.
 */
export function useTileBodyVisible(): boolean {
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  return paneVisible && tabSelected;
}

/**
 * {@link useTileBodyVisible}, asked only while `asked` and `false` otherwise.
 * A component that doesn't ask is not drawn when a task is switched.
 */
export function useTileBodyVisibleWhile(asked: boolean): boolean {
  if (!asked) return false;
  const paneVisible = use(PaneVisibilityContext);
  return use(TabBodySelectedContext) && paneVisible;
}

/**
 * Whether the body has been on screen since it was mounted. From then on it
 * follows the lists it draws, so it comes back with today's names and not
 * with those it left with.
 */
export function useShownOnce(visible: boolean): boolean {
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  return shown || visible;
}
