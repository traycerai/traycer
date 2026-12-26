import { useEffect, useId, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useLaterRepositorySkillsAppliesToChange,
  useLaterRepositorySkillsChange,
  useSkillRepositoryBusy,
  useSkillRepositoryCheck,
  type LaterSkillsStart,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import {
  appliesToOf,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type {
  NewSkillsIn,
  SkillRepository,
  SkillRepositoryChecked,
} from "@/lib/skill-store/skill-store-answers";
import { WHO_GETS_IT } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { AdminOnly } from "./admin-only";
import { NewSkillAppliesTo } from "./applies-to-panel";
import { ChoiceSelect, type Choice } from "./choice-select";
import { NewSkillsFolderDialog } from "./new-skills-folder-dialog";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import type { ListRow } from "./skill-list-model";
import {
  followedRepository,
  repositoryNameAmong,
  repositoryRead,
  takesPullRequests,
} from "./skill-repository";
import { followedStarts, LATER_SKILLS_ON_OR_OFF } from "./skill-starts";
import { skillCount } from "./skill-count";
import {
  Fact,
  FactForNow,
  SkillsFrom,
  SourceMark,
  SourceRow,
} from "./source-row";
import { StopFollowingDialog } from "./stop-following-dialog";

/** What a check found stands long enough to read it and to press the count beside it. */
const ANSWER_STANDS_MS = 12_000;

/** One GitHub repository the environment's skills come from, followed or imported from. */
export function RepositoryRow(props: {
  readonly rowIndex: number;
  readonly environment: SkillsPickEnvironment;
  readonly repository: SkillRepository;
  /** All of the environment's, among which its name tells it apart. */
  readonly repositories: readonly SkillRepository[];
  readonly reviewer: boolean;
  /** Where agents' new skills go as pull requests; null while they are made here. */
  readonly newSkillsIn: NewSkillsIn | null;
  /** Its skills, as Shared lists them. */
  readonly rows: readonly ListRow[];
  readonly onShow: () => void;
}): ReactNode {
  const { environment, repository, reviewer, rows, newSkillsIn } = props;
  const { sourceId, follow } = repository;
  const { environmentId } = environment;
  const name = repositoryNameAmong(props.repositories, repository);
  const check = useSkillRepositoryCheck(environmentId, { sourceId, name });
  const busy = useSkillRepositoryBusy(sourceId);
  const start = useLaterRepositorySkillsChange(environmentId, sourceId);
  const appliesTo = useLaterRepositorySkillsAppliesToChange(
    environmentId,
    sourceId,
  );
  const { isSuccess, reset } = check;
  useEffect(() => {
    if (!isSuccess) return undefined;
    const gone = setTimeout(reset, ANSWER_STANDS_MS);
    return () => clearTimeout(gone);
  }, [isSuccess, reset]);
  return (
    <SourceRow
      rowIndex={props.rowIndex}
      mark={{ kind: "repository" }}
      name={name}
      facts={
        <>
          {follow === null ? null : <Fact>Following</Fact>}
          <SkillsFrom
            rows={rows}
            words={skillsWords(
              repository,
              rows.length,
              followedRepository(repository, props.repositories) !== null,
            )}
            onShow={props.onShow}
          />
          <WhatIsWrong repository={repository} />
          <FactForNow words={checkWords(check.isPending, check.data)} />
        </>
      }
      newSkills={
        follow === null ? (
          "New skills don't arrive by themselves."
        ) : (
          <LaterSkills
            environment={environment}
            name={name}
            mayPropose={repository.mayPropose}
            reviewer={reviewer}
            start={start.isPending ? start.variables : laterStart(follow)}
            onStart={start.mutate}
            appliesTo={
              appliesTo.isPending
                ? appliesTo.variables
                : appliesToOf(follow.places)
            }
            onAppliesTo={appliesTo.mutate}
          />
        )
      }
      end={
        // A tag or a commit never changes, so there is nothing to ask of it.
        repository.refKind === "pinned" ? null : (
          <RepositoryMenu
            environment={environment}
            repository={repository}
            name={name}
            reviewer={reviewer}
            newSkillsIn={
              newSkillsIn?.sourceId === sourceId ? newSkillsIn : null
            }
            busy={busy}
            saving={start.isPending || appliesTo.isPending}
            onCheck={() => check.mutate()}
          />
        )
      }
    />
  );
}

function laterStart({
  laterOn,
  agentsPropose,
}: NonNullable<SkillRepository["follow"]>): LaterSkillsStart {
  if (!laterOn) return "off";
  return agentsPropose ? "auto_update_proposing" : "auto_update";
}

/** How many of its skills are here, and of how many for an import that took only some, unless following brings the rest. */
function skillsWords(
  { follow, skillsHeld }: SkillRepository,
  here: number,
  followed: boolean,
): string {
  if (follow !== null) return here === 0 ? "No skills yet" : skillCount(here);
  return followed || skillsHeld === null || skillsHeld <= here
    ? `${skillCount(here)} imported`
    : `${String(here)} of ${skillCount(skillsHeld)} imported`;
}

/** That a check is on its way, or what it brought: more shortly where that is several things. */
function checkWords(
  checking: boolean,
  checked: SkillRepositoryChecked | undefined,
): string | null {
  if (checking) return "Checking…";
  if (checked === undefined) return null;
  const { added, updated, removed, waiting } = checked;
  const came = [
    { count: added, what: "new skill", then: "added" },
    { count: updated, what: "update", then: "applied" },
    { count: removed, what: "skill", then: "deleted" },
    { count: waiting, what: "update", then: "to approve" },
  ].filter(({ count }) => count > 0);
  if (came.length === 0) return "Nothing new";
  if (came.length > 1)
    return came.map(({ count, then }) => `${String(count)} ${then}`).join(", ");
  const [{ count, what, then }] = came;
  return `${String(count)} ${what}${count === 1 ? "" : "s"} ${then}`;
}

/** Why its last check failed, or what it could not take. */
function WhatIsWrong(props: {
  readonly repository: SkillRepository;
}): ReactNode {
  const { repository } = props;
  const why = repository.failure?.message ?? null;
  switch (repositoryRead(repository)) {
    case "read":
      return null;
    case "no_access":
      return <SourceMark label="No access" why={why} />;
    case "failed":
      return <SourceMark label="Couldn't check" why={why} />;
    case "some_skipped":
      return <SourceMark label="Some skills skipped" why={why} />;
  }
}

/** What becomes of a skill that the followed repository adds later, and who gets it. */
function LaterSkills(props: {
  readonly environment: SkillsPickEnvironment;
  readonly name: string;
  readonly mayPropose: boolean;
  readonly reviewer: boolean;
  readonly start: LaterSkillsStart;
  readonly onStart: (start: LaterSkillsStart) => void;
  readonly appliesTo: AppliesTo;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
}): ReactNode {
  const { name, start } = props;
  const locked = props.reviewer ? null : LOCK_TOOLTIP_MEMBER;
  const whoId = useId();
  const [, off] = LATER_SKILLS_ON_OR_OFF;
  const starts: readonly Choice<LaterSkillsStart>[] = [
    ...followedStarts(name, props.mayPropose, {
      auto_update: "Used at once, and always as on GitHub.",
      auto_update_proposing:
        "The same, and agents can suggest changes as pull requests.",
    }),
    off,
  ];
  return (
    <>
      {start === "off" ? "New skills stay " : "New skills start as "}
      <ChoiceSelect
        look="word"
        label={`What becomes of new skills from ${name}`}
        value={start}
        choices={starts}
        locked={locked}
        disabled={false}
        onPick={props.onStart}
      />
      {start === "off" ? null : (
        <>
          {" and reach "}
          <span id={whoId} hidden>
            {WHO_GETS_IT}, new skills from {name}
          </span>
          <NewSkillAppliesTo
            look="word"
            environment={props.environment}
            labelledBy={whoId}
            appliesTo={props.appliesTo}
            disabled={false}
            unavailable={locked}
            onApply={props.onAppliesTo}
          />
        </>
      )}
    </>
  );
}

function RepositoryMenu(props: {
  readonly environment: SkillsPickEnvironment;
  readonly repository: SkillRepository;
  readonly name: string;
  readonly reviewer: boolean;
  /** Null while agents' new skills don't go here. */
  readonly newSkillsIn: NewSkillsIn | null;
  /** A check or a stop is on its way. */
  readonly busy: boolean;
  /** So is a change of how its new skills start. */
  readonly saving: boolean;
  readonly onCheck: () => void;
}): ReactNode {
  const { environment, repository, name, newSkillsIn, busy } = props;
  const { lastCheckedAt } = repository;
  const [asks, setAsks] = useState<"folder" | "stop" | null>(null);
  const [menuButton, setMenuButton] = useState<HTMLButtonElement | null>(null);
  const now = useSampledNow();
  return (
    <>
      <DropdownMenu>
        <AdminOnly reviewer={props.reviewer}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={setMenuButton}
              type="button"
              variant="muted"
              size="icon-sm"
              disabled={!props.reviewer}
              aria-label={`More for ${name}`}
            >
              {busy || props.saving ? (
                <MutedAgentSpinner />
              ) : (
                <MoreHorizontal aria-hidden />
              )}
            </Button>
          </DropdownMenuTrigger>
        </AdminOnly>
        <DropdownMenuContent align="end" className="w-max min-w-40">
          <DropdownMenuItem disabled={busy} onSelect={props.onCheck}>
            <span className="flex flex-col">
              Check now
              {lastCheckedAt === null ? null : (
                <span className="text-ui-xs text-muted-foreground">
                  Last checked {checkedWhen(lastCheckedAt, now)}
                </span>
              )}
            </span>
          </DropdownMenuItem>
          {newSkillsIn === null || !takesPullRequests(repository) ? null : (
            <DropdownMenuItem onSelect={() => setAsks("folder")}>
              Folder for new skills…
            </DropdownMenuItem>
          )}
          {repository.follow === null ? null : (
            <DropdownMenuItem disabled={busy} onSelect={() => setAsks("stop")}>
              Stop following…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {asks === "folder" && newSkillsIn !== null ? (
        <NewSkillsFolderDialog
          environmentId={environment.environmentId}
          repository={repository}
          chosenFolder={newSkillsIn.folder}
          openedBy={menuButton}
          onClose={() => setAsks(null)}
        />
      ) : null}
      {asks === "stop" ? (
        <StopFollowingDialog
          environmentId={environment.environmentId}
          repository={repository}
          name={name}
          takesNewSkills={newSkillsIn !== null}
          openedBy={menuButton}
          onClose={() => setAsks(null)}
        />
      ) : null}
    </>
  );
}

/** How long ago, inside a sentence: a date keeps its capital. */
function checkedWhen(checkedAt: number, now: number): string {
  const when = formatRelativeTimestamp(checkedAt, now);
  return when === "Just now" || when === "Yesterday"
    ? when.toLowerCase()
    : when;
}
