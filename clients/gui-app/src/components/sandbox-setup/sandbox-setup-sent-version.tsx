import { useSandboxSetupVersionAction } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import type {
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupVersion,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import { sandboxSetupActionFailure } from "./sandbox-setup-action-failure";
import {
  sandboxSetupSaverWords,
  sandboxSetupSentLine,
  sandboxSetupSentWords,
} from "./sandbox-setup-card-model";
import {
  SandboxSetupLineAction,
  SandboxSetupSettledLine,
} from "./sandbox-setup-settled-line";
import {
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
} from "./sandbox-setup-version-card";

/**
 * A version that waits for somebody who can save it, for a viewer who cannot:
 * one line at its place, which its sender can take back.
 */
export function SandboxSetupSentVersion(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  readonly evidence: SandboxSetupVersion | null;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly turnOnCount: number;
  /** Whether the Settings read is at that generation too. */
  readonly decidable: boolean;
  readonly savers: SandboxSetupSettings["savers"];
}) {
  const { environmentId, version, evidence, turnOnCount } = props;
  const { versionId } = version;
  const { userId } = useSandboxSetupIdentity();
  const action = useSandboxSetupVersionAction(
    environmentId,
    versionId,
    turnOnCount,
  );
  const when = useSetupTime(version.sentAt);
  const mine = userId !== null && version.sender?.userId === userId;
  return (
    <SandboxSetupSettledLine
      look="sent"
      {...sandboxSetupSentLine({
        version,
        mine,
        when,
        to: sandboxSetupSaverWords(props.savers),
      })}
      details={
        evidence === null ? null : (
          <SandboxSetupVersionCard
            environmentId={environmentId}
            repositories={props.repositories}
            version={evidence}
            versionNumber={version.versionNumber}
            badge={<SandboxSetupVersionBadge pill="sendable" />}
            note={sandboxSetupSentWords({
              version: evidence,
              mine,
              when,
              chat: null,
            })}
            message={null}
            past={false}
            lastRow={null}
            footer={null}
          />
        )
      }
      action={
        mine ? (
          <SandboxSetupLineAction
            label="Take back"
            working={action.pendingAction === "take-back"}
            decidable={props.decidable}
            disabled={action.isPending}
            onPress={() =>
              action.mutate({
                action: "take-back",
                versionId,
                turnOnCount,
                sentAt: version.sentAt,
              })
            }
          />
        ) : null
      }
      // One about an earlier Send of the version says nothing of this one.
      notice={
        action.lastAction === "take-back" &&
        action.lastSentAt === version.sentAt
          ? sandboxSetupActionFailure(action, "takeBack")
          : null
      }
    />
  );
}
