import { createContext } from "react";

/**
 * The scrolling pane the Settings surface above draws its page in. Two
 * surfaces can be mounted at once, so a landing is looked for in the pane of
 * the surface it runs in, never in the document.
 */
export const SettingsPaneContext = createContext<{
  readonly current: HTMLElement | null;
}>({ current: null });
