import { markRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCallback, useMemo } from "react";
import {
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { AuthnItemRow } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import {
  NEEDS_PERMISSION_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ConfigurationItemWrite } from "@traycer-clients/shared/environment/configuration-settings";
import { writeForExpectedHost } from "@traycer-clients/shared/environment/expected-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ENVIRONMENT_WRITE_STALE_CODE,
  type EnvironmentStaleWrite,
} from "@traycer/protocol/framework/environment-stale-write";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  readSettingsItemRows,
  readSettingsSaveHost,
} from "@traycer-clients/shared/environment/settings-save-target";
import { canonicalEnvOverrideKey } from "@traycer/protocol/host/environment/env-override-key";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import { settingValueSchema } from "@traycer/protocol/host/environment/settings-proposals";
import {
  canonicalSettingValue,
  settingsSaveBaseAddress,
  settingsSaveItemEdit,
  settingsSaveNamedItem,
  settingsSaveNamedItemEdit,
  settingsSaveUnchangedPut,
  type ComputerNamedSave,
  type SettingsItemEdit,
  type SettingsSave,
  type SettingsSaveBase,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { useEnvironmentHostReadQuery } from "@/hooks/environment/use-environment-host-read-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import {
  beginEnvironmentItemWriteForHost,
  useEnvironmentCloud,
  useAwaitedEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import {
  useKeepSave,
  type SavedOnComputer,
} from "@/hooks/environment/use-kept-saves";
import type { KeptChange, KeptSaves } from "@/lib/environment/kept-saves";
import {
  knownRevision,
  noteItemDeleted,
  noteItemSaved,
} from "@/lib/environment/revision-reads";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import {
  ConfigurationNotReadError,
  SettingsSaveSignInEndedError,
  type PendingSettingsSave,
  type SaveNotice,
  type ServiceSave,
} from "@/lib/environment/settings-save-follow";
import { staleWriteMessage } from "@/lib/environment/stale-write";
import type { SettingsSaveOrigin } from "@/lib/environment/settings-save-origin";
import { environmentQueryKeys } from "@/lib/query-keys";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  useSaveNotice,
  signedInViewer,
} from "@/hooks/environment/use-save-notice";
import {
  useCanEditConfiguration,
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  useSettingsSaveEditor,
  type SaveLedger,
} from "@/providers/settings-save-editor-context";

/**
 * On a computer running Personal — or a pack policy save initiated from a
 * Personal or Team environment page — writes the save to the service instead of
 * the computer. Not followed on any host but the requester's; not sent once
 * the pressed sign-in ended.
 */
export type PrepareSettingsSave = (
  save: SettingsSave,
  sentOn: string | null,
  origin: SettingsSaveOrigin,
) => Promise<PendingSettingsSave>;

const NOTHING_TO_FOLLOW: PendingSettingsSave = { kind: "send" };

// The revision edited over is the one read when the editor opened, so the service
// refuses the write as stale once a newer value from elsewhere lands.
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
    meta: signInReadMeta(viewerId, null),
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
    meta: signInReadMeta(viewerId, null),
    queryFn:
      source === null
        ? skipToken
        : () =>
            readForViewer(source, viewerId, (cloud) =>
              readSettingsItemRows(cloud, environmentId, kind),
            ),
  });
}

function liveRowAt(
  rows: readonly AuthnItemRow[],
  os: EnvironmentOs | null,
): AuthnItemRow | undefined {
  return isAllOs(os)
    ? rows.find((row) => isAllOs(row.os))
    : rows.find((row) => row.os === os);
}

interface SaveScope {
  readonly queryClient: QueryClient;
  readonly source: EnvironmentCloudSource;
  readonly environmentId: string;
  readonly hostId: string;
  readonly viewerId: string;
  readonly session: string;
  readonly ledger: SaveLedger;
  /** The host runs the person's own environment, which takes its saves from the service. */
  readonly runsPersonal: boolean;
  /** True when a pack policy save originated from an editable Personal or Team pool page. */
  readonly fromPoolPage: boolean;
  /** The requester host, which names the item of an act only it can name. */
  readonly client: HostClient<HostRpcRegistry>;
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
  const current = liveRowAt(
    rows.filter((candidate) => candidate.key === edit.key),
    edit.os,
  );
  const others = rows.filter((candidate) => candidate !== current);
  return row === null ? others : [...others, row];
}

/**
 * Only a row holding the value this editor's own save wrote moves the base; a
 * row with another value leaves it. A read answered after a later save moved
 * the same row's base leaves it there.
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
  const { queryKey } = saveItemsQuery(scope, edit.kind);
  // A read already out was sent before this save, so its answer must not
  // replace the base the save moves. With no base held yet, it is the only
  // read there is, and it lands.
  if (queryClient.getQueryData(queryKey) !== undefined)
    void queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, (held) =>
    held === undefined ? held : withOwnWrite(held, edit, row),
  );
}

/** What follows the service's answer to a save on the computer it was made on. */
type AfterServiceAnswer = (
  computer: SavedOnComputer,
  saved: boolean,
) => Promise<void> | void;

interface SaveOperation {
  readonly cloud: EnvironmentCloud;
  readonly order: number;
  readonly notice: SaveNotice;
  readonly afterAnswer: AfterServiceAnswer;
}

/** A base read a save makes goes out on the save's own sign-in. */
function saveReads(scope: SaveScope, operation: SaveOperation): EditBaseScope {
  return { ...scope, source: () => operation.cloud };
}

function rowsReader(
  queryClient: QueryClient,
  reads: EditBaseScope,
): (kind: string, key: string) => Promise<AuthnItemRow[]> {
  return async (kind, key) => {
    const rows = await queryClient.fetchQuery(saveItemsQuery(reads, kind));
    if (kind !== "env_override") {
      return rows.filter((row) => row.key === key);
    }
    const canonical = canonicalEnvOverrideKey(key);
    return rows.filter((row) => canonicalEnvOverrideKey(row.key) === canonical);
  };
}

async function followPress(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
): Promise<PendingSettingsSave> {
  // Where such an act goes is the computer's to say, never authn's host row,
  // which a move or a Stop clears before the act reaches the computer.
  if (scope.runsPersonal && isComputerNamedSave(save)) {
    return followNamedItem(scope, operation, save);
  }
  return followSave(scope, operation, save).catch((error: unknown) => {
    if (scope.fromPoolPage) {
      return {
        kind: "refused",
        error:
          error instanceof HostRpcError
            ? error
            : new HostRpcError({
                code: "RPC_ERROR",
                message: "Couldn't read these settings. Nothing was saved.",
                requestId: "",
                method: save.method,
                fatalDetails: null,
              }),
      };
    }
    return NOTHING_TO_FOLLOW;
  });
}

function isSameWriteScope(
  address: { readonly kind: string; readonly key: string } | null,
  edit: SettingsItemEdit,
): boolean {
  if (address === null || address.kind !== edit.kind) return false;
  if (address.key === edit.key) return true;
  return (
    edit.kind === "env_override" &&
    canonicalEnvOverrideKey(address.key) === canonicalEnvOverrideKey(edit.key)
  );
}

/** Any other computer is sent the save directly unless this is an editable pool-page pack save. */
async function followSave(
  scope: SaveScope,
  operation: SaveOperation,
  save: SettingsSave,
): Promise<PendingSettingsSave> {
  if (!scope.runsPersonal && !scope.fromPoolPage) return NOTHING_TO_FOLLOW;
  const { queryClient, environmentId, hostId } = scope;
  const reads = saveReads(scope, operation);
  const rowsOf = rowsReader(queryClient, reads);
  const host = await queryClient.fetchQuery(saveHostQuery(reads, hostId));
  if (host === null) {
    return scope.fromPoolPage
      ? { kind: "refused", error: computerLeft(save.method) }
      : NOTHING_TO_FOLLOW;
  }
  const address = settingsSaveBaseAddress(save);
  const baseRows =
    address === null ? [] : await rowsOf(address.kind, address.key);
  const base: SettingsSaveBase = {
    rows: baseRows.map((row) => ({
      os: row.os,
      value: row.value,
      key: row.key,
      revision: row.revision,
    })),
    hostOs: host.hostOs,
  };
  const mapping = settingsSaveItemEdit(save, base);
  if (mapping.kind !== "proposal") {
    return unchangedOnService(environmentId, save, base, baseRows);
  }
  const { edit } = mapping;
  const scopeRows = isSameWriteScope(address, edit)
    ? baseRows
    : await rowsOf(edit.kind, edit.key);
  const editRows = scopeRows.filter((row) => row.key === edit.key);
  // Nothing is written for a press whose sign-in has ended.
  if (!operation.cloud.onOriginSignIn()) {
    return { kind: "abandoned", method: save.method };
  }
  const revision = liveRowAt(editRows, edit.os)?.revision ?? null;
  return {
    kind: "service",
    write: () =>
      writeToService(scope, operation, {
        edit,
        revision: revisionShown(save, revision),
        method: save.method,
      }),
  };
}

function isComputerNamedSave(save: SettingsSave): save is ComputerNamedSave {
  return (
    save.method === "providers.setEnabled" ||
    save.method === "providers.nativeMutate"
  );
}

/**
 * An account's act, or a provider's MCP server remove or tool toggle, on a
 * computer running Personal. Which item it edits only the computer decides: it
 * proves a folder signed in to another account is not the item's, and which
 * provider's entry holds a server, under which key. It is written to the
 * service by the item the computer names in its list (`environmentItems`).
 * Only an answer hands the act to the computer: one that names no item for it
 * in the save's environment, or a computer too old to say. Any other, and any
 * read that fails, sends it nowhere: the computer's own act where it is now
 * could remove what its move kept.
 */
async function followNamedItem(
  scope: SaveScope,
  operation: SaveOperation,
  save: ComputerNamedSave,
): Promise<PendingSettingsSave> {
  const failedText = actFailedText(save);
  // A provider's own switch is no account's act: it names no item.
  if (failedText === null) return NOTHING_TO_FOLLOW;
  const refused: PendingSettingsSave = {
    kind: "refused",
    error: new HostRpcError({
      code: "RPC_ERROR",
      message: failedText,
      requestId: "",
      method: save.method,
      fatalDetails: null,
    }),
  };
  try {
    return (await namedItemSave(scope, operation, save)) ?? refused;
  } catch {
    return refused;
  }
}

/** The line the act's page gives a failed save of it (its toast's fallback). */
function actFailedText(save: ComputerNamedSave): string | null {
  if (save.method === "providers.nativeMutate") {
    const mutation = save.request.mutation;
    if (
      mutation.kind !== "mcp" ||
      mutation.scope !== "global" ||
      (mutation.mutation.action !== "remove" &&
        mutation.mutation.action !== "toggleTool")
    )
      return null;
    return "Couldn't update MCP server.";
  }
  switch (save.request.profileAction?.type) {
    case "remove":
      return "Couldn't remove profile.";
    case "rename":
      return "Couldn't rename profile.";
    case "recolor":
      return "Couldn't recolor profile.";
    default:
      return null;
  }
}

/** Null for an item the computer names that the service holds no editable row of. */
async function namedItemSave(
  scope: SaveScope,
  operation: SaveOperation,
  save: ComputerNamedSave,
): Promise<PendingSettingsSave | null> {
  const { environmentItems } = await scope.client.request("providers.list", {
    native: null,
  });
  if (environmentItems === undefined) return NOTHING_TO_FOLLOW;
  const { placement } = environmentItems;
  if (placement.kind === "unsettled")
    return {
      kind: "refused",
      error: new ConfigurationNotReadError(save.method),
    };
  if (
    placement.kind === "none" ||
    placement.environmentId !== scope.environmentId
  )
    return { kind: "refused", error: computerLeft(save.method) };
  const address = settingsSaveNamedItem(save, environmentItems);
  if (address === null) return NOTHING_TO_FOLLOW;
  const rows = await rowsReader(scope.queryClient, saveReads(scope, operation))(
    address.kind,
    address.key,
  );
  // Neither an account's nor a server's item has per-OS rows.
  const mapping = settingsSaveNamedItemEdit(save, address.key, {
    rows: rows.map((row) => ({ os: row.os, value: row.value })),
    hostOs: null,
  });
  if (mapping.kind !== "proposal") return null;
  const { edit } = mapping;
  return {
    kind: "service",
    write: () =>
      writeToService(scope, operation, {
        edit,
        revision: liveRowAt(rows, edit.os)?.revision ?? null,
        method: save.method,
      }),
  };
}

/**
 * The revision a service write edits over: the one the editor showed, for a
 * save that names it (null for a new one), else the row's this save read.
 */
function revisionShown(save: SettingsSave, read: number | null): number | null {
  switch (save.method) {
    case "environment.setup.put":
      return save.request.expectedRevision;
    default:
      return read;
  }
}

/**
 * A save on a computer running Personal that makes no edit: a put of the value
 * the service already holds is saved, and the computer, which would refuse
 * it, is not sent it. Any other is the computer's own.
 */
function unchangedOnService(
  environmentId: string,
  save: SettingsSave,
  base: SettingsSaveBase,
  baseRows: readonly AuthnItemRow[],
): PendingSettingsSave {
  const unchanged = settingsSaveUnchangedPut(save, base);
  if (unchanged === null) return NOTHING_TO_FOLLOW;
  const matchedRows =
    unchanged.kind === "env_override"
      ? baseRows.filter((row) => row.key === unchanged.key)
      : baseRows;
  const saved: ServiceSave = {
    environmentId,
    revision: liveRowAt(matchedRows, unchanged.os)?.revision ?? null,
  };
  return { kind: "service", write: () => Promise.resolve(saved) };
}

interface ServiceWrite {
  readonly edit: SettingsItemEdit;
  /** The revision the write edits over; null for a row the editor showed none of. */
  readonly revision: number | null;
  readonly method: SettingsSave["method"];
}

/**
 * The edit the computer would refuse, written as the cloud page writes it: on
 * the press's sign-in and at the revision the editor read. It holds only while
 * the computer is still in the environment its placement named: one that has
 * left saves nothing there.
 */
async function writeToService(
  scope: SaveScope,
  operation: SaveOperation,
  { edit, revision, method }: ServiceWrite,
): Promise<ServiceSave> {
  const { client, environmentId, hostId, queryClient } = scope;
  const { cloud, notice } = operation;
  const send = beginEnvironmentItemWriteForHost(
    () => cloud,
    (answer) =>
      operation.afterAnswer(
        { client, hostId, environmentId, pressed: { cloud, notice } },
        answer.outcome === "saved",
      ),
  );
  const address = {
    environmentId,
    kind: edit.kind,
    key: edit.key,
    os: edit.os,
    revision,
  };
  const write: ConfigurationItemWrite =
    edit.operation === "put"
      ? {
          method: "PUT",
          request: { ...address, value: edit.value, from: null },
        }
      : { method: "DELETE", request: address };
  const knownWhenSent = knownRevision(queryClient, environmentId);
  const answer = await writeForExpectedHost(
    {
      environmentId,
      expectedHost: expectedHostOf(scope.client, scope.hostId, queryClient),
    },
    (hostId) => send(write, hostId),
    (written) => written.outcome === "host_not_bound",
    () => operation.cloud.onOriginSignIn(),
  );
  const stored = answer.outcome === "saved";
  if (stored && edit.operation === "put")
    noteItemSaved(queryClient, address, answer.movedTo);
  if (stored && edit.operation === "delete")
    noteItemDeleted(queryClient, address, knownWhenSent);
  void refreshReadsAfterItemWrite(
    queryClient,
    environmentId,
    stored,
    ITEM_READS,
  );
  if (answer.outcome === "saved") {
    await keepOwnWrite(scope, operation, edit).catch(() => undefined);
    return { environmentId, revision: answer.revision };
  }
  if (answer.outcome === "host_not_bound") throw computerLeft(method);
  // The revision edited over is no longer the row's: the next save reads it again.
  void queryClient.invalidateQueries({
    queryKey: saveItemsQuery(scope, edit.kind).queryKey,
    exact: true,
  });
  throw refusedServiceSave(answer, method);
}

function computerLeft(method: string): HostRpcError {
  return new HostRpcError({
    code: "host-left-environment",
    message:
      "These settings no longer apply to this computer. Nothing was saved.",
    requestId: "",
    method,
    fatalDetails: null,
  });
}

/** The refusal a host gives the same answer, so the page's own handling reads it. */
function refusedServiceSave(
  answer: Exclude<
    EnvironmentConfigurationItemWriteResponse,
    { readonly outcome: "saved" }
  >,
  method: string,
): HostRpcError {
  if (answer.outcome === "forbidden") {
    return new HostRpcError({
      code: "E_ROLE_FORBIDDEN",
      message: NEEDS_PERMISSION_MESSAGE,
      requestId: "",
      method,
      fatalDetails: null,
    });
  }
  const staleWrite: EnvironmentStaleWrite = {
    changedBy: { kind: "dashboard" },
    currentRevision: answer.current?.revision ?? null,
  };
  return new HostRpcError({
    code: ENVIRONMENT_WRITE_STALE_CODE,
    message: staleWriteMessage(staleWrite),
    requestId: "",
    method,
    fatalDetails: null,
    staleWrite,
  });
}

function resolvePoolSaveTarget(
  configurationSource: ConfigurationSource,
  canEditConfiguration: boolean,
  kinds: readonly string[],
): {
  readonly poolReadOnly: boolean;
  readonly poolEnvironmentId: string | null;
  readonly readHostEnvironment: boolean;
} {
  if (configurationSource.kind !== "pool") {
    return {
      poolReadOnly: false,
      poolEnvironmentId: null,
      readHostEnvironment: true,
    };
  }
  if (!canEditConfiguration) {
    return {
      poolReadOnly: true,
      poolEnvironmentId: null,
      readHostEnvironment: false,
    };
  }
  const poolEnvironmentId = kinds.includes("pack_policy")
    ? configurationSource.environmentId
    : null;
  return {
    poolReadOnly: false,
    poolEnvironmentId,
    readHostEnvironment: poolEnvironmentId === null,
  };
}

function useSaveScope(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
): SaveScope | null {
  const { session, ledger } = useSettingsSaveEditor();
  const configurationSource = useConfigurationSource();
  const canEditConfiguration = useCanEditConfiguration();
  const hostId = useRequesterHostId(client);
  const { poolReadOnly, poolEnvironmentId, readHostEnvironment } =
    resolvePoolSaveTarget(configurationSource, canEditConfiguration, kinds);
  const environmentRead = useEnvironmentHostReadQuery(
    client,
    hostId,
    client !== null && readHostEnvironment,
  );
  const environment =
    readHostEnvironment && environmentRead.kind === "binding"
      ? (environmentRead.query.data?.environment ?? null)
      : null;
  const environmentId = poolReadOnly
    ? null
    : (poolEnvironmentId ?? environment?.environmentId ?? null);
  const fromPoolPage = poolEnvironmentId !== null;
  const runsPersonal = environment?.ownerKind === "user";
  const viewerId = useCloudChatViewerId();
  const source = useEnvironmentCloud();
  const queryClient = useQueryClient();
  const scope = useMemo<SaveScope | null>(
    () =>
      client === null ||
      source === null ||
      environmentId === null ||
      hostId === null ||
      viewerId.length === 0
        ? null
        : {
            queryClient,
            source,
            environmentId,
            hostId,
            viewerId,
            session,
            ledger,
            runsPersonal,
            fromPoolPage,
            client,
          },
    [
      queryClient,
      source,
      environmentId,
      hostId,
      viewerId,
      session,
      ledger,
      runsPersonal,
      fromPoolPage,
      client,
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
 * A host in no environment, one authn does not list, or a failed read: the
 * save goes to the computer. On a computer running Personal, an account or MCP
 * server act whose read fails goes nowhere (`followNamedItem`).
 */
function usePrepareSave(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
): (
  save: SettingsSave,
  sentOn: string | null,
  origin: SettingsSaveOrigin,
  afterAnswer: AfterServiceAnswer,
) => Promise<PendingSettingsSave> {
  const scope = useSaveScope(client, kinds);
  const notice = useSaveNotice();
  return useCallback(
    async (save, sentOn, origin, afterAnswer): Promise<PendingSettingsSave> => {
      // SettingsSave enumerates host writes, never named authn row writes.
      // A press with no sign-in stays host-only: once an account appears, the
      // write's own press refuses to send it (`sendOnPress`).
      if (origin.kind === "no_sign_in_at_press") return NOTHING_TO_FOLLOW;
      const pressedOn = origin.operation;
      // A press whose sign-in ended is not sent. Its page says so while it is
      // still open to the account that pressed it; a sign-in screen, or the
      // next account, is told nothing.
      const pressNotice = notice();
      const ended = (): PendingSettingsSave =>
        pressNotice.shows()
          ? {
              kind: "refused",
              error: markRequestNotSent(
                new SettingsSaveSignInEndedError(
                  save.method,
                  pressNotice,
                  null,
                  null,
                ),
              ),
            }
          : { kind: "abandoned", method: save.method };
      if (!pressedOn.onOriginSignIn()) return ended();
      if (scope === null) return NOTHING_TO_FOLLOW;
      // A save prepared once anyone else is signed in is not sent.
      const isEditorsAccount = (): boolean =>
        signedInViewer() === scope.viewerId;
      if (!isEditorsAccount()) return ended();
      if (sentOn !== scope.hostId) return NOTHING_TO_FOLLOW;
      const operation: SaveOperation = {
        cloud: pressedOn,
        order: scope.ledger.take(),
        notice: pressNotice,
        afterAnswer,
      };
      const pending = await followPress(scope, operation, save);
      if (
        pressedOn.onOriginSignIn() &&
        isEditorsAccount() &&
        pending.kind !== "abandoned"
      ) {
        return pending;
      }
      // Pressed on a sign-in that has ended: not sent.
      return ended();
    },
    [scope, notice],
  );
}

/**
 * For a save whose answer or next step is the computer's own: it lasts until
 * the computer has it.
 */
export function useSettingsSave(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
): PrepareSettingsSave {
  const prepare = usePrepareSave(client, kinds);
  const handOver = useAwaitedEnvironmentHandOver();
  return useCallback(
    (save, sentOn, origin) =>
      prepare(save, sentOn, origin, ({ environmentId }) =>
        handOver(environmentId),
      ),
    [handOver, prepare],
  );
}

/**
 * {@link PrepareSettingsSave}, naming what the save changes of the list. Null
 * for a save that lasts until the computer has it, as there.
 */
export type PrepareKeptSettingsSave<List> = (
  save: SettingsSave,
  sentOn: string | null,
  origin: SettingsSaveOrigin,
  change: KeptChange<List> | null,
) => Promise<PendingSettingsSave>;

/**
 * For a save the page can draw by itself: it ends at the service's answer, and
 * its value is drawn over the computer's list until the computer has it.
 */
export function useKeptSettingsSave<List>(
  client: HostClient<HostRpcRegistry> | null,
  kinds: readonly string[],
  kept: KeptSaves<List>,
): PrepareKeptSettingsSave<List> {
  const prepare = usePrepareSave(client, kinds);
  const keep = useKeepSave(kept);
  const handOver = useAwaitedEnvironmentHandOver();
  return useCallback(
    (save, sentOn, origin, change) =>
      prepare(save, sentOn, origin, async (computer, saved) => {
        const { hostId, environmentId } = computer;
        if (change === null) return handOver(environmentId);
        const client = resolveNamedHostClient(
          { hostClient: computer.client },
          hostId,
        );
        if (saved && client !== null) keep({ ...computer, client }, change);
        else void handOver(environmentId);
      }),
    [handOver, keep, prepare],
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
