import { useState, type ReactNode } from "react";
import { GitBranch, MoreHorizontal } from "lucide-react";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useSkillRepositoryBusy,
  useSkillRepositoryCheck,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import type {
  ListedSkill,
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { FollowedStartSelect } from "./new-skills-start";
import { listRows, sourceKey } from "./skill-list-model";
import {
  isFollowed,
  repositoryNameAmong,
  repositoryNameWithFolder,
  repositoryRead,
  repositoryRef,
  takesPullRequests,
} from "./skill-repository";
import { StopFollowingDialog } from "./stop-following-dialog";

/** The GitHub repositories the environment's skills come from, followed and imported, and how a skill that a followed one adds starts. */
export function RepositorySources(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: SkillList;
  readonly repositories: readonly SkillRepository[];
  /** Shows the skills from these sources in Shared, by the keys of `sourceKey`. */
  readonly onShowSkills: (sources: readonly string[]) => void;
}): ReactNode {
  const { environment, list, repositories } = props;
  const { environmentId } = environment;
  // The one new skills go to counts too, also once Traycer can no longer write there.
  const choosesStart = repositories.some(
    (repository) =>
      takesPullRequests(repository) ||
      repository.sourceId === list.newSkillsIn?.sourceId,
  );
  return (
    <SettingsGroup
      group={SKILLS.definitions.github}
      showTitle
      tone="default"
      dataTestId="skill-sources-github"
      fill={false}
    >
      {repositories.length === 0 ? (
        <SettingsRow
          row={{
            ...SKILLS.definitions.repository,
            label: "No repository yet",
            description:
              "Use Add skill to follow one, or to import some of its skills.",
          }}
          control={null}
        />
      ) : null}
      {repositories.map((repository) => {
        const listed = listRows(environment, list).filter(
          ({ skill }) => skill !== null && isFrom(repository, skill),
        );
        const sources = [
          ...new Set(listed.map((row) => sourceKey(environment, row))),
        ];
        return (
          <RepositoryRow
            key={repository.sourceId}
            environment={environment}
            repository={repository}
            name={repositoryNameAmong(repositories, repository)}
            reviewer={list.reviewer}
            followed={isFollowed(repository, repositories)}
            takesNewSkills={list.newSkillsIn?.sourceId === repository.sourceId}
            skills={list.skills.filter((skill) => isFrom(repository, skill))}
            onShow={
              sources.length === 0 ? null : () => props.onShowSkills(sources)
            }
          />
        );
      })}
      {choosesStart ? (
        <SettingsRow
          row={SKILLS.definitions.followedStart}
          controlSpansLine
          control={
            <FollowedStartSelect
              environmentId={environmentId}
              reviewer={list.reviewer}
              propose={list.followedSkillsPropose}
            />
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

function isFrom({ skills }: SkillRepository, skill: ListedSkill): boolean {
  return skills.some(({ skillId }) => skillId === skill.skillId);
}

function RepositoryRow(props: {
  readonly environment: SkillsPickEnvironment;
  readonly repository: SkillRepository;
  /** What tells it apart from the other rows. */
  readonly name: string;
  readonly reviewer: boolean;
  /** By this row, or by another one beside an earlier import. */
  readonly followed: boolean;
  readonly takesNewSkills: boolean;
  /** Its skills as the environment has them. */
  readonly skills: readonly ListedSkill[];
  /** Shows its skills in Shared; null while none is listed there. */
  readonly onShow: (() => void) | null;
}): ReactNode {
  const { repository } = props;
  // A tag or a commit never changes, so there is nothing to ask of it.
  const actionable = props.reviewer && repository.refKind === "branch";
  return (
    <SettingsRow
      row={{
        ...SKILLS.definitions.repository,
        label: repositoryNameWithFolder(repository),
      }}
      status={
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <GitBranch aria-hidden className="size-3.5 shrink-0" />
          <span className="wrap-anywhere">{repositoryRef(repository)}</span>·
          <span>{repository.follow === null ? "Imported" : "Followed"}</span>·
          {props.onShow === null ? (
            <span>{countWords(repository, props.followed)}</span>
          ) : (
            <Button
              type="button"
              variant="underlined"
              size="inline"
              onClick={props.onShow}
            >
              {countWords(repository, props.followed)}
            </Button>
          )}
          <LastRead repository={repository} />
        </span>
      }
      control={
        actionable ? (
          <RepositoryActions
            environment={props.environment}
            repository={repository}
            name={props.name}
            takesNewSkills={props.takesNewSkills}
            skills={props.skills}
          />
        ) : null
      }
    />
  );
}

/** How many of its skills are here, and of how many for an import that took only some, unless following brings the rest. */
function countWords(
  { skills, skillsHeld }: SkillRepository,
  followed: boolean,
): string {
  const here = skills.length;
  if (here === 0 && skillsHeld === 0) return "No skills yet";
  if (followed || skillsHeld === null || skillsHeld <= here)
    return here === 1 ? "1 skill" : `${String(here)} skills`;
  return `${String(here)} of ${String(skillsHeld)} skills`;
}

/** When it was last checked, or why that failed, and what Traycer may not do there. */
function LastRead(props: { readonly repository: SkillRepository }): ReactNode {
  const { repository } = props;
  const { failure, lastCheckedAt } = repository;
  const read = repositoryRead(repository);
  const now = useSampledNow();
  const why = failure?.message ?? null;
  return (
    <>
      {(read === "read" || read === "some_skipped") &&
      lastCheckedAt !== null ? (
        <>
          ·<span>Checked {checkedWhen(lastCheckedAt, now)}</span>
        </>
      ) : null}
      {read === "no_access" ? (
        <RepositoryMark variant="warning" label="No access" why={why} />
      ) : null}
      {read === "failed" ? (
        <RepositoryMark variant="warning" label="Couldn't check" why={why} />
      ) : null}
      {read === "some_skipped" ? (
        <RepositoryMark
          variant="warning"
          label="Some skills skipped"
          why={why}
        />
      ) : null}
      {repository.follow !== null &&
      read !== "no_access" &&
      !repository.mayPropose ? (
        <RepositoryMark
          variant="muted"
          label="Read only"
          why="Traycer can't open pull requests here."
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

function RepositoryMark(props: {
  readonly variant: "warning" | "muted";
  readonly label: string;
  readonly why: string | null;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.why}
      side="top"
      sideOffset={undefined}
      align="center"
    >
      <Badge variant={props.variant} tabIndex={0}>
        {props.label}
      </Badge>
    </TooltipWrapper>
  );
}

function RepositoryActions(props: {
  readonly environment: SkillsPickEnvironment;
  readonly repository: SkillRepository;
  readonly name: string;
  readonly takesNewSkills: boolean;
  readonly skills: readonly ListedSkill[];
}): ReactNode {
  const { environment, repository, name } = props;
  const { sourceId, follow } = repository;
  const check = useSkillRepositoryCheck(environment.environmentId, {
    sourceId,
    name,
  });
  const busy = useSkillRepositoryBusy(sourceId);
  const [stopping, setStopping] = useState(false);
  const [menuButton, setMenuButton] = useState<HTMLButtonElement | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      {busy ? <MutedAgentSpinner /> : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={setMenuButton}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`More actions for ${name}`}
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={busy} onSelect={() => check.mutate()}>
            Check now
          </DropdownMenuItem>
          {follow === null ? null : (
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => setStopping(true)}
            >
              Stop following…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {stopping ? (
        <StopFollowingDialog
          environment={environment}
          repository={repository}
          name={name}
          takesNewSkills={props.takesNewSkills}
          skills={props.skills}
          openedBy={menuButton}
          onClose={() => setStopping(false)}
        />
      ) : null}
    </span>
  );
}
