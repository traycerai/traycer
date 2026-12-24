import {
  SURFACE_GROUPS,
  type SurfaceGroupId,
} from "@/components/layout-editor/regions/region-grammar";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";

/**
 * Appearance & layout's tabs and the sections of each, in the order both are
 * listed. The one answer to where a row lives: a section's id IS the key of its
 * definition group, so a row's section is the group it already declares.
 *
 * Data only. What a section looks like is `appearance-section-views.tsx`.
 */

export type AppearanceTabId = "look" | "layout" | "tools";

export type AppearanceSectionId =
  | "themes"
  | "typography"
  | "motion"
  | "iconColors"
  | "presets"
  | SurfaceGroupId
  | "startPage"
  | "terminal"
  | "diffViewer"
  | "workerOffice";

export interface AppearanceTab {
  readonly id: AppearanceTabId;
  readonly label: string;
  readonly sections: ReadonlyArray<AppearanceSectionId>;
}

export const APPEARANCE_TABS: ReadonlyArray<AppearanceTab> = [
  {
    id: "look",
    label: "Look",
    sections: ["themes", "typography", "motion", "iconColors"],
  },
  {
    id: "layout",
    label: "Layout",
    sections: ["presets", ...SURFACE_GROUPS.map((group) => group.id)],
  },
  {
    id: "tools",
    label: "Start page & tools",
    sections: ["startPage", "terminal", "diffViewer", "workerOffice"],
  },
];

/** The section the page opens on, and a result for the page itself lands on. */
export const DEFAULT_APPEARANCE_SECTION: AppearanceSectionId = "themes";

/** Definitions that live in a section without being it, or a row of it. */
const HOME_OF: Readonly<Partial<Record<string, AppearanceSectionId>>> = {
  resetLayout: "presets",
  customizeEntry: "presets",
};

export function appearanceTabOf(section: AppearanceSectionId): AppearanceTabId {
  const tab = APPEARANCE_TABS.find((entry) => entry.sections.includes(section));
  if (tab === undefined) throw new Error(`no tab holds "${section}"`);
  return tab.id;
}

/**
 * The section a settings-search anchor lives in, or `null` for one that is not
 * this page's. No anchor is a result for the page.
 */
export function appearanceSectionForAnchor(
  anchor: string | null,
): AppearanceSectionId | null {
  if (anchor === null) return DEFAULT_APPEARANCE_SECTION;
  const definition = Object.values(APPEARANCE.definitions).find(
    (entry) => entry.anchor === anchor,
  );
  if (definition === undefined) return null;
  const home =
    definition.kind === "row" && definition.group !== null
      ? definition.group
      : definition.key;
  return (
    HOME_OF[home] ??
    APPEARANCE_TABS.flatMap((tab) => tab.sections).find((id) => id === home) ??
    null
  );
}
