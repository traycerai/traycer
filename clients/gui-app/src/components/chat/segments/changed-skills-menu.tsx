import { useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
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

/**
 * The skills a line counts, one entry each, which opens the skill at its
 * latest change. What waits stands first and apart, under a heading that says
 * so, so the word at the end of its entry is what a press does. The entries
 * keep the places the menu opened with, so a decision made meanwhile moves
 * none of them.
 */
export function ChangedSkillsMenu(props: {
  readonly skills: readonly ChangedSkill[];
  readonly home: SkillHome | null;
}): ReactNode {
  const { skills, home } = props;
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
          {waiting.map((skill) => (
            <ChangedSkillItem
              key={skill.skillId}
              skill={skill}
              home={home}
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
          skill={skill}
          home={home}
          underWaiting={false}
        />
      ))}
    </>
  );
}

function ChangedSkillItem(props: {
  readonly skill: ChangedSkill;
  readonly home: SkillHome | null;
  /** It stands under the heading that says it waits. */
  readonly underWaiting: boolean;
}): ReactNode {
  const { skill } = props;
  const open = skillOpener(props.home, skill);
  return (
    <DropdownMenuItem disabled={open === null} onSelect={() => open?.()}>
      <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate pr-6">{skill.name}</span>
      <span
        className={cn(
          "shrink-0 text-ui-xs text-muted-foreground",
          skill.done === "created" &&
            "font-semibold text-success-foreground",
        )}
      >
        {changedSkillTag(skill, props.underWaiting)}
      </span>
      {skill.reviewable ? (
        <span className="shrink-0 text-ui-xs font-medium">Review</span>
      ) : null}
    </DropdownMenuItem>
  );
}
