import { useState, type ReactNode } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FIND_BLOCK_ATTR } from "@/lib/find-engine/find-blocks";
import { cn } from "@/lib/utils";
import { FindMirror } from "@/markdown/components/find-mirror";
import { changedSkills, type ChangedSkill } from "./changed-skills";
import { ChangedSkillsMenu } from "./changed-skills-menu";
import { SkillWorkerLink, WorkerChangesButton } from "./skill-workers";
import {
  countedNames,
  skillsLineWords,
  useKeepDrawnText,
} from "./skills-line-find";
import type { SkillChangeStanding, SkillHome } from "./skill-change-standing";
import { useOpenAfterMenu } from "./use-open-after-menu";
import {
  skillOpener,
  useSkillChangeStandings,
  useSkillHome,
} from "./use-skill-change-standings";
import {
  skillWorkersOf,
  type SkillsRun,
  type WorkerSkillSegment,
} from "./worker-skills";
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
 *
 * Where the run says which workers made it, the sentence starts with them: a
 * single one by name, which opens its chat, or how many, which opens each of
 * their changes, by whom and when.
 */
export function SkillsLine(props: {
  readonly run: SkillsRun;
  readonly findUnitId: string;
}): ReactNode {
  const home = useSkillHome(props.run.changes);
  return (
    <SkillsLineAt
      key={home?.environment.environmentId}
      run={props.run}
      home={home}
      findUnitId={props.findUnitId}
    />
  );
}

function SkillsLineAt(props: {
  readonly run: SkillsRun;
  readonly home: SkillHome | null;
  readonly findUnitId: string;
}): ReactNode {
  const { run, home } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const standings = useSkillChangeStandings(run.changes, home);
  const skills = changedSkills(standings);
  useKeepDrawnText(run, skills);
  const counts = skills.length > 1;
  const names = countedNames(run, skills);
  const open = counts ? () => setMenuOpen(true) : skillOpener(home, skills[0]);
  return (
    <div
      data-courier-skill-line={run.byWorkers === null ? "" : undefined}
      data-worker-skills-line={run.byWorkers === null ? undefined : ""}
      // On touch Review gets a finger-sized hit area, the row's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch Review's taller hit area reaches past the row into the
      // bubble drawn after it, so the row stands above that bubble there.
      className={cn(
        "relative flex w-full justify-start py-0.5 pointer-coarse:z-10",
        // Its time gives way first where the row is narrow.
        run.byWorkers !== null && "@container",
      )}
    >
      {/* What a reader's place holds on to when the row is at the top of the
          view: its own box, with no words, since its words change with a
          decision and as the run grows. */}
      <span aria-hidden className="pointer-events-none absolute inset-0" />
      <div
        data-chat-find-unit={props.findUnitId}
        // A match on a name the row only counts marks the whole row.
        {...{ [FIND_BLOCK_ATTR]: "skills" }}
        // The mark stays inside the row, which clips what is drawn further out.
        className="group/skills relative flex max-w-full min-w-0 rounded-sm data-find-hit:bg-primary/9 data-[find-hit=active]:bg-primary/16 data-[find-hit=active]:outline-2 data-[find-hit=active]:outline-primary/75"
      >
        {counts ? (
          <SkillsMenuButton
            skills={skills}
            byWorkers={run.byWorkers}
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
        <SkillsLineWords
          run={run}
          standings={standings}
          skills={skills}
          home={home}
          onOpen={open}
          instanceId={props.findUnitId}
        />
        <FindMirror text={names} />
      </div>
    </div>
  );
}

/** The button a row that counts its skills is, behind its words: a menu of them. */
function SkillsMenuButton(props: {
  readonly skills: readonly ChangedSkill[];
  readonly byWorkers: readonly WorkerSkillSegment[] | null;
  readonly home: SkillHome | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { skills, open, onOpenChange } = props;
  const { triggerRef, openAfterMenu, onCloseAutoFocus } = useOpenAfterMenu();
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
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
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-max max-w-[min(90vw,36rem)] min-w-(--radix-dropdown-menu-trigger-width)"
      >
        <ChangedSkillsMenu
          skills={skills}
          byWorkers={props.byWorkers}
          home={props.home}
          openAfterMenu={openAfterMenu}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the row says, over the button it is. */
function SkillsLineWords(props: {
  readonly run: SkillsRun;
  readonly standings: readonly SkillChangeStanding[];
  readonly skills: readonly ChangedSkill[];
  readonly home: SkillHome | null;
  readonly onOpen: (() => void) | null;
  readonly instanceId: string;
}): ReactNode {
  const { run, skills, onOpen } = props;
  const { verb, skills: named, rest } = skillsLineWords(run, skills);
  return (
    <p
      className={cn(
        // As tall without Review as with it, whose button has a border, so a
        // decision moves nothing.
        "m-0 flex min-h-[calc(1.75rem+2px)] max-w-full min-w-0 items-center gap-x-1 px-1 py-1 text-left text-ui-sm whitespace-nowrap text-muted-foreground",
        onOpen !== null && "pointer-events-none",
      )}
    >
      {/* The mark leads a sentence that starts with who did it, and otherwise
          stands with what the sentence is about. */}
      {run.byWorkers === null ? null : (
        <>
          <Sparkles className="mr-1 size-3.5 shrink-0" aria-hidden />
          <SkillsLineWorkers
            byWorkers={run.byWorkers}
            standings={props.standings}
            namesSkills={skills.length > 1}
            home={props.home}
          />
        </>
      )}
      {/* The names give way before the words between them do. */}
      <span className="min-w-0 truncate">{verb}</span>
      {run.byWorkers === null ? (
        <Sparkles className="size-3.5 shrink-0" aria-hidden />
      ) : null}
      {skills.length === 1 ? (
        <span className="flex min-w-8 shrink-9999">
          {/* A long name gives way before the words after it do. */}
          <span className="max-w-80 min-w-8 shrink-99 truncate text-foreground/75">
            {named}
          </span>
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
            {rest}
          </span>
        </span>
      ) : (
        <span className="min-w-4 shrink-9999 truncate">
          <span className="text-foreground/75 underline decoration-foreground/30 underline-offset-2">
            {named}
          </span>
          {rest}
        </span>
      )}
      {run.byWorkers === null || skills.length > 1 ? null : (
        <span
          data-find-skip=""
          className="pointer-events-auto relative hidden shrink-0 @lg:inline"
        >
          <ChatMessageTimestamp
            timestamp={run.byWorkers[run.byWorkers.length - 1].startedAt}
            separated
            instanceId={props.instanceId}
          />
        </span>
      )}
      {onOpen === null ? null : (
        <SkillsLineEnd
          reviewable={skills.some(({ reviewable }) => reviewable)}
          onOpen={onOpen}
        />
      )}
    </p>
  );
}

/** Who made the changes, at the start of the sentence. */
function SkillsLineWorkers(props: {
  readonly byWorkers: readonly WorkerSkillSegment[];
  /** Where each of those changes stands. */
  readonly standings: readonly SkillChangeStanding[];
  /** The row only counts the skills, so its list of changes names them. */
  readonly namesSkills: boolean;
  readonly home: SkillHome | null;
}): ReactNode {
  const workers = skillWorkersOf(props.byWorkers);
  return workers.length === 1 ? (
    <SkillWorkerLink worker={workers[0].worker} />
  ) : (
    <WorkerChangesButton {...props} />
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
