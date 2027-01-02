import { useState, type ReactNode } from "react";
import { ConfirmFacts } from "@/components/settings/confirm-facts";
import { PROFILE } from "@/components/settings/panels/profile-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { buildAccountDeletionFormUrl } from "@/lib/account/account-deletion-form";
import { useOpenLink } from "@/lib/links/open-link";

const DELETION_FACTS: readonly string[] = [
  "We delete your account within 30 days, then email you. This can't be undone.",
  "You lose access before the deletion is finished.",
  "Your tasks and agents are deleted.",
  "Your plan ends, and unused credits are lost.",
  "A team where you're the only member is deleted too, with its sandboxes. Claim any computer in it first.",
  "If you're the only admin of a team with other members, make someone else an admin first.",
  "Tasks that belong to a team stay. So do your comments in other people's tasks, without your name.",
];

/**
 * Deleting the Traycer account. App Store review guideline 5.1.1(v) requires an
 * app that creates accounts to let someone start this from inside it.
 *
 * The request reaches support through a form and a person performs it, so the
 * confirm says what goes and how long it takes before the form opens, and
 * nothing here says the account is gone when the button is pressed.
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
    <>
      <SettingsRow
        row={PROFILE.definitions.deleteAccount}
        dataTestId="profile-delete-account"
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="delete-account-request"
            onClick={() => {
              setConfirmOpen(true);
            }}
          >
            Request deletion
          </Button>
        }
      />
      <ConfirmDestructiveDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Request account deletion?"
        description={null}
        asksInLists
        cascadeSummary={null}
        blockedReason={null}
        actionLabel="Open the form"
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
      >
        <ConfirmFacts
          facts={
            props.email === null
              ? DELETION_FACTS
              : [
                  `You're asking to delete the account of ${props.email}.`,
                  ...DELETION_FACTS,
                ]
          }
        />
      </ConfirmDestructiveDialog>
    </>
  );
}
