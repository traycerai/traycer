import type { ReactNode } from "react";
import {
  Building2,
  FileDiff,
  Image,
  MousePointer2,
  Palette,
  Shapes,
  SquareTerminal,
  Type,
  type LucideIcon,
} from "lucide-react";
import {
  LAYOUT_AREAS,
  type LayoutAreaId,
} from "@/components/layout-editor/inspector/layout-areas";
import type { AppearanceSectionId } from "@/components/settings/appearance/appearance-sections";
import {
  LayoutPresetsSection,
  LayoutSurfaceSection,
} from "@/components/settings/appearance/layout-sections";
import {
  FontRows,
  IconColorsRow,
  PanelAnimationRows,
  PointerCursorsRow,
  TerminalFontLink,
  ZoomRow,
} from "@/components/settings/appearance/look-sections";
import {
  TerminalSection,
  WorkerOfficeViewRow,
} from "@/components/settings/appearance/tools-sections";
import { DiffViewerSettingsSection } from "@/components/settings/diff-viewer-settings-section";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { StartPageSettingsSection } from "@/components/settings/start-page-settings-section";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import type { SettingsGroupDefinition } from "@/lib/settings-search/settings-definitions";

/** How one section of Appearance looks (`appearance-sections.ts`). */
interface AppearanceSectionView {
  readonly icon: LucideIcon;
  /** The one line under the section's name, above its rows. */
  readonly description: string;
  /** What is inside, in a few words under the section's name in the list. */
  readonly detail: string;
  readonly body: ReactNode;
}

/** The areas the editor's inspector draws too, under the same icon and words. */
const LAYOUT_SECTION_VIEWS = Object.fromEntries(
  LAYOUT_AREAS.map(({ id, icon, description, detail }) => [
    id,
    {
      icon,
      description,
      detail,
      body:
        id === "presets" ? (
          <LayoutPresetsSection />
        ) : (
          <LayoutSurfaceSection surface={id} />
        ),
    },
  ]),
) as Readonly<Record<LayoutAreaId, AppearanceSectionView>>;

export const APPEARANCE_SECTION_VIEWS: Readonly<
  Record<AppearanceSectionId, AppearanceSectionView>
> = {
  themes: {
    icon: Palette,
    description: "Light and dark themes, and which one is in use.",
    detail: "Light and dark themes, contrast",
    body: <ThemeGallery />,
  },
  typography: {
    icon: Type,
    description: "Fonts and sizes for the interface, code and prompts.",
    // Read when shown: the website sets its flag after this file loads.
    get detail() {
      return isWebApp() || isMobileApp()
        ? "Fonts, ligatures"
        : "Zoom, fonts, ligatures";
    },
    body: rowsOf(
      APPEARANCE.definitions.typography,
      <>
        <ZoomRow />
        <FontRows />
        <TerminalFontLink />
      </>,
    ),
  },
  motion: {
    icon: MousePointer2,
    description: "Animations, and the pointer over controls.",
    detail: "Animations, hand cursor",
    body: rowsOf(
      APPEARANCE.definitions.motion,
      <>
        <PanelAnimationRows />
        <PointerCursorsRow />
      </>,
    ),
  },
  iconColors: {
    icon: Shapes,
    description: "Icon colors for agents, terminals and artifacts.",
    detail: "Colors for agents, files, terminals",
    body: rowsOf(APPEARANCE.definitions.iconColors, <IconColorsRow />),
  },
  ...LAYOUT_SECTION_VIEWS,
  startPage: {
    icon: Image,
    description: "The start page's wallpaper, greeting and tasks.",
    detail: "Wallpaper, greeting, tasks",
    body: <StartPageSettingsSection />,
  },
  terminal: {
    icon: SquareTerminal,
    description: "The terminal's font and cursor.",
    detail: "Font, cursor",
    body: <TerminalSection />,
  },
  diffViewer: {
    icon: FileDiff,
    description: "How diffs and file edits in messages are drawn.",
    detail: "Split or unified, line marks",
    body: <DiffViewerSettingsSection />,
  },
  workerOffice: {
    icon: Building2,
    description: "The view a task's office opens in.",
    detail: "Default view",
    body: rowsOf(APPEARANCE.definitions.workerOffice, <WorkerOfficeViewRow />),
  },
};

/** One card of rows. The section's header already names it. */
function rowsOf(group: SettingsGroupDefinition, rows: ReactNode): ReactNode {
  return (
    <SettingsGroup
      group={group}
      showTitle={false}
      tone="default"
      dataTestId={undefined}
      fill={false}
    >
      {rows}
    </SettingsGroup>
  );
}
