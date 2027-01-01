import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import type {
  LayoutFacts,
  LayoutFormContext,
} from "@/components/layout-editor/regions/row-availability";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * All row rules share this snapshot so they evaluate the same layout,
 * shell and settings in a render.
 */
export function useLayoutFormContext(): LayoutFormContext {
  const snapshot = useLayoutSnapshot();
  const shell = useSettingsAvailabilityContext();
  const voiceInputEnabled = useSettingsStore(
    (state) => state.voiceInputEnabled,
  );
  return {
    values: effectiveLayoutValues(snapshot.basePreset, snapshot.overrides),
    arrangement: snapshot.arrangement,
    shell,
    facts: { voiceInputEnabled },
  };
}

/**
 * The same facts read once off the store, for a caller outside a render (the
 * canvas's hover chip), which must not subscribe.
 */
export function readLayoutFacts(): LayoutFacts {
  return { voiceInputEnabled: useSettingsStore.getState().voiceInputEnabled };
}
