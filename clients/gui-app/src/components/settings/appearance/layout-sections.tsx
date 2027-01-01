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
 * Reuse the inspector's presets and surface rows inside Settings cards under
 * LayoutUsageProvider, LayoutFormHostContext and LayoutTabContext.
 */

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
