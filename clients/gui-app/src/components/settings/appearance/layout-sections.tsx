import type { ReactNode } from "react";
import {
  PresetsBlock,
  ResetLayoutButton,
} from "@/components/layout-editor/inspector/presets-block";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import { LAYOUT } from "@/components/settings/panels/layout-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";

/**
 * Where things sit and how much shows. Not a second form: the Presets block
 * and each surface's rows are the ones the editor inspector draws
 * (`inspector/layout-form.tsx`), here in Settings' own cards. Under the page's
 * `LayoutUsageProvider` and its `LayoutFormHostContext`.
 */

/** The presets, then the way back to the shipped layout. */
export function LayoutPresetsSection(props: {
  /** Brings this section on screen, for the apply toast's View changes. */
  readonly onReveal: () => void;
}): ReactNode {
  return (
    <>
      <SettingsGroup
        group={LAYOUT.definitions.presets}
        showTitle={false}
        tone="default"
        dataTestId="layout-presets-group"
        fill={false}
      >
        <PresetsBlock reveal={props.onReveal} />
      </SettingsGroup>
      <SettingsGroup
        group={LAYOUT.definitions.resetLayout}
        showTitle={false}
        tone="danger"
        dataTestId="layout-reset-group"
        fill={false}
      >
        <SettingsRow
          row={LAYOUT.definitions.resetLayoutAction}
          control={<ResetLayoutButton />}
        />
      </SettingsGroup>
    </>
  );
}

/** One surface's form: the task tabs, the sidebar, and so on. */
export function LayoutSurfaceSection(props: {
  readonly surface: SurfaceGroupId;
  readonly snapshot: LayoutSnapshot;
  readonly openRows: ReadonlyArray<string>;
  readonly onToggleRow: (rowId: string) => void;
}): ReactNode {
  return (
    <SettingsGroup
      group={LAYOUT.definitions[props.surface]}
      showTitle={false}
      tone="default"
      dataTestId={`layout-surface-${props.surface}`}
      fill={false}
    >
      <SurfaceSection
        surface={props.surface}
        snapshot={props.snapshot}
        openRows={props.openRows}
        onToggleRow={props.onToggleRow}
        onSelectRow={null}
        selectedRow={null}
      />
    </SettingsGroup>
  );
}
