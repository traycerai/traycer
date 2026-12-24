import { useLayoutEffect } from "react";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { openRetiredLayout } from "@/stores/settings/appearance-page-store";

/**
 * Opens a surface that still remembers the retired Layout page on that page's
 * new place, once: it asks for the landing and has the surface remember
 * Appearance & layout instead, so the next open is an ordinary one.
 *
 * `remembered` is the raw id, before anything resolves it, or `null` when the
 * surface shows something else. A layout effect, so the page never paints its
 * first section under it.
 */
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
