import type {
  ListedSkillSource,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";

/** Where in GitHub skills are: also for a repository just found, which the environment has nothing from yet. */
type SkillRepositoryPlace = Pick<
  SkillRepository,
  "owner" | "repo" | "refKind" | "ref" | "subpath"
>;

/** The repository's own name on GitHub. */
export function repositoryName({
  owner,
  repo,
}: Pick<SkillRepository, "owner" | "repo">): string {
  return `${owner}/${repo}`;
}

/** GitHub takes a name in any case, and a repository just found is spelled as the person typed it. */
function isSameRepository(
  one: SkillRepositoryPlace,
  other: SkillRepositoryPlace,
): boolean {
  return (
    repositoryName(one).toLowerCase() === repositoryName(other).toLowerCase()
  );
}

/** Its name, and its folder too when only that is followed or imported, which tells two rows of one repository apart. */
export function repositoryNameWithFolder(
  repository: SkillRepositoryPlace,
): string {
  return [repositoryName(repository), repository.subpath]
    .filter((part) => part !== "")
    .join("/");
}

/** Its name and folder, and its branch where another of `repositories` has them on a different one: for a button or a sentence with no row beside it to say which. */
export function repositoryNameAmong(
  repositories: readonly SkillRepository[],
  repository: SkillRepositoryPlace,
): string {
  const name = repositoryNameWithFolder(repository);
  return repositories.some(
    (other) =>
      isSameRepository(other, repository) &&
      other.subpath === repository.subpath &&
      other.ref !== repository.ref,
  )
    ? `${name} · ${repositoryRef(repository)}`
    : name;
}

/**
 * What tells a followed repository, or one about to be, apart from the others
 * followed: its folder is named only where another of the same repository is
 * among them, and its branch only where they have the same folder too.
 */
export function followedRepositoryName(
  repositories: readonly SkillRepository[],
  repository: SkillRepositoryPlace,
): string {
  const others = repositories.filter(
    (other) =>
      other.follow !== null &&
      isSameRepository(other, repository) &&
      (other.ref !== repository.ref || other.subpath !== repository.subpath),
  );
  return others.length === 0
    ? repositoryName(repository)
    : repositoryNameAmong(others, repository);
}

/** Whether the environment follows this branch, and this folder in it. */
export function isFollowed(
  source: SkillRepositoryPlace,
  repositories: readonly SkillRepository[],
): boolean {
  return (
    source.refKind === "branch" &&
    repositories.some(
      (repository) =>
        repository.follow !== null &&
        isSameRepository(repository, source) &&
        repository.ref === source.ref &&
        repository.subpath === source.subpath,
    )
  );
}

/** Its branch or its tag; the commit it was taken at in short. */
export function repositoryRef({ refKind, ref }: SkillRepositoryPlace): string {
  return refKind === "pinned" && /^[0-9a-f]{40}$/i.test(ref)
    ? ref.slice(0, 7)
    : ref;
}

/**
 * What the last check found. `no_access`: Traycer cannot see the repository.
 * `failed`: it could not be read this time. `some_skipped`: it was read, but
 * for a skill that is none, or those past the most one repository may have.
 */
export type RepositoryRead = "read" | "some_skipped" | "failed" | "no_access";

export function repositoryRead({ failure }: SkillRepository): RepositoryRead {
  switch (failure?.kind) {
    case undefined:
      return "read";
    case "not_visible":
      return "no_access";
    case "skill_unreadable":
    case "too_many_skills":
      return "some_skipped";
    default:
      return "failed";
  }
}

/** Whether Traycer may raise pull requests in the repository: only in one that is followed, that it can see and write to, and whose branch is still there. */
export function takesPullRequests(repository: SkillRepository): boolean {
  return (
    repository.follow !== null &&
    repository.mayPropose &&
    repositoryRead(repository) !== "no_access" &&
    repository.failure?.kind !== "ref_not_found"
  );
}

/**
 * Where a file of a followed skill is edited: on GitHub, on the branch that is
 * followed. The repository itself while no check has seen where the skill is.
 */
export function gitHubEditUrl(
  { label, ref, file }: ListedSkillSource,
  path: string,
): string {
  const repository = `https://github.com/${label}`;
  if (ref === null || file === null) return repository;
  // `file` is the skill's `SKILL.md`, which the other paths are beside.
  const at = [ref, ...file.split("/").slice(0, -1), path].join("/");
  return `${repository}/edit/${at.split("/").map(encodeURIComponent).join("/")}`;
}
