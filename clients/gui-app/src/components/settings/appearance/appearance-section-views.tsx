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
import type { SettingsGroupDefinition } from "@/lib/settings-search/settings-definitions";

/** How one section of Appearance & layout looks (`appearance-sections.ts`). */
export interface AppearanceSectionView {
  readonly icon: LucideIcon;
  /** The one line under the section's name, above its rows. */
  readonly description: string;
  readonly body: ReactNode;
}

/** The areas the editor's inspector draws too, under the same icon and line. */
const LAYOUT_SECTION_VIEWS = Object.fromEntries(
  LAYOUT_AREAS.map(({ id, icon, description }) => [
    id,
    {
      icon,
      description,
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
    body: <ThemeGallery />,
  },
  typography: {
    icon: Type,
    description: "Fonts and sizes for the interface, code and prompts.",
    body: rowsOf(
      APPEARANCE.definitions.typography,
      <>
        <ZoomRow />
        <FontRows />
      </>,
    ),
  },
  motion: {
    icon: MousePointer2,
    description: "Animations, and the pointer over controls.",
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
    body: rowsOf(APPEARANCE.definitions.iconColors, <IconColorsRow />),
  },
  ...LAYOUT_SECTION_VIEWS,
  startPage: {
    icon: Image,
    description: "The start page's wallpaper, greeting and tasks.",
    body: <StartPageSettingsSection />,
  },
  terminal: {
    icon: SquareTerminal,
    description: "The terminal's font and cursor.",
    body: <TerminalSection />,
  },
  diffViewer: {
    icon: FileDiff,
    description: "How diffs and file edits in messages are drawn.",
    body: <DiffViewerSettingsSection />,
  },
  workerOffice: {
    icon: Building2,
    description: "The view a task's worker office opens in.",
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
