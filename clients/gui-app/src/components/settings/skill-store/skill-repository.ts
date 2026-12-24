import type { SkillRepository } from "@/lib/skill-store/skill-store-answers";

/** The repository's own name on GitHub. */
export function repositoryName({
  owner,
  repo,
}: Pick<SkillRepository, "owner" | "repo">): string {
  return `${owner}/${repo}`;
}

/** Its name, and its folder too when only that is followed or imported, which tells two rows of one repository apart. */
export function repositoryNameWithFolder(repository: SkillRepository): string {
  return [repositoryName(repository), repository.subpath]
    .filter((part) => part !== "")
    .join("/");
}

/** Its name and folder, and its branch where another of `repositories` has them on a different one: for a button or a sentence with no row beside it to say which. */
export function repositoryNameAmong(
  repositories: readonly SkillRepository[],
  repository: SkillRepository,
): string {
  const name = repositoryNameWithFolder(repository);
  return repositories.some(
    (other) =>
      repositoryNameWithFolder(other) === name && other.ref !== repository.ref,
  )
    ? `${name} · ${repositoryRef(repository)}`
    : name;
}

/** Whether the environment follows this branch, and this folder in it. */
export function isFollowed(
  source: Pick<
    SkillRepository,
    "owner" | "repo" | "refKind" | "ref" | "subpath"
  >,
  repositories: readonly SkillRepository[],
): boolean {
  return (
    source.refKind === "branch" &&
    repositories.some(
      (repository) =>
        repository.follow !== null &&
        repositoryName(repository).toLowerCase() ===
          repositoryName(source).toLowerCase() &&
        repository.ref === source.ref &&
        repository.subpath === source.subpath,
    )
  );
}

/** The repository on GitHub, at the branch, tag or commit and the folder its skills come from. */
export function repositoryLink({
  owner,
  repo,
  ref,
  subpath,
}: SkillRepository): string {
  const path = [...ref.split("/"), ...subpath.split("/")]
    .filter((segment) => segment !== "")
    .map(encodeURIComponent)
    .join("/");
  return `https://github.com/${owner}/${repo}/tree/${path}`;
}

/** Its branch or its tag; the commit it was taken at in short. */
export function repositoryRef({ refKind, ref }: SkillRepository): string {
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
