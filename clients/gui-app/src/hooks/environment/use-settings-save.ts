import { useCallback, useMemo, useState } from "react";
import {
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { AuthnItemRow } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  readSettingsItemRows,
  readSettingsSaveHost,
} from "@traycer-clients/shared/environment/settings-save-target";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import { settingValueSchema } from "@traycer/protocol/host/environment/settings-proposals";
import {
  canonicalSettingValue,
  settingsSaveBaseAddress,
  settingsSaveItemEdit,
  settingsSaveItemEditUnread,
  type SettingsItemEdit,
  type SettingsSave,
  type SettingsSaveMapping,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { useEnvironmentHostReadQuery } from "@/hooks/bots/use-environment-host-read-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import type { SettingsSaveCoordinator } from "@/lib/environment/settings-save-coordinator";
import type { PendingSettingsSave } from "@/lib/environment/settings-save-follow";
import type { SettingsSaveOrigin } from "@/lib/environment/settings-save-origin";
import { environmentQueryKeys } from "@/lib/query-keys";
import { useSettingsSaveCoordinator } from "@/providers/settings-save-coordinator-context";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Remembers what the host save will propose, so the app applies its own hold. Not
 * followed on any host but the requester's; not sent once the pressed sign-in ended.
 */
export type PrepareSettingsSave = (
  save: SettingsSave,
  sentOn: string | null,
  origin: SettingsSaveOrigin,
) => Promise<PendingSettingsSave>;

function signedInViewer(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

const NOTHING_TO_FOLLOW: PendingSettingsSave = {
  kind: "send",
  proposalId: null,
  answered: () => undefined,
  failed: () => undefined,
};

// The revision edited over is the one read when the editor opened, so a newer value
// from elsewhere makes the hold a conflict in the review list.
const EDIT_BASE_READ = {
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
} as const;

interface EditBaseScope {
  readonly source: EnvironmentCloudSource | null;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly session: string;
}

/** A read begun once anyone else is signed in, or answered after its sign-in ended, throws and caches nothing. */
async function readForViewer<T>(
  source: EnvironmentCloudSource,
  viewerId: string,
  read: (cloud: EnvironmentCloud) => Promise<T>,
): Promise<T> {
  if (signedInViewer() !== viewerId) {
    throw new Error("Another account is signed in");
  }
  const cloud = source();
  const answer = await read(cloud);
  if (!cloud.onOriginSignIn()) {
    throw new Error("Please sign in again.");
  }
  return answer;
}

function saveHostQuery(base: EditBaseScope, hostId: string) {
  const { source, environmentId, viewerId } = base;
  // `source` is the sign-in of the viewer the key already names; adding it
  // would refetch on its identity alone.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    ...EDIT_BASE_READ,
    queryKey: environmentQueryKeys.settingsSaveHost(
      environmentId,
      hostId,
      viewerId,
      base.session,
    ),
    queryFn:
      source === null
        ? skipToken
        : () =>
            readForViewer(source, viewerId, (cloud) =>
              readSettingsSaveHost(cloud, environmentId, hostId),
            ),
  });
}

function saveItemsQuery(base: EditBaseScope, kind: string) {
  const { source, environmentId, viewerId } = base;
  // `source` is the sign-in of the viewer the key already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    ...EDIT_BASE_READ,
    queryKey: environmentQueryKeys.settingsSaveItems(
      environmentId,
      kind,
      viewerId,
      base.session,
    ),
    queryFn:
      source === null
        ? skipToken
        : () =>
            readForViewer(source, viewerId, (cloud) =>
              readSettingsItemRows(cloud, environmentId, kind),
            ),
  });
}

/** The revision of the copy the computer held when the editor opened, read once per session. */
function shownCopyQuery(
  base: EditBaseScope,
  hostId: string,
  client: HostClient<HostRpcRegistry> | null,
) {
  const { environmentId, viewerId } = base;
  // `client` serves the host the key already names.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    ...EDIT_BASE_READ,
    queryKey: environmentQueryKeys.settingsSaveShownCopy(
      environmentId,
      hostId,
      viewerId,
      base.session,
    ),
    queryFn:
      client === null
        ? skipToken
        : async () =>
            (await client.request("environment.status", {})).receivedRevision,
  });
}

/**
 * A read the editor's opening could not make is not made at the save: its
 * answer would be newer than what the editor showed.
 */
function failedAtOpening(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryState(queryKey)?.status === "error";
}

function liveRowAt(
  rows: readonly AuthnItemRow[],
  os: EnvironmentOs | null,
): AuthnItemRow | undefined {
  return os === null
    ? rows.find((row) => row.os === null || row.os === "any")
    : rows.find((row) => row.os === os);
}

interface SaveScope {
  readonly coordinator: SettingsSaveCoordinator;
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly source: EnvironmentCloudSource;
  readonly environmentId: string;
  readonly hostId: string;
  readonly viewerId: string;
  readonly session: string;
  readonly ledger: SaveLedger;
}

/** A delete is ordered as a put: an absent row says nothing of which save removed it. */
interface SaveLedger {
  readonly take: () => number;
  readonly publish: (address: string, order: number) => boolean;
}

function createSaveLedger(): SaveLedger {
  let next = 0;
  const published = new Map<string, number>();
  return {
    take: () => next++,
    publish: (address, order) => {
      if ((published.get(address) ?? -1) > order) return false;
      published.set(address, order);
      return true;
    },
  };
}

function rowAddress(edit: SettingsItemEdit): string {
  return JSON.stringify([edit.kind, edit.key, edit.os]);
}

function isOwnWrite(row: AuthnItemRow | null, edit: SettingsItemEdit): boolean {
  if (edit.operation === "delete") return row === null;
  if (row === null) return false;
  const value = settingValueSchema.safeParse(row.value);
  return (
    value.success && canonicalSettingValue(value.data) === edit.canonicalValue
  );
}

function withOwnWrite(
  rows: readonly AuthnItemRow[],
  edit: SettingsItemEdit,
  row: AuthnItemRow | null,
): readonly AuthnItemRow[] {
  const held = liveRowAt(
    rows.filter((candidate) => candidate.key === edit.key),
    edit.os,
  );
  const others = rows.filter((candidate) => candidate !== held);
  return row === null ? others : [...others, row];
}

/**
 * Only a row this session's own applied save wrote moves the base; a row anyone
 * else wrote leaves it, so the next edit waits in review. A read answered after a
 * later save moved the same row's base leaves it there.
 */
async function keepOwnWrite(
  scope: SaveScope,
  operation: SaveOperation,
  edit: SettingsItemEdit,
): Promise<void> {
  const { queryClient, environmentId, ledger } = scope;
  const { cloud, order } = operation;
  // A read on any later sign-in is another person's view of the row.
  if (!cloud.onOriginSignIn()) return;
  const rows = await readSettingsItemRows(cloud, environmentId, edit.kind);
  const row =
    liveRowAt(
      rows.filter((candidate) => candidate.key === edit.key),
      edit.os,
    ) ?? null;
  if (!isOwnWrite(row, edit) || !cloud.onOriginSignIn()) return;
  if (!ledger.publish(rowAddress(edit), order)) return;
  queryClient.setQueryData(saveItemsQuery(scope, edit.kind).queryKey, (held) =>
    held === undefined ? held : withOwnWrite(held, edit, row),
  );
}

interface SaveOperation {
  readonly cloud: EnvironmentCloud;
  readonly order: number;
}

/** The service's base as the editor's opening read it: null when it holds none for this host. */
interface ServiceBase {
  readonly sharingGeneration: number;
  readonly mapping: SettingsSaveMapping;
  readonly expectedLiveRevision: number | null;
}

/**
 * The one place a save's base is chosen: the service's, read when the editor
 * opened. It throws where that read failed or fails now, and the save's base
 * is then its own receipt (`followUnread`), never this read made at the save.
 */
async function serviceBase(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
): Promise<ServiceBase | null> {
  const { queryClient, hostId } = scope;
  // A base read this save makes goes out on the save's own sign-in.
  const reads: EditBaseScope = { ...scope, source: () => operation.cloud };
  const shown = <T>(
    queryKey: QueryKey,
    fetch: () => Promise<T>,
  ): Promise<T> =>
    failedAtOpening(queryClient, queryKey)
      ? Promise.reject(new Error("The editor opened without this base"))
      : fetch();
  const rowsOf = async (kind: string, key: string) => {
    const query = saveItemsQuery(reads, kind);
    const rows = await shown(query.queryKey, () =>
      queryClient.fetchQuery(query),
    );
    return rows.filter((row) => row.key === key);
  };
  const hostQuery = saveHostQuery(reads, hostId);
  const host = await shown(hostQuery.queryKey, () =>
    queryClient.fetchQuery(hostQuery),
  );
  if (host === null) return null;
  const address = settingsSaveBaseAddress(save);
  const baseRows =
    address === null ? [] : await rowsOf(address.kind, address.key);
  const mapping = settingsSaveItemEdit(save, {
    rows: baseRows.map((row) => ({ os: row.os, value: row.value })),
    hostOs: host.hostOs,
  });
  if (mapping.kind !== "proposal") {
    return {
      sharingGeneration: host.sharingGeneration,
      mapping,
      expectedLiveRevision: null,
    };
  }
  const { edit } = mapping;
  const editRows =
    address?.kind === edit.kind && address.key === edit.key
      ? baseRows
      : await rowsOf(edit.kind, edit.key);
  return {
    sharingGeneration: host.sharingGeneration,
    mapping,
    expectedLiveRevision: liveRowAt(editRows, edit.os)?.revision ?? null,
  };
}

/**
 * A save from an editor that opened without the service: its base is the
 * receipt of its own proposal, no newer than the copy the editor was shown.
 */
async function followUnread(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
  accountId: string,
): Promise<PendingSettingsSave> {
  const { coordinator, queryClient, environmentId, hostId, client } = scope;
  const query = shownCopyQuery(scope, hostId, client);
  if (failedAtOpening(queryClient, query.queryKey)) return NOTHING_TO_FOLLOW;
  const shownRevision = await queryClient.fetchQuery(query);
  // Nothing is remembered for a press whose sign-in has ended.
  if (!operation.cloud.onOriginSignIn()) {
    return { kind: "abandoned", method: save.method };
  }
  const mapping = settingsSaveItemEditUnread(save);
  const beginning = await coordinator.beginUnread(
    mapping,
    { accountId, environmentId, hostId, shownRevision },
    () => {
      if (mapping.kind !== "proposal") return;
      void keepOwnWrite(scope, operation, mapping.edit).catch(() => undefined);
    },
  );
  if (beginning.kind === "account_changed") {
    return { kind: "abandoned", method: save.method };
  }
  if (beginning.kind === "nothing_to_remember") return NOTHING_TO_FOLLOW;
  return {
    kind: "send",
    proposalId: beginning.proposalId,
    answered: () => {
      void beginning.answered();
    },
    failed: () => undefined,
  };
}

async function followSave(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
  accountId: string,
): Promise<PendingSettingsSave> {
  const { coordinator, environmentId, hostId } = scope;
  let base: ServiceBase | null;
  try {
    base = await serviceBase(scope, operation, save);
  } catch {
    return followUnread(scope, operation, save, accountId);
  }
  if (base === null) return NOTHING_TO_FOLLOW;
  const { mapping } = base;
  if (mapping.kind !== "proposal") return NOTHING_TO_FOLLOW;
  const { edit } = mapping;
  // Nothing is remembered for a press whose sign-in has ended.
  if (!operation.cloud.onOriginSignIn()) {
    return { kind: "abandoned", method: save.method };
  }
  const beginning = await coordinator.begin(
    mapping,
    {
      accountId,
      environmentId,
      hostId,
      sharingGeneration: base.sharingGeneration,
      expectedLiveRevision: base.expectedLiveRevision,
    },
    () => {
      void keepOwnWrite(scope, operation, edit).catch(() => undefined);
    },
  );
  if (beginning.kind === "account_changed") {
    return { kind: "abandoned", method: save.method };
  }
  if (beginning.kind === "nothing_to_remember") return NOTHING_TO_FOLLOW;
  const { ticket } = beginning;
  return {
    kind: "send",
    proposalId: ticket.id,
    answered: () => {
      void coordinator.settle(ticket, true);
    },
    failed: () => {
      void coordinator.settle(ticket, false);
    },
  };
}

function useSaveScope(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
): SaveScope | null {
  const [session] = useState(() => crypto.randomUUID());
  const [ledger] = useState(createSaveLedger);
  const coordinator = useSettingsSaveCoordinator();
  const hostId = useRequesterHostId(client);
  const environmentRead = useEnvironmentHostReadQuery(
    client,
    hostId,
    coordinator !== null && client !== null,
  );
  const environmentId =
    environmentRead.kind === "binding"
      ? (environmentRead.query.data?.environment.environmentId ?? null)
      : null;
  const viewerId = useCloudChatViewerId();
  const source = useEnvironmentCloud();
  const queryClient = useQueryClient();
  const scope = useMemo<SaveScope | null>(
    () =>
      coordinator === null ||
      client === null ||
      source === null ||
      environmentId === null ||
      hostId === null ||
      viewerId.length === 0
        ? null
        : {
            coordinator,
            client,
            queryClient,
            source,
            environmentId,
            hostId,
            viewerId,
            session,
            ledger,
          },
    [
      coordinator,
      client,
      queryClient,
      source,
      environmentId,
      hostId,
      viewerId,
      session,
      ledger,
    ],
  );

  const base: EditBaseScope = {
    source: scope?.source ?? null,
    environmentId: environmentId ?? "",
    viewerId,
    session,
  };
  useQuery({
    ...saveHostQuery(base, hostId ?? ""),
    enabled: scope !== null,
  });
  useQuery({
    ...shownCopyQuery(base, hostId ?? "", client),
    enabled: scope !== null,
  });
  useQueries({
    queries: kinds.map((kind) => ({
      ...saveItemsQuery(base, kind),
      enabled: scope !== null,
    })),
  });
  return scope;
}

/**
 * A host in no environment, one authn does not list, or a failed read remembers
 * nothing: the save still goes, and its hold waits for one click.
 */
export function useSettingsSave(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
): PrepareSettingsSave {
  const scope = useSaveScope(client, kinds);
  return useCallback(
    async (
      save: SettingsSave,
      sentOn: string | null,
      origin: SettingsSaveOrigin,
    ): Promise<PendingSettingsSave> => {
      // SettingsSave enumerates host writes, never named authn row writes.
      // A press with no sign-in stays host-only even if an account appears.
      if (origin.kind === "no_sign_in_at_press") return NOTHING_TO_FOLLOW;
      const pressedOn = origin.operation;
      if (!pressedOn.onOriginSignIn()) {
        return { kind: "abandoned", method: save.method };
      }
      if (scope === null) return NOTHING_TO_FOLLOW;
      // A save prepared once anyone else is signed in is not sent.
      const isEditorsAccount = (): boolean =>
        signedInViewer() === scope.viewerId;
      if (!isEditorsAccount()) {
        return { kind: "abandoned", method: save.method };
      }
      if (sentOn !== scope.hostId) return NOTHING_TO_FOLLOW;
      const accountId = scope.coordinator.account();
      if (accountId === null) return NOTHING_TO_FOLLOW;
      const operation: SaveOperation = {
        cloud: pressedOn,
        order: scope.ledger.take(),
      };
      let pending: PendingSettingsSave;
      try {
        pending = await followSave(scope, operation, save, accountId);
      } catch {
        pending = NOTHING_TO_FOLLOW;
      }
      if (
        pressedOn.onOriginSignIn() &&
        isEditorsAccount() &&
        scope.coordinator.account() === accountId
      ) {
        return pending;
      }
      // Pressed on a sign-in that has ended: not sent, and its remembered record is not out.
      if (pending.kind === "send") pending.failed();
      return { kind: "abandoned", method: save.method };
    },
    [scope],
  );
}

/** A host may say which item to look for, never that it exists. */
export type SettingsItemExists = (key: string) => Promise<boolean>;

export function useSettingsItemExists(
  client: HostClient<HostRpcRegistry> | null,
  kind: string,
): SettingsItemExists {
  const scope = useSaveScope(client, [kind]);
  return useCallback(
    async (key: string): Promise<boolean> => {
      if (scope === null) return false;
      try {
        const rows = await scope.queryClient.fetchQuery(
          saveItemsQuery(scope, kind),
        );
        return rows.filter((row) => row.key === key).length === 1;
      } catch {
        return false;
      }
    },
    [kind, scope],
  );
}
