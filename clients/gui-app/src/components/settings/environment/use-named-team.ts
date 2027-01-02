import { useState } from "react";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import {
  isTeamRow,
  useListedTeam,
  type ListedTeam,
  type TeamKey,
} from "@/components/settings/environment/use-listed-team";
import { useAuthStore } from "@/stores/auth/auth-store";

/** A page's team in the environment list, and what the page calls it. */
export interface NamedTeam {
  readonly listed: ListedTeam;
  /** `null` for a team this page never read the name of. */
  readonly name: string | null;
  /** Null while the signed-in account does not name the team. */
  readonly slug: string | null;
}

/** `useListedTeam`, with a name that outlives the team's row in the list. */
export function useNamedTeam(
  key: TeamKey | null,
  ask: number | null,
): NamedTeam | null {
  const listed = useListedTeam(key, ask);
  const known = useLastRow(key, listed?.row ?? null);
  const teamId = key?.teamId ?? known?.ownerId;
  const slug = useAuthStore(
    (state) =>
      state.shareableTeams.find((team) => team.teamId === teamId)?.slug ?? null,
  );
  if (listed === null) return null;
  return {
    listed,
    name: known?.label ?? slug,
    slug,
  };
}

/** The list answered without the team, and the signed-in account agrees. */
export function isOutsideTeam(team: NamedTeam): boolean {
  return team.listed.state === "missing" && team.slug === null;
}

/** The list drops a team together with its name, which the page still says. */
function useLastRow(
  key: TeamKey | null,
  row: SettingsEnvironment | null,
): SettingsEnvironment | null {
  const [seen, setSeen] = useState<SettingsEnvironment | null>(null);
  if (row !== null && row !== seen) setSeen(row);
  if (row !== null) return row;
  return key !== null && seen !== null && isTeamRow(key, seen) ? seen : null;
}
