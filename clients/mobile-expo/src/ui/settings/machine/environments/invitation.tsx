import { useState } from "react";
import { Alert } from "react-native";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import {
  ACCEPT_LABEL,
  acceptSeatCopy,
  HOW_TRAYCER_HANDLES_THIS,
  INVITATION_GONE,
  roleGrantCommon,
  roleGrantPrefix,
} from "@/components/settings/members/copy";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";
import { Group, MainButton, Note, Page, Row } from "../../controls";
import { useSettings } from "../../frame";
import { useFleet } from "../inventory";

/** What the invitation gives, read before its Accept. */
export function Invitation({
  invitation,
  onAccepted,
}: {
  invitation: EnvironmentInvitation;
  onAccepted: () => void;
}) {
  const { back } = useSettings();
  const fleet = useFleet();
  const [state, setState] = useState<"open" | "accepting" | "gone">("open");
  const [handling, setHandling] = useState(false);
  if (state === "gone")
    return (
      <Page>
        <Note>{INVITATION_GONE}</Note>
      </Page>
    );
  async function accept() {
    setState("accepting");
    try {
      const { outcome } = await fleet.accept(invitation.environmentId);
      if (outcome === "not_found") {
        setState("gone");
        return;
      }
      back();
      onAccepted();
    } catch {
      setState("open");
      Alert.alert("Couldn’t accept this invitation", "Try again.");
    }
  }
  return (
    <Page>
      <Group footer={acceptSeatCopy(invitation.paidPlan)}>
        <Row label={roleGrantPrefix(invitation.role)} />
        <Row label={roleGrantCommon()} />
        <Row
          label={HOW_TRAYCER_HANDLES_THIS}
          detail={handling ? dataHandlingNoticeText() : undefined}
          chevron={false}
          onPress={() => setHandling((open) => !open)}
        />
      </Group>
      <MainButton
        label={ACCEPT_LABEL}
        busy={state === "accepting"}
        disabled={false}
        onPress={() => void accept()}
      />
    </Page>
  );
}
