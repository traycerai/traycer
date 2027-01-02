import { useLayoutEffect } from "react";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type { TeamKey } from "@/components/settings/environment/use-listed-team";
import {
  isOutsideTeam,
  useNamedTeam,
  type NamedTeam,
} from "@/components/settings/environment/use-named-team";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type { AccountContext } from "@/stores/auth/account-context-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

/** An account a page was opened for. */
export interface AskedAccount {
  readonly payer: AccountContext;
  /** The open's act: any later one of the person's drops the ask. */
  readonly act: number;
}

/** The account a page is about, as the Environment picker has it. */
export interface PageAccount<Asked extends AskedAccount> {
  /** What the page was opened for, until the person's next act. */
  readonly asked: Asked | null;
  readonly pick: EnvironmentPick;
  /** The team the page is about, or `null` when it is about no team. */
  readonly team: NamedTeam | null;
  /** The picker is on the account the page is about. */
  readonly picked: boolean;
}

/**
 * Moves the Environment picker to the account a page was opened for, once the
 * environment list holds it. No other account stands in for one it does not
 * hold: the page waits while `picked` is false, or says what is wrong.
 */
export function useAskedAccount<Asked extends AskedAccount>(
  destination: Asked | null,
): PageAccount<Asked> {
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  const asked = destination?.act === acts ? destination : null;
  const pick = useEnvironmentPick();
  const team = useNamedTeam(teamKeyOf(asked, pick), asked?.act ?? null);
  const target =
    asked === null ? pick : pickOf(asked.payer, team?.listed.row ?? null);
  const picked = target !== null && samePick(target, pick);
  useFollowAsked(asked, picked ? null : target);
  return { asked, pick, team, picked };
}

/** What a page says of a team it can't show. `unread` names its own read. */
export function unshownTeamLine(
  team: NamedTeam,
  requested: boolean,
  unread: (team: string) => string,
): string {
  // The picker may still name another team, which "this team" would read as.
  const name = team.name ?? (requested ? "the requested team" : "this team");
  if (!isOutsideTeam(team)) return unread(name);
  return team.name === null
    ? CREDITS_PAGE.noAccess(name)
    : CREDITS_PAGE.leftTeam(name);
}

function teamKeyOf(
  asked: AskedAccount | null,
  pick: EnvironmentPick,
): TeamKey | null {
  if (asked !== null)
    return asked.payer.type === "TEAM"
      ? { teamId: asked.payer.teamId, environmentId: null }
      : null;
  return pick.kind === "team"
    ? { teamId: null, environmentId: pick.environmentId }
    : null;
}

/** Moves the picker to `waiting`, the asked account it is not on yet. */
function useFollowAsked(
  asked: AskedAccount | null,
  waiting: EnvironmentPick | null,
): void {
  const act = asked?.act ?? null;
  // Before paint, so the picker and the page change accounts together.
  useLayoutEffect(() => {
    if (act === null || waiting === null) return;
    useSettingsEnvironmentPickStore.getState().followPick(act, waiting);
  }, [act, waiting]);
}

function samePick(left: EnvironmentPick, right: EnvironmentPick): boolean {
  return environmentPickValue(left) === environmentPickValue(right);
}

function pickOf(
  payer: AccountContext,
  row: SettingsEnvironment | null,
): EnvironmentPick | null {
  if (payer.type === "PERSONAL") return PERSONAL_PICK;
  return row === null
    ? null
    : { kind: "team", environmentId: row.environmentId };
}
