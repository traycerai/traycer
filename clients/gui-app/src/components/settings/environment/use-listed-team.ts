import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { hostQueryKeys } from "@/lib/query-keys";

/** A team by its id, as an address or a card names it, or by the picker's. */
export type TeamKey =
  | { readonly teamId: string; readonly environmentId: null }
  | { readonly teamId: null; readonly environmentId: string };

/** A team in the environment list, or why the list does not show it. */
export type ListedTeam =
  | { readonly state: "listed"; readonly row: SettingsEnvironment }
  | {
      /**
       * `missing`: the list answered without the team. `off`: nothing reads
       * the list, as while the sign-in is not confirmed.
       */
      readonly state: "loading" | "missing" | "failed" | "off";
      readonly row: null;
    };

export function isTeamRow(key: TeamKey, row: SettingsEnvironment): boolean {
  return (
    row.ownerKind === "organization" &&
    (row.ownerId === key.teamId || row.environmentId === key.environmentId)
  );
}

/** Reads the environment list again, with the directory it is built from. */
export function useRereadEnvironmentList(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    () =>
      client.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.list",
          ),
      }),
    [client],
  );
}

/**
 * The one reading of the environment list for a team, so the picker and a page
 * never disagree about it. `ask` names one opening of a page for the team, if
 * there was one: for each, an answer without the team is read again, once,
 * before the team is `missing`, because the team may be newer than that answer.
 */
export function useListedTeam(
  key: TeamKey | null,
  ask: number | null,
): ListedTeam | null {
  const list = useEnvironmentListQuery(key !== null);
  const reread = useRereadEnvironmentList();
  const row =
    key === null
      ? undefined
      : environmentReadData(list)?.environments.find((entry) =>
          isTeamRow(key, entry),
        );
  const [checkedAsk, setCheckedAsk] = useState<number | null>(null);
  const unchecked =
    key !== null &&
    row === undefined &&
    ask !== checkedAsk &&
    ask !== null &&
    list.isSuccess;
  useEffect(() => {
    if (!unchecked) return;
    let current = true;
    void reread().then(() => {
      if (current) setCheckedAsk(ask);
    });
    return () => {
      current = false;
    };
  }, [unchecked, ask, reread]);

  if (key === null) return null;
  if (row !== undefined) return { state: "listed", row };
  if (list.isFetching || unchecked) return { state: "loading", row: null };
  if (list.isError) return { state: "failed", row: null };
  return { state: list.isSuccess ? "missing" : "off", row: null };
}
