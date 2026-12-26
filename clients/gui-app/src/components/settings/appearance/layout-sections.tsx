import type { ReactNode } from "react";
import {
  PresetsBlock,
  ResetLayoutButton,
} from "@/components/layout-editor/inspector/presets-block";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import { useLayoutTab } from "@/components/settings/appearance/layout-tab-context";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";

/**
 * Where things sit and how much shows. Not a second form: the Presets block
 * and each surface's rows are the ones the editor inspector draws
 * (`inspector/layout-form.tsx`), here in Settings' own cards. Under the Layout
 * tab's `LayoutUsageProvider`, `LayoutFormHostContext` and `LayoutTabContext`.
 */

/** The presets, then the way back to the shipped layout. */
export function LayoutPresetsSection(): ReactNode {
  const { showPresets } = useLayoutTab();
  return (
    <>
      <SettingsGroup
        group={APPEARANCE.definitions.presets}
        showTitle={false}
        tone="default"
        dataTestId="layout-presets-group"
        fill={false}
      >
        <PresetsBlock reveal={showPresets} />
      </SettingsGroup>
      <SettingsGroup
        group={APPEARANCE.definitions.resetLayout}
        showTitle={false}
        tone="danger"
        dataTestId="layout-reset-group"
        fill={false}
      >
        <SettingsRow
          row={APPEARANCE.definitions.resetLayoutAction}
          control={<ResetLayoutButton />}
        />
      </SettingsGroup>
    </>
  );
}

/** One surface's form: the task tabs, the sidebar, and so on. */
export function LayoutSurfaceSection(props: {
  readonly surface: SurfaceGroupId;
}): ReactNode {
  const { openRows, toggleRow } = useLayoutTab();
  const snapshot = useLayoutSnapshot();
  return (
    <SettingsGroup
      group={APPEARANCE.definitions[props.surface]}
      showTitle={false}
      tone="default"
      dataTestId={`layout-surface-${props.surface}`}
      fill={false}
    >
      <SurfaceSection
        surface={props.surface}
        snapshot={snapshot}
        openRows={openRows}
        onToggleRow={toggleRow}
        onSelectRow={null}
        selectedRow={null}
      />
    </SettingsGroup>
  );
}
