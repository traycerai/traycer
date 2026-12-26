import { useState, type ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
  ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  profileDisplayLabel,
  profileOtherNames,
  type ProfilePinResolution,
} from "@/components/providers/provider-profile-model";
import {
  REMOVED_PROFILE_PIN_TEXT,
  SWITCH_ACCOUNT_ADDS_PROFILE_TEXT,
} from "@/components/providers/profile-sync-copy";
import { ProfileEditDialogPresentation } from "@/components/settings/panels/profile-edit-dialog-presentation";
import {
  ProfileEligibilityEditor,
  ProfileSwitchAccountButton,
} from "@/components/settings/panels/profile-edit-dialog-sections";
import { ProfileOtherNamesControl } from "@/components/settings/panels/provider-profile-other-names";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProfilePersonActionConfirmation } from "@/components/settings/panels/profile-person-action-confirmation";
import { profilePersonActionLabel } from "@traycer-clients/shared/providers/profile-person-action-copy";
import { useTeamProfileActions } from "@/hooks/environment/team/use-team-profile-actions";
import { useTeamProfileColor } from "@/hooks/environment/team/use-team-profile-color";
import { useConfigurationSource } from "./configuration-source";
import {
  resolveTeamProfile,
  useTeamProviderRecords,
} from "./team-provider-records";
import { TeamProfileApiKeyForm } from "./team-profile-api-key-form";
import { usePickedTeamLabel } from "./team-pick-label";

const NO_READ = async (): Promise<void> => {};

export function TeamProfileEditor(props: {
  readonly providerId: ProviderId;
  readonly openedId: string;
  /** The opened account as the newest read resolves it; a row may be the one it was folded into. */
  readonly target: ProfilePinResolution;
  readonly profiles: readonly ProviderProfile[];
  readonly onClose: () => void;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
  readonly onSwitch: (profileId: string) => void;
  readonly onSetEnabled: (profileId: string, enabled: boolean) => void;
  readonly switchSaving: (profileId: string) => boolean;
  readonly renderLaunchCommand: (profileId: string) => ReactNode;
}): ReactNode {
  const source = useConfigurationSource();
  const records = useTeamProviderRecords();
  const actions = useTeamProfileActions(records?.reread ?? NO_READ);
  const colorWrite = useTeamProfileColor(props.onOutcome);
  const [labelOverride, setLabel] = useState<string | null>(null);
  const [colorOverride, setColor] = useState<ProviderProfileAccentColor | null>(
    null,
  );
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const teamName = usePickedTeamLabel(
    source.kind === "pool" ? source.environmentId : "",
  );
  if (source.kind !== "pool" || records === null) return null;
  if (props.target.kind === "removed")
    // This editor's own Remove rereads the list before it settles and closes the editor.
    return actions.remove.isPending ? null : (
      <TeamRemovedProfileDialog onClose={props.onClose} />
    );
  if (props.target.kind !== "row") return null;
  const profile = props.target.profile;
  const environmentId = source.environmentId;
  const { label, color, changed, invalid } = teamProfileEdits(
    profile,
    labelOverride,
    colorOverride,
  );
  const busy =
    actions.rename.isPending ||
    actions.remove.isPending ||
    actions.signOut.isPending ||
    colorWrite.pending;
  // The switch and a color write the same item, so a save waits for the switch.
  const saveHeld = invalid || props.switchSaving(profile.profileId);
  const request = {
    environmentId,
    providerId: props.providerId,
    profileId: profile.profileId,
  };
  // Each write goes to the opened account as the roster entry holds it when the
  // write starts: the rename's own reread can record a removal or a fold.
  const liveRow = (): ProviderProfile | null => {
    const live = resolveTeamProfile(
      records.current(),
      props.providerId,
      props.openedId,
    );
    return live.kind === "row" ? live.profile : null;
  };
  const save = async (): Promise<void> => {
    if (busy || saveHeld || !changed) return;
    // One press: the rename and the recolour after it go on its sign-in.
    const pressed = actions.press();
    try {
      const renamed = liveRow();
      if (renamed === null) return;
      if (label.trim() !== renamed.label)
        await actions.rename.mutateAsync({
          ...request,
          profileId: renamed.profileId,
          label: label.trim(),
          pressed,
        });
      const colored = liveRow();
      if (colored === null) return;
      if (colorOverride !== null && colorOverride !== colored.accentColor) {
        const saved = await colorWrite.save(
          {
            environmentId,
            providerId: props.providerId,
            profileId: colored.profileId,
            color: colorOverride,
          },
          pressed,
        );
        if (!saved) return;
      }
      props.onClose();
    } catch {
      // The mutation's existing seam presents the refusal.
    }
  };
  return (
    <>
      <ProfileEditDialogPresentation
        profile={profile}
        profiles={props.profiles}
        title="Edit profile"
        description={`Update how ${profileDisplayLabel(profile)} appears and which account it uses.`}
        open={!confirmRemove && !confirmSignOut}
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        switchingAccount={false}
        signInSettled={false}
        label={label}
        onLabelChange={setLabel}
        accentColor={color}
        onSelectColor={setColor}
        savePending={busy}
        changed={changed}
        invalid={saveHeld}
        onSave={() => void save()}
        footerAction={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirmSignOut(true)}
          >
            {profilePersonActionLabel("sign-out")}
          </Button>
        }
        removePending={actions.remove.isPending}
        removeDisabledReason={null}
        removeAriaLabel="Remove profile"
        onRequestRemove={() => setConfirmRemove(true)}
        confirmRemoveOpen={confirmRemove}
        onConfirmRemoveOpenChange={(open) => {
          setConfirmRemove(open);
        }}
        removeConfirmation={
          <ProfilePersonActionConfirmation
            action="remove"
            profileName={profileDisplayLabel(profile)}
            environmentName={teamName}
            open={confirmRemove}
            onOpenChange={setConfirmRemove}
            isPending={actions.remove.isPending}
            blockedReason={null}
            onConfirm={() =>
              actions.remove.mutate(
                { ...request, pressed: actions.press() },
                { onSuccess: props.onClose },
              )
            }
          />
        }
        removeDescription=""
        onConfirmRemove={() =>
          actions.remove.mutate(
            { ...request, pressed: actions.press() },
            { onSuccess: props.onClose },
          )
        }
      >
        {profileOtherNames(profile).length > 0 ? (
          <ProfileOtherNamesControl
            profile={profile}
            pending={actions.rename.isPending}
            onPick={(nextLabel) =>
              actions.rename.mutate({
                ...request,
                label: nextLabel,
                pressed: actions.press(),
              })
            }
          />
        ) : null}
        <ProfileEligibilityEditor
          profile={profile}
          available
          pending={busy}
          disabledReason={null}
          onSetEnabled={(enabled) =>
            props.onSetEnabled(profile.profileId, enabled)
          }
        />
        {props.renderLaunchCommand(profile.profileId)}
        <ProfileSwitchAccountButton
          description={SWITCH_ACCOUNT_ADDS_PROFILE_TEXT}
          disabled={busy}
          disabledReason={null}
          onSwitch={() => props.onSwitch(profile.profileId)}
        />
        <TeamProfileApiKeyForm
          providerId={props.providerId}
          profile={profile}
          environmentId={environmentId}
          reread={records.reread}
        />
      </ProfileEditDialogPresentation>
      <ProfilePersonActionConfirmation
        action="sign-out"
        profileName={profileDisplayLabel(profile)}
        environmentName={teamName}
        open={confirmSignOut}
        onOpenChange={setConfirmSignOut}
        isPending={actions.signOut.isPending}
        blockedReason={null}
        onConfirm={() =>
          actions.signOut.mutate(
            { ...request, pressed: actions.press() },
            { onSuccess: props.onClose },
          )
        }
      />
    </>
  );
}

/** The opened account was removed: nothing here can address it, or any other account. */
function TeamRemovedProfileDialog(props: {
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit profile</DialogTitle>
        </DialogHeader>
        <p role="status">{REMOVED_PROFILE_PIN_TEXT}</p>
        <DialogFooter>
          <Button type="button" onClick={props.onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function teamProfileEdits(
  profile: ProviderProfile,
  labelOverride: string | null,
  colorOverride: ProviderProfileAccentColor | null,
) {
  const label = labelOverride ?? profile.label;
  const color = colorOverride ?? profile.accentColor;
  return {
    label,
    color,
    changed: label.trim() !== profile.label || color !== profile.accentColor,
    invalid: label.trim().length === 0 || label.trim().length > 64,
  };
}
