import { useStore } from "zustand";
import { PermissionsPicker } from "@/components/home/pickers/permissions-picker";
import { ToolbarLoadingButton } from "@/components/home/toolbar/toolbar-buttons";
import type { ComposerToolbarItemsProps } from "@/components/home/toolbar/composer-toolbar-item";
import { useAutoJudgeBilling } from "@/hooks/auto-mode/use-auto-judge-billing";
import type { AutoJudgeBilling } from "@/lib/auto-mode/auto-judge-billing";

/**
 * The judge's billing goes blank while an invalidated answer is read again, and
 * only the permissions picker shows it, so it is read here and not for the
 * whole toolbar.
 */
export function ComposerAccessLive(props: ComposerToolbarItemsProps) {
  const harnessId = useStore(props.store, (state) => state.selection.harnessId);
  const modelSlug = useStore(props.store, (state) => state.selection.modelSlug);
  const profileId = useStore(props.store, (state) => state.selection.profileId);
  const judgeBilling = useAutoJudgeBilling(
    props.runTargetHostId,
    harnessId,
    modelSlug,
    profileId,
  );
  return <ComposerAccess {...props} judgeBilling={judgeBilling} />;
}

export function ComposerAccess(
  props: ComposerToolbarItemsProps & {
    readonly judgeBilling: AutoJudgeBilling | null;
  },
) {
  if (props.settingsPending)
    return <ToolbarLoadingButton label="Permissions" />;
  return (
    <PermissionsPicker
      value={props.permission}
      disabled={props.settingsLocked}
      onChange={props.onPermissionChange}
      supportedPermissionModes={props.supportedPermissionModes}
      harnessLabel={props.harnessLabel}
      catalogSupportedModes={props.catalogSupportedModes}
      hostKnowsAutoMode={props.hostKnowsAutoMode}
      turnActive={props.turnActive}
      judgeBilling={props.judgeBilling}
      closeFocus="composer"
      onOpenPermissionSettings={props.onOpenPermissionSettings}
      interactive
    />
  );
}
