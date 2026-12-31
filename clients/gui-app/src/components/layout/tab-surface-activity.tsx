import { useMemo, type ReactNode } from "react";
import {
  TabSurfaceActivityContext,
  type TabSurfaceActivity,
} from "@/components/layout/tab-surface-activity-context";

/**
 * `TopLevelTabHost` builds a new activity object for every mounted tab on each
 * of its renders. The context keeps the one it holds while both values stay the
 * same, so a switch wakes the readers of the two tabs it involves and not those
 * of every other mounted tab.
 */
export function TabSurfaceActivityProvider(props: {
  readonly activity: TabSurfaceActivity;
  readonly children: ReactNode;
}): ReactNode {
  const { visible, focused } = props.activity;
  const activity = useMemo(() => ({ visible, focused }), [visible, focused]);
  return (
    <TabSurfaceActivityContext.Provider value={activity}>
      {props.children}
    </TabSurfaceActivityContext.Provider>
  );
}
