import { useMemo, type ReactNode } from "react";
import { BookOpen, Plus } from "lucide-react";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { TaskBotSummary } from "./task-bots-model";
import {
  skillDescriptionOf,
  taskSkillEntries,
  type TaskSkillEntry,
} from "./task-artifacts-model";
import { openBotWithDraft, openTaskArtifact } from "./task-panel-open";
import {
  PanelEmpty,
  PanelGroupHeading,
  PanelIconButton,
  PanelRow,
} from "./task-panel-parts";
import { usePanelNodeReveal } from "./use-panel-node-reveal";

const ADD_SKILL_PROMPT = "Add a skill to this task: ";

/** The task's skills, which every bot in it reads. */
export function TaskPanelSkillsTab(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const artifacts = useEpicStore((state) => state.artifacts);
  const skills = useMemo(() => taskSkillEntries(artifacts), [artifacts]);
  const region = usePanelNodeReveal<HTMLDivElement>(skills);
  const askBot =
    props.bots.find((bot) => bot.chat.id === props.frontBotId) ??
    props.bots.at(0) ??
    null;
  return (
    <div ref={region} className="flex flex-col" data-testid="task-panel-skills">
      <PanelGroupHeading
        label="Skills"
        count={skills.length}
        end={null}
        add={
          askBot === null ? null : (
            <PanelIconButton
              label="Add a skill"
              onClick={() => {
                openBotWithDraft(
                  props.epicId,
                  askBot.chat,
                  props.sessionHostId,
                  ADD_SKILL_PROMPT,
                );
              }}
            >
              <Plus />
            </PanelIconButton>
          )
        }
      />
      {skills.length === 0 ? (
        <PanelEmpty text="No skills in this task yet. Ask a bot to add one." />
      ) : (
        skills.map((skill) => (
          <TaskSkillRow
            key={skill.artifact.id}
            epicId={props.epicId}
            sessionHostId={props.sessionHostId}
            skill={skill}
          />
        ))
      )}
    </div>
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
      lead={<BookOpen className="size-4" />}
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
  return source.data?.kind === "text"
    ? skillDescriptionOf(source.data.text)
    : null;
}
