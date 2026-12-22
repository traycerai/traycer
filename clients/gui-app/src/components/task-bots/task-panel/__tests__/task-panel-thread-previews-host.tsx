/**
 * A host that answers `epic.previewArchivedThreads` over the real wire shapes
 * of the protocol, for the tests of the Bots panel's archived-thread previews.
 * The panel mounts through the list fixture; the session host client under it
 * is a real `HostClient` over a mock messenger, so the request the panel sends
 * is the one the protocol's schema accepts and each reply is parsed by it.
 */
import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { act, render, type RenderResult } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ARCHIVED_BOT_PREVIEW_PAGE_ROWS,
  previewArchivedBotsRequestSchema,
  previewArchivedBotsResponseSchema,
  type ArchivedBotPreviewRow,
  type PreviewArchivedBotsRequest,
  type PreviewArchivedBotsResponse,
} from "@traycer/protocol/host/epic/archived-bot-preview";
import {
  ARCHIVED_THREAD_PREVIEW_PAGE_ROWS,
  previewArchivedThreadsRequestSchema,
  previewArchivedThreadsResponseSchema,
  type ArchivedThreadPreviewParent,
  type ArchivedThreadPreviewRow,
  type PreviewArchivedThreadsRequest,
  type PreviewArchivedThreadsResponse,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { requestContextFor } from "@/lib/chats/__tests__/chat-lookup-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  setShowArchived,
} from "./task-panel-bots-list-test-fixture";

const PREVIEW_METHOD = "epic.previewArchivedThreads";
const ROOTS_METHOD = "epic.previewArchivedBots";
const PAGE = ARCHIVED_THREAD_PREVIEW_PAGE_ROWS;

export function parentOf(chatId: string): ArchivedThreadPreviewParent {
  return { chatId, ownerUserId: OWNER, originHostId: HOST };
}

/** An archived thread of `parentId`, as the host's preview lists it. */
function previewThread(
  parentId: string,
  chatId: string,
  createdAt: number,
): ArchivedThreadPreviewRow {
  return {
    kind: "archive-thread-preview",
    chatId,
    ownerUserId: OWNER,
    originHostId: HOST,
    title: `Thread ${chatId}`,
    createdAt,
    updatedAt: createdAt,
    archived: true,
    archivedAt: createdAt,
    threadOf: parentId,
    chatKind: "thread",
    pendingMove: false,
  };
}

/** `count` archived threads of `parentId`, newest first, ids `<parent>-t<n>`. */
export function previewThreads(
  parentId: string,
  count: number,
): ArchivedThreadPreviewRow[] {
  return Array.from({ length: count }, (_, index) =>
    previewThread(parentId, `${parentId}-t${String(index)}`, 1_000 - index),
  );
}

/** The view token every reply carries. */
export const PREVIEW_VIEW = "view-1";

type PagesReply = Extract<PreviewArchivedThreadsResponse, { kind: "pages" }>;

/** The view token of the archived bot roots, distinct from the threads'. */
export const ROOT_VIEW = "roots-1";

/** The host's archived bot roots, and what the panel asked of them. */
export interface RootPreviewHost {
  /** Every root request the panel sent, in order, as the schema parsed it. */
  readonly requests: PreviewArchivedBotsRequest[];
  /** The roots the host holds, in archive order. */
  rows: readonly ArchivedBotPreviewRow[];
  /** While true, every root read comes back `unavailable`. */
  unavailable: boolean;
}

/** An archived bot root: `rank` orders it, newest first. */
export function archivedRoot(
  chatId: string,
  rank: number,
  title: string,
  archivedThreadCount: number,
): ArchivedBotPreviewRow {
  return {
    chatId,
    ownerUserId: OWNER,
    originHostId: HOST,
    title,
    archivedAt: rank,
    updatedAt: rank,
    appearance: null,
    archivedThreadCount,
  };
}

function rootReply(
  roots: RootPreviewHost,
  request: PreviewArchivedBotsRequest,
): PreviewArchivedBotsResponse {
  const after = request.kind === "continue" ? request.cursor : null;
  const scope = {
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: OWNER,
    servingHostId: HOST,
    previousView: request.view,
    after,
  };
  if (roots.unavailable) {
    return { ...scope, kind: "unavailable", reason: "transient" };
  }
  const start = offsetOf(after);
  const rows = roots.rows.slice(start, start + ARCHIVED_BOT_PREVIEW_PAGE_ROWS);
  const end = start + rows.length;
  return {
    ...scope,
    kind: "page",
    view: ROOT_VIEW,
    transition: request.view === null ? "bootstrap" : "stable",
    rows,
    next:
      rows.length === ARCHIVED_BOT_PREVIEW_PAGE_ROWS && end < roots.rows.length
        ? `r${String(end)}`
        : null,
  };
}

export interface PreviewHost {
  /** Every request the panel sent, in order, as the schema parsed it. */
  readonly requests: PreviewArchivedThreadsRequest[];
  /** Parents whose reads come back as an incomplete group. */
  failing: ReadonlySet<string>;
  /** Who the host says it answers for. */
  readonly viewerUserId: string;
  readonly queryClient: QueryClient;
  /** While true, a request waits for {@link PreviewHost.release} to be answered. */
  hold: boolean;
  /** Answers every request held back, and stops holding. */
  readonly release: () => void;
  /**
   * Another tab of the task, over the same session, client and layout. It
   * scrolls with the primary's layout, so mount it only while that rests.
   */
  readonly mountSibling: () => RenderResult;
  /** The archived bot roots the host serves. */
  readonly roots: RootPreviewHost;
}

export type Membership = Record<string, readonly ArchivedThreadPreviewRow[]>;

function offsetOf(cursor: string | null): number {
  return cursor === null ? 0 : Number(cursor.slice(1));
}

function groupFor(
  source: PreviewHost,
  membership: Membership,
  parent: ArchivedThreadPreviewParent,
  after: string | null,
): PagesReply["groups"][number] {
  if (source.failing.has(parent.chatId)) {
    return { kind: "incomplete", parent, after };
  }
  const ranked = membership[parent.chatId] ?? [];
  const start = offsetOf(after);
  const rows = ranked.slice(start, start + PAGE);
  const end = start + rows.length;
  return {
    kind: "page",
    parent,
    after,
    rows,
    next:
      rows.length === PAGE && end < ranked.length ? `c${String(end)}` : null,
  };
}

/** The reply the host sends for `request`: a real `pages` answer, validated. */
function replyFor(
  source: PreviewHost,
  membership: Membership,
  request: PreviewArchivedThreadsRequest,
): PagesReply {
  const asked =
    request.kind === "first"
      ? request.parents.map((parent) => ({ parent, after: null }))
      : [{ parent: request.parent, after: request.cursor }];
  const groups = asked.map(({ parent, after }) =>
    groupFor(source, membership, parent, after),
  );
  const scope = {
    epicId: request.epicId,
    hasDocReplica: request.hasDocReplica,
    viewerUserId: source.viewerUserId,
    servingHostId: HOST,
    previousView: request.view,
  };
  return {
    ...scope,
    kind: "pages",
    view: PREVIEW_VIEW,
    transition:
      request.view === null
        ? { kind: "bootstrap" }
        : { kind: "delta", invalidatedParents: [] },
    groups,
  };
}

/**
 * The real Bots panel over `chats`, under `options.coverage` and an
 * authoritative list, reading previews from a host that holds `membership`. `supported` is the preview method's negotiated
 * support; a host without it advertises the other task reads only.
 */
export function mountPreviewPanel(
  chats: ChatProjection[],
  membership: Membership,
  options: PreviewOptions,
): PreviewHost {
  return mountRootsPanel(chats, membership, options, {
    rootsSupported: false,
    rows: [],
  });
}

interface PreviewOptions {
  readonly supported: boolean;
  readonly coverage: "unarchived" | "whole";
  readonly showArchived: boolean;
  /** Parents whose reads come back incomplete. */
  readonly failing: readonly string[];
  /** Who the host answers for. */
  readonly viewerUserId: string;
}

export function mountRootsPanel(
  chats: ChatProjection[],
  membership: Membership,
  options: PreviewOptions,
  rootWiring: {
    readonly rootsSupported: boolean;
    readonly rows: readonly ArchivedBotPreviewRow[];
  },
): PreviewHost {
  const panel = mountBotsList(chats);
  const queryClient = panel.queryClient;
  const waiting: Array<() => void> = [];
  const source: PreviewHost = {
    requests: [],
    failing: new Set(options.failing),
    viewerUserId: options.viewerUserId,
    queryClient,
    hold: false,
    release: () => {
      source.hold = false;
      for (const answer of waiting.splice(0)) answer();
    },
    mountSibling: () => render(withClient(client, panel.panelTree("visible"))),
    roots: { requests: [], rows: rootWiring.rows, unavailable: false },
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "thread-previews",
    handlers: {
      [PREVIEW_METHOD]: async (params) => {
        const request = previewArchivedThreadsRequestSchema.parse(params);
        source.requests.push(request);
        // The host reads its state when the request arrives, then answers
        // after any hold, as a slow reply does.
        const reply = previewArchivedThreadsResponseSchema.parse(
          replyFor(source, membership, request),
        );
        if (source.hold) {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return reply;
      },
      [ROOTS_METHOD]: (params) => {
        const request = previewArchivedBotsRequestSchema.parse(params);
        source.roots.requests.push(request);
        return previewArchivedBotsResponseSchema.parse(
          rootReply(source.roots, request),
        );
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
  spine.setRequestContext(requestContextFor(OWNER));
  const client: HostClient<HostRpcRegistry> =
    spine.createRequester(mockLocalHostEntry);
  if (client.getRequestContextUserId() !== OWNER) {
    throw new Error("the host client is not authenticated as the viewer");
  }
  recordNegotiatedHostManifest(HOST, {
    "epic.listChatRecords": { major: 1, minor: 13 },
    ...(options.supported ? { [PREVIEW_METHOD]: { major: 1, minor: 0 } } : {}),
    ...(rootWiring.rootsSupported
      ? { [ROOTS_METHOD]: { major: 1, minor: 0 } }
      : {}),
  });
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.getState().requestChatListCoverage(options.coverage, HOST);
    handle.store.setState({
      chatRecordListAuthoritative: true,
      hostTransportStatus: "open",
    });
  });
  panel.view.rerender(withClient(client, panel.panelTree("visible")));
  setShowArchived(options.showArchived);
  return source;
}

function withClient(
  client: HostClient<HostRpcRegistry>,
  tree: ReactNode,
): ReactNode {
  return (
    <EpicSessionHostClientContext.Provider value={client}>
      {tree}
    </EpicSessionHostClientContext.Provider>
  );
}

export function resetPreviewHost(): void {
  resetNegotiatedManifests();
}
