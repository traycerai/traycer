import { useEffect, useMemo, useState } from "react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  usePayerCredits,
  type CreditsFigure,
} from "@/hooks/sandboxes/use-payer-credits";
import { hostQueryKeys } from "@/lib/query-keys";
import {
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
  | { readonly kind: "ready"; readonly figure: CreditsFigure }
  | { readonly kind: "failed" }
  /** The person is not in this team. */
  | { readonly kind: "no-access" };

/**
 * The credits of the account the Environment picker has picked, or of the one
 * the page was opened for, which it then picks. A team that can't be read has
 * no figure: Personal never stands in for it.
 */
export function useBillingCredits() {
  const client = useQueryClient();
  const pick = useEnvironmentPick();
  const asked = useAskedAccount();
  const team = useBillingTeam(asked, pick);
  usePickAsked(asked, team?.environmentId);

  const payer = asked?.payer ?? payerOf(pick, team?.teamId);
  const credits = usePayerCredits(payer, asked?.visit ?? null);
  const unlisted = team?.environmentId === undefined ? team : null;
  const view = billingView({
    payer,
    pending: credits.pending,
    figure: credits.figure,
    unlisted,
  });

  return {
    roster: credits.roster,
    bundle: credits.bundle,
    view,
    isPersonal: payer?.type === "PERSONAL",
    /** What the page says in place of an amount while `view` has none. */
    problem: problemLine(view, team),
    /** A computer in no environment, whose work the person's account pays for. */
    localHostName:
      asked === null && pick.kind === "local" ? pick.hostName : null,
    refresh: async (): Promise<void> => {
      await Promise.all([
        credits.refreshCredits(),
        unlisted === null
          ? null
          : client.invalidateQueries({ predicate: isEnvironmentList }),
      ]);
    },
  };
}

/** The account the page was opened for, until the person's next act. */
function useAskedAccount(): CreditsDestination | null {
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  const destination = useSettingsScopeStore((state) => state.credits);
  return destination?.act === acts ? destination : null;
}

interface BillingTeam {
  /** `undefined` while the list does not hold the picked team. */
  readonly teamId: string | undefined;
  /** `undefined` while the list does not hold the team. */
  readonly environmentId: string | undefined;
  /** `null` for a team this page never read the name of. */
  readonly name: string | null;
  /** The signed-in account names the team the page was opened for. */
  readonly inAccount: boolean;
  readonly listFetching: boolean;
  readonly listAnswered: boolean;
}

/** A team by the id an address or a card names it by, or by the picker's. */
type TeamKey =
  | { readonly teamId: string; readonly environmentId: null }
  | { readonly teamId: null; readonly environmentId: string };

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

function isTeamRow(key: TeamKey, row: SettingsEnvironment): boolean {
  return (
    row.ownerKind === "organization" &&
    (row.ownerId === key.teamId || row.environmentId === key.environmentId)
  );
}

/** The team the page is about, or `null` when it is about no team. */
function useBillingTeam(
  asked: CreditsDestination | null,
  pick: EnvironmentPick,
): BillingTeam | null {
  const key = teamKeyOf(asked, pick);
  const list = useEnvironmentListQuery(key !== null);
  const slug = useAuthStore(
    (state) =>
      state.shareableTeams.find((team) => team.teamId === key?.teamId)?.slug,
  );
  const row =
    key === null
      ? undefined
      : environmentReadData(list)?.environments.find((entry) =>
          isTeamRow(key, entry),
        );
  // The list drops a team together with its name, which the page still says.
  const [seen, setSeen] = useState<SettingsEnvironment | null>(null);
  if (row !== undefined && row !== seen) setSeen(row);
  if (key === null) return null;
  const named = seen !== null && isTeamRow(key, seen) ? seen : row;
  return {
    teamId: key.teamId ?? row?.ownerId,
    environmentId: row?.environmentId,
    name: named?.label ?? slug ?? null,
    inAccount: slug !== undefined,
    listFetching: list.isFetching,
    listAnswered: list.isSuccess,
  };
}

/** Moves the picker to the asked account, once its environment is known. */
function usePickAsked(
  asked: CreditsDestination | null,
  environmentId: string | undefined,
): void {
  const pick = useMemo(
    () => (asked === null ? null : pickOf(asked.payer, environmentId)),
    [asked, environmentId],
  );
  useEffect(() => {
    if (asked === null || pick === null) return;
    useSettingsEnvironmentPickStore.getState().followPick(asked.act, pick);
  }, [asked, pick]);
}

function pickOf(
  payer: AccountContext,
  environmentId: string | undefined,
): EnvironmentPick | null {
  if (payer.type === "PERSONAL") return PERSONAL_PICK;
  return environmentId === undefined ? null : { kind: "team", environmentId };
}

function payerOf(
  pick: EnvironmentPick,
  teamId: string | undefined,
): AccountContext | null {
  if (pick.kind === "unresolved") return null;
  if (pick.kind !== "team") return DEFAULT_ACCOUNT_CONTEXT;
  return teamId === undefined ? null : { type: "TEAM", teamId };
}

function billingView(input: {
  readonly payer: AccountContext | null;
  readonly pending: boolean;
  readonly figure: CreditsFigure | null;
  /** The team shown, while the environment list does not hold it. */
  readonly unlisted: BillingTeam | null;
}): BillingView {
  const { unlisted } = input;
  if (input.payer === null && unlisted === null) return { kind: "unresolved" };
  if (input.pending) return { kind: "loading" };
  if (input.figure !== null) return { kind: "ready", figure: input.figure };
  if (unlisted === null) return { kind: "failed" };
  if (unlisted.listFetching) return { kind: "loading" };
  return {
    kind: unlisted.listAnswered && !unlisted.inAccount ? "no-access" : "failed",
  };
}

function problemLine(view: BillingView, team: BillingTeam | null): string {
  if (team === null) return CREDITS_PAGE.readFailed;
  return view.kind === "no-access"
    ? CREDITS_PAGE.noAccess(team.name)
    : CREDITS_PAGE.teamReadFailed(team.name);
}

function isEnvironmentList(query: Query): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(
    query.queryKey,
    "environment.list",
  );
}
