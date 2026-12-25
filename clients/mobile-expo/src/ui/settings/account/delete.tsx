import { Linking } from "react-native";
import { buildAccountDeletionFormUrl } from "@/lib/account/account-deletion-form";
import {
  confirmDestructive,
  Group,
  Note,
  Page,
  Row,
  useReading,
} from "../controls";
import { useSettings } from "../frame";

export function DeleteAccount() {
  const { account } = useSettings();
  const { data } = useReading(
    "account",
    account === null ? null : account.user,
  );
  const email = data?.user.email?.trim() || null;
  return (
    <Page>
      <Note>
        Deleting your account removes your profile, sessions, tasks, agents and
        generated documents from Traycer. This cannot be undone.
      </Note>
      <Note>
        Requests are processed by our team within 30 days. You will receive a
        confirmation email at the address on your account when the deletion is
        complete.
      </Note>
      <Group footer={email === null ? undefined : `Signed in as ${email}.`}>
        <Row
          label="Request account deletion"
          destructive
          onPress={() =>
            confirmDestructive({
              title: "Request account deletion?",
              message:
                "We will open a short form to confirm your request. Your account stays active until our team completes the deletion.",
              action: "Continue",
              onConfirm: () =>
                void Linking.openURL(buildAccountDeletionFormUrl(email)),
            })
          }
        />
      </Group>
    </Page>
  );
}
