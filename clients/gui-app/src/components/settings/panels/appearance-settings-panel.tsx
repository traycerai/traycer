import { useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  FileDiff,
  Image,
  Palette,
  Shapes,
  SquareTerminal,
  Type,
  type LucideIcon,
} from "lucide-react";
import {
  ContrastRow,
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
import {
  useSettingsAnchorArea,
  useSettingsAreaStartsAtTop,
} from "@/components/settings/settings-master-detail-area";
import { MasterDetailSections } from "@/components/settings/settings-master-detail-sections";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { StartPageSettingsSection } from "@/components/settings/start-page-settings-section";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * The page's areas, in the order the rail lists them. Each is one group of the
 * page's definitions, so its label and its search anchor come from there, and
 * a search result finds its area by the group its row sits in.
 */
type AppearanceAreaId =
  | "themes"
  | "startPage"
  | "interface"
  | "typography"
  | "terminal"
  | "diffViewer"
  | "tasks";

interface AppearanceArea {
  readonly id: AppearanceAreaId;
  readonly icon: LucideIcon;
  readonly description: string;
}

const APPEARANCE_AREAS: ReadonlyArray<AppearanceArea> = [
  {
    id: "themes",
    icon: Palette,
    description: "Light and dark themes, and which one is in use.",
  },
  {
    id: "startPage",
    icon: Image,
    description: "The wallpaper behind a new task.",
  },
  {
    id: "interface",
    icon: AppWindow,
    description: "Zoom, motion and contrast across the app.",
  },
  {
    id: "typography",
    icon: Type,
    description: "Fonts and sizes for the interface, code and prompts.",
  },
  {
    id: "terminal",
    icon: SquareTerminal,
    description: "The terminal's font and cursor.",
  },
  {
    id: "diffViewer",
    icon: FileDiff,
    description: "How diffs and file edits in messages are drawn.",
  },
  {
    id: "tasks",
    icon: Shapes,
    description: "The worker office view a task opens in, and its icon colors.",
  },
];

/**
 * The area a settings-search anchor lives in, or `null` for one that is not
 * this page's.
 */
function appearanceAreaForAnchor(anchor: string): AppearanceAreaId | null {
  const definition = Object.values(APPEARANCE.definitions).find(
    (entry) => entry.anchor === anchor,
  );
  if (definition === undefined) return null;
  const groupKey =
    definition.kind === "row" ? definition.group : definition.key;
  return APPEARANCE_AREAS.find((area) => area.id === groupKey)?.id ?? null;
}

/**
 * Appearance, one area at a time (`MasterDetailSections`): the long page of
 * the Application group - thirty rows - so its rail lets a person go to the
 * one area they came to change.
 */
export function AppearanceSettingsPanel() {
  const isMobile = useIsMobileViewport();
  const [area, setArea] = useState<AppearanceAreaId>("themes");
  const rootRef = useRef<HTMLDivElement | null>(null);

  useSettingsAnchorArea("appearance", appearanceAreaForAnchor, setArea);
  useSettingsAreaStartsAtTop(rootRef, area);

  return (
    <SettingsPanelShell
      title={APPEARANCE.page.label}
      description={APPEARANCE.page.description}
      // Desktop only, as on Providers and Layout: the card fills the settings
      // pane and the picked area's body owns the scroll. A phone has one
      // scroll container already, so there the card is sized by its contents.
      fillHeight={!isMobile}
    >
      <MasterDetailSections
        ref={rootRef}
        listLabel="Appearance areas"
        selectLabel="Appearance area"
        sections={APPEARANCE_AREAS.map((entry) => ({
          ...entry,
          label: APPEARANCE.definitions[entry.id].label,
          changed: false,
        }))}
        open={area}
        onPick={setArea}
        renderBody={(id) => <AppearanceAreaBody area={id} />}
      />
    </SettingsPanelShell>
  );
}

/**
 * One area's rows. The area's header already names it, so no group here draws
 * its own title.
 */
function AppearanceAreaBody(props: {
  readonly area: AppearanceAreaId;
}): ReactNode {
  switch (props.area) {
    case "themes":
      return <ThemeGallery />;
    case "startPage":
      return <StartPageSettingsSection />;
    case "interface":
      return (
        <SettingsGroup
          group={APPEARANCE.definitions.interface}
          showTitle={false}
          tone="default"
          dataTestId={undefined}
          fill={false}
        >
          <ZoomRow />
          <PointerCursorsRow />
          <PanelAnimationRows />
          <ContrastRow />
        </SettingsGroup>
      );
    case "typography":
      return (
        <SettingsGroup
          group={APPEARANCE.definitions.typography}
          showTitle={false}
          tone="default"
          dataTestId={undefined}
          fill={false}
        >
          <FontRows />
        </SettingsGroup>
      );
    case "terminal":
      return <TerminalSection />;
    case "diffViewer":
      return <DiffViewerSettingsSection />;
    case "tasks":
      return (
        <SettingsGroup
          group={APPEARANCE.definitions.tasks}
          showTitle={false}
          tone="default"
          dataTestId={undefined}
          fill={false}
        >
          <WorkerOfficeViewRow />
          <IconColorsRow />
        </SettingsGroup>
      );
  }
}
