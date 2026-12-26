import { useState, type ReactNode } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { cn } from "@/lib/utils";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import {
  changedSkills,
  madeChanges,
  NAME_ROOM,
  skillsLineWords,
  type ChangedSkill,
} from "./changed-skills";
import { ChangedSkillsMenu } from "./changed-skills-menu";
import { SkillWorkerLink, WorkerChangesButton } from "./skill-workers";
import { namesOnLine, useKeepDrawnNames } from "./skills-line-find";
import type {
  AcceptedProposal,
  AgentSkillChange,
  SkillChangeStanding,
  SkillHome,
} from "./skill-change-standing";
import { useOpenAfterMenu } from "./use-open-after-menu";
import {
  skillOpener,
  useSkillChangeStandings,
  useSkillHome,
} from "./use-skill-change-standings";
import { workersBehind } from "./worker-skills";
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
 * Where the changes say which workers made them, the sentence starts with
 * them: a single one by name, which opens its chat, or how many, which opens
 * each of their changes, by whom and when.
 *
 * It draws nothing while it has nothing to tell: its only change accepted one
 * that has a line of its own, which says so, or what it decided is still read.
 */
export function SkillsLine(props: {
  /** The line's segment id, which stays as later changes join the line. */
  readonly lineId: string;
  /** In order, and all made in one environment. */
  readonly changes: readonly AgentSkillChange[];
  /**
   * Whether this conversation has, or may be about to have, a line of its own
   * for a change that was accepted, which then says so. `null` where an accept
   * is told where it was made.
   */
  readonly drawsProposal: ((proposal: AcceptedProposal) => boolean) | null;
}): ReactNode {
  const home = useSkillHome(props.changes);
  return (
    <SkillsLineAt
      key={home?.environment.environmentId}
      lineId={props.lineId}
      changes={props.changes}
      drawsProposal={props.drawsProposal}
      home={home}
    />
  );
}

function SkillsLineAt(props: {
  readonly lineId: string;
  readonly changes: readonly AgentSkillChange[];
  readonly drawsProposal: ((proposal: AcceptedProposal) => boolean) | null;
  readonly home: SkillHome | null;
}): ReactNode {
  const { lineId, changes, drawsProposal, home } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const made = madeChanges(
    useSkillChangeStandings(changes, home).filter(
      ({ accepted }) => accepted === null || drawsProposal?.(accepted) !== true,
    ),
  );
  const skills = changedSkills(made);
  const found = namesOnLine(made, skills);
  useKeepDrawnNames(changes, found);
  const find = useCardFind(lineId);
  const findUnitId = chatFindSegmentUnitId(lineId);
  if (made.length === 0) return null;
  const counts = skills.length > 1;
  const byWorkers = workersBehind(made).length > 0;
  const open = counts ? () => setMenuOpen(true) : skillOpener(home, skills[0]);
  return (
    <div
      data-courier-skill-line={byWorkers ? undefined : ""}
      data-worker-skills-line={byWorkers ? "" : undefined}
      // On touch Review gets a finger-sized hit area, the row's height
      // unchanged.
      data-mobile-shell-touch-scope=""
      // On touch Review's taller hit area reaches past the row into the
      // bubble drawn after it, so the row stands above that bubble there.
      className={cn(
        "relative flex w-full flex-col items-start py-0.5 pointer-coarse:z-10",
        // Its time gives way first where the row is narrow.
        byWorkers ? "@container" : null,
      )}
    >
      {/* What a reader's place holds on to when the row is at the top of the
          view: its own box, with no words, since its words change with a
          decision and as the run grows. */}
      <span aria-hidden className="pointer-events-none absolute inset-0" />
      <div
        data-chat-find-unit={found.counts ? undefined : findUnitId}
        className="group/skills relative flex max-w-full min-w-0"
      >
        {counts ? (
          <SkillsMenuButton
            skills={skills}
            made={made}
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
          made={made}
          skills={skills}
          who={
            byWorkers ? (
              <SkillsLineWorkers made={made} namesSkills={counts} home={home} />
            ) : null
          }
          onOpen={open}
          instanceId={findUnitId}
        />
      </div>
      {/* Where a match on a name the row only counts can be read. The menus
          would take the keyboard from the find bar. */}
      {found.counts && find?.forcedOpen === true ? (
        <p
          data-chat-find-unit={findUnitId}
          className="m-0 max-w-full px-1 text-ui-sm text-foreground/75"
        >
          {found.names.join(", ")}
        </p>
      ) : null}
    </div>
  );
}

/** The button a row that counts its skills is, behind its words: a menu of them. */
function SkillsMenuButton(props: {
  readonly skills: readonly ChangedSkill[];
  readonly made: readonly SkillChangeStanding[];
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
          made={props.made}
          home={props.home}
          openAfterMenu={openAfterMenu}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the row says, over the button it is. */
function SkillsLineWords(props: {
  readonly made: readonly SkillChangeStanding[];
  readonly skills: readonly ChangedSkill[];
  /** Who made the changes, where the sentence starts with it, or `null`. */
  readonly who: ReactNode;
  readonly onOpen: (() => void) | null;
  readonly instanceId: string;
}): ReactNode {
  const { made, skills, who, onOpen } = props;
  const { verb, skills: named, rest } = skillsLineWords(made, skills);
  const last = made[made.length - 1].change.by;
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
      {who === null ? null : (
        <>
          <Sparkles className="mr-1 size-3.5 shrink-0" aria-hidden />
          {who}
        </>
      )}
      {/* The names give way before the words between them do. */}
      <span data-find-skip="" className="min-w-0 truncate">
        {verb}
      </span>
      {who === null ? (
        <Sparkles className="size-3.5 shrink-0" aria-hidden />
      ) : null}
      {skills.length === 1 ? (
        // One part of the sentence: what follows the name brings its own space
        // or comma, so it takes the row's gap back.
        <span className="contents">
          <span className={cn("flex", NAME_ROOM)}>
            <span className="max-w-80 min-w-0 truncate text-foreground/75">
              {named}
            </span>
          </span>
          <span
            data-find-skip=""
            className="-ml-1 min-w-0 shrink-9999 overflow-hidden text-ellipsis whitespace-pre"
          >
            {rest}
          </span>
        </span>
      ) : (
        <span data-find-skip="" className="min-w-4 shrink-9999 truncate">
          <span className="text-foreground/75 underline decoration-foreground/30 underline-offset-2">
            {named}
          </span>
          {rest}
        </span>
      )}
      {last === null || skills.length > 1 ? null : (
        <span
          data-find-skip=""
          className="pointer-events-auto relative hidden shrink-0 @lg:inline"
        >
          <ChatMessageTimestamp
            timestamp={last.changedAt}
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

/** Who made the changes: one worker by name, or how many. */
function SkillsLineWorkers(props: {
  readonly made: readonly SkillChangeStanding[];
  readonly namesSkills: boolean;
  readonly home: SkillHome | null;
}): ReactNode {
  const workers = workersBehind(props.made);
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
