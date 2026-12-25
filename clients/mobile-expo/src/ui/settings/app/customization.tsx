import { useEffect, useRef, type ComponentType } from "react";
import type { SFSymbol } from "expo-symbols";
import { useShallow } from "zustand/react/shallow";
import {
  LAYOUT_AREAS,
  layoutAreaChanged,
  type LayoutAreaId,
} from "@/components/layout-editor/inspector/layout-areas";
import {
  LIBRARY_ROW_CHANGED,
  SETTINGS_ROW_CHANGED,
} from "@/components/settings/appearance/appearance-changes";
import {
  APPEARANCE_TABS,
  appearanceSectionForAnchor,
  type AppearanceSectionId,
} from "@/components/settings/appearance/appearance-sections";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { Group, Page, Row } from "../controls";
import { AnchorContext, useSettings, useWantedAnchor } from "../frame";
import { ChangedDot } from "./fields";
import { PresetsSection } from "./layout/Presets";
import { SurfaceSection } from "./layout/Surface";
import { IconColorsSection, ThemeSection, TypographySection } from "./look";
import {
  DiffViewerSection,
  StartPageSection,
  TerminalSection,
  WorkerOfficeSection,
} from "./tools";

interface SectionView {
  readonly symbol: SFSymbol;
  readonly detail: string;
  readonly Body: ComponentType;
}

function area(id: LayoutAreaId, symbol: SFSymbol, Body: ComponentType) {
  const detail = LAYOUT_AREAS.find((entry) => entry.id === id)?.detail ?? "";
  return { symbol, detail, Body };
}

/** The sections a phone has something to change in. */
const views: Partial<Record<AppearanceSectionId, SectionView>> = {
  themes: {
    symbol: "paintpalette",
    detail: "Light and dark themes, contrast",
    Body: ThemeSection,
  },
  typography: {
    symbol: "textformat.size",
    detail: "Code and prompt text",
    Body: TypographySection,
  },
  iconColors: {
    symbol: "square.on.circle",
    detail: "Colors for agents, files, terminals",
    Body: IconColorsSection,
  },
  presets: area("presets", "rectangle.3.group", PresetsSection),
  topBar: area("topBar", "house", () => <SurfaceSection surface="topBar" />),
  sidebar: area("sidebar", "sidebar.left", () => (
    <SurfaceSection surface="sidebar" />
  )),
  chat: area("chat", "bubble.left", () => <SurfaceSection surface="chat" />),
  composer: area("composer", "square.and.pencil", () => (
    <SurfaceSection surface="composer" />
  )),
  statusBar: area("statusBar", "gauge.with.dots.needle.33percent", () => (
    <SurfaceSection surface="statusBar" />
  )),
  startPage: {
    symbol: "photo",
    detail: "Wallpaper, greeting, tasks",
    Body: StartPageSection,
  },
  terminal: {
    symbol: "apple.terminal",
    detail: "Font, cursor",
    Body: TerminalSection,
  },
  diffViewer: {
    symbol: "plus.forwardslash.minus",
    detail: "Line marks",
    Body: DiffViewerSection,
  },
  workerOffice: {
    symbol: "building.2",
    detail: "Default view",
    Body: WorkerOfficeSection,
  },
};

/** Which of a store's settings differ from what the app ships, by row. */
function changedRows<State>(
  checks: Readonly<Record<string, (state: State) => boolean>>,
  state: State,
): readonly string[] {
  return Object.keys(checks).filter((key) => checks[key]?.(state) === true);
}

export function Customization() {
  const { push } = useSettings();
  const snapshot = useLayoutSnapshot();
  const settings = useSettingsStore(
    useShallow((state) => changedRows(SETTINGS_ROW_CHANGED, state)),
  );
  const library = useThemeLibraryStore(
    useShallow((state) => changedRows(LIBRARY_ROW_CHANGED, state)),
  );
  const anchor = useWantedAnchor();
  const landed = useRef(false);

  function open(id: AppearanceSectionId, wanted: string | null) {
    const view = views[id];
    if (view === undefined) return;
    push({
      title: APPEARANCE.definitions[id].label,
      body: (
        <AnchorContext.Provider value={wanted}>
          <view.Body />
        </AnchorContext.Provider>
      ),
    });
  }

  // A settings-search result for a row opens the section that holds it.
  useEffect(() => {
    if (anchor === null || landed.current) return;
    landed.current = true;
    const section = appearanceSectionForAnchor(anchor);
    if (section !== null) open(section, anchor);
  });

  const changed = (id: AppearanceSectionId) => {
    const layout = LAYOUT_AREAS.find((entry) => entry.id === id);
    return layout === undefined
      ? Object.values(APPEARANCE.definitions).some(
          (row) =>
            row.kind === "row" &&
            row.group === id &&
            [...settings, ...library].includes(row.key),
        )
      : layoutAreaChanged(layout.id, snapshot);
  };
  return (
    <Page>
      {APPEARANCE_TABS.map((tab) => (
        <Group key={tab.id} title={tab.label}>
          {tab.sections.map((id) => {
            const view = views[id];
            return (
              view !== undefined && (
                <Row
                  key={id}
                  label={APPEARANCE.definitions[id].label}
                  detail={view.detail}
                  symbol={view.symbol}
                  onPress={() => open(id, null)}
                >
                  {changed(id) && <ChangedDot />}
                </Row>
              )
            );
          })}
        </Group>
      ))}
    </Page>
  );
}
