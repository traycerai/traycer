/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import type { ReactElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { ChatRecordSummaryV112 } from "@traycer/protocol/host/epic/chat-records";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { ChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import type { LookupReply } from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  requestContextFor,
  signInLookupViewer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  EpicSessionHostClientContext,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  type MountedPanel,
} from "./task-panel-bots-list-test-fixture";

/** What `epic.listChatRecords` answers an `archived` select with. */
export interface ArchivePage {
  readonly kind: "page";
  readonly chats: ChatRecordSummaryV112[];
  readonly next: string | null;
}

/** One archived read the host was sent. */
export interface ArchiveRead {
  readonly after: string | null;
  readonly limit: number;
  /** Whether the caller aborted this read's authority. */
  readonly aborted: () => boolean;
}

export interface ArchiveHost {
  readonly client: HostClient<HostRpcRegistry>;
  /** Every `archived` select the host was sent, in order. */
  readonly reads: ArchiveRead[];
  /** Every `ids` select the host was sent, in order: the ids it named. */
  readonly idReads: string[][];
  /** How the host answers a read by id. Replaced per case. */
  idsAnswer: (ids: readonly string[]) => LookupReply | Promise<LookupReply>;
  /** What the task's reader sends its reads by id with, over the same client. */
  readonly transport: ChatLookupTransport;
  /** The `epic.listChatRecords` requests that were neither `archived` nor `ids`. */
  readonly otherReads: () => number;
  /** How the host answers the next read from `after`. Replaced per case. */
  answer: (after: string | null) => ArchivePage | Promise<ArchivePage>;
  readonly dispose: () => void;
}

/** Later ids are older, so a later page's rows are older than an earlier page's. */
function archivedAtOf(chatId: string): number {
  return 1000 - Number(/\d+/.exec(chatId)?.[0] ?? 0);
}

/** A page of archived bots for the viewer, newest archive first as the caller lists them. */
export function archivePage(
  chatIds: readonly string[],
  next: string | null,
): ArchivePage {
  return {
    kind: "page",
    chats: chatIds.map((chatId) =>
      archivedWireRow(chatId, archivedAtOf(chatId)),
    ),
    next,
  };
}

/** An archived row as a host lists it, with no kind or thread stated. */
export function legacyArchivedWireRow(
  chatId: string,
  archivedAt: number,
): ChatRecordSummaryV112 {
  return {
    chatId,
    publicId: `agt-${chatId}`,
    ownerUserId: OWNER,
    originHostId: HOST,
    title: `Bot ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: archivedAt,
    archived: true,
    archivedAt,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
  };
}

export function archivedWireRow(
  chatId: string,
  archivedAt: number,
): ChatRecordSummaryV112 {
  return { ...legacyArchivedWireRow(chatId, archivedAt), chatKind: "bot" };
}

/** The row a host lists for a chat the panel was seeded with. */
function wireRowOf(chat: ChatProjection): ChatRecordSummaryV112 {
  if (chat.hostId === null)
    throw new Error(`The seeded chat ${chat.id} needs a host.`);
  const archivedAt = chat.archivedAt ?? null;
  return {
    ...legacyArchivedWireRow(chat.id, archivedAt ?? chat.updatedAt),
    ownerUserId: chat.userId ?? OWNER,
    originHostId: chat.hostId,
    title: chat.title,
    parentChatId: chat.parentId,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    archived: archivedAt !== null,
    archivedAt,
    ...(chat.chatKind === undefined ? {} : { chatKind: chat.chatKind }),
    ...(chat.threadOf === undefined ? {} : { threadOf: chat.threadOf }),
  };
}

/** A promise a test settles itself, to hold one answer in flight. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/**
 * A host client negotiated at `epic.listChatRecords@1.13` whose `archived`
 * reads are logged and answered from `host.answer`.
 */
export function createArchiveHost(): ArchiveHost {
  const queryClient = new QueryClient();
  const reads: ArchiveRead[] = [];
  const idReads: string[][] = [];
  let otherCount = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {
      "epic.listChatRecords": (params) => {
        if (params.select?.kind === "ids") {
          const ids = [...params.select.ids];
          idReads.push(ids);
          return host.idsAnswer(ids);
        }
        if (params.select?.kind !== "archived") {
          otherCount += 1;
          return { kind: "rows", chats: [], absent: [], notChat: [] };
        }
        const index = reads.length;
        reads.push({
          after: params.select.after,
          limit: params.select.limit,
          aborted: () => {
            const archivedCalls = messenger.calls.filter(
              (call) =>
                call.method === "epic.listChatRecords" &&
                isArchivedSelect(call.params),
            );
            return archivedCalls[index]?.authority.abortSignal.aborted ?? false;
          },
        });
        return host.answer(params.select.after);
      },
    },
  });
  const base = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger,
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  base.setRequestContext(requestContextFor(OWNER));
  recordNegotiatedHostManifest(HOST, {
    "epic.listChatRecords": { major: 1, minor: 13 },
  });
  const client = base.createRequesterForHostId(HOST);
  const host: ArchiveHost = {
    reads,
    idReads,
    idsAnswer: (ids) => ({
      kind: "rows",
      chats: [],
      absent: [...ids],
      notChat: [],
    }),
    transport: {
      client,
      queryClient,
      servedByCloud: false,
      viewerUserId: OWNER,
    },
    otherReads: () => otherCount,
    answer: () => archivePage([], null),
    client,
    dispose: () => queryClient.clear(),
  };
  return host;
}

function isArchivedSelect(params: unknown): boolean {
  if (typeof params !== "object" || params === null) return false;
  const select: unknown = Reflect.get(params, "select");
  return (
    typeof select === "object" &&
    select !== null &&
    Reflect.get(select, "kind") === "archived"
  );
}

export interface ArchiveScanPanel {
  readonly session: OpenedStoreForTest;
  /** The first tab. */
  readonly view: RenderResult;
  /** Another tab of the same task, which acquires the same session. */
  readonly openTab: () => RenderResult;
}

/**
 * The Bots panel over a task under `unarchived` coverage, for the viewer,
 * served by `host.client` through the session's own host client.
 */
export function mountArchiveScan(
  host: ArchiveHost,
  chats: ChatProjection[],
): ArchiveScanPanel {
  signInLookupViewer(OWNER);
  const mounted: MountedPanel = mountBotsList(chats);
  mounted.session.store.setState({ chatListCoverage: "unarchived" });
  // The worker holds the seeded rows too, so a page that lands does not
  // replace what the renderer was seeded with.
  act(() => {
    const state = mounted.session.store.getState();
    state.applyChatRecords(chats.map(wireRowOf), state.peekChatIngestSeq());
    state.markChatRecordListAuthoritative();
  });
  handleHostClients.set(mounted.session, host.client);
  const withClient = (): ReactElement => (
    <EpicSessionHostClientContext.Provider value={host.client}>
      {mounted.panelTree("visible")}
    </EpicSessionHostClientContext.Provider>
  );
  mounted.view.rerender(withClient());
  return {
    session: mounted.session,
    view: mounted.view,
    openTab: () => render(withClient()),
  };
}

export function cleanupArchiveScan(host: ArchiveHost): void {
  host.dispose();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
}

/** The ids of the archived bots a tab draws, in order. */
export function archivedBotIds(tab: RenderResult): string[] {
  return within(tab.container)
    .queryAllByTestId("task-panel-archived-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

/** Every Loading marker a tab draws for the Archived group. */
export function loadingMarkers(tab: RenderResult): HTMLElement[] {
  return within(tab.container).queryAllByText("Loading");
}

export function retryButton(tab: RenderResult): HTMLElement | null {
  return within(tab.container).queryByRole("button", { name: "Retry" });
}

/** The tab's Restore buttons, one per archived bot row, none on a group row. */
export function restoreButtons(tab: RenderResult): HTMLElement[] {
  return within(tab.container).queryAllByRole("button", { name: "Restore" });
}

export function emptyNote(tab: RenderResult): HTMLElement | null {
  return within(tab.container).queryByText("No archived bots.");
}

export { EPIC_ID, HOST, screen };
