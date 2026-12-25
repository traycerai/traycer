/**
 * A host that answers `epic.listChatRecords` title searches, for the tests of
 * every surface that reads them. Only the transport is faked: the client, the
 * query cache and the hooks above are the real ones.
 */
import { QueryClient } from "@tanstack/react-query";
import type {
  ChatRecordSummaryV116,
  ListChatRecordsRequestV117,
  ListChatRecordsResponseV117,
  TaskChatRole,
} from "@traycer/protocol/host/epic/chat-records";
import type { RpcErrorCode } from "@traycer/protocol/framework";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

export const TITLE_SEARCH_VIEWER_ID = "viewer-1";
export const TITLE_SEARCH_HOST_ID = mockLocalHostEntry.hostId;

export type SearchSelect = Extract<
  NonNullable<ListChatRecordsRequestV117["select"]>,
  { kind: "search" }
>;

export type PageReply = Extract<ListChatRecordsResponseV117, { kind: "page" }>;

export function chatRow(
  overrides: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  return {
    chatId: "chat-1",
    ownerUserId: TITLE_SEARCH_VIEWER_ID,
    originHostId: TITLE_SEARCH_HOST_ID,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    ownerEpoch: 0,
    parentKind: (overrides.parentChatId ?? null) === null ? "none" : "chat",
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ...overrides,
  };
}

function roleOf(row: ChatRecordSummaryV116): TaskChatRole {
  if (row.chatKind === "bot") return "bot";
  if (row.chatKind === "thread") return "thread";
  if (row.chatKind === "agent") return "agent";
  if (row.threadOf !== undefined) return "thread";
  return row.parentChatId === null ? "bot" : "agent";
}

export function invalidCursor(): HostRpcError {
  return new HostRpcError({
    code: "E_INVALID_ARGUMENT",
    message: "stale cursor",
    requestId: "req-stale",
    method: "epic.listChatRecords",
    fatalDetails: null,
  });
}

export function rpcFailure(code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: `failed with ${code}`,
    requestId: "req-failure",
    method: "epic.listChatRecords",
    fatalDetails: null,
  });
}

/** An `UNAUTHORIZED` the host marks retryable: its own passing trouble. */
export function retryableUnauthorized(): HostRpcError {
  return new HostRpcError({
    code: "UNAUTHORIZED",
    message: "signing key unavailable",
    requestId: "req-retryable",
    method: "epic.listChatRecords",
    fatalDetails: {
      code: "UNAUTHORIZED",
      reason: "signing key unavailable",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

/** What a scripted answer returns: a page, a failure to throw, or a held answer. */
export type ScriptedAnswer =
  | { readonly kind: "page"; readonly page: PageReply }
  | { readonly kind: "throw"; readonly error: HostRpcError }
  | { readonly kind: "hold"; readonly promise: Promise<PageReply> };

export interface TitleSearchHost {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  /** Every row the task holds, in the order a search answers them. */
  rows: ChatRecordSummaryV116[];
  /** Most rows one page carries, whatever `limit` asks. */
  pageSize: number;
  /**
   * Decides a search before the default matcher answers it; `null` lets the
   * default answer.
   */
  script: ((select: SearchSelect) => ScriptedAnswer | null) | null;
}

export function pageOf(
  chats: ReadonlyArray<ChatRecordSummaryV116>,
  next: string | null,
): PageReply {
  return { kind: "page", chats: [...chats], next };
}

/** Records that the host negotiated `epic.listChatRecords` at `1.minor`. */
export function negotiateListChatRecords(minor: number): void {
  recordNegotiatedHostManifest(TITLE_SEARCH_HOST_ID, {
    "epic.listChatRecords": { major: 1, minor },
  });
}

interface HostState {
  rows: ChatRecordSummaryV116[];
  pageSize: number;
  script: ((select: SearchSelect) => ScriptedAnswer | null) | null;
}

export function createTitleSearchHost(): TitleSearchHost {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const state: HostState = { rows: [], pageSize: 100, script: null };
  let requestSeq = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq += 1;
      return `req-${String(requestSeq)}`;
    },
    handlers: {
      "epic.listChatRecords": (params) => {
        const select = params.select;
        if (select === undefined || select.kind !== "search") {
          return {
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: [],
          };
        }
        const scripted = state.script === null ? null : state.script(select);
        if (scripted === null) return answerSearch(state, select);
        if (scripted.kind === "throw") return Promise.reject(scripted.error);
        if (scripted.kind === "hold") return scripted.promise;
        return scripted.page;
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    queryClient,
    messenger,
    get rows() {
      return state.rows;
    },
    set rows(value) {
      state.rows = value;
    },
    get pageSize() {
      return state.pageSize;
    },
    set pageSize(value) {
      state.pageSize = value;
    },
    get script() {
      return state.script;
    },
    set script(value) {
      state.script = value;
    },
  };
}

export interface RecordedSearch {
  readonly select: SearchSelect;
  readonly signal: AbortSignal;
  readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
}

/** Every title search that reached the host, oldest first. */
export function recordedSearches(host: TitleSearchHost): RecordedSearch[] {
  const searches: RecordedSearch[] = [];
  for (const call of host.messenger.calls) {
    const select = selectOf(call.params);
    if (select === null) continue;
    searches.push({
      select,
      signal: call.authority.abortSignal,
      requiredHostMethodVersion: call.requiredHostMethodVersion,
    });
  }
  return searches;
}

function selectOf(params: unknown): SearchSelect | null {
  if (typeof params !== "object" || params === null) return null;
  if (!("select" in params)) return null;
  const select: unknown = params.select;
  if (typeof select !== "object" || select === null) return null;
  return isSearch(select) ? select : null;
}

function isSearch(value: object): value is SearchSelect {
  return "kind" in value && value.kind === "search";
}

function answerSearch(state: HostState, select: SearchSelect): PageReply {
  const needle = select.text.toLowerCase();
  const inScope = state.rows.filter(
    (row) =>
      row.archived === (select.archived === "only") &&
      (select.roles === null || select.roles.includes(roleOf(row))) &&
      row.title.toLowerCase().includes(needle),
  );
  const start = select.after === null ? 0 : Number(select.after.slice(1));
  const size = Math.min(select.limit, state.pageSize);
  const chats = inScope.slice(start, start + size);
  const end = start + chats.length;
  return pageOf(chats, end < inScope.length ? `o${String(end)}` : null);
}
