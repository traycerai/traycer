import { useEffect, useRef, useState } from "react";
import { Alert, Text } from "react-native";
import type { ConfigurationRemovalComputer } from "@traycer-clients/shared/environment/configuration-members";
import {
  releaseTeamComputerViaHttp,
  type TeamComputerReleaseResult,
} from "@traycer-clients/shared/host-client/team-computer-release";
import { noteHostMembershipChanged } from "@/lib/host/local-admission-invalidation";
import { noteOwnClaim } from "@/stores/hosts/claimed-computer-notice-store";
import { useAppearance } from "../../appearance";
import type { AccountReads } from "../accountReads";
import { MainButton, Note, Page, rpc, useReading } from "../controls";
import type { SettingsFrame } from "../frame";
import { fleetOf } from "../machine/fleet";

export const CLAIM_LABEL = "Claim this computer";

function refusal(result: TeamComputerReleaseResult): string | null {
  switch (result.kind) {
    case "ok":
      return null;
    case "not-computer":
      return "A sandbox cannot be claimed as a computer.";
    case "not-found":
      return "This computer is no longer available to claim.";
    case "unauthorized":
      return "Sign in as a member of this team to claim this computer.";
    default:
      return "Could not claim this computer. Refresh the list to check what changed.";
  }
}

/** Takes one of a team's computers out of the team and gives it to the reader. */
export function ClaimComputer({
  frame,
  account,
  environmentId,
  computer: { hostId, name },
  onClaimed,
}: {
  frame: SettingsFrame;
  account: AccountReads;
  environmentId: string;
  computer: ConfigurationRemovalComputer;
  onClaimed: () => void;
}) {
  const { colors } = useAppearance();
  const fleet = fleetOf(frame.computer);
  const running = useReading(`claim/${environmentId}/${hostId}`, async () => {
    const remote = await fleet.connections.open(hostId);
    const facts = await rpc(remote, "environment.previewLocalFacts", {
      environmentId,
      subject: { kind: "computer" },
    });
    return facts.activeTurns;
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Leaving the page does not cancel the claim, so its failure is told anyway.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const claim = async () => {
    const bearer = account.bearer();
    if (bearer === null) {
      setFailure("Sign in to claim this computer.");
      return;
    }
    setBusy(true);
    setFailure(null);
    const said = refusal(
      await releaseTeamComputerViaHttp(
        account.authnBaseUrl,
        bearer,
        hostId,
        environmentId,
      ),
    );
    if (said === null) {
      noteHostMembershipChanged(hostId);
      if (frame.remote !== null)
        noteOwnClaim(frame.remote.userId, { environmentId, hostId });
    }
    void fleet.hosts.reread();
    void fleet.summaries.of(environmentId).reread();
    onClaimed();
    if (!shown.current) {
      if (said !== null) Alert.alert("Couldn't claim this computer.", said);
      return;
    }
    setBusy(false);
    setFailure(said);
    if (said === null) frame.back();
  };
  const chats = running.data;
  return (
    <Page>
      <Note>
        {`Claim ${name ?? "the computer"}?\n`}
        This computer will become yours. The team will lose access to it.
      </Note>
      {chats !== 0 && (
        <Note>
          {chats === null
            ? "Running agents will stop."
            : chats === 1
              ? "1 agent is running and will stop."
              : `${chats} agents are running and will stop.`}
        </Note>
      )}
      {failure !== null && (
        <Text
          accessibilityRole="alert"
          style={{ color: colors.error, fontSize: 13, paddingHorizontal: 16 }}
        >
          {failure}
        </Text>
      )}
      <MainButton
        label={CLAIM_LABEL}
        busy={busy}
        disabled={false}
        onPress={() => void claim()}
      />
    </Page>
  );
}
