import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { decodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  textOf,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import {
  skillModeOf,
  type ListedSkill,
  type SkillInUse,
  type SkillMode,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  READ_SKILL_FAILED,
  REMOVAL_WAITS,
  REMOVE_DESCRIPTION,
} from "./skill-dialog-words";
import { SkillDialogView } from "./skill-dialog";
import { SkillHeaderAppliesTo } from "./skill-header-applies-to";
import { SkillHistoryTab } from "./skill-history-tab";
import type { SkillListsStatus } from "./skill-list-model";
import {
  SkillFilePane,
  SkillFilePreview,
  SkillFilesTab,
} from "./skill-files-tab";
import { useBuiltInFollowingAction } from "./use-built-in-following-action";

type BuiltInFollowingDialogProps = {
  readonly environment: SkillsPickEnvironment;
  readonly builtInId: string;
  readonly name: string;
  /** Where it applies here: the whole environment until a copy says otherwise. */
  readonly places: SkillInUse["places"];
  /** The description the app ships it with. */
  readonly description: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  /** The version a chat's card asked for: the dialog opens on History with it chosen. */
  readonly historyAt: string | null;
  readonly storeStatus: SkillListsStatus;
  /**
   * Traycer's own is opened beside the owner's changed copy of it on some
   * tasks or bots: changing the built-in here means changing that copy, which
   * has its own row, so this shows the text only.
   */
  readonly overridden: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  readonly onReview: (change: WaitingChange) => void;
  /** A restore in History made the owner's copy a change of its own. */
  readonly onRestoredChange: (version: string) => void;
};

export function BuiltInFollowingDialog(
  props: BuiltInFollowingDialogProps,
): ReactNode {
  const { environmentId } = props.environment;
  const read = useHostQuery({
    client: props.client,
    method: "environment.builtInSkills.read",
    params: { environmentId, name: props.name, id: props.builtInId },
    cacheKeyIdentity: undefined,
    options: { enabled: props.client !== null },
  });
  const reread = async (): Promise<
    EnvironmentBuiltInSkillsReadResponse | undefined
  > => {
    const fresh = await read.refetch();
    return fresh.isError ? undefined : fresh.data;
  };
  const following = useBuiltInFollowingAction({
    environment: props.environment,
    name: props.name,
    skill: props.skill,
    reviewer: props.reviewer,
    read: reread,
  });
  const action = following.mutation;
  const canRead = read.data?.outcome === "read";
  const canChange = props.storeStatus === "ready";
  const waitingCount = props.skill?.waiting.length ?? 0;
  const mode: SkillMode =
    props.skill === null ? "follows" : skillModeOf(props.skill);
  const frozen = mode !== "self-evolving";
  const settingMode = action.isPending && action.variables.kind === "set-mode";
  return (
    <SkillDialogView
      name={props.name}
      removeDescription={
        !props.reviewer && frozen ? REMOVAL_WAITS : REMOVE_DESCRIPTION
      }
      removalBase={props.skill?.shared ?? null}
      reviewer={props.reviewer}
      mode={mode}
      followSourceLabel="Traycer"
      customized={false}
      personal={props.environment.personal}
      waitingList={props.skill?.waiting ?? []}
      description={props.description}
      marks={{ builtIn: "as-shipped", source: null, derivedFrom: null }}
      appliesTo={
        <FollowingAppliesTo
          environment={props.environment}
          name={props.name}
          places={props.places}
          skill={props.skill}
          reviewer={props.reviewer}
          storeStatus={props.storeStatus}
          canRead={!props.overridden && canRead}
          read={reread}
        />
      }
      pending={following.writing}
      modePending={settingMode}
      canAct={offersActions(props, { canRead, mode, waitingCount })}
      canChange={canChange}
      canRemove={canRead}
      files={
        <FollowingFiles
          environmentId={environmentId}
          skill={props.skill}
          response={read.data}
          failed={read.isError}
          retry={() => void read.refetch()}
        />
      }
      history={followingHistory(props, canChange)}
      opensOnHistory={props.historyAt !== null}
      onClose={props.onClose}
      onReview={props.onReview}
      onSetMode={(nextMode) =>
        action.mutate({ kind: "set-mode", mode: nextMode })
      }
      onRemove={(base, done) =>
        action.mutate({
          kind: "remove",
          base,
          onRemoved: (outcome) => {
            if (outcome === "live") props.onRemoved();
            else props.onClose();
          },
          onFailed: () => done(false),
        })
      }
    />
  );
}

/**
 * The setting dropdown and Remove are offered while the text can be read or
 * something is left to settle, and never beside a changed copy on some tasks
 * or bots: changing the built-in there happens on the copy's own row.
 */
function offersActions(
  props: BuiltInFollowingDialogProps,
  state: {
    readonly canRead: boolean;
    readonly mode: SkillMode;
    readonly waitingCount: number;
  },
): boolean {
  if (props.overridden || props.storeStatus === "failed") {
    return false;
  }
  return state.canRead || state.mode !== "follows" || state.waitingCount > 0;
}

/**
 * "Applies to" of a built-in that follows the app, offered as Remove is:
 * while its text can be read, and drawn off, saying so, while a change waits
 * on it. It is sent on its copy's shared version, or, with no copy yet, on
 * one adopted then.
 */
function FollowingAppliesTo(props: {
  readonly environment: SkillsPickEnvironment;
  readonly name: string;
  readonly places: SkillInUse["places"];
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly storeStatus: SkillListsStatus;
  readonly canRead: boolean;
  readonly read: () => Promise<
    EnvironmentBuiltInSkillsReadResponse | undefined
  >;
}): ReactNode {
  const following = useBuiltInFollowingAction({
    environment: props.environment,
    name: props.name,
    skill: props.skill,
    reviewer: props.reviewer,
    read: props.read,
  });
  const apply = following.mutation;
  const offered = props.canRead && props.storeStatus === "ready";
  return (
    <SkillHeaderAppliesTo
      name={props.name}
      environment={props.environment}
      places={props.places}
      base={props.skill?.shared ?? null}
      othersKeepTraycers={false}
      disabled={!offered || following.writing}
      waiting={(props.skill?.waiting.length ?? 0) > 0 && props.canRead}
      pending={apply.isPending}
      onApply={(appliesTo, opened) =>
        apply.mutate({ kind: "applies-to", appliesTo, ...opened })
      }
    />
  );
}

function followingHistory(
  props: BuiltInFollowingDialogProps,
  canRestore: boolean,
): ReactNode | null {
  const { skill } = props;
  return skill === null || skill.shared === null ? null : (
    <SkillHistoryTab
      environmentId={props.environment.environmentId}
      skill={skill}
      canRestore={canRestore}
      openedAt={props.historyAt}
      onClose={props.onClose}
      onRestoredChange={props.onRestoredChange}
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
      <>
        {props.failed ? <BuiltInFilesFailure retry={props.retry} /> : null}
        <FollowingMarkerFiles
          environmentId={props.environmentId}
          skillId={props.skill.skillId}
          version={marker.settled}
        />
      </>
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

function FollowingMarkerFiles(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: string;
}): ReactNode {
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skillId,
    props.version,
  );
  return <SkillFilesTab {...props} version={version} />;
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
  const failure = props.failed ? (
    <BuiltInFilesFailure retry={props.retry} />
  ) : null;
  if (props.data === null) return failure ?? <MutedAgentSpinner />;
  return (
    <>
      {failure}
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
    </>
  );
}

function BuiltInFilesFailure(props: { readonly retry: () => void }): ReactNode {
  return (
    <div className="shrink-0 px-5 py-4">
      <TeamReadFailed message={READ_SKILL_FAILED} onRetry={props.retry} />
    </div>
  );
}
