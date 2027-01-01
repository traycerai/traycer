import { useLayoutEffect, useState } from "react";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import {
  isTeamRow,
  useListedTeam,
  useRereadEnvironmentList,
  type ListedTeam,
  type TeamKey,
} from "@/components/settings/environment/use-listed-team";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import {
  usePayerCredits,
  type CreditsFigure,
} from "@/hooks/sandboxes/use-payer-credits";
import {
  unreadTeamCredit,
  type UnreadTeamCredit,
} from "@/lib/auth/traycer-subscription-content";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type { AccountContext } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import type { CreditsDestination } from "@/stores/tabs/system-overlay-types";

/** What Settings ▸ Billing can say of the account it shows. */
export type BillingView =
  /** The picker has no answer yet, so there is no account to name. */
  | { readonly kind: "unresolved" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly figure: CreditsFigure;
      /** The reader's own share is known, the team's own account is not. */
      readonly sharedUnread: boolean;
    }
  | { readonly kind: "failed" }
  /** The person is not in this team. */
  | { readonly kind: "no-access" };

/** The account the picker is on, which alone may show its plan. */
export interface BillingAccount {
  /** `personal`, or the team's id. */
  readonly id: string;
  /** The person's role there, as the environment list has it. */
  readonly role: string;
  readonly payer: AccountContext;
  /** What the page calls a team; null for Personal. */
  readonly teamName: string | null;
  /** The team's name in an address; null for Personal, or while not known. */
  readonly slug: string | null;
}

/**
 * The credits of the account the Environment picker has picked, or of the one
 * the page was opened for, which it then picks. An amount shows only for the
 * account the picker names at that moment: while it still names another one, or
 * the environment list has no such team, the page waits or says what is wrong
 * with the account it was asked for. No other account ever stands in for it.
 */
export function useBillingCredits() {
  const pick = useEnvironmentPick();
  const asked = useAskedAccount();
  const team = useBillingTeam(asked, pick);
  const row = team?.listed.row ?? null;
  const target = asked === null ? pick : pickOf(asked.payer, row);
  useFollowAsked(asked, target, pick);
  const picked = target !== null && samePick(target, pick);

  const payer = asked?.payer ?? payerOf(pick, row);
  const credits = usePayerCredits(payer, asked?.visit ?? null);
  const view = billingView({
    payer,
    team,
    picked,
    pending: credits.pending,
    figure: credits.figure,
    unread: unreadCredit(credits.roster.data ?? null, payer),
  });
  const rereadList = useRereadEnvironmentList();

  return {
    roster: credits.roster,
    bundle: credits.bundle,
    isFetching: credits.roster.isFetching || credits.bundle.isFetching,
    view,
    isPersonal: payer?.type === "PERSONAL",
    /** Known before the credits are, and whatever becomes of them. */
    account: picked ? billingAccount(payer, team) : null,
    /** What the page says in place of an amount it can't show. */
    problem: problemLine(view, team, asked !== null),
    /** A computer in no environment, whose work the person's account pays for. */
    localHostName:
      asked === null && pick.kind === "local" ? pick.hostName : null,
    refresh: async (): Promise<void> => {
      await Promise.all([
        credits.refreshCredits(),
        team?.listed.row === null ? rereadList() : null,
      ]);
    },
  };
}

function billingAccount(
  payer: AccountContext | null,
  team: BillingTeam | null,
): BillingAccount | null {
  if (payer?.type === "PERSONAL")
    return { id: "personal", role: "owner", payer, teamName: null, slug: null };
  const row = team?.listed.row ?? null;
  if (payer === null || team === null || row === null) return null;
  return {
    id: payer.teamId,
    role: row.effectiveRole,
    payer,
    teamName: team.name,
    slug: team.slug,
  };
}

function unreadCredit(
  user: AuthenticatedUser | null,
  payer: AccountContext | null,
): UnreadTeamCredit | null {
  return user !== null && payer?.type === "TEAM"
    ? unreadTeamCredit(user, payer.teamId)
    : null;
}

/** The account the page was opened for, until the person's next act. */
function useAskedAccount(): CreditsDestination | null {
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  const destination = useSettingsScopeStore((state) => state.credits);
  return destination?.act === acts ? destination : null;
}

interface BillingTeam {
  readonly listed: ListedTeam;
  /** `null` for a team this page never read the name of. */
  readonly name: string | null;
  /** Null while the signed-in account does not name the team. */
  readonly slug: string | null;
}

function teamKeyOf(
  asked: CreditsDestination | null,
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

/** The team the page is about, or `null` when it is about no team. */
function useBillingTeam(
  asked: CreditsDestination | null,
  pick: EnvironmentPick,
): BillingTeam | null {
  const key = teamKeyOf(asked, pick);
  const listed = useListedTeam(key, asked?.act ?? null);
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

/** Moves the picker to the asked account, once the list holds it. */
function useFollowAsked(
  asked: CreditsDestination | null,
  target: EnvironmentPick | null,
  pick: EnvironmentPick,
): void {
  const act = asked?.act ?? null;
  const waiting = target !== null && !samePick(target, pick) ? target : null;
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

function payerOf(
  pick: EnvironmentPick,
  row: SettingsEnvironment | null,
): AccountContext | null {
  if (pick.kind === "unresolved") return null;
  if (pick.kind !== "team") return DEFAULT_ACCOUNT_CONTEXT;
  return row === null ? null : { type: "TEAM", teamId: row.ownerId };
}

function billingView(input: {
  readonly payer: AccountContext | null;
  readonly team: BillingTeam | null;
  /** The picker names the account this page is about. */
  readonly picked: boolean;
  readonly pending: boolean;
  readonly figure: CreditsFigure | null;
  readonly unread: UnreadTeamCredit | null;
}): BillingView {
  const { team, figure, unread } = input;
  if (input.payer === null && team === null) return { kind: "unresolved" };
  if (input.pending || team?.listed.state === "loading")
    return { kind: "loading" };
  if (team !== null && team.listed.state !== "listed")
    return {
      kind:
        team.listed.state === "missing" && team.slug === null
          ? "no-access"
          : "failed",
    };
  if (!input.picked) return { kind: "loading" };
  if (figure === null || unread === "share") return { kind: "failed" };
  return { kind: "ready", figure, sharedUnread: unread === "account" };
}

function problemLine(
  view: BillingView,
  team: BillingTeam | null,
  requested: boolean,
): string {
  if (team === null) return CREDITS_PAGE.readFailed;
  if (view.kind === "no-access" && team.name !== null)
    return CREDITS_PAGE.leftTeam(team.name);
  // The picker may still name another team, which "this team" would read as.
  const name = team.name ?? (requested ? "the requested team" : "this team");
  return view.kind === "no-access"
    ? CREDITS_PAGE.noAccess(name)
    : CREDITS_PAGE.teamReadFailed(name);
}
