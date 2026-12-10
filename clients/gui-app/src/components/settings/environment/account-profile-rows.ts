import type { UseQueryResult } from "@tanstack/react-query";
import { managedProfileEntryId } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";

/** One account's `managed_profile` row and every profile id it answers for. */
export interface AccountProfileRow<Item extends ConfigurationItem> {
  readonly item: Item;
  readonly profileIds: readonly string[];
}

/** The account records a page folds its rows by. */
export interface AnsweredProfileRecords {
  /** The first answer is still on its way. */
  readonly waiting: boolean;
  /** The last answer's records; null when the list has not answered. */
  readonly providers: EnvironmentProfileRecords["providers"] | null;
}

/**
 * A read that never answered usefully (refused, failed, signed out, disabled)
 * leaves `providers` null and stops `waiting`, so every entry item is its own
 * row.
 */
export function answeredProfileRecords(
  query: UseQueryResult<EnvironmentProfileRecords, HostRpcError>,
): AnsweredProfileRecords {
  return {
    waiting: query.isPending && query.fetchStatus === "fetching",
    providers: query.data?.providers ?? null,
  };
}

/**
 * The `managed_profile` items as one row per account, as authn lists accounts.
 * A folded member (`mergedInto`) is its entry's row. Each record the list
 * answered with is one row, drawn from the item authn reads the record from:
 * `item(record).mergedInto ?? record.profileId`. The record's own id and its
 * environment aliases all answer to that row. Without an answered list, every
 * entry is its own row.
 */
export function accountProfileRows<Item extends ConfigurationItem>(
  items: readonly Item[],
  records: EnvironmentProfileRecords["providers"] | null,
): AccountProfileRow<Item>[] {
  const profiles = items.filter((item) => item.kind === "managed_profile");
  const keys = new Set(profiles.map((item) => item.key));
  const entryOf = new Map<string, string>();
  for (const item of profiles) {
    const own = profileIdOf(item.key);
    const entry = managedProfileEntryId(item.value, own);
    if (entry !== own) entryOf.set(item.key, `${harnessOf(item.key)}:${entry}`);
  }
  const recordOf = new Map<string, string>();
  for (const provider of records ?? []) {
    const harnessId = ORDERED_PROVIDERS.find(
      (entry) => entry.providerId === provider.providerId,
    )?.harnessId;
    if (harnessId === undefined) continue;
    for (const record of provider.profiles) {
      const own = `${harnessId}:${record.profileId}`;
      const read = entryOf.get(own) ?? own;
      // authn lists a record from that entry item; with none here, its ids keep their own rows.
      if (!keys.has(read) || entryOf.has(read)) continue;
      for (const id of [record.profileId, ...(record.aliases ?? [])])
        recordOf.set(`${harnessId}:${id}`, read);
    }
  }
  const rowOf = (key: string): string => {
    const entry = entryOf.get(key) ?? key;
    return recordOf.get(key) ?? recordOf.get(entry) ?? entry;
  };
  const profileIds = new Map<string, Set<string>>();
  for (const key of [...keys, ...recordOf.keys()]) {
    const row = rowOf(key);
    const ids = profileIds.get(row) ?? new Set<string>();
    ids.add(profileIdOf(key));
    profileIds.set(row, ids);
  }
  return profiles.flatMap((item) =>
    rowOf(item.key) === item.key && !entryOf.has(item.key)
      ? [{ item, profileIds: [...(profileIds.get(item.key) ?? [])] }]
      : [],
  );
}

function harnessOf(key: string): string {
  return key.slice(0, key.indexOf(":"));
}

function profileIdOf(key: string): string {
  return key.slice(key.indexOf(":") + 1);
}
