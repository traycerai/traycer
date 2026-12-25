import { useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  changedSkillsInOrder,
  changedSkillTag,
  type ChangedSkill,
} from "./changed-skills";
import type { SkillHome } from "./skill-change-standing";
import { SkillWorkerItems } from "./skill-workers";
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
 * keep the places the menu opened with, so a decision made meanwhile moves
 * none of them.
 *
 * Where several workers made the changes, an entry says who changed its skill
 * and opens to both: the skill, and each worker's chat.
 */
export function ChangedSkillsMenu(props: {
  readonly skills: readonly ChangedSkill[];
  readonly byWorkers: readonly WorkerSkillSegment[] | null;
  readonly home: SkillHome | null;
}): ReactNode {
  const { skills, home } = props;
  const byWorkers = props.byWorkers ?? [];
  const severalWorkers = skillWorkersOf(byWorkers).length > 1;
  const entry = (skill: ChangedSkill): ReactNode => {
    const workers = skillWorkersOf(
      byWorkers.filter(
        ({ skillChange }) => skillChange.skillId === skill.skillId,
      ),
    );
    return severalWorkers ? (
      <SkillAndWorkersSubmenu
        key={skill.skillId}
        skill={skill}
        workers={workers}
        home={home}
      />
    ) : (
      <ChangedSkillItem
        key={skill.skillId}
        skill={skill}
        changedAt={workers.at(0)?.changedAt ?? null}
        home={home}
      />
    );
  };
  const [openedWith] = useState(() => changedSkillsInOrder(skills));
  const waitedAtOpen = new Set(
    openedWith
      .filter(({ outcome }) => outcome === "waiting")
      .map(({ skillId }) => skillId),
  );
  const listed = [
    ...openedWith.flatMap(
      ({ skillId }) => skills.find((skill) => skill.skillId === skillId) ?? [],
    ),
    ...skills.filter(
      ({ skillId }) => !openedWith.some((held) => held.skillId === skillId),
    ),
  ];
  const waiting = listed.filter(({ skillId }) => waitedAtOpen.has(skillId));
  const others = listed.filter(({ skillId }) => !waitedAtOpen.has(skillId));
  return (
    <>
      {waiting.length === 0 ? null : (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Waiting for approval</DropdownMenuLabel>
          {waiting.map(entry)}
        </DropdownMenuGroup>
      )}
      {waiting.length === 0 || others.length === 0 ? null : (
        <DropdownMenuSeparator />
      )}
      {others.map(entry)}
    </>
  );
}

function ChangedSkillItem(props: {
  readonly skill: ChangedSkill;
  /** When it last changed, where the menu says so. */
  readonly changedAt: number | null;
  readonly home: SkillHome | null;
}): ReactNode {
  const { skill, changedAt } = props;
  const open = skillOpener(props.home, skill);
  return (
    <DropdownMenuItem disabled={open === null} onSelect={() => open?.()}>
      <ChangedSkillName skill={skill} />
      {changedAt === null ? null : (
        <ChangedAt at={changedAt} instanceId={skill.skillId} />
      )}
      {skill.reviewable ? (
        <span className="shrink-0 text-ui-xs font-medium">Review</span>
      ) : null}
    </DropdownMenuItem>
  );
}

/** A skill and who changed it, which opens to each: a menu's entry can do one thing. */
function SkillAndWorkersSubmenu(props: {
  readonly skill: ChangedSkill;
  readonly workers: readonly SkillWorker[];
  readonly home: SkillHome | null;
}): ReactNode {
  const { skill, workers } = props;
  const open = skillOpener(props.home, skill);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ChangedSkillName skill={skill} />
        {/* Where room is short the worker's name gives way before the skill's. */}
        <span className="min-w-0 shrink-10 truncate text-ui-xs text-muted-foreground">
          {skillWorkersPhrase(workers)}
        </span>
        {workers.length === 1 ? (
          <ChangedAt at={workers[0].changedAt} instanceId={skill.skillId} />
        ) : null}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-max max-w-[min(90vw,28rem)]">
        <DropdownMenuItem disabled={open === null} onSelect={() => open?.()}>
          <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
          {skill.reviewable ? "Review" : "Open skill"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <SkillWorkerItems workers={workers} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** An entry's skill, and on its right what was done to it. */
function ChangedSkillName(props: { readonly skill: ChangedSkill }): ReactNode {
  const { skill } = props;
  return (
    <>
      <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-auto truncate pr-6">{skill.name}</span>
      <span
        className={cn(
          "shrink-0 text-ui-xs text-muted-foreground",
          skill.applied === "created" &&
            "font-semibold text-success-foreground",
        )}
      >
        {changedSkillTag(skill)}
      </span>
    </>
  );
}

function ChangedAt(props: {
  readonly at: number;
  readonly instanceId: string;
}): ReactNode {
  return (
    <span className="shrink-0 text-ui-xs">
      <ChatMessageTimestamp
        timestamp={props.at}
        separated={false}
        instanceId={props.instanceId}
      />
    </span>
  );
}
