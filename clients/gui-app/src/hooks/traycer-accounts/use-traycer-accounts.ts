import { useMemo } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import type { HostOwnerRead } from "@/lib/host/host-owner";
import { signedInTeams } from "@/lib/sandboxes/sandbox-payer";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  chosenTraycerAccount,
  defaultTraycerAccount,
  listTraycerAccounts,
  namesTraycerAccounts,
  OLDER_TRAYCER_ACCOUNTS,
  PENDING_TRAYCER_ACCOUNTS,
  type TraycerAccounts,
  type TraycerPayers,
} from "@/lib/traycer-accounts/traycer-accounts";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

function useChosenTraycerAccount(): AccountContext {
  const picked = useComposerHarnessMemoryStore(
    (state) => state.lastExplicitProfileByHarness.traycer,
  );
  const settings = useAccountContextStore((state) => state.accountContext);
  return useMemo(
    () => chosenTraycerAccount(picked, settings),
    [picked, settings],
  );
}

/** `readDefaultTraycerAccount` as it stands, for what is on screen. */
export function useDefaultTraycerAccount(): AccountContext {
  const chosen = useChosenTraycerAccount();
  const status = useAuthStore((state) => state.status);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useMemo(
    () => defaultTraycerAccount(chosen, status, teams),
    [chosen, status, teams],
  );
}

/**
 * Whether a Traycer chat on `hostId` names who pays, so the account picked in
 * Settings or the header only shows its credit. `null` while it is not known.
 */
export function useNamesTraycerAccounts(hostId: string | null): boolean | null {
  return namesTraycerAccounts(
    useHostMethodSchemaVersion(hostId, "providers.list"),
  );
}

/** Where a Traycer turn runs, for who can pay for it there. */
export interface TraycerAccountsPlace {
  readonly hostId: string | null;
  /** `hostId`'s `providers.list`, as the caller already reads it. */
  readonly list: ProvidersListResponse | undefined;
  /** The sandbox the send starts, which answers nothing until then. */
  readonly staged: StageConfiguration | undefined;
  /** The sleeping sandbox the send wakes, whose version alone may be known. */
  readonly resting: StageConfiguration | undefined;
}

export function useTraycerAccounts(
  place: TraycerAccountsPlace,
): TraycerAccounts {
  const { hostId, list } = place;
  const sandbox = place.staged ?? place.resting;
  const namesAccounts = useNamesTraycerAccounts(hostId);
  const scope = list?.traycerProfileScope ?? null;
  const owner = useHostOwner(scope === "owner-team" ? hostId : null);
  const chosen = useChosenTraycerAccount();
  const teams = useAuthStore(signedInTeams);
  const inSandbox = sandbox !== undefined;
  const sandboxTeamId = sandbox?.kind === "team" ? sandbox.teamId : null;
  const older = place.staged === undefined && namesAccounts === false;
  return useMemo(() => {
    if (older) return OLDER_TRAYCER_ACCOUNTS;
    const payers = inSandbox
      ? payersOfSandbox(sandboxTeamId)
      : payersOf(scope, owner);
    return payers === null
      ? PENDING_TRAYCER_ACCOUNTS
      : listTraycerAccounts({ payers, chosen, teams });
  }, [older, inSandbox, sandboxTeamId, scope, owner, chosen, teams]);
}

/** `null` while it is not known. */
function payersOf(
  scope: ProvidersListResponse["traycerProfileScope"] | null,
  owner: HostOwnerRead | null,
): TraycerPayers | null {
  if (scope === "personal-and-seats") return { kind: "personal-and-seats" };
  return scope === "owner-team" && owner?.kind === "team"
    ? { kind: "owner-team", teamId: owner.id }
    : null;
}

function payersOfSandbox(teamId: string | null): TraycerPayers {
  return teamId === null
    ? { kind: "personal-and-seats" }
    : { kind: "owner-team", teamId };
}
