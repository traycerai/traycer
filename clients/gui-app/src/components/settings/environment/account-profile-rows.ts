import type { UseQueryResult } from "@tanstack/react-query";
import { managedProfileEntryId } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";

/** One account's `managed_profile` row, every profile id it answers for, and its live record id when adopted. */
export interface AccountProfileRow<Item extends ConfigurationItem> {
  readonly item: Item;
  readonly profileIds: readonly string[];
  readonly recordProfileId: string | null;
}

/** The account records a page folds its rows by. */
export interface AnsweredProfileRecords {
  /** The first answer is still on its way. */
  readonly waiting: boolean;
  /** The last answer; null when the list has not answered. */
  readonly list: Pick<
    EnvironmentProfileRecords,
    "providers" | "removedProfiles" | "accountAliases"
  > | null;
}

/**
 * A read that never answered usefully (refused, failed, signed out, disabled)
 * gives no record to fold by and stops `waiting`, so every entry item is its
 * own row.
 */
export function answeredProfileRecords(
  query: UseQueryResult<EnvironmentProfileRecords, HostRpcError>,
): AnsweredProfileRecords {
  return {
    waiting: query.isPending && query.fetchStatus === "fetching",
    list: query.data ?? null,
  };
}

/**
 * The `managed_profile` items as one row per account, as authn lists accounts.
 * A folded member (`mergedInto`) is its entry's row. Each record the list
 * answered with is one row, drawn from the item authn reads the record from:
 * `item(record).mergedInto ?? record.profileId`. The record's own id and every
 * old id the list answers to it (`accountAliases`) answer to that row. An item
 * of a removed record, by its own id or an old id, draws no row. Without an
 * answered list, every entry is its own row.
 */
export function accountProfileRows<Item extends ConfigurationItem>(
  items: readonly Item[],
  records: AnsweredProfileRecords["list"],
): AccountProfileRow<Item>[] {
  const profiles = items.filter((item) => item.kind === "managed_profile");
  const keys = new Set(profiles.map((item) => item.key));
  const entryOf = new Map<string, string>();
  for (const item of profiles) {
    const own = profileIdOf(item.key);
    const entry = managedProfileEntryId(item.value, own);
    if (entry !== own) entryOf.set(item.key, `${harnessOf(item.key)}:${entry}`);
  }
  const oldIds = oldIdsByRecord(records?.accountAliases ?? []);
  const { recordOf, recordIdByKey } = resolveListedRecordRows(
    records?.providers ?? [],
    oldIds,
    keys,
    entryOf,
  );
  const removed = new Set(
    [...recordKeys(records?.removedProfiles ?? [], oldIds).values()].flat(),
  );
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
  const rows = profiles.flatMap((item) =>
    rowOf(item.key) === item.key &&
    !entryOf.has(item.key) &&
    !removed.has(item.key)
      ? [
          {
            item,
            profileIds: [...(profileIds.get(item.key) ?? [])],
            recordProfileId: recordIdByKey.get(item.key) ?? null,
          },
        ]
      : [],
  );
  // The record list's order, which each computer's own lists follow too. The
  // items come sorted by their random ids.
  const positions = new Map(
    (records?.providers ?? [])
      .flatMap((provider) => provider.profiles)
      .map((record, index) => [record.profileId, index]),
  );
  const position = (row: AccountProfileRow<Item>): number =>
    (row.recordProfileId === null
      ? undefined
      : positions.get(row.recordProfileId)) ?? positions.size;
  return rows.sort((a, b) => position(a) - position(b));
}

/** Maps each listed record's item keys to its displayed entry key and live record id. */
function resolveListedRecordRows(
  providers: EnvironmentProfileRecords["providers"],
  oldIds: ReadonlyMap<string, readonly string[]>,
  keys: ReadonlySet<string>,
  entryOf: ReadonlyMap<string, string>,
): {
  readonly recordOf: ReadonlyMap<string, string>;
  readonly recordIdByKey: ReadonlyMap<string, string>;
} {
  const listed = providers.flatMap((provider) =>
    provider.profiles.map((record) => ({
      providerId: provider.providerId,
      profileId: record.profileId,
    })),
  );
  const recordOf = new Map<string, string>();
  const recordIdByKey = new Map<string, string>();
  for (const [own, ids] of recordKeys(listed, oldIds)) {
    const recordId = profileIdOf(own);
    const read = entryOf.get(own) ?? own;
    for (const id of ids) {
      if (!recordIdByKey.has(id)) recordIdByKey.set(id, recordId);
    }
    // authn lists a record from that entry item; with none here, its ids keep their own rows.
    if (!keys.has(read) || entryOf.has(read)) continue;
    if (!recordIdByKey.has(read)) recordIdByKey.set(read, recordId);
    for (const id of ids) recordOf.set(id, read);
  }
  return { recordOf, recordIdByKey };
}

/** Each record's item key and the old ids the list answers to it. */
function oldIdsByRecord(
  aliases: EnvironmentProfileRecords["accountAliases"],
): Map<string, string[]> {
  const oldIds = new Map<string, string[]>();
  for (const alias of aliases) {
    const harnessId = harnessOfProvider(alias.providerId);
    if (harnessId === undefined) continue;
    const record = `${harnessId}:${alias.profileId}`;
    oldIds.set(record, [...(oldIds.get(record) ?? []), alias.oldProfileId]);
  }
  return oldIds;
}

/** Each record's own item key, with the item keys of its own id and every old id. */
function recordKeys(
  records: readonly {
    readonly providerId: string;
    readonly profileId: string;
  }[],
  oldIds: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const record of records) {
    const harnessId = harnessOfProvider(record.providerId);
    if (harnessId === undefined) continue;
    const own = `${harnessId}:${record.profileId}`;
    keys.set(
      own,
      [record.profileId, ...(oldIds.get(own) ?? [])].map(
        (id) => `${harnessId}:${id}`,
      ),
    );
  }
  return keys;
}

function harnessOfProvider(providerId: string): string | undefined {
  return ORDERED_PROVIDERS.find((entry) => entry.providerId === providerId)
    ?.harnessId;
}

function harnessOf(key: string): string {
  return key.slice(0, key.indexOf(":"));
}

export function profileIdOf(key: string): string {
  return key.slice(key.indexOf(":") + 1);
}
