import { useMemo, type ReactNode } from "react";
import { Plus, Sparkles } from "lucide-react";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { LeftPanelSlotProps } from "@/components/epic-canvas/sidebar/left-panel-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  skillDescriptionOf,
  taskSkillEntries,
  type TaskSkillEntry,
} from "./task-artifacts-model";
import { openBotWithDraft, openTaskArtifact } from "./task-panel-open";
import { PanelEmpty, PanelIconButton, PanelRow } from "./task-panel-parts";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useFrontBotChatId, useOpenTaskBots } from "./use-task-bots";

const ADD_SKILL_PROMPT = "Add a skill to this task: ";

/** The Skills panel: the task's skills, which every bot in it reads. */
export function SkillsPanelBody(props: LeftPanelSlotProps): ReactNode {
  const sessionHostId = useOpenEpicHandle().hostId;
  const artifacts = useEpicStore((state) => state.artifacts);
  const skills = useMemo(() => taskSkillEntries(artifacts), [artifacts]);
  const region = usePanelNodeReveal<HTMLDivElement>(skills);
  return (
    <div
      ref={region}
      className="flex flex-col px-1.5 pb-2"
      data-testid="task-panel-skills"
    >
      {skills.length === 0 ? (
        <PanelEmpty text="No skills in this task yet. Ask a bot to add one." />
      ) : (
        skills.map((skill) => (
          <TaskSkillRow
            key={skill.artifact.id}
            epicId={props.epicId}
            sessionHostId={sessionHostId}
            skill={skill}
          />
        ))
      )}
    </div>
  );
}

/**
 * The Skills panel's header action: asks the bot showing in the task, or else
 * its first bot, to add a skill.
 */
export function SkillsPanelActions(props: LeftPanelSlotProps): ReactNode {
  const sessionHostId = useOpenEpicHandle().hostId;
  const bots = useOpenTaskBots(props.epicId);
  const frontBotId = useFrontBotChatId(props.tabId);
  const askBot =
    bots.find((bot) => bot.chat.id === frontBotId) ?? bots.at(0) ?? null;
  if (askBot === null) return null;
  return (
    <PanelIconButton
      label="Add a skill"
      onClick={() => {
        openBotWithDraft(
          props.epicId,
          askBot.chat,
          sessionHostId,
          ADD_SKILL_PROMPT,
        );
      }}
    >
      <Plus />
    </PanelIconButton>
  );
}

function TaskSkillRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly skill: TaskSkillEntry;
}): ReactNode {
  const { skill } = props;
  const object = skill.artifact.object;
  return (
    <PanelRow
      testId="task-panel-skill-row"
      nodeId={skill.artifact.id}
      lead={<Sparkles className="size-3.5" />}
      title={skill.name}
      bold={false}
      subtitle={
        object === undefined ? null : (
          <SkillDescription
            epicId={props.epicId}
            hostId={props.sessionHostId}
            object={object}
          />
        )
      }
      right={null}
      active={false}
      onClick={() => {
        openTaskArtifact(props.epicId, skill.artifact, props.sessionHostId);
      }}
    />
  );
}

function SkillDescription(props: {
  readonly epicId: string;
  readonly hostId: string;
  readonly object: ArtifactObjectRef;
}): ReactNode {
  const source = useArtifactObjectTextQuery(props.hostId, {
    epicId: props.epicId,
    sha256: props.object.sha256,
  });
  const description =
    source.data?.kind === "text" ? skillDescriptionOf(source.data.text) : null;
  if (description === null) return null;
  return <span className="truncate">{description}</span>;
}
