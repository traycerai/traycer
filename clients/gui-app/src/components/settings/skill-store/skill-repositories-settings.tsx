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
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import {
  isFollowed,
  repositoryLink,
  repositoryNameAmong,
  repositoryNameWithFolder,
  repositoryRead,
  repositoryRef,
} from "./skill-repository";
import { StopFollowingDialog } from "./stop-following-dialog";

/** The repositories the environment's skills come from, followed and imported. */
export function SkillRepositoriesSettings(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly repositories: readonly SkillRepository[];
  /** Null while the person may not add a skill. */
  readonly onImportMore: ((repositoryLink: string) => void) | null;
}): ReactNode {
  const { list, onImportMore } = props;
  return (
    <SettingsGroup
      group={SKILLS.definitions.repositories}
      showTitle
      tone="default"
      dataTestId="skills-settings-repositories"
      fill={false}
    >
      {props.repositories.map((repository) => (
        <RepositoryRow
          key={repository.sourceId}
          environmentId={props.environmentId}
          repository={repository}
          name={repositoryNameAmong(props.repositories, repository)}
          reviewer={list.reviewer}
          followed={isFollowed(repository, props.repositories)}
          takesNewSkills={list.newSkillsIn?.sourceId === repository.sourceId}
          onImportMore={
            onImportMore === null
              ? null
              : () => onImportMore(repositoryLink(repository))
          }
        />
      ))}
    </SettingsGroup>
  );
}

function RepositoryRow(props: {
  readonly environmentId: string;
  readonly repository: SkillRepository;
  /** What tells it apart from the other rows. */
  readonly name: string;
  readonly reviewer: boolean;
  /** By this row, or by another one beside an earlier import. */
  readonly followed: boolean;
  readonly takesNewSkills: boolean;
  readonly onImportMore: (() => void) | null;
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
          <SkillCount
            repository={repository}
            followed={props.followed}
            onImportMore={props.onImportMore}
          />
          <LastRead repository={repository} />
        </span>
      }
      control={
        actionable ? (
          <RepositoryActions
            environmentId={props.environmentId}
            repository={repository}
            name={props.name}
            takesNewSkills={props.takesNewSkills}
          />
        ) : null
      }
    />
  );
}

/** How many of its skills are here and, for an import that took only some, the way to the rest, unless following brings them. */
function SkillCount(props: {
  readonly repository: SkillRepository;
  readonly followed: boolean;
  readonly onImportMore: (() => void) | null;
}): ReactNode {
  const { skills, skillsHeld } = props.repository;
  const here = skills.length;
  if (here === 0 && skillsHeld === 0) return <span>No skills yet</span>;
  if (props.followed || skillsHeld === null || skillsHeld <= here)
    return <span>{here === 1 ? "1 skill" : `${String(here)} skills`}</span>;
  const some = `${String(here)} of ${String(skillsHeld)} skills`;
  return props.onImportMore === null ? (
    <span>{some}</span>
  ) : (
    <Button
      type="button"
      variant="link"
      size="inline"
      onClick={props.onImportMore}
    >
      {some}
    </Button>
  );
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
  readonly environmentId: string;
  readonly repository: SkillRepository;
  readonly name: string;
  readonly takesNewSkills: boolean;
}): ReactNode {
  const { environmentId, repository, name } = props;
  const { sourceId, follow } = repository;
  const check = useSkillRepositoryCheck(environmentId, { sourceId, name });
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
              Stop following
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {stopping ? (
        <StopFollowingDialog
          environmentId={environmentId}
          repository={repository}
          name={name}
          takesNewSkills={props.takesNewSkills}
          openedBy={menuButton}
          onClose={() => setStopping(false)}
        />
      ) : null}
    </span>
  );
}
