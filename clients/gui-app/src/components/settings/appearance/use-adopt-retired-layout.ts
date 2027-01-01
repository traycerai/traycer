import { useLayoutEffect } from "react";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { openRetiredLayout } from "@/stores/settings/appearance-page-store";

// Pass the unresolved section id, or null on other surfaces. Migrate Layout
// to Appearance once before paint so the first section never flashes.
export function useAdoptRetiredLayout(
  remembered: SettingsSectionId | null,
  remember: (section: SettingsSectionId) => void,
): void {
  useLayoutEffect(() => {
    if (remembered !== "layout") return;
    openRetiredLayout();
    remember("appearance");
  }, [remembered, remember]);
}
