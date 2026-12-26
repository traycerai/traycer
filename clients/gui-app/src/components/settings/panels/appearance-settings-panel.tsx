import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import {
  LAYOUT_AREAS,
  layoutAreaChanged,
  type LayoutAreaId,
} from "@/components/layout-editor/inspector/layout-areas";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { LayoutUsageProvider } from "@/components/layout-editor/inspector/provider-limit-windows";
import { useAppearanceSectionChanged } from "@/components/settings/appearance/appearance-changes";
import { APPEARANCE_SECTION_VIEWS } from "@/components/settings/appearance/appearance-section-views";
import {
  APPEARANCE_TABS,
  appearanceSectionForAnchor,
  appearanceTabOf,
  type AppearanceSectionId,
  type AppearanceTab,
  type AppearanceTabId,
} from "@/components/settings/appearance/appearance-sections";
import { CustomizeLayoutButton } from "@/components/settings/appearance/customize-layout-button";
import { LayoutTabContext } from "@/components/settings/appearance/layout-tab-context";
import {
  layoutAreaForPlace,
  useLayoutRegionLanding,
} from "@/components/settings/appearance/use-layout-region-landing";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import {
  useSettingsAreaStartsAtTop,
  useSettingsLandingArea,
} from "@/components/settings/settings-master-detail-area";
import { MasterDetailSections } from "@/components/settings/settings-master-detail-sections";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { isVisible } from "@/components/settings/use-settings-anchor-reveal";
import { Tabs, TabsList, TabsRow, TabsTrigger } from "@/components/ui/tabs";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import {
  useAppearancePageStore,
  type AppearancePageState,
} from "@/stores/settings/appearance-page-store";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

/** What each tab holds, under its label. */
const TAB_DETAILS: Readonly<Record<AppearanceTabId, string>> = {
  look: "Theme, text and motion",
  layout: "Presets and each part of the window",
  tools: "Terminal, diff viewer, worker office",
};

/**
 * Customization: three tabs, and in each a list of sections beside the
 * open one (`MasterDetailSections`), so a person goes to the few settings they
 * came to change.
 */
export function AppearanceSettingsPanel(): ReactNode {
  useAppearancePageLifecycle();
  const isMobile = useIsMobileViewport();
  const section = useAppearancePageStore((state) => state.section);
  const setSection = useAppearancePageStore((state) => state.setSection);
  const landOn = useAppearancePageStore((state) => state.landOn);
  const tab = appearanceTabOf(section);
  // A tab mounts on its first visit, so opening the page starts no read that a
  // tab nobody opened would make, and stays mounted, so leaving it drops
  // nothing it was in the middle of.
  const [visited, setVisited] = useState<ReadonlySet<AppearanceTabId>>(
    () => new Set([tab]),
  );
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  const rootRef = useRef<HTMLDivElement | null>(null);

  useSettingsLandingArea("appearance", sectionForLanding, section, landOn);
  useSettingsAreaStartsAtTop(rootRef, section);

  // A pick by hand is the newest ask, so a landing still waiting on this page
  // gives way.
  const pickSection = (next: AppearanceSectionId): void => {
    const { pendingReveal, clearReveal } = useSettingsSearchStore.getState();
    if (pendingReveal?.section === "appearance") clearReveal(pendingReveal);
    setSection(next);
  };
  const showPresets = (): void => {
    // The toast this comes from outlives the page it was raised on.
    const root = rootRef.current;
    if (root !== null && isVisible(root)) pickSection("presets");
  };
  const layoutArea = layoutAreaOf(section);
  const sectionChanged = useAppearanceSectionChanged();
  // Above the usage provider, which mounts its children anew when the watched
  // computer goes offline or comes back.
  const [openRows, setOpenRows] = useState<ReadonlyArray<string>>([]);

  const renderTab = (entry: AppearanceTab): ReactNode =>
    entry.id === "layout" ? (
      // Every row in it reads its density and its "where does a deeper level
      // open" from here, once, rather than from a prop threaded through each
      // list (L-89).
      <LayoutUsageProvider>
        <LayoutFormHostContext value="page">
          <LayoutTabSections
            tab={entry}
            section={section}
            onPick={pickSection}
            showPresets={showPresets}
            openRows={openRows}
            setOpenRows={setOpenRows}
          />
        </LayoutFormHostContext>
      </LayoutUsageProvider>
    ) : (
      <TabSections
        ref={null}
        tab={entry}
        section={section}
        onPick={pickSection}
        isChanged={sectionChanged}
      />
    );

  return (
    <Tabs
      ref={rootRef}
      value={tab}
      onValueChange={(value) => {
        const next = APPEARANCE_TABS.find((entry) => entry.id === value);
        if (next !== undefined) pickSection(next.sections[0]);
      }}
      className={cn(!isMobile && "h-full")}
    >
      <SettingsPanelShell
        title={APPEARANCE.page.label}
        description={APPEARANCE.page.description}
        tabs={
          <TabsRow>
            <TabsList
              variant="line"
              size="lines"
              // Puts what follows at the row's end, and at its start once that
              // stands on a line of its own.
              className="mr-auto"
              aria-label={APPEARANCE.page.label}
            >
              {APPEARANCE_TABS.map((entry) => (
                <TabsTrigger
                  key={entry.id}
                  value={entry.id}
                  detail={TAB_DETAILS[entry.id]}
                >
                  {entry.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {layoutArea === null ? null : (
              <CustomizeLayoutButton area={layoutArea} />
            )}
          </TabsRow>
        }
        // Desktop only, as on Providers: the card fills the settings pane, and
        // beside the rail the open section's body owns the scroll. In a card
        // too narrow for the rail the settings pane does, as on a phone, whose
        // card is sized by its contents.
        fillHeight={!isMobile}
      >
        {APPEARANCE_TABS.map((entry) => (
          // Not `TabsContent`, which sets its whole panel in the small type:
          // names and titles in here inherit the page's own, as on Providers.
          <TabsPrimitive.Content
            key={entry.id}
            value={entry.id}
            // Radix drops its own `hidden` for a panel it is told to keep.
            forceMount
            hidden={entry.id !== tab}
            // Its section list comes next, so the panel is no stop of its own.
            tabIndex={-1}
            className="outline-none md:h-full"
          >
            {visited.has(entry.id) ? renderTab(entry) : null}
          </TabsPrimitive.Content>
        ))}
      </SettingsPanelShell>
    </Tabs>
  );
}

let mountedAppearancePages = 0;

/**
 * A close forgets the open section, so the next open starts on Theme. A move to
 * another Settings surface is not a close: the closing surface leaves the
 * section, and the one that takes over ends the hand-over as it mounts.
 */
function useAppearancePageLifecycle(): void {
  // React's development double mount closes and reopens the page at once.
  const replayRef = useRef<AppearancePageState | null>(null);
  useEffect(() => {
    mountedAppearancePages += 1;
    const page = useAppearancePageStore.getState();
    if (replayRef.current !== null) {
      useAppearancePageStore.setState(replayRef.current);
      replayRef.current = null;
    } else if (page.handoffPending) {
      page.endHandoff();
    }
    return () => {
      mountedAppearancePages -= 1;
      const closing = useAppearancePageStore.getState();
      if (closing.handoffPending || mountedAppearancePages > 0) return;
      replayRef.current = closing;
      closing.reset();
    };
  }, []);
}

interface TabSectionsProps {
  readonly tab: AppearanceTab;
  /** The page's open section, which can be another tab's. */
  readonly section: AppearanceSectionId;
  readonly onPick: (section: AppearanceSectionId) => void;
}

/** One tab's list and sections. While another tab is open it rests on its first. */
function TabSections({
  ref,
  tab,
  section,
  onPick,
  isChanged,
}: TabSectionsProps & {
  readonly ref: Ref<HTMLDivElement>;
  /** Something in the section differs from its baseline: the item's dot. */
  readonly isChanged: (section: AppearanceSectionId) => boolean;
}): ReactNode {
  const availability = useSettingsAvailabilityContext();
  const sections = tab.sections.filter((id) =>
    APPEARANCE.definitions[id].availableWhen(availability),
  );
  return (
    <MasterDetailSections
      ref={ref}
      listLabel={`${tab.label} sections`}
      selectLabel={`${tab.label} section`}
      sections={sections.map((id) => ({
        id,
        label: APPEARANCE.definitions[id].label,
        icon: APPEARANCE_SECTION_VIEWS[id].icon,
        description: APPEARANCE_SECTION_VIEWS[id].description,
        detail: APPEARANCE_SECTION_VIEWS[id].detail,
        changed: isChanged(id),
      }))}
      open={sections.includes(section) ? section : sections[0]}
      onPick={onPick}
      renderBody={(id) => APPEARANCE_SECTION_VIEWS[id].body}
    />
  );
}

/** The Layout tab, below the watched host's usage that a landing can wait for. */
function LayoutTabSections(
  props: TabSectionsProps & {
    readonly showPresets: () => void;
    readonly openRows: ReadonlyArray<string>;
    readonly setOpenRows: Dispatch<SetStateAction<ReadonlyArray<string>>>;
  },
): ReactNode {
  const { tab, section, onPick, showPresets, openRows, setOpenRows } = props;
  const snapshot = useLayoutSnapshot();
  const rootRef = useRef<HTMLDivElement | null>(null);
  useLayoutRegionLanding({
    rootRef,
    area: layoutAreaOf(section),
    openRows,
    setOpenRows,
  });
  const toggleRow = (rowId: string): void => {
    setOpenRows((current) =>
      current.includes(rowId)
        ? current.filter((entry) => entry !== rowId)
        : [...current, rowId],
    );
  };
  return (
    <LayoutTabContext value={{ openRows, toggleRow, showPresets }}>
      <TabSections
        ref={rootRef}
        tab={tab}
        section={section}
        onPick={onPick}
        isChanged={(id) => {
          const area = layoutAreaOf(id);
          return area !== null && layoutAreaChanged(area, snapshot);
        }}
      />
    </LayoutTabContext>
  );
}

/** `section` as one of the layout form's areas, or `null` on another tab. */
function layoutAreaOf(section: AppearanceSectionId): LayoutAreaId | null {
  return LAYOUT_AREAS.find((area) => area.id === section)?.id ?? null;
}

/** The section a landing on this page is in. */
function sectionForLanding(
  landing: SettingsRevealRequest,
): AppearanceSectionId | null {
  return landing.place === null
    ? appearanceSectionForAnchor(landing.anchor)
    : layoutAreaForPlace(landing.place);
}
