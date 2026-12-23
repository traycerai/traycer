import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type {
  ProviderProfile,
  ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import {
  PROFILE_SIGN_IN_DIALOG_DESCRIPTION,
  profileSignInTitle,
} from "@/components/providers/profile-sync-copy";
import { ProviderProfileCard } from "@/components/providers/provider-profile-card";
import { profileDisplayLabel } from "@/components/providers/provider-profile-model";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { focusDialogItself } from "@/lib/focus-dialog-itself";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

const NO_OTHER_PROFILES: readonly ProviderProfile[] = [];

function ignoreEdit(): void {}

function ProfileDialogContent(props: {
  readonly showCloseButton: boolean;
  readonly onOpenAutoFocus: ((event: Event) => void) | undefined;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogContent
      layout="banded"
      className="flex max-h-[min(85dvh,40rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,30rem)] flex-col overflow-hidden sm:max-w-none"
      showCloseButton={props.showCloseButton}
      onOpenAutoFocus={props.onOpenAutoFocus}
    >
      {props.children}
    </DialogContent>
  );
}

function ProfileDialogBody(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-5">
      {props.children}
    </div>
  );
}

/**
 * The profile dialog opened to sign its profile in: the same form, held, with
 * the sign-in running below it. Until the sign-in settles, only its own Cancel
 * closes the dialog.
 */
export function ProfileSignInDialog(props: {
  readonly profile: ProviderProfile;
  readonly settled: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && props.settled) props.onClose();
      }}
    >
      <ProfileDialogContent
        showCloseButton={props.settled}
        onOpenAutoFocus={focusDialogItself}
      >
        <DialogHeader className="gap-1.5">
          <DialogTitle>{profileSignInTitle(props.profile)}</DialogTitle>
          <DialogDescription>
            {PROFILE_SIGN_IN_DIALOG_DESCRIPTION}
          </DialogDescription>
        </DialogHeader>
        <ProfileDialogBody>
          <ProviderProfileCard
            profile={props.profile}
            profiles={NO_OTHER_PROFILES}
            label={props.profile.label}
            onLabelChange={ignoreEdit}
            selectedColor={props.profile.accentColor}
            onSelectColor={ignoreEdit}
            disabled
          />
          {props.children}
        </ProfileDialogBody>
      </ProfileDialogContent>
    </Dialog>
  );
}

/** Shared form and removal flow; each scope supplies its own writes and optional account controls. */
export function ProfileEditDialogPresentation(props: {
  readonly profile: ProviderProfile;
  readonly profiles: readonly ProviderProfile[];
  readonly title: string;
  readonly description: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly switchingAccount: boolean;
  readonly signInSettled: boolean;
  readonly label: string;
  readonly onLabelChange: (label: string) => void;
  readonly accentColor: ProviderProfileAccentColor | null;
  readonly onSelectColor: (color: ProviderProfileAccentColor) => void;
  readonly savePending: boolean;
  readonly changed: boolean;
  readonly invalid: boolean;
  readonly onSave: () => void;
  readonly footerAction: ReactNode;
  readonly removePending: boolean;
  readonly removeDisabledReason: string | null;
  readonly removeAriaLabel: string;
  readonly onRequestRemove: () => void;
  readonly confirmRemoveOpen: boolean;
  readonly onConfirmRemoveOpenChange: (open: boolean) => void;
  readonly removeDescription: string;
  readonly removeConfirmation: ReactNode | null;
  readonly onConfirmRemove: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <>
      <Dialog
        open={props.open}
        onOpenChange={(nextOpen) => {
          if (
            !nextOpen &&
            (props.savePending ||
              (props.switchingAccount && !props.signInSettled))
          )
            return;
          props.onOpenChange(nextOpen);
        }}
      >
        <ProfileDialogContent
          showCloseButton={!props.switchingAccount || props.signInSettled}
          onOpenAutoFocus={
            props.switchingAccount ? focusDialogItself : undefined
          }
        >
          <DialogHeader className="gap-1.5">
            <DialogTitle>{props.title}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>

          <ProfileDialogBody>
            <ProviderProfileCard
              key={props.profile.profileId}
              profile={props.profile}
              profiles={props.profiles}
              label={props.label}
              onLabelChange={props.onLabelChange}
              selectedColor={props.accentColor}
              onSelectColor={props.onSelectColor}
              disabled={props.savePending || props.switchingAccount}
            />

            {props.children}
          </ProfileDialogBody>

          <DialogFooter className={props.switchingAccount ? "hidden" : ""}>
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <TooltipWrapper
                label={props.removeDisabledReason}
                side="top"
                sideOffset={6}
                align="start"
              >
                <span className="inline-flex">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive-ghost"
                    aria-label={props.removeAriaLabel}
                    disabled={
                      props.removeDisabledReason !== null ||
                      props.removePending ||
                      props.savePending
                    }
                    onClick={props.onRequestRemove}
                  >
                    <Trash2 className="size-3.5" />
                    Remove profile
                  </Button>
                </span>
              </TooltipWrapper>
              {props.footerAction}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={props.savePending}
                  onClick={() => props.onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={
                    props.savePending || props.invalid || !props.changed
                  }
                  onClick={props.onSave}
                >
                  {props.savePending ? <MutedAgentSpinner /> : null}
                  Save changes
                </Button>
              </div>
            </div>
          </DialogFooter>
        </ProfileDialogContent>
      </Dialog>
      {props.removeConfirmation ?? (
        <ConfirmDestructiveDialog
          blockedReason={null}
          open={props.confirmRemoveOpen}
          onOpenChange={props.onConfirmRemoveOpenChange}
          title={`Remove ${profileDisplayLabel(props.profile)}?`}
          description={props.removeDescription}
          cascadeSummary={null}
          actionLabel="Remove"
          isPending={props.removePending}
          onConfirm={props.onConfirmRemove}
        />
      )}
    </>
  );
}
