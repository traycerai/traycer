import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { decodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  SKILL_ENTRY_FILE,
  parseSkillMarkdown,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  textOf,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { READ_SKILL_FAILED, REMOVE_DESCRIPTION } from "./skill-dialog-words";
import { SkillDialogView } from "./skill-dialog";
import { SkillHistoryTab } from "./skill-history-tab";
import type { SkillListsStatus } from "./skill-list-model";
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
  readonly storeStatus: SkillListsStatus;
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
  const canRead = read.data?.outcome === "read";
  const canChange = props.storeStatus === "ready";
  const waitingCount = props.skill?.waiting.length ?? 0;
  const frozen = props.skill?.frozen ?? true;
  const freezing = action.isPending && action.variables.kind !== "remove";
  return (
    <SkillDialogView
      name={props.name}
      removeDescription={REMOVE_DESCRIPTION}
      confirmRemoval={props.reviewer}
      removalBase={props.skill?.shared ?? null}
      reviewer={props.reviewer}
      frozen={frozen}
      waiting={props.skill?.waiting.at(0)}
      description={
        read.data?.outcome === "read"
          ? shippedDescription(read.data.files)
          : null
      }
      marks={{ builtIn: "as-shipped", derivedFrom: null }}
      placeChip={null}
      pending={following.writing}
      freezePending={freezing}
      canAct={
        props.storeStatus !== "failed" &&
        (canRead || !frozen || waitingCount > 0)
      }
      canChange={canChange}
      canRemove={canRead ? waitingCount === 0 : false}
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
        canChange,
        props.onClose,
      )}
      onClose={props.onClose}
      onReview={props.onReview}
      onFreeze={(frozen) =>
        action.mutate({ kind: frozen ? "freeze" : "unfreeze" })
      }
      onRemove={(base, done) =>
        action.mutate({ kind: "remove", base, onFailed: () => done(false) })
      }
      onReset={null}
    />
  );
}

/** The description in the front matter of the app's `SKILL.md`. */
function shippedDescription(
  files: readonly { readonly path: string; readonly content: string }[],
): string | null {
  const entry = files.find((file) => file.path === SKILL_ENTRY_FILE);
  const text = entry === undefined ? null : textOf(decodeBase64(entry.content));
  return text === null ? null : parseSkillMarkdown(text).description;
}

function followingHistory(
  environmentId: string,
  skill: ListedSkill | null,
  canRestore: boolean,
  onClose: () => void,
): ReactNode | null {
  return skill === null || skill.shared === null ? null : (
    <SkillHistoryTab
      environmentId={environmentId}
      skill={skill}
      canRestore={canRestore}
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
