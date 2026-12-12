import { useMemo, type ReactNode } from "react";
import { BookOpen, Plus } from "lucide-react";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { TaskBotSummary } from "./task-bots-model";
import {
  skillSummaryOf,
  taskSkillEntries,
  type SkillSummary,
  type TaskSkillEntry,
} from "./task-artifacts-model";
import { openBotWithDraft, openTaskArtifact } from "./task-panel-open";
import {
  PanelEmpty,
  PanelIconButton,
  PanelListHeading,
  PanelRow,
} from "./task-panel-parts";
import { usePanelNodeReveal } from "./use-panel-node-reveal";
import { useInFrontOnCanvas } from "./use-task-bots";

const ADD_SKILL_PROMPT = "Add a skill to this task: ";
/** What the add control does: it starts a request to a bot, not an editor. */
export const ADD_SKILL_LABEL = "Ask a bot to add a skill";

/** The skills the list draws, for its rows and its header's count. */
export function useTaskSkills(): ReadonlyArray<TaskSkillEntry> {
  const artifacts = useEpicStore((state) => state.artifacts);
  return useMemo(() => taskSkillEntries(artifacts), [artifacts]);
}

/**
 * Opens the bot in front, else the task's first bot, with a request to add a
 * skill drafted in its box; `null` while the task has no bot to ask.
 */
export function useAskToAddSkill(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): (() => void) | null {
  const askBot =
    props.bots.find((bot) => bot.chat.id === props.frontBotId) ??
    props.bots.at(0) ??
    null;
  if (askBot === null) return null;
  return () => {
    openBotWithDraft(
      props.epicId,
      askBot.chat,
      props.sessionHostId,
      ADD_SKILL_PROMPT,
    );
  };
}

/** The task's skills, which every bot in it reads. */
export function TaskPanelSkillsTab(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): ReactNode {
  const skills = useTaskSkills();
  const region = usePanelNodeReveal<HTMLDivElement>(skills);
  const askToAddSkill = useAskToAddSkill(props);
  return (
    <div ref={region} className="flex flex-col" data-testid="task-panel-skills">
      <PanelListHeading
        label="Skills"
        count={skills.length}
        add={
          askToAddSkill === null ? null : (
            <PanelIconButton label={ADD_SKILL_LABEL} onClick={askToAddSkill}>
              <Plus />
            </PanelIconButton>
          )
        }
      />
      {skills.length === 0 ? (
        <PanelEmpty text="No skills yet." action={null} />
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

const NO_SUMMARY: SkillSummary = { title: null, description: null };

function TaskSkillRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly skill: TaskSkillEntry;
}): ReactNode {
  const object = props.skill.artifact.object;
  return object === undefined ? (
    <TaskSkillRowView {...props} summary={NO_SUMMARY} />
  ) : (
    <SourcedTaskSkillRow {...props} object={object} />
  );
}

/** A skill's row once its SKILL.md is read, named as the file names itself. */
function SourcedTaskSkillRow(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly skill: TaskSkillEntry;
  readonly object: ArtifactObjectRef;
}): ReactNode {
  const source = useArtifactObjectTextQuery(props.sessionHostId, {
    epicId: props.epicId,
    sha256: props.object.sha256,
  });
  const text = source.data?.kind === "text" ? source.data.text : null;
  const summary = useMemo(
    () => (text === null ? NO_SUMMARY : skillSummaryOf(text)),
    [text],
  );
  return <TaskSkillRowView {...props} summary={summary} />;
}

/** Until its file is read, or when the file names nothing, a skill shows its folder's name. */
function TaskSkillRowView(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly skill: TaskSkillEntry;
  readonly summary: SkillSummary;
}): ReactNode {
  const { skill } = props;
  const inFront = useInFrontOnCanvas([skill.artifact.id]);
  return (
    <PanelRow
      notice={null}
      subtitleLines="two"
      drag={null}
      testId="task-panel-skill-row"
      nodeId={skill.artifact.id}
      lead={<BookOpen className="size-4" />}
      title={props.summary.title ?? skill.name}
      bold={false}
      subtitle={props.summary.description}
      right={null}
      active={inFront}
      onClick={() => {
        openTaskArtifact(props.epicId, skill.artifact, props.sessionHostId);
      }}
    />
  );
}
