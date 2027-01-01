import type { ReactNode } from "react";
import { useStore } from "zustand";
import { sandboxSetupVersionBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { REQUEST_END_TARGET } from "@/components/chat/segments/request-look";
import {
  useScopedChatSession,
  useTranscriptJump,
} from "@/components/chat/use-open-chat-requests";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSandboxSetupVersionAction } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  useSandboxSetupBuilds,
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
import { sandboxSetupActionFailure } from "./sandbox-setup-action-failure";
import {
  sandboxSetupPastWords,
  sandboxSetupRepositoryWords,
  sandboxSetupVersionName,
} from "./sandbox-setup-card-model";
import {
  sandboxSetupImageStatus,
  sandboxSetupUsualBuild,
} from "./sandbox-setup-image-status";
import {
  SandboxSetupLineAction,
  SandboxSetupSettledLine,
} from "./sandbox-setup-settled-line";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useTranscriptAround } from "@/stores/chats/use-transcript-on-screen";
import { sandboxSetupCardBlockId } from "./sandbox-setup-transcript-model";
import { SandboxSetupVersionCard } from "./sandbox-setup-version-card";
import { SandboxSetupVersionImage } from "./sandbox-setup-version-image";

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
  /** Whether the Settings read is at that generation too. */
  readonly decidable: boolean;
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
  const image = usePastImage(environmentId, version);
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
        words.look === "closed" ||
        (evidence === null && image === null) ? null : (
          <SandboxSetupVersionCard
            environmentId={environmentId}
            repositories={repositories}
            version={evidence}
            versionNumber={version.versionNumber}
            badge={<Badge variant="secondary">{words.badge}</Badge>}
            note={words.note}
            message={null}
            past
            lastRow={image}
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
          <SandboxSetupLineAction
            label="Undo"
            working={action.pendingAction === "restore"}
            decidable={props.decidable}
            disabled={action.isPending}
            onPress={() =>
              action.mutate({ action: "restore", versionId, turnOnCount })
            }
          />
        ) : null
      }
      // It says why Undo did nothing, so it goes when Undo does.
      notice={
        mayUndo && action.lastAction === "restore"
          ? sandboxSetupActionFailure(action, "restore")
          : null
      }
    />
  );
}

/** What a saved version was built to, or `null` where it has no build. */
function usePastImage(
  environmentId: string,
  version: SandboxSetupVersionStatus,
): ReactNode {
  const saved = version.os !== "macos" && version.state === "approved";
  const builds = useSandboxSetupBuilds(environmentId, saved).data ?? [];
  const build = saved ? sandboxSetupVersionBuild(builds, version) : undefined;
  const image = build === undefined ? null : sandboxSetupImageStatus(build);
  if (image === null) return null;
  return (
    <SandboxSetupVersionImage
      environmentId={environmentId}
      build={build}
      image={image}
      usual={sandboxSetupUsualBuild(builds, version.os)}
      effect={null}
      edit={null}
    />
  );
}

/**
 * Down to the version that stands now: the replacement, or what replaced that
 * one in turn, once their reads have said which that is. One that cannot be
 * read is the last version known. Absent where this chat holds no card of it.
 */
function GoToNewest(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionReference;
}) {
  const { environmentId, version } = props;
  const { versionId, versionNumber } = version;
  const read = useSandboxSetupVersion(environmentId, versionId);
  const newer = read.data?.version.replacedBy;
  const transcript = useTranscriptAround(
    useChatAttachmentScope(),
    useScopedChatSession(),
  );
  const blockId = useStore(transcript, (session) =>
    sandboxSetupCardBlockId(session, versionId),
  );
  const jump = useTranscriptJump();
  if (newer !== undefined)
    return <GoToNewest environmentId={environmentId} version={newer} />;
  // `isFetched` stays true while a failed read is tried again.
  if (blockId === null || !read.isFetched) return null;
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
