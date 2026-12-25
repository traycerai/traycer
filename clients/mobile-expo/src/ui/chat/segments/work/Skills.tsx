import { memo, useMemo } from "react";
import {
  changedSkills,
  changedSkillsInOrder,
  changedSkillTag,
  madeChanges,
  skillsLineWords,
  type ChangedSkill,
} from "@/components/chat/segments/changed-skills";
import type {
  AgentSkillChange,
  SkillChangeStanding,
} from "@/components/chat/segments/skill-change-standing";
import {
  shortWorkerName,
  skillWorkersPhrase,
  type WorkerSkillSegment,
  workersBehind,
  workerSkillChanges,
} from "@/components/chat/segments/worker-skills";
import { formatMessageTime } from "@/lib/relative-time";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { AppText } from "../../../parts";
import { SkillStandings } from "../../../tools/skills/Standings";
import { useTranscript } from "../context";
import { Heading, Line, Rail } from "./parts";
import { usePeer } from "./peer";
import { useOpen } from "./store";

const SYMBOL = "sparkles";

type OpenerOf = (
  skill: Pick<ChangedSkill, "skillId" | "opens">,
) => (() => void) | null;

/** A skill the agent itself changed. */
export function SkillLine({
  id,
  change,
}: {
  id: string;
  change: ToolCallSkillChange;
}) {
  const changes = useMemo(
    () => [{ ...change, settles: false, by: null }],
    [change],
  );
  return <ChangedSkills id={id} changes={changes} />;
}

/** The skills a run of the chat's workers changed, as one sentence. */
export const WorkerSkills = memo(function WorkerSkills({
  id,
  segments,
}: {
  id: string;
  segments: readonly WorkerSkillSegment[];
}) {
  const changes = useMemo(() => workerSkillChanges(segments), [segments]);
  return <ChangedSkills id={id} changes={changes} />;
});

function ChangedSkills({
  id,
  changes,
}: {
  id: string;
  changes: readonly AgentSkillChange[];
}) {
  const { computer } = useTranscript();
  return (
    <SkillStandings computer={computer} changes={changes}>
      {(standings, openerOf) => (
        <SkillsRow id={id} made={madeChanges(standings)} openerOf={openerOf} />
      )}
    </SkillStandings>
  );
}

function SkillsRow({
  id,
  made,
  openerOf,
}: {
  id: string;
  made: readonly SkillChangeStanding[];
  openerOf: OpenerOf;
}) {
  const [open, toggle] = useOpen(id);
  const skills = changedSkills(made);
  const workers = workersBehind(made);
  const only = workers.length === 1 ? workers[0].worker : null;
  const worker = usePeer(only?.deleted === false ? only.chatId : null, null);
  const { verb, skills: named, rest } = skillsLineWords(made, skills);
  const who = workers.length === 0 ? "" : `${skillWorkersPhrase(workers)} `;
  const several = skills.length > 1 || workers.length > 1;
  const opener = several ? toggle : openerOf(skills[0]);
  const { open: goToWorker } = worker;
  return (
    <Line
      quiet
      symbol={SYMBOL}
      title={`${who}${verb} ${named}${rest}`}
      figures={skills.some(({ reviewable }) => reviewable) ? <Review /> : null}
      open={several ? open : null}
      onPress={opener ?? undefined}
      door={
        goToWorker === null
          ? undefined
          : { label: "Open agent", onPress: () => goToWorker(null) }
      }
    >
      <Rail>
        {skills.length > 1 ? (
          <SkillList skills={skills} openerOf={openerOf} />
        ) : null}
        {workers.length > 1 ? (
          <WorkerChanges
            made={made}
            namesSkills={skills.length > 1}
            openerOf={openerOf}
          />
        ) : null}
      </Rail>
    </Line>
  );
}

function Review() {
  return (
    <AppText kind="footnote" weight="600">
      Review
    </AppText>
  );
}

function SkillList({
  skills,
  openerOf,
}: {
  skills: readonly ChangedSkill[];
  openerOf: OpenerOf;
}) {
  const ordered = changedSkillsInOrder(skills);
  const waiting = ordered.filter(({ outcome }) => outcome === "waiting");
  const others = ordered.filter(({ outcome }) => outcome !== "waiting");
  const rowOf = (skill: ChangedSkill, underWaiting: boolean) => (
    <Line
      key={skill.skillId}
      symbol={SYMBOL}
      title={skill.name}
      figures={
        <>
          <AppText
            kind="footnote"
            tone={skill.done === "created" ? "success" : "muted"}
          >
            {changedSkillTag(skill, underWaiting)}
          </AppText>
          {skill.reviewable ? <Review /> : null}
        </>
      }
      onPress={openerOf(skill) ?? undefined}
    />
  );
  return (
    <>
      {waiting.length === 0 ? null : <Heading>Waiting for approval</Heading>}
      {waiting.map((skill) => rowOf(skill, true))}
      {others.map((skill) => rowOf(skill, false))}
    </>
  );
}

/** Every change with who made it and when, in the order they were made. */
function WorkerChanges({
  made,
  namesSkills,
  openerOf,
}: {
  made: readonly SkillChangeStanding[];
  /** The row only counts the skills, so each change says which it is of. */
  namesSkills: boolean;
  openerOf: OpenerOf;
}) {
  const now = Date.now();
  return (
    <>
      <Heading>Changes</Heading>
      {made.map((standing) => {
        const { by, skillId, version } = standing.change;
        return by === null ? null : (
          <Line
            key={version}
            symbol="person.2"
            title={shortWorkerName(by.worker.name)}
            detail={namesSkills ? standing.name : null}
            figures={
              <AppText kind="footnote" tone="muted">
                {formatMessageTime(by.changedAt, now)}
              </AppText>
            }
            onPress={openerOf({ skillId, opens: standing.opens }) ?? undefined}
          />
        );
      })}
    </>
  );
}
