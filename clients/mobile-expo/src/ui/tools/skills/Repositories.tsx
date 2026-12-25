import { useState } from "react";
import { Linking } from "react-native";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import {
  isFollowed,
  repositoryLink,
  repositoryNameAmong,
  repositoryNameWithFolder,
  repositoryRead,
  repositoryRef,
} from "@/components/settings/skill-store/skill-repository";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import {
  useSkillRepositoryBusy,
  useSkillRepositoryCheck,
  useSkillRepositoryStop,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import { useSkillRepositoriesQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import type {
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsOfStopped } from "@/lib/skill-store/skill-store-call";
import { PrimaryButton } from "../../parts";
import { Group, Note, Page, Row } from "../../settings/controls";
import { AddSkill } from "./AddSkill";
import { useLeaveWhenGone } from "./leave";
import { useKeptFresh, useSkillLists } from "./lists";
import { useSkillEnvironment, useSkillPages } from "./scope";

/** The repositories the environment's skills come from, followed and imported. */
export function Repositories({
  list,
  repositories,
}: {
  list: SkillList;
  repositories: readonly SkillRepository[];
}) {
  return (
    <Group title={SKILLS.definitions.repositories.label}>
      {repositories.map((repository) => (
        <RepositoryRow
          key={repository.sourceId}
          list={list}
          repository={repository}
          repositories={repositories}
        />
      ))}
    </Group>
  );
}

function skillCount(
  { skills, skillsHeld }: SkillRepository,
  followed: boolean,
): { readonly text: string; readonly more: boolean } {
  const here = skills.length;
  if (here === 0 && skillsHeld === 0)
    return { text: "No skills yet", more: false };
  if (followed || skillsHeld === null || skillsHeld <= here)
    return { text: here === 1 ? "1 skill" : `${here} skills`, more: false };
  return { text: `${here} of ${skillsHeld} skills`, more: true };
}

const TROUBLE = {
  no_access: "No access",
  failed: "Couldn't check",
  some_skipped: "Some skills skipped",
} as const;

/** What the last check found, with why under it. */
function troubleOf(repository: SkillRepository) {
  const read = repositoryRead(repository);
  if (read !== "read")
    return {
      label: TROUBLE[read],
      why: repository.failure?.message ?? undefined,
    };
  return null;
}

/** How long ago, inside a sentence: a date keeps its capital. */
function checkedWhen(checkedAt: number, now: number): string {
  const when = formatRelativeTimestamp(checkedAt, now);
  return when === "Just now" || when === "Yesterday"
    ? when.toLowerCase()
    : when;
}

function readOnly(repository: SkillRepository): boolean {
  return (
    repository.follow !== null &&
    repositoryRead(repository) !== "no_access" &&
    !repository.mayPropose
  );
}

function RepositoryRow({
  list,
  repository,
  repositories,
}: {
  list: SkillList;
  repository: SkillRepository;
  repositories: readonly SkillRepository[];
}) {
  const pages = useSkillPages();
  const now = useSampledNow();
  const busy = useSkillRepositoryBusy(repository.sourceId);
  const read = repositoryRead(repository);
  const { lastCheckedAt } = repository;
  const name = repositoryNameWithFolder(repository);
  return (
    <Row
      label={name}
      symbol="arrow.triangle.branch"
      busy={busy}
      detail={[
        repositoryRef(repository),
        repository.follow === null ? "Imported" : "Followed",
        skillCount(repository, isFollowed(repository, repositories)).text,
        (read === "read" || read === "some_skipped") &&
          lastCheckedAt !== null &&
          `Checked ${checkedWhen(lastCheckedAt, now)}`,
        troubleOf(repository)?.label,
        readOnly(repository) && "Read only",
      ]
        .filter(Boolean)
        .join(" · ")}
      onPress={() =>
        pages.push(
          name,
          <RepositoryPage
            sourceId={repository.sourceId}
            reviewer={list.reviewer}
          />,
        )
      }
    />
  );
}

/** One repository, with what can be asked of it. */
function RepositoryPage({
  sourceId,
  reviewer,
}: {
  sourceId: string;
  reviewer: boolean;
}) {
  useKeptFresh();
  const { environmentId } = useSkillEnvironment();
  const repositories = useSkillRepositoriesQuery(environmentId);
  const list = useSkillLists().read?.list ?? null;
  const repository = repositories.data?.find(
    (each) => each.sourceId === sourceId,
  );
  const busy = useSkillRepositoryBusy(sourceId);
  useLeaveWhenGone(
    repositories.data !== undefined && repository === undefined && !busy,
  );
  return (
    <Page refresh={() => repositories.refetch()}>
      {repository !== undefined && (
        <Repository
          repository={repository}
          repositories={repositories.data ?? []}
          reviewer={reviewer}
          takesNewSkills={list?.newSkillsIn?.sourceId === sourceId}
        />
      )}
    </Page>
  );
}

function Repository({
  repository,
  repositories,
  reviewer,
  takesNewSkills,
}: {
  repository: SkillRepository;
  repositories: readonly SkillRepository[];
  reviewer: boolean;
  takesNewSkills: boolean;
}) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const locked = useViewerLock();
  const now = useSampledNow();
  const { sourceId, lastCheckedAt } = repository;
  const name = repositoryNameAmong(repositories, repository);
  const check = useSkillRepositoryCheck(environmentId, { sourceId, name });
  const busy = useSkillRepositoryBusy(sourceId);
  const count = skillCount(repository, isFollowed(repository, repositories));
  const trouble = troubleOf(repository);
  return (
    <>
      <Group>
        <Row
          label={repository.refKind === "branch" ? "Branch" : "Taken at"}
          value={repositoryRef(repository)}
        />
        <Row
          label="Skills"
          value={
            repository.follow === null
              ? `Imported · ${count.text}`
              : `Followed · ${count.text}`
          }
        />
        {lastCheckedAt !== null && (
          <Row label="Checked" value={checkedWhen(lastCheckedAt, now)} />
        )}
        {trouble !== null && (
          <Row
            label={trouble.label}
            detail={trouble.why}
            symbol="exclamationmark.triangle"
          />
        )}
        {readOnly(repository) && (
          <Row
            label="Read only"
            detail="Traycer can't open pull requests here."
            symbol="lock"
          />
        )}
      </Group>
      <Group>
        <Row
          label="Open on GitHub"
          symbol="arrow.up.right.square"
          chevron={false}
          onPress={() => void Linking.openURL(repositoryLink(repository))}
        />
        {count.more && locked === null && (
          <Row
            label="Import more"
            symbol="plus"
            onPress={() =>
              pages.push(
                "Add skill",
                <AddSkill
                  repository={repositoryLink(repository)}
                  bot={null}
                  onAdded={null}
                />,
              )
            }
          />
        )}
        {
          // A tag or a commit never changes, so there is nothing to ask of it.
          reviewer && repository.refKind === "branch" && (
            <Row
              label="Check now"
              symbol="arrow.clockwise"
              chevron={false}
              busy={busy}
              onPress={() => check.mutate()}
            />
          )
        }
      </Group>
      {reviewer &&
        repository.refKind === "branch" &&
        repository.follow !== null && (
          <Group>
            <Row
              label="Stop following"
              symbol="xmark.circle"
              destructive
              disabled={busy}
              onPress={() =>
                pages.present(
                  "Stop following",
                  <StopFollowing
                    repository={repository}
                    name={name}
                    takesNewSkills={takesNewSkills}
                  />,
                  "fit",
                )
              }
            />
          </Group>
        )}
    </>
  );
}

function skillsComeFromIt(count: number): string {
  if (count === 0) return "It has no skills here.";
  return count === 1
    ? "1 skill here comes from it."
    : `${count} skills here come from it.`;
}

/** Asks what becomes of a followed repository's skills. */
function StopFollowing({
  repository,
  name,
  takesNewSkills,
}: {
  repository: SkillRepository;
  name: string;
  /** New skills are raised there as pull requests, which ends with it. */
  takesNewSkills: boolean;
}) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const [skills, setSkills] = useState<SkillsOfStopped>("keep");
  const stop = useSkillRepositoryStop(environmentId, {
    sourceId: repository.sourceId,
    name,
  });
  const here = repository.skills.length;
  return (
    <>
      <Note>
        {`Stop following ${name}? ${skillsComeFromIt(here)}${
          takesNewSkills
            ? " New skills are made in Traycer again and wait for approval."
            : ""
        }`}
      </Note>
      {here > 0 && (
        <Group>
          <Row
            label="Keep its skills"
            detail={`They stay as skills made here, on Supervised. No more updates from ${name}.`}
            chevron={false}
            checked={skills === "keep"}
            disabled={stop.isPending}
            onPress={() => setSkills("keep")}
          />
          <Row
            label="Remove its skills"
            detail="They go to Deleted. You can restore them there."
            chevron={false}
            checked={skills === "remove"}
            disabled={stop.isPending}
            onPress={() => setSkills("remove")}
          />
        </Group>
      )}
      <PrimaryButton
        kind={skills === "remove" ? "destructive" : "primary"}
        label="Stop following"
        busy={stop.isPending}
        onPress={() => stop.mutate(skills, { onSuccess: pages.back })}
      />
    </>
  );
}
