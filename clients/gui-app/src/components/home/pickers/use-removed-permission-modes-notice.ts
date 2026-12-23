import { useSettingsStore } from "@/stores/settings/settings-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";
import type { PermissionMode } from "@/components/home/data/landing-options";

export const REMOVED_PERMISSION_MODES_NOTICE =
  "Supervised and Auto-accept edits were removed. Use Auto instead: a judge approves routine commands and asks you about risky ones.";

/**
 * The one-time notice for a person whose saved default (or the chat in front
 * of them) was Supervised or Auto-accept edits: the dismiss action while it is
 * due, else `null`. Dismissing it anywhere dismisses it for the install.
 */
export function useRemovedPermissionModesNotice(input: {
  readonly enabled: boolean;
  readonly currentMode: PermissionMode | null;
}): (() => void) | null {
  const dismissed = useFeatureAnnouncementsStore((state) =>
    Object.hasOwn(state.consumed, "permission-modes-removed"),
  );
  const consume = useFeatureAnnouncementsStore((state) => state.consume);
  const defaultWasRemoved = useSettingsStore(
    (state) => state.defaultPermissionWasRemoved,
  );
  const currentWasRemoved =
    input.currentMode === "supervised" ||
    input.currentMode === "auto_accept_edits";
  if (!input.enabled || dismissed) return null;
  if (!defaultWasRemoved && !currentWasRemoved) return null;
  return () => consume("permission-modes-removed");
}
