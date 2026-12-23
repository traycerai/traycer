import type { SkillRepository } from "@/lib/skill-store/skill-store-answers";

/** What the page calls a repository: its folder too when only that is followed or imported, which tells two rows of one repository apart. */
export function repositoryName({
  owner,
  repo,
  subpath,
}: SkillRepository): string {
  return [owner, repo, subpath].filter((part) => part !== "").join("/");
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

/** Whether Traycer may raise pull requests in the repository: only in one that is followed, and that it can see and write to. */
export function takesPullRequests(repository: SkillRepository): boolean {
  return (
    repository.follow !== null &&
    repository.mayPropose &&
    repositoryRead(repository) !== "no_access"
  );
}
