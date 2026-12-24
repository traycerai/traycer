import type { ReactNode } from "react";
import { useStore } from "zustand";
import { REQUEST_END_TARGET } from "@/components/chat/segments/request-look";
import {
  useScopedChatSession,
  useTranscriptJump,
} from "@/components/chat/use-open-chat-requests";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useSandboxSetupVersionAction,
  type SandboxSetupRefusal,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import type {
  SandboxSetupRepository,
  SandboxSetupVersion,
  SandboxSetupVersionReference,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import { SandboxSetupError, SandboxSetupRefused } from "./sandbox-setup-cards";
import {
  sandboxSetupPastWords,
  sandboxSetupRepositoryWords,
  sandboxSetupVersionName,
} from "./sandbox-setup-card-model";
import { SandboxSetupSettledLine } from "./sandbox-setup-settled-line";
import { sandboxSetupCardBlockId } from "./sandbox-setup-transcript-model";
import {
  SandboxSetupVersionCard,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

/**
 * A version nobody can decide any more, discarded or replaced: one line at its
 * place, which opens to the card it was.
 */
export function SandboxSetupPastVersion(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  readonly evidence: SandboxSetupVersion | null;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly turnOnCount: number;
  /** Whether this is where a discard is undone: the proposal's own place. */
  readonly undoable: boolean;
}) {
  const { environmentId, version, evidence, repositories, turnOnCount } = props;
  const { versionId, replacedBy } = version;
  const { userId } = useSandboxSetupIdentity();
  const action = useSandboxSetupVersionAction(
    environmentId,
    versionId,
    turnOnCount,
  );
  const saved = version.state === "approved";
  const when = useSetupTime(saved ? version.approvedAt : version.discardedAt);
  const who = saved ? version.approver : version.discarder;
  const mine = userId !== null && who?.userId === userId;
  const words = sandboxSetupPastWords({
    version,
    evidence,
    repositories: sandboxSetupRepositoryWords(repositories, evidence),
    mine,
    when,
  });
  const mayUndo =
    props.undoable &&
    mine &&
    words.look === "discarded" &&
    action.data?.kind !== "unsupported";
  return (
    <SandboxSetupSettledLine
      look={words.look}
      verdict={words.verdict}
      subject={words.subject}
      details={
        words.look === "closed" || evidence === null ? null : (
          <SandboxSetupVersionCard
            environmentId={environmentId}
            repositories={repositories}
            version={evidence}
            versionNumber={version.versionNumber}
            badge={<Badge variant="secondary">{words.badge}</Badge>}
            note={words.note}
            message={null}
            past
            lastRow={null}
            footer={
              replacedBy === undefined ? null : (
                <GoToNewest
                  environmentId={environmentId}
                  version={replacedBy}
                />
              )
            }
          />
        )
      }
      action={
        mayUndo ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="@max-md:min-h-11"
            disabled={action.isPending}
            aria-busy={action.pendingAction === "restore"}
            onClick={() =>
              action.mutate({
                action: "restore",
                versionId,
                turnOnCount,
                expectedState: undefined,
              })
            }
          >
            Undo
            {action.pendingAction === "restore" ? (
              <SandboxSetupWorking />
            ) : null}
          </Button>
        ) : null
      }
      // It says why Undo did nothing, so it goes when Undo does.
      notice={
        mayUndo && action.lastAction === "restore"
          ? undoFailure(action.refusal, action.isError)
          : null
      }
    />
  );
}

function undoFailure(
  refusal: SandboxSetupRefusal | null,
  failed: boolean,
): ReactNode {
  if (refusal !== null) return <SandboxSetupRefused {...refusal} />;
  return failed ? <SandboxSetupError operation="restore" /> : null;
}

/**
 * Down to the version that stands now: the replacement, or what replaced that
 * one in turn. Absent where this chat holds no card of it.
 */
function GoToNewest(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionReference;
}) {
  const { environmentId, version } = props;
  const { versionId, versionNumber } = version;
  const newer = useSandboxSetupVersion(environmentId, versionId).data?.version
    .replacedBy;
  const blockId = useStore(useScopedChatSession(), (session) =>
    sandboxSetupCardBlockId(session, versionId),
  );
  const jump = useTranscriptJump();
  if (newer !== undefined)
    return <GoToNewest environmentId={environmentId} version={newer} />;
  if (blockId === null) return null;
  return (
    <div className="flex pt-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={REQUEST_END_TARGET}
        onClick={() => jump({ kind: "block", blockId })}
      >
        Go to {sandboxSetupVersionName(versionNumber) ?? "the newer version"}
      </Button>
    </div>
  );
}
