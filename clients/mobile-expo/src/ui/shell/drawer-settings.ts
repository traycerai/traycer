import { phoneSetting } from "./session";

function keys(raw: unknown): readonly string[] | null {
  return Array.isArray(raw)
    ? raw.filter((key): key is string => typeof key === "string")
    : null;
}
/** The person's order for the drawer's headings, and the ones folded shut. */
export const sectionOrder = phoneSetting<readonly string[]>(
  "lab.drawer.order",
  [],
  keys,
);
export const foldedSections = phoneSetting<readonly string[]>(
  "lab.drawer.folded",
  [],
  keys,
);
/** Whether the list stays beside the page on a screen wide enough to start so. */
export const sidebarKept = phoneSetting<boolean>(
  "lab.drawer.kept",
  true,
  (raw) => (typeof raw === "boolean" ? raw : null),
);
/** The one environment the drawer shows, or `""` for all of them. */
export const shownEnvironment = phoneSetting<string>(
  "lab.drawer.environment",
  "",
  (raw) => (typeof raw === "string" ? raw : null),
);
