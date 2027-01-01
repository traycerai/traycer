import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  directoryPageSchema,
  type AuthenticatedUser31,
  type DirectoryPage,
} from "@traycer/protocol/environment/multi-environment";

type Entry = DirectoryPage["authorized"][number];

/**
 * The sign-in record already names the original Defaults. A page can
 * contradict that projection, but never supplies a replacement for it.
 * In particular, the first authorized environment may be a sibling.
 */
export function readSignInDirectory(
  user: AuthenticatedUser,
): AuthenticatedUser31 | null {
  const { environments } = user;
  if (!("directory" in environments) || environments.directory === undefined)
    return user;

  const parsed = directoryPageSchema.safeParse(environments.directory);
  if (!parsed.success) return null;
  const directory = parsed.data;
  const byId = new Map<string, Entry>();
  for (const entry of directory.authorized) {
    if (byId.has(entry.environmentId)) return null;
    byId.set(entry.environmentId, entry);
  }

  // A missing entry on a bounded page is inconclusive. Only a complete
  // inline page proves omission. Leave the cursor and acting scope intact.
  function matches(id: string, teamId: string | null): boolean {
    const entry = byId.get(id);
    if (!entry) return directory.nextCursor !== null;
    if (!entry.isDefault) return false;
    return entry.owner.kind === "team"
      ? entry.owner.teamId === teamId
      : teamId === null && entry.owner.userId === user.user.id;
  }

  const { personal, teams } = environments;
  return {
    ...user,
    environments: {
      ...environments,
      directory,
      personal: personal !== null && matches(personal, null) ? personal : null,
      teams: teams.filter(({ environmentId, teamId }) =>
        matches(environmentId, teamId),
      ),
    },
  };
}
