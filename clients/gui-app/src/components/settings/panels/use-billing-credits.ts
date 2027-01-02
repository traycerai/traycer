import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import {
  unshownTeamLine,
  useAskedAccount,
} from "@/components/settings/environment/use-asked-account";
import { useRereadEnvironmentList } from "@/components/settings/environment/use-listed-team";
import {
  isOutsideTeam,
  type NamedTeam,
} from "@/components/settings/environment/use-named-team";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import {
  usePayerCredits,
  type CreditsFigure,
} from "@/hooks/sandboxes/use-payer-credits";
import {
  unreadTeamCredit,
  type UnreadTeamCredit,
} from "@/lib/auth/traycer-subscription-content";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { AccountContext } from "@/stores/auth/account-context-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";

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
  const { asked, pick, team, picked } = useAskedAccount(
    useSettingsScopeStore((state) => state.credits),
  );

  const payer = asked?.payer ?? payerOf(pick, team?.listed.row ?? null);
  const credits = usePayerCredits(payer, asked?.visit ?? null);
  const view = billingView({
    payer,
    team,
    picked,
    pending: credits.pending,
    figure: credits.figure,
    unread: unreadCredit(credits.roster.data, payer),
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
    problem:
      team === null
        ? CREDITS_PAGE.readFailed
        : unshownTeamLine(team, asked !== null, CREDITS_PAGE.teamReadFailed),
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
  team: NamedTeam | null,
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
  user: AuthenticatedUser | null | undefined,
  payer: AccountContext | null,
): UnreadTeamCredit | null {
  return user && payer?.type === "TEAM"
    ? unreadTeamCredit(user, payer.teamId)
    : null;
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
  readonly team: NamedTeam | null;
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
    return { kind: isOutsideTeam(team) ? "no-access" : "failed" };
  if (!input.picked) return { kind: "loading" };
  if (figure === null || unread === "share") return { kind: "failed" };
  return { kind: "ready", figure, sharedUnread: unread === "account" };
}
