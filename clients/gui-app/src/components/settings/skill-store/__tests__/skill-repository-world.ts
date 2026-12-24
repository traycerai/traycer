import { minutesAgo, type RepositoryRow } from "./skill-store-test-support";

/** The store's own words for a repository GitHub is limiting. */
export const GITHUB_LIMITS = "GitHub is limiting requests. Try again later.";

/** A check that found the followed branch gone. */
export const BRANCH_GONE = {
  kind: "ref_not_found",
  message: "There is no branch or tag main in acme/skills.",
};

/**
 * Twelve minutes ago with half a minute to spare, so the row still reads "12m"
 * however long the case has run.
 */
function twelveMinutesAgo(): number {
  return minutesAgo(12.5);
}

export function skillsOfRepository(
  count: number,
): { readonly skillId: string }[] {
  return Array.from({ length: count }, (_, index) => ({
    skillId: `held-${String(index + 1)}`,
  }));
}

/** `acme/skills`: followed, and Traycer may raise pull requests in it. */
export function writableRepository(): RepositoryRow {
  return {
    sourceId: "repo-writable",
    owner: "acme",
    repo: "skills",
    follow: { newSkillsFolder: "skills" },
    mayPropose: true,
    skills: skillsOfRepository(2),
    lastCheckedAt: twelveMinutesAgo(),
  };
}

/** `acme/playbooks`: only its folder `playbooks` is followed, and Traycer may raise pull requests there. */
export function folderRepository(): RepositoryRow {
  return {
    ...writableRepository(),
    repo: "playbooks",
    subpath: "playbooks",
    follow: {},
  };
}

/** `acme/handbook`: followed, and Traycer may only read it. */
export function readOnlyRepository(): RepositoryRow {
  return {
    sourceId: "repo-read-only",
    owner: "acme",
    repo: "handbook",
    follow: {},
    mayPropose: false,
    skills: skillsOfRepository(1),
    lastCheckedAt: twelveMinutesAgo(),
  };
}

/** `acme/library`: imported from, with 12 of its 40 skills here. */
export function importedRepository(): RepositoryRow {
  return {
    sourceId: "repo-imported",
    owner: "acme",
    repo: "library",
    mayPropose: false,
    skills: skillsOfRepository(12),
    skillsHeld: 40,
    lastCheckedAt: twelveMinutesAgo(),
  };
}

/** `acme/private`: followed, and Traycer cannot see it any more. */
export function unreadableRepository(): RepositoryRow {
  return {
    sourceId: "repo-unreadable",
    owner: "acme",
    repo: "private",
    follow: {},
    mayPropose: false,
    skills: skillsOfRepository(1),
    lastCheckedAt: twelveMinutesAgo(),
    failure: {
      kind: "not_visible",
      message:
        "Traycer can't see this repository. If it is private, connect it.",
    },
  };
}
