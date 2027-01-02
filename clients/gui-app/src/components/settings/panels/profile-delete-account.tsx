import { useState, type ReactNode } from "react";
import { PROFILE } from "@/components/settings/panels/profile-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { buildAccountDeletionFormUrl } from "@/lib/account/account-deletion-form";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * Deleting the Traycer account. App Store review guideline 5.1.1(v) requires an
 * app that creates accounts to let someone start this from inside it.
 *
 * The request reaches support through a form and a person performs it, so this
 * says what goes, that it is final, how long it takes and how the person will
 * know. It never says the account is gone when the button is pressed. The
 * confirm is there because Continue leaves the app, and "your account stays
 * active until…" has to be read before that.
 *
 * It needs no answer from the server: without an email the form opens with its
 * address questions blank.
 */
export function ProfileDeleteAccount(props: {
  readonly email: string | null;
}): ReactNode {
  const openLink = useOpenLink();
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <SettingsGroup
      group={PROFILE.definitions.deleteAccount}
      showTitle
      tone="danger"
      dataTestId="profile-delete-account"
      fill={false}
    >
      <div className="flex flex-col items-start gap-4 px-5 py-5">
        <p className="max-w-[72ch] text-ui-sm text-muted-foreground">
          Deleting your account removes your profile, sessions, tasks, agents
          and generated documents from Traycer. This cannot be undone.
        </p>
        <ul className="flex max-w-[72ch] list-disc flex-col gap-1 pl-5 text-ui-sm text-muted-foreground">
          <li>Teams where you are the only member are deleted too.</li>
          <li>Credits you haven't used are lost.</li>
          <li>
            If you are the only admin of a team with other members, make someone
            else an admin first.
          </li>
        </ul>
        <p className="max-w-[72ch] text-ui-sm text-muted-foreground">
          Requests are processed by our team within 30 days. You will receive a
          confirmation email at the address on your account when the deletion is
          complete.
        </p>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="delete-account-request"
          onClick={() => {
            setConfirmOpen(true);
          }}
        >
          Request account deletion
        </Button>
      </div>
      <ConfirmDestructiveDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Request account deletion?"
        description={
          props.email === null
            ? "We will open a short form to confirm your request. Your account stays active until our team completes the deletion."
            : `We will open a short form to confirm your request for ${props.email}. Your account stays active until our team completes the deletion.`
        }
        cascadeSummary={null}
        blockedReason={null}
        actionLabel="Continue"
        isPending={false}
        onConfirm={() => {
          setConfirmOpen(false);
          // The press that reached here was the confirm's, not a link's.
          void openLink(
            buildAccountDeletionFormUrl(props.email),
            "account",
            null,
          );
        }}
      />
    </SettingsGroup>
  );
}
