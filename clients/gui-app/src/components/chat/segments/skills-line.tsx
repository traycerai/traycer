import { useState, type ReactNode } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FIND_BLOCK_ATTR } from "@/lib/find-engine/find-blocks";
import { cn } from "@/lib/utils";
import { FindMirror } from "@/markdown/components/find-mirror";
import {
  changedSkills,
  skillsSentence,
  type ChangedSkill,
} from "./changed-skills";
import { ChangedSkillsMenu } from "./changed-skills-menu";
import { countedSkillNames, useKeepDrawnText } from "./skills-line-find";
import type { AgentSkillChange, SkillHome } from "./skill-change-standing";
import {
  skillOpener,
  useSkillChangeStandings,
  useSkillHome,
} from "./use-skill-change-standings";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * Where skills changed in a bot's conversation: one quiet activity row on the
 * bot's side, as its documents and "Messaged" rows are. One sentence behind
 * the skill mark names a single skill, or counts several, each once however
 * often it changed. The row is itself a button, behind its words: it opens the
 * skill it names at its latest change, or a menu of the skills it counts. Its
 * caret says so, on hover and focus as every activity row's does, and always
 * on touch. While something waits that the person may decide, Review stands
 * there in place of the caret and does the same. A decision changes the
 * sentence by itself. The row never wraps: its words shorten instead.
 */
export function SkillsLine(props: {
  /** In order, and all made in one environment. */
  readonly changes: readonly AgentSkillChange[];
  readonly findUnitId: string;
}): ReactNode {
  const home = useSkillHome(props.changes);
  return (
    <SkillsLineAt
      key={home?.environment.environmentId}
      changes={props.changes}
      home={home}
      findUnitId={props.findUnitId}
    />
  );
}

function SkillsLineAt(props: {
  readonly changes: readonly AgentSkillChange[];
  readonly home: SkillHome | null;
  readonly findUnitId: string;
}): ReactNode {
  const { changes, home } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const skills = changedSkills(useSkillChangeStandings(changes, home));
  useKeepDrawnText(changes, skills);
  const counts = skills.length > 1;
  const open = counts ? () => setMenuOpen(true) : skillOpener(home, skills[0]);
  return (
    <div
      data-courier-skill-line=""
      // On touch Review gets a finger-sized hit area, the row's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch Review's taller hit area reaches past the row into the
      // bubble drawn after it, so the row stands above that bubble there.
      className="relative flex w-full justify-start py-0.5 pointer-coarse:z-10"
    >
      {/* What a reader's place holds on to when the row is at the top of the
          view: its own box, with no words, since its words change with a
          decision and as the run grows. */}
      <span aria-hidden className="pointer-events-none absolute inset-0" />
      <div
        data-chat-find-unit={props.findUnitId}
        // A match on a skill the row only counts marks the whole row.
        {...{ [FIND_BLOCK_ATTR]: "skills" }}
        // The mark stays inside the row, which clips what is drawn further out.
        className="group/skills relative flex max-w-full min-w-0 rounded-sm data-find-hit:bg-primary/9 data-[find-hit=active]:bg-primary/16 data-[find-hit=active]:outline-2 data-[find-hit=active]:outline-primary/75"
      >
        {counts ? (
          <SkillsMenuButton
            skills={skills}
            home={home}
            open={menuOpen}
            onOpenChange={setMenuOpen}
          />
        ) : null}
        {counts || open === null ? null : (
          <Button
            type="button"
            variant="muted"
            size="activity-row"
            aria-label={`Open ${skills[0].name}`}
            onClick={open}
            className="absolute inset-0"
          />
        )}
        <SkillsLineWords skills={skills} onOpen={open} />
        <FindMirror text={countedSkillNames(skills)} />
      </div>
    </div>
  );
}

/** The button a row that counts its skills is, behind its words: a menu of them. */
function SkillsMenuButton(props: {
  readonly skills: readonly ChangedSkill[];
  readonly home: SkillHome | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { skills, open, onOpenChange } = props;
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="activity-row"
          aria-label={`Show these ${String(skills.length)} skills`}
          // Opens on a finished click, as every line's press does: a touch
          // that is cancelled or becomes a swipe opens nothing.
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            onOpenChange(!open);
          }}
          className="absolute inset-0"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max max-w-[min(90vw,28rem)] min-w-(--radix-dropdown-menu-trigger-width)"
      >
        <ChangedSkillsMenu skills={skills} home={props.home} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the row says, over the button it is. */
function SkillsLineWords(props: {
  readonly skills: readonly ChangedSkill[];
  readonly onOpen: (() => void) | null;
}): ReactNode {
  const { skills, onOpen } = props;
  const { verb, skills: named, rest } = skillsSentence(skills);
  const namesOne = skills.length === 1;
  return (
    <p
      className={cn(
        // As tall without Review as with it, whose button has a border, so a
        // decision moves nothing.
        "m-0 flex min-h-[calc(1.75rem+2px)] max-w-full min-w-0 items-center gap-x-1 px-1 py-1 text-left text-ui-sm whitespace-nowrap text-muted-foreground",
        onOpen !== null && "pointer-events-none",
      )}
    >
      <span data-find-skip="" className="shrink-0">
        {verb}
      </span>
      <Sparkles className="size-3.5 shrink-0" aria-hidden />
      <span className="flex min-w-0">
        <span
          data-find-skip={namesOne ? undefined : ""}
          className={cn(
            "text-foreground/75",
            namesOne
              ? // A long name gives way before the words after it do.
                "max-w-80 min-w-8 shrink-99 truncate"
              : "shrink-0 underline decoration-foreground/30 underline-offset-2",
          )}
        >
          {named}
        </span>
        <span
          data-find-skip=""
          className="min-w-0 overflow-hidden text-ellipsis whitespace-pre"
        >
          {rest}
        </span>
      </span>
      {onOpen === null ? null : (
        <SkillsLineEnd
          reviewable={skills.some(({ reviewable }) => reviewable)}
          onOpen={onOpen}
        />
      )}
    </p>
  );
}

function SkillsLineEnd(props: {
  readonly reviewable: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  if (!props.reviewable)
    return (
      <ChevronRight
        className="size-3.5 shrink-0 -translate-x-1 opacity-0 transition-[opacity,transform] group-hover/skills:translate-x-0 group-hover/skills:opacity-100 group-has-focus-visible/skills:translate-x-0 group-has-focus-visible/skills:opacity-100 pointer-coarse:translate-x-0 pointer-coarse:opacity-100"
        aria-hidden
      />
    );
  return (
    <>
      <span className="shrink-0" aria-hidden>
        ·
      </span>
      <Button
        type="button"
        variant="plain-link"
        size="inline"
        onClick={props.onOpen}
        className="pointer-events-auto relative shrink-0"
      >
        Review
      </Button>
    </>
  );
}
