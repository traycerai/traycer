import { useCallback, useEffect, useMemo, useState } from "react";
import {
  partialMatchKey,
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
  type SettingsSaveHost,
} from "@traycer-clients/shared/environment/settings-save-target";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import { settingValueSchema } from "@traycer/protocol/host/environment/settings-proposals";
import {
  sameShownCopy,
  settingsShownCopySchema,
  settingsShownRowsSchema,
  type SettingsShownCopy,
  type SettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";
import {
  canonicalSettingValue,
  settingsSaveBaseAddress,
  settingsSaveItemEdit,
  settingsSaveItemEditUnread,
  settingsSaveStatedOs,
  type SettingsItemEdit,
  type SettingsSave,
  type SettingsSaveMapping,
  type SettingsSaveMethod,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { useEnvironmentHostReadQuery } from "@/hooks/bots/use-environment-host-read-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  SettingsSaveBeginning,
  SettingsSaveCoordinator,
} from "@/lib/environment/settings-save-coordinator";
import type { PendingSettingsSave } from "@/lib/environment/settings-save-follow";
import type { SettingsSaveOrigin } from "@/lib/environment/settings-save-origin";
import { environmentQueryKeys } from "@/lib/query-keys";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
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

/** The read whose answer an editor shows the item a save writes. */
interface ShownRead {
  readonly method: keyof HostRpcRegistry & string;
  /** Whether a cached answer of that read is the kind the editor shows: a read can cache more than one. */
  readonly shows: (answer: object) => boolean;
  /** Whether the save names no OS and takes it from the row the read showed (`shownRows`). */
  readonly rowOs: boolean;
}

const EVERY_ANSWER = (): boolean => true;
const PROVIDER_ROWS = (answer: object): boolean => "providers" in answer;
const MCP_SERVERS = (answer: object): boolean => "servers" in answer;

const SHOWN_READS: Record<SettingsSaveMethod, ShownRead> = {
  "config.shell.set": {
    method: "config.shell.get",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.shell.reset": {
    method: "config.shell.get",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.shell.add": {
    method: "config.shell.get",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.shell.remove": {
    method: "config.shell.get",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.shell.revertArgs": {
    method: "config.shell.get",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.env.set": {
    method: "config.env.list",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.env.delete": {
    method: "config.env.list",
    shows: EVERY_ANSWER,
    rowOs: true,
  },
  "config.browser.set": {
    method: "config.browser.get",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
  "config.agentMemories.set": {
    method: "config.agentMemories.get",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
  "providers.setEnvOverride": {
    method: "providers.list",
    shows: PROVIDER_ROWS,
    rowOs: true,
  },
  "providers.deleteEnvOverride": {
    method: "providers.list",
    shows: PROVIDER_ROWS,
    rowOs: true,
  },
  "providers.usePackVersion": {
    method: "providers.list",
    shows: PROVIDER_ROWS,
    rowOs: false,
  },
  "providers.setPackPolicy": {
    method: "providers.list",
    shows: PROVIDER_ROWS,
    rowOs: false,
  },
  "providers.setEnabled": {
    method: "providers.list",
    shows: PROVIDER_ROWS,
    rowOs: false,
  },
  "providers.fallbackPolicy.set": {
    method: "providers.fallbackPolicy.get",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
  "providers.nativeMutate": {
    method: "providers.list",
    shows: MCP_SERVERS,
    rowOs: false,
  },
  "environment.setup.put": {
    method: "environment.setup.get",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
  "environment.agentDefinitions.put": {
    method: "environment.agentDefinitions.list",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
  "environment.agentDefinitions.delete": {
    method: "environment.agentDefinitions.list",
    shows: EVERY_ANSWER,
    rowOs: false,
  },
};

/** One answer of a save's display read as the save takes it: the copy it named, and that copy's rows. */
interface ShownAnswer {
  readonly copy: SettingsShownCopy;
  readonly rows: SettingsShownRows;
}

/** What each save's display read named on one computer, keyed by its spelling. */
type SeenCopies = Map<string, Map<string, ShownAnswer>>;

function noteShownCopy(
  seen: SeenCopies,
  hostId: string,
  queryKey: QueryKey,
  answer: unknown,
): void {
  if (typeof answer !== "object" || answer === null) return;
  for (const [method, read] of Object.entries(SHOWN_READS)) {
    if (
      !partialMatchKey(
        queryKey,
        hostQueryKeys.methodScope(hostId, read.method),
      ) ||
      !read.shows(answer)
    ) {
      continue;
    }
    const named =
      "shownCopy" in answer
        ? settingsShownCopySchema.safeParse(answer.shownCopy)
        : null;
    const copy: SettingsShownCopy = named?.success === true ? named.data : null;
    const listed =
      "shownRows" in answer
        ? settingsShownRowsSchema.safeParse(answer.shownRows)
        : null;
    const rows: SettingsShownRows =
      copy !== null && listed?.success === true ? listed.data : null;
    const shown = seen.get(method) ?? new Map<string, ShownAnswer>();
    shown.set(JSON.stringify({ copy, rows }), { copy, rows });
    seen.set(method, shown);
  }
}

/**
 * Every copy the reads an editor shows named on its computer while the editor
 * was open: a draft can be built on any answer the editor received, and
 * keeps its values through a later one.
 */
function useSeenCopies(
  queryClient: QueryClient,
  hostId: string | null,
): SeenCopies | null {
  const seen = useMemo<SeenCopies | null>(
    () => (hostId === null ? null : new Map()),
    [hostId],
  );
  useEffect(() => {
    if (seen === null || hostId === null) return;
    const cache = queryClient.getQueryCache();
    for (const query of cache.getAll()) {
      noteShownCopy(seen, hostId, query.queryKey, query.state.data);
    }
    return cache.subscribe((event) => {
      const query = cache.get(event.query.queryHash);
      if (query === undefined) return;
      noteShownCopy(seen, hostId, query.queryKey, query.state.data);
    });
  }, [queryClient, hostId, seen]);
  return seen;
}

/**
 * Every answer the read an editor shows gave while it was open, as the press
 * found them: its draft may be built on any of them, and keeps its values
 * through a later one.
 */
function shownAtPress(
  queryClient: QueryClient,
  hostId: string,
  method: SettingsSaveMethod,
  seen: SeenCopies,
): readonly ShownAnswer[] {
  for (const query of queryClient.getQueryCache().getAll()) {
    noteShownCopy(seen, hostId, query.queryKey, query.state.data);
  }
  return [...(seen.get(method)?.values() ?? [])];
}

/** The one copy every answer named; null when one named none (an older computer's), or two differ. */
function copyShown(
  shown: readonly ShownAnswer[],
): NonNullable<SettingsShownCopy> | null {
  const copy = shown.at(0)?.copy ?? null;
  return copy !== null &&
    shown.every((answer) => sameShownCopy(answer.copy, copy))
    ? copy
    : null;
}

/**
 * The OS row a save that names none writes, as every answer showed it: the
 * row the shown copy holds for the item. With none, the computer proposes
 * `any` (`ItemUploads`), and the service refuses a hold on any other row.
 * Null when an answer named no rows or two rows for the item, or two answers
 * differ.
 */
function rowOsShown(
  shown: readonly ShownAnswer[],
  key: string,
): EnvironmentOs | null {
  const oses = shown.map(({ rows }) => {
    if (rows === null) return null;
    const named = new Set(
      rows.filter((row) => row.key === key).map((row) => row.os),
    );
    if (named.size > 1) return null;
    return [...named].at(0) ?? "any";
  });
  const first = oses.at(0) ?? null;
  return first !== null && oses.every((os) => os === first) ? first : null;
}

/**
 * The editor's reads answered before a save was pressed. A save uses only
 * these and reads nothing itself: a read answered later, the opening's own
 * included, may be newer than what the editor showed.
 */
type OpeningReads = ReadonlySet<string>;

function openingReads(queryClient: QueryClient, session: string): OpeningReads {
  return new Set(
    queryClient
      .getQueryCache()
      .findAll({
        predicate: (query) =>
          query.queryKey.at(-1) === session && query.state.status === "success",
      })
      .map((query) => query.queryHash),
  );
}

function openingAnswer<T>(
  queryClient: QueryClient,
  opening: OpeningReads,
  queryKey: QueryKey,
): T | undefined {
  const query = queryClient.getQueryCache().find<T>({ queryKey, exact: true });
  return query !== undefined && opening.has(query.queryHash)
    ? query.state.data
    : undefined;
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
  readonly queryClient: QueryClient;
  readonly source: EnvironmentCloudSource;
  readonly environmentId: string;
  readonly hostId: string;
  readonly viewerId: string;
  readonly session: string;
  readonly ledger: SaveLedger;
  readonly seen: SeenCopies;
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
  readonly opening: OpeningReads;
  readonly shown: readonly ShownAnswer[];
}

/** The service's base as the editor's opening read it: null when it holds none for this host. */
interface ServiceBase {
  readonly sharingGeneration: number;
  readonly mapping: SettingsSaveMapping;
  readonly expectedLiveRevision: number | null;
}

type ServiceBaseAnswer =
  | { readonly kind: "base"; readonly base: ServiceBase | null }
  /** No read of the service had answered: the base is the save's own receipt. */
  | { readonly kind: "unread" }
  /** Some had answered and some had not: nothing the computer says stands in for the rest. */
  | { readonly kind: "partly_read" };

/**
 * The one place a save's base is chosen: the service's, as the editor's
 * opening read it. A save never reads the service itself, and its base is the
 * computer's receipt (`followUnread`) only when none of those reads answered.
 */
function serviceBase(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
): ServiceBaseAnswer {
  const { queryClient, hostId } = scope;
  const answered = { any: false, all: true };
  const atOpening = <T>(queryKey: QueryKey): T | undefined => {
    const answer = openingAnswer<T>(queryClient, operation.opening, queryKey);
    if (answer === undefined) answered.all = false;
    else answered.any = true;
    return answer;
  };
  const outcome = (base: ServiceBase | null): ServiceBaseAnswer => {
    if (answered.all) return { kind: "base", base };
    return answered.any ? { kind: "partly_read" } : { kind: "unread" };
  };
  const rowsOf = (kind: string, key: string): readonly AuthnItemRow[] =>
    (
      atOpening<readonly AuthnItemRow[]>(
        saveItemsQuery(scope, kind).queryKey,
      ) ?? []
    ).filter((row) => row.key === key);
  const host = atOpening<SettingsSaveHost | null>(
    saveHostQuery(scope, hostId).queryKey,
  );
  const address = settingsSaveBaseAddress(save);
  const baseRows = address === null ? [] : rowsOf(address.kind, address.key);
  if (host === undefined || host === null) return outcome(null);
  const mapping = settingsSaveItemEdit(save, {
    rows: baseRows.map((row) => ({ os: row.os, value: row.value })),
    hostOs: host.hostOs,
  });
  if (mapping.kind !== "proposal") {
    return outcome({
      sharingGeneration: host.sharingGeneration,
      mapping,
      expectedLiveRevision: null,
    });
  }
  const { edit } = mapping;
  const editRows =
    address?.kind === edit.kind && address.key === edit.key
      ? baseRows
      : rowsOf(edit.kind, edit.key);
  return outcome({
    sharingGeneration: host.sharingGeneration,
    mapping,
    expectedLiveRevision: liveRowAt(editRows, edit.os)?.revision ?? null,
  });
}

/**
 * A save from an editor that opened without the service: its base is the
 * receipt of its own proposal, made in the copy the editor was shown.
 */
async function followUnread(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
  accountId: string,
): Promise<PendingSettingsSave> {
  const { coordinator, environmentId, hostId } = scope;
  const shownCopy = copyShown(operation.shown);
  if (shownCopy === null) return NOTHING_TO_FOLLOW;
  // Nothing is remembered for a press whose sign-in has ended.
  if (!operation.cloud.onOriginSignIn()) {
    return { kind: "abandoned", method: save.method };
  }
  const mapping = settingsSaveItemEditUnread(save);
  if (mapping.kind !== "proposal") return NOTHING_TO_FOLLOW;
  // A save that names no OS lands on the row its editor showed, or is not remembered.
  const statedOs = SHOWN_READS[save.method].rowOs
    ? rowOsShown(operation.shown, mapping.edit.key)
    : settingsSaveStatedOs(save);
  if (SHOWN_READS[save.method].rowOs && statedOs === null) {
    return NOTHING_TO_FOLLOW;
  }
  const beginning = await coordinator.beginUnread(
    mapping,
    {
      accountId,
      environmentId,
      hostId,
      shownCopy,
      statedOs,
    },
    () => {
      void keepOwnWrite(scope, operation, mapping.edit).catch(() => undefined);
    },
  );
  return followBeginning(coordinator, save, beginning);
}

/** What a save sends and settles once its memory has begun it. */
function followBeginning(
  coordinator: SettingsSaveCoordinator,
  save: SettingsSave,
  beginning: SettingsSaveBeginning,
): PendingSettingsSave {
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

async function followSave(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
  accountId: string,
): Promise<PendingSettingsSave> {
  const { coordinator, environmentId, hostId } = scope;
  const read = serviceBase(scope, operation, save);
  if (read.kind === "unread") {
    return followUnread(scope, operation, save, accountId);
  }
  if (read.kind === "partly_read" || read.base === null) {
    return NOTHING_TO_FOLLOW;
  }
  const { base } = read;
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
  return followBeginning(coordinator, save, beginning);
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
  const seen = useSeenCopies(queryClient, hostId);
  const scope = useMemo<SaveScope | null>(
    () =>
      coordinator === null ||
      source === null ||
      environmentId === null ||
      hostId === null ||
      seen === null ||
      viewerId.length === 0
        ? null
        : {
            coordinator,
            queryClient,
            source,
            environmentId,
            hostId,
            viewerId,
            session,
            ledger,
            seen,
          },
    [
      coordinator,
      queryClient,
      source,
      environmentId,
      hostId,
      viewerId,
      session,
      ledger,
      seen,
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
        opening: openingReads(scope.queryClient, scope.session),
        shown: shownAtPress(
          scope.queryClient,
          scope.hostId,
          save.method,
          scope.seen,
        ),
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
