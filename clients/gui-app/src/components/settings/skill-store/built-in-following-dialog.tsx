import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { decodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { textOf } from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { READ_SKILL_FAILED, REMOVE_DESCRIPTION } from "./skill-dialog-words";
import { SkillDialogView } from "./skill-dialog";
import { SkillHistoryTab } from "./skill-history-tab";
import {
  SkillFilePane,
  SkillFilePreview,
  SkillFilesTab,
} from "./skill-files-tab";
import { useBuiltInFollowingAction } from "./use-built-in-following-action";

export function BuiltInFollowingDialog(props: {
  readonly environmentId: string;
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const read = useHostQuery({
    client: props.client,
    method: "environment.builtInSkills.read",
    params: { environmentId: props.environmentId, name: props.name },
    cacheKeyIdentity: undefined,
    options: { enabled: props.client !== null },
  });
  const following = useBuiltInFollowingAction({
    environmentId: props.environmentId,
    name: props.name,
    skill: props.skill,
    reviewer: props.reviewer,
    onRemoved: (outcome) => {
      if (outcome === "live") props.onRemoved();
      else props.onClose();
    },
    read: async () => {
      const fresh = await read.refetch();
      return fresh.isError ? undefined : fresh.data;
    },
  });
  const action = following.mutation;
  const canRead = canReadFollowing(read.data, props.skill);
  const waitingCount = props.skill?.waiting.length ?? 0;
  const freezing = action.isPending && action.variables !== "remove";
  return (
    <SkillDialogView
      name={props.name}
      removeDescription={REMOVE_DESCRIPTION}
      confirmRemoval={props.reviewer}
      removalBase={null}
      reviewer={props.reviewer}
      frozen={props.skill?.frozen ?? true}
      waiting={props.skill?.waiting.at(0)}
      status={
        <TooltipWrapper
          label="Updates with the app."
          side="top"
          sideOffset={undefined}
          align="center"
        >
          <span>Follows Traycer</span>
        </TooltipWrapper>
      }
      pending={following.writing}
      freezePending={freezing}
      canAct={canRead}
      canRemove={waitingCount === 0}
      files={
        <FollowingFiles
          environmentId={props.environmentId}
          skill={props.skill}
          response={read.data}
          failed={read.isError}
          retry={() => void read.refetch()}
        />
      }
      history={followingHistory(
        props.environmentId,
        props.skill,
        props.onClose,
      )}
      onClose={props.onClose}
      onReview={props.onReview}
      onFreeze={(frozen) => action.mutate(frozen ? "freeze" : "unfreeze")}
      onRemove={(_base, done) =>
        action.mutate("remove", {
          onSuccess: (result) => {
            if (result.kind === "stale") done(false);
          },
        })
      }
      onReset={null}
    />
  );
}

function canReadFollowing(
  response: EnvironmentBuiltInSkillsReadResponse | undefined,
  skill: ListedSkill | null,
): boolean {
  return (
    response?.outcome === "read" ||
    (response?.outcome === "not_found" && (skill?.waiting.length ?? 0) > 0)
  );
}

function followingHistory(
  environmentId: string,
  skill: ListedSkill | null,
  onClose: () => void,
): ReactNode | null {
  return skill === null || skill.shared === null ? null : (
    <SkillHistoryTab
      environmentId={environmentId}
      skill={skill}
      onClose={onClose}
    />
  );
}

function FollowingFiles(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill | null;
  readonly response: EnvironmentBuiltInSkillsReadResponse | undefined;
  readonly failed: boolean;
  readonly retry: () => void;
}): ReactNode {
  const marker =
    props.response?.outcome === "not_found" &&
    (props.skill?.waiting.length ?? 0) > 0
      ? props.skill?.builtIn
      : null;
  if (marker !== null && marker !== undefined && props.skill !== null)
    return (
      <SkillFilesTab
        environmentId={props.environmentId}
        skillId={props.skill.skillId}
        version={marker.settled}
      />
    );
  const data = props.response?.outcome === "read" ? props.response : null;
  return (
    <BuiltInFiles
      data={data}
      failed={props.failed || (props.response !== undefined && data === null)}
      retry={props.retry}
    />
  );
}

function BuiltInFiles(props: {
  readonly data: Extract<
    EnvironmentBuiltInSkillsReadResponse,
    { outcome: "read" }
  > | null;
  readonly failed: boolean;
  readonly retry: () => void;
}): ReactNode {
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  if (props.data === null)
    return props.failed ? (
      <TeamReadFailed message={READ_SKILL_FAILED} onRetry={props.retry} />
    ) : (
      <MutedAgentSpinner />
    );
  return (
    <SkillFilePane
      files={props.data.files}
      chosenPath={chosenPath}
      onChoose={setChosenPath}
      renderFile={(file) => {
        let text: string | null = null;
        try {
          text = textOf(decodeBase64(file.content));
        } catch {
          /* Invalid encoding has no preview. */
        }
        return <SkillFilePreview path={file.path} text={text} />;
      }}
    />
  );
}
