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
 * The path in the repository that agents' new skills go to. `folder` is counted
 * from the folder followed; null until one is chosen, when they go where most
 * of its skills lie.
 */
export function newSkillsPath(
  { subpath, follow }: SkillRepository,
  folder: string | null,
): string {
  return [subpath, folder ?? follow?.newSkillsFolder ?? ""]
    .filter((part) => part !== "")
    .join("/");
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

/** The repository among `repositories` that follows this branch, and this folder in it; null when none does. */
export function followedRepository(
  source: SkillRepositoryPlace,
  repositories: readonly SkillRepository[],
): SkillRepository | null {
  if (source.refKind !== "branch") return null;
  return (
    repositories.find(
      (repository) =>
        repository.follow !== null &&
        isSameRepository(repository, source) &&
        repository.ref === source.ref &&
        repository.subpath === source.subpath,
    ) ?? null
  );
}

/** The names of the skills that came from the repository already, whichever branch or folder of it. */
export function skillsHereFrom(
  source: SkillRepositoryPlace,
  repositories: readonly SkillRepository[],
): ReadonlySet<string> {
  return new Set(
    repositories
      .filter((repository) => isSameRepository(repository, source))
      .flatMap(({ skills }) => skills.map(({ name }) => name)),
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
