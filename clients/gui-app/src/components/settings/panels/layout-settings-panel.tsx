import { useRef, useState, type ReactNode } from "react";
import {
  LAYOUT_AREAS,
  layoutAreaChanged,
  type LayoutAreaId,
} from "@/components/layout-editor/inspector/layout-areas";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { LayoutUsageProvider } from "@/components/layout-editor/inspector/provider-limit-windows";
import { SURFACE_GROUPS } from "@/components/layout-editor/regions/region-grammar";
import { CustomizeLayoutButton } from "@/components/settings/appearance/customize-layout-button";
import {
  LayoutPresetsSection,
  LayoutSurfaceSection,
} from "@/components/settings/appearance/layout-sections";
import { useLayoutRegionLanding } from "@/components/settings/appearance/use-layout-region-landing";
import { LAYOUT } from "@/components/settings/panels/layout-settings.definitions";
import {
  useSettingsAnchorArea,
  useSettingsAreaStartsAtTop,
} from "@/components/settings/settings-master-detail-area";
import { MasterDetailSections } from "@/components/settings/settings-master-detail-sections";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { isVisible } from "@/components/settings/use-settings-anchor-reveal";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

/**
 * The full-width host for the layout form (L-03): one area at a time
 * (`MasterDetailSections`).
 *
 * The areas and each area's rows are the ones the editor inspector draws. What
 * differs is the navigation around them: this page lists the areas in a rail
 * and draws the one picked beside it, where the inspector opens an area from
 * its All settings level with a back row.
 */
export function LayoutSettingsPanel(): ReactNode {
  const isMobile = useIsMobileViewport();
  const [area, setArea] = useState<LayoutAreaId>("presets");
  const [openRows, setOpenRows] = useState<ReadonlyArray<string>>([]);

  return (
    <SettingsPanelShell
      title="Layout"
      // Desktop only, as on Providers: on a phone the description's own width
      // wraps the action onto a row of its own (see the Providers panel).
      description={isMobile ? undefined : LAYOUT.page.description}
      headerAction={<CustomizeLayoutButton area={area} />}
      // Desktop only, as on Providers: the card fills the settings pane and the
      // picked area's body owns the scroll. A phone has one scroll container
      // already, so there the card is sized by its contents.
      fillHeight={!isMobile}
    >
      {/* Every row below reads its density and its "where does a deeper level
        open" from here, once, rather than from a prop threaded through each
        list (L-89). */}
      <LayoutUsageProvider>
        <LayoutFormHostContext value="page">
          <LayoutAreas
            area={area}
            setArea={setArea}
            openRows={openRows}
            setOpenRows={setOpenRows}
          />
        </LayoutFormHostContext>
      </LayoutUsageProvider>
    </SettingsPanelShell>
  );
}

/** The areas, below the watched host's usage that a landing can wait for. */
function LayoutAreas(props: {
  readonly area: LayoutAreaId;
  readonly setArea: (area: LayoutAreaId) => void;
  readonly openRows: ReadonlyArray<string>;
  readonly setOpenRows: (
    update: (current: ReadonlyArray<string>) => ReadonlyArray<string>,
  ) => void;
}): ReactNode {
  const { area, setArea, openRows, setOpenRows } = props;
  const snapshot = useLayoutSnapshot();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useSettingsAnchorArea("layout", layoutAreaForAnchor, setArea);
  useLayoutRegionLanding({ rootRef, area, setArea, openRows, setOpenRows });
  useSettingsAreaStartsAtTop(rootRef, area);

  // A pick by hand is the newest ask, so a landing still waiting on this page
  // gives way.
  const pickArea = (next: LayoutAreaId): void => {
    const { pendingReveal, clearReveal } = useSettingsSearchStore.getState();
    if (pendingReveal?.section === "layout") clearReveal(pendingReveal);
    setArea(next);
  };

  return (
    <MasterDetailSections
      ref={rootRef}
      listLabel="Layout areas"
      selectLabel="Layout area"
      sections={LAYOUT_AREAS.map((entry) => ({
        ...entry,
        changed: layoutAreaChanged(entry.id, snapshot),
      }))}
      open={area}
      onPick={pickArea}
      renderBody={(id) =>
        id === "presets" ? (
          <LayoutPresetsSection
            onReveal={() => {
              // The toast this comes from outlives the page it was raised on.
              const root = rootRef.current;
              if (root !== null && isVisible(root)) pickArea("presets");
            }}
          />
        ) : (
          <LayoutSurfaceSection
            surface={id}
            snapshot={snapshot}
            openRows={openRows}
            onToggleRow={(rowId) => {
              setOpenRows((current) =>
                current.includes(rowId)
                  ? current.filter((entry) => entry !== rowId)
                  : [...current, rowId],
              );
            }}
          />
        )
      }
    />
  );
}

/** Which area holds each settings-definition group; anything else is on no area. */
const AREA_FOR_GROUP: Readonly<Record<string, LayoutAreaId>> = {
  presets: "presets",
  resetLayout: "presets",
  ...Object.fromEntries(SURFACE_GROUPS.map((group) => [group.id, group.id])),
};

/**
 * The area a settings-search anchor lives in, or `null` for one that is on no
 * area (the header's editor button) or not this page's.
 */
function layoutAreaForAnchor(anchor: string): LayoutAreaId | null {
  const definition = Object.values(LAYOUT.definitions).find(
    (entry) => entry.anchor === anchor,
  );
  if (definition === undefined) return null;
  const groupKey =
    definition.kind === "row" ? definition.group : definition.key;
  return groupKey === null ? null : (AREA_FOR_GROUP[groupKey] ?? null);
}
