import { useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  changedSkillsInOrder,
  changedSkillTag,
  type ChangedSkill,
} from "./changed-skills";
import type { SkillHome } from "./skill-change-standing";
import { skillOpener } from "./use-skill-change-standings";
import {
  skillWorkersOf,
  skillWorkersPhrase,
  type SkillWorker,
  type WorkerSkillSegment,
} from "./worker-skills";

/**
 * The skills a line counts, one entry each, which opens the skill at its
 * latest change. What waits stands first and apart, under a heading that says
 * so, so the word at the end of its entry is what a press does. The entries
 * keep the places the menu opened with, and a skill that comes meanwhile takes
 * the last, so nothing moves under the pointer. An entry of changes workers made also says who and when.
 */
export function ChangedSkillsMenu(props: {
  readonly skills: readonly ChangedSkill[];
  /** The workers' changes the skills are of, or `null` for the bot's own. */
  readonly byWorkers: readonly WorkerSkillSegment[] | null;
  readonly home: SkillHome | null;
  readonly openAfterMenu: (open: () => void) => void;
}): ReactNode {
  const { skills, home } = props;
  const byWorkers = props.byWorkers ?? [];
  // The row names its only worker itself.
  const namesWorkers = skillWorkersOf(byWorkers).length > 1;
  const [openedWith] = useState(() => changedSkillsInOrder(skills));
  const [places, setPlaces] = useState(() =>
    openedWith.map(({ skillId }) => skillId),
  );
  // `skills` has the newest first, and the newest goes last here.
  const arrived = skills
    .map(({ skillId }) => skillId)
    .filter((skillId) => !places.includes(skillId))
    .toReversed();
  if (arrived.length > 0) setPlaces([...places, ...arrived]);
  const listed = places.flatMap(
    (skillId) => skills.find((skill) => skill.skillId === skillId) ?? [],
  );
  const waitedAtOpen = new Set(
    openedWith
      .filter(({ outcome }) => outcome === "waiting")
      .map(({ skillId }) => skillId),
  );
  const waiting = listed.filter(({ skillId }) => waitedAtOpen.has(skillId));
  const others = listed.filter(({ skillId }) => !waitedAtOpen.has(skillId));
  const entryOf = (skill: ChangedSkill) => ({
    skill,
    workers: skillWorkersOf(
      byWorkers.filter(
        ({ skillChange }) => skillChange.skillId === skill.skillId,
      ),
    ),
    namesWorkers,
    home,
    openAfterMenu: props.openAfterMenu,
  });
  return (
    <>
      {waiting.length === 0 ? null : (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Waiting for approval</DropdownMenuLabel>
          {waiting.map((skill) => (
            <ChangedSkillItem
              key={skill.skillId}
              {...entryOf(skill)}
              underWaiting
            />
          ))}
        </DropdownMenuGroup>
      )}
      {waiting.length === 0 || others.length === 0 ? null : (
        <DropdownMenuSeparator />
      )}
      {others.map((skill) => (
        <ChangedSkillItem
          key={skill.skillId}
          {...entryOf(skill)}
          underWaiting={false}
        />
      ))}
    </>
  );
}

function ChangedSkillItem(props: {
  readonly skill: ChangedSkill;
  /** Who changed it, none for the bot itself. */
  readonly workers: readonly SkillWorker[];
  readonly namesWorkers: boolean;
  readonly home: SkillHome | null;
  readonly openAfterMenu: (open: () => void) => void;
  /** It stands under the heading that says it waits. */
  readonly underWaiting: boolean;
}): ReactNode {
  const { skill, workers, namesWorkers } = props;
  const open = skillOpener(props.home, skill);
  return (
    <DropdownMenuItem
      disabled={open === null}
      onSelect={() => {
        if (open !== null) props.openAfterMenu(open);
      }}
    >
      <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-auto truncate pr-6">{skill.name}</span>
      <span
        className={cn(
          "shrink-0 text-ui-xs text-muted-foreground",
          skill.done === "created" && "font-semibold text-success-foreground",
        )}
      >
        {changedSkillTag(skill, props.underWaiting)}
      </span>
      {workers.length === 0 ? null : (
        // Where room is short the worker's name gives way before the skill's.
        // The time brings its own " · ", whose spaces a flex row would drop.
        <span className="flex min-w-0 shrink-10 text-ui-xs whitespace-pre text-muted-foreground">
          {namesWorkers ? (
            <span className="min-w-0 truncate">
              {skillWorkersPhrase(workers)}
            </span>
          ) : null}
          {workers.length === 1 ? (
            <ChatMessageTimestamp
              timestamp={workers[0].changedAt}
              separated={namesWorkers}
              instanceId={skill.skillId}
            />
          ) : null}
        </span>
      )}
      {skill.reviewable ? (
        <span className="shrink-0 text-ui-xs font-medium">Review</span>
      ) : null}
    </DropdownMenuItem>
  );
}
