import { createContext } from "react";

export interface TabSurfaceActivity {
  readonly visible: boolean;
  readonly focused: boolean;
}

export const TabSurfaceActivityContext = createContext<TabSurfaceActivity>({
  visible: true,
  focused: true,
});

const PRESENTED = {
  focused: { visible: true, focused: true },
  unfocused: { visible: true, focused: false },
} as const;
const HIDDEN = {
  focused: { visible: false, focused: true },
  unfocused: { visible: false, focused: false },
} as const;

/**
 * One object for each pair of answers. The tab host describes every kept
 * surface anew on each of its renders, and a surface whose own two answers
 * stand must not render for that.
 */
export function tabSurfaceActivity(
  visible: boolean,
  focused: boolean,
): TabSurfaceActivity {
  return (visible ? PRESENTED : HIDDEN)[focused ? "focused" : "unfocused"];
}
