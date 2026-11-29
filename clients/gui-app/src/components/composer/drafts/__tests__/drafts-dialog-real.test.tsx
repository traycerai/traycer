import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
  type DraftDocument,
} from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT } from "@traycer/protocol/host/drafts/index";
import type {
  PoolDraftIdentity,
  PoolDraftOpen,
  PoolDraftRow,
} from "@/lib/drafts/pool-drafts";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";

const poolDrafts = vi.hoisted(() => ({
  rows: [] as PoolDraftRow[],
  listeners: new Set<() => void>(),
  refresh: vi.fn<() => Promise<void>>(),
  read: vi.fn<
    (
      identity: PoolDraftIdentity,
      signal: AbortSignal,
    ) => Promise<PoolDraftOpen | null>
  >(),
  deleteRow: vi.fn<(row: PoolDraftRow) => Promise<boolean>>(),
  invalidated: [] as PoolDraftIdentity[],
}));

vi.mock("@/lib/drafts/pool-drafts", async (load) => {
  const actual = await load<typeof import("@/lib/drafts/pool-drafts")>();
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    poolDrafts.listeners.add(listener);
    return () => poolDrafts.listeners.delete(listener);
  };
  const snapshot = () => poolDrafts.rows;
  return {
    ...actual,
    usePoolDraftList: () => ({
      rows: useSyncExternalStore(subscribe, snapshot, snapshot),
      refresh: poolDrafts.refresh,
    }),
    readPoolDraft: (identity: PoolDraftIdentity, signal: AbortSignal) =>
      poolDrafts.read(identity, signal),
    deletePoolDraft: async (row: PoolDraftRow) => {
      const deleted = await poolDrafts.deleteRow(row);
      if (deleted)
        setPoolRows(
          poolDrafts.rows.filter(({ row: listed }) => listed.id !== row.row.id),
        );
      return deleted;
    },
    invalidatePoolDraft: (identity: PoolDraftIdentity) => {
      poolDrafts.invalidated.push(identity);
    },
  };
});

const USER = "user-1";
const SCOPE = "scope-owner-live";
const OWNER_HOST = "host-owner-live";
const DRAFT_ID = "draft-owner-live";
const CHAT_ID = "chat-owner-live";
const EPIC_ID = "epic-owner-live";

const ownerDirectory = {
  version: MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT,
  dialable: false,
};

function findOwnerEntry(hostId: string): HostDirectoryEntry | null {
  return hostId === OWNER_HOST
    ? {
        ...OWNER_ENTRY,
        version: ownerDirectory.version,
        transportDialability: ownerDirectory.dialable
          ? "dialable"
          : "not-dialable",
      }
    : null;
}

const owner = {
  rows: [] as DraftDocument[],
  routes: [] as string[],
  deleteStarted: [] as string[],
  deleteHold: null as {
    readonly started: PromiseWithResolvers<string>;
    readonly finish: PromiseWithResolvers<void>;
  } | null,
  client: null as HostClient<HostRpcRegistry> | null,
};

vi.mock("@/lib/host/serving-decision", async (load) => ({
  ...(await load<typeof import("@/lib/host/serving-decision")>()),
  useServingPeerHostId: () => POOL_HOST_ID,
}));
vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => owner.client,
  getHostBindingSnapshot: () => ({
    directory: { findById: findOwnerEntry },
  }),
}));
vi.mock("@/hooks/drafts/use-draft-mirror-for-host", () => ({
  useDraftMirrorForHost: () => undefined,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (load) => ({
  ...(await load<typeof import("@/hooks/host/use-host-directory-entry")>()),
  useHostDirectoryEntry: () => ({ version: ownerDirectory.version }),
}));

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const OWNER_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: OWNER_HOST,
};
const OWNER_REVISION = 3;

function ownerRow(text: string, publishedAt: number): DraftDocument {
  return {
    draftId: DRAFT_ID,
    kind: "chat-composer",
    target: { epicId: EPIC_ID, chatId: CHAT_ID, blockId: null },
    revision: OWNER_REVISION,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: OWNER_HOST,
    origin: "own",
    adoption: { state: "adopted", hostId: OWNER_HOST },
    publication: {
      status: "current",
      lastPublishedAt: publishedAt,
      publishedRevision: OWNER_REVISION,
      halted: null,
    },
    portable: {
      content: typed(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function poolRow(text: string): PoolDraftRow {
  const row: PoolDraftRow["row"] = {
    kind: "chat",
    id: DRAFT_ID,
    preview: text,
    content: typed(text),
    lastTouchedAt: 10,
    open: false,
    foreign: true,
    ownerHostId: OWNER_HOST,
    chatId: CHAT_ID,
    epicId: EPIC_ID,
    chatTitle: "Chat",
    epicTitle: "Task",
  };
  return {
    identity: {
      accountId: USER,
      scopeId: SCOPE,
      draftId: DRAFT_ID,
      ownerHostId: OWNER_HOST,
    },
    row,
    kind: "ordinary",
  };
}

function buildOwnerClient(
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-owner-live",
    handlers: {
      "drafts.list": () => ({
        drafts: [...owner.rows],
        tombstones: [],
        snapshotSeq: 1,
        scopeId: null,
      }),
      "drafts.delete": async ({ draftId }) => {
        owner.deleteStarted.push(draftId);
        const held = owner.deleteHold;
        if (held !== null) {
          owner.deleteHold = null;
          held.started.resolve(draftId);
          await held.finish.promise;
        }
        owner.rows = owner.rows.filter((row) => row.draftId !== draftId);
        return { deleted: true };
      },
      "drafts.putBlob": () => {
        owner.routes.push("owner:putBlob");
        return { ok: true as const };
      },
      "drafts.upsert": ({ draft }) => {
        if (draft.kind !== "chat-composer")
          throw new Error("unexpected owner draft kind");
        owner.routes.push("owner:upsert");
        return {
          draft: {
            ...draft,
            kind: "chat-composer" as const,
            revision: OWNER_REVISION + 1,
            ownerHostId: OWNER_HOST,
            origin: "own" as const,
            adoption: { state: "adopted" as const, hostId: OWNER_HOST },
            publication: {
              status: "current" as const,
              lastPublishedAt: 100,
              publishedRevision: OWNER_REVISION + 1,
              halted: null,
            },
          },
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === OWNER_HOST ? OWNER_ENTRY : null),
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER, username: USER, providerHandle: null },
      origin: "renderer",
    }),
  );
  const client = spine.createRequester(OWNER_ENTRY);
  owner.client = client;
  return client;
}

function mountOwnerMirror(queryClient: QueryClient): void {
  acquireDraftMirrorSession({
    hostId: OWNER_HOST,
    client: buildOwnerClient(queryClient),
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
  });
}

function setPoolRows(rows: ReadonlyArray<PoolDraftRow>): void {
  poolDrafts.rows = [...rows];
  for (const listener of poolDrafts.listeners) listener();
}

function mountDrafts(sibling: ReactNode): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      {sibling}
      <DraftsDialog
        entryPoint="menu"
        hostId={POOL_HOST_ID}
        activeEpicId={null}
        onClose={() => undefined}
      />
    </QueryClientProvider>,
  );
  return queryClient;
}

function listedOwnRow(text: string): DraftDocument {
  return ownerRow(text, 10);
}

function installOwnerDirectory(): () => void {
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById: findOwnerEntry,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => void listeners.delete(listener) };
      },
    },
    leases: null,
  });
  return () => {
    ownerDirectory.dialable = false;
    for (const listener of listeners) listener();
  };
}

async function openPoolDraft(row: PoolDraftRow): Promise<HTMLElement> {
  fireEvent.click(
    screen.getByRole("option", { name: new RegExp(row.row.preview) }),
  );
  return screen.findByRole("textbox", { name: "Draft" });
}

beforeEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({ drafts: {} });
  poolDrafts.rows = [];
  poolDrafts.listeners.clear();
  poolDrafts.refresh.mockReset();
  poolDrafts.refresh.mockResolvedValue(undefined);
  poolDrafts.read.mockReset();
  poolDrafts.deleteRow.mockReset();
  poolDrafts.invalidated.length = 0;
  owner.rows = [];
  owner.routes.length = 0;
  owner.deleteStarted.length = 0;
  owner.deleteHold = null;
  owner.client = null;
  ownerDirectory.version = MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT;
  ownerDirectory.dialable = false;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: "U", email: "u@example.com" },
      { userId: USER, username: USER },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetHostConnectionRegistryForTest();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
});

describe("avatar Drafts with a live owner computer", () => {
  it("hides a retained owner mirror row when Drafts reopens without either connection", async () => {
    const ownerText = "last text received from the owner";
    const cloud = poolRow("last text received from the pool");
    ownerDirectory.dialable = true;
    owner.rows = [listedOwnRow(ownerText)];
    setPoolRows([cloud]);
    const queryClient = mountDrafts(null);
    mountOwnerMirror(queryClient);
    await screen.findByRole("option", { name: new RegExp(ownerText) });

    act(() => {
      const disconnectOwner = installOwnerDirectory();
      disconnectOwner();
    });
    expect(screen.getByRole("option").textContent).toContain(cloud.row.preview);

    act(() => setPoolRows([]));
    expect(screen.queryByRole("option")).toBeNull();
    cleanup();
    mountDrafts(null);

    expect(screen.queryByRole("option")).toBeNull();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      typed(ownerText),
    );
  });

  it("drops the owner row when it disconnects between render and subscription", async () => {
    const ownerText = "text kept when the owner disconnects during open";
    ownerDirectory.dialable = true;
    owner.rows = [listedOwnRow(ownerText)];
    mountOwnerMirror(mountDrafts(null));
    await screen.findByRole("option", { name: new RegExp(ownerText) });
    cleanup();

    const disconnectOwner = installOwnerDirectory();
    function DisconnectOnMount() {
      useLayoutEffect(disconnectOwner, []);
      return null;
    }
    mountDrafts(<DisconnectOnMount />);

    expect(screen.queryByRole("option")).toBeNull();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      typed(ownerText),
    );
  });

  it("keeps an acknowledged Pool Delete out of Drafts when its offline owner mirror still holds the same id", async () => {
    const ownerText = "old copy still in the computer mirror";
    const published = poolRow("newer draft selected for Delete");
    ownerDirectory.dialable = true;
    owner.rows = [listedOwnRow(ownerText)];
    mountOwnerMirror(mountDrafts(null));
    await screen.findByRole("option", { name: new RegExp(ownerText) });

    act(() => {
      const disconnectOwner = installOwnerDirectory();
      disconnectOwner();
      setPoolRows([published]);
    });
    const selected = screen.getByRole("option", {
      name: new RegExp(published.row.preview),
    });
    expect(selected.dataset.draftRowId).toBe(DRAFT_ID);
    const deletion = Promise.withResolvers<boolean>();
    poolDrafts.deleteRow.mockReturnValueOnce(deletion.promise);
    fireEvent.click(
      within(selected).getByRole("button", { name: "Delete draft" }),
    );
    expect(poolDrafts.deleteRow).toHaveBeenCalledWith(published);
    await act(async () => {
      deletion.resolve(true);
      await deletion.promise;
    });

    cleanup();
    mountDrafts(null);
    expect(screen.queryByRole("option")).toBeNull();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.content).toEqual(
      typed(ownerText),
    );
  });

  it("keeps an opened pool detail pinned, then lists and deletes the verified owner row on Back", async () => {
    const poolText = "pool copy of the draft";
    const ownerText = "live owner draft text";
    const row = poolRow(poolText);
    setPoolRows([row]);
    poolDrafts.read.mockResolvedValueOnce({
      kind: "ordinary",
      row,
      content: row.row.content,
      selection: null,
    });
    const queryClient = mountDrafts(null);
    const editor = await openPoolDraft(row);

    owner.rows = [listedOwnRow(ownerText)];
    ownerDirectory.dialable = true;
    mountOwnerMirror(queryClient);
    await waitFor(() => {
      expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.origin).toBe(
        "own",
      );
    });
    expect(editor.textContent).toContain(poolText);
    expect(editor.textContent).not.toContain(ownerText);

    setPoolRows([]);
    expect(
      screen.getByRole("textbox", { name: "Draft" }).textContent,
    ).toContain(poolText);
    setPoolRows([row]);
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));
    const ownerRowOption = await screen.findByRole("option", {
      name: new RegExp(ownerText),
    });
    expect(screen.queryByText(poolText)).toBeNull();

    const heldDelete = {
      started: Promise.withResolvers<string>(),
      finish: Promise.withResolvers<void>(),
    };
    owner.deleteHold = heldDelete;
    fireEvent.click(
      within(ownerRowOption).getByRole("button", { name: "Delete draft" }),
    );
    await expect(heldDelete.started.promise).resolves.toBe(DRAFT_ID);
    expect(owner.deleteStarted).toEqual([DRAFT_ID]);
    expect(poolDrafts.invalidated).toEqual([]);

    await act(async () => {
      heldDelete.finish.resolve();
      await heldDelete.finish.promise;
    });
    await waitFor(() =>
      expect(poolDrafts.invalidated).toEqual([
        {
          accountId: USER,
          scopeId: SCOPE,
          draftId: DRAFT_ID,
          ownerHostId: OWNER_HOST,
        },
      ]),
    );
  });

  it("keeps a bound composer's save on its owner after a Copy-only detail closes with Back", async () => {
    const row = poolRow("a draft the pool serves");
    ownerDirectory.version = "1.5.4";
    setPoolRows([row]);
    poolDrafts.read.mockResolvedValueOnce({
      kind: "ordinary",
      row,
      content: row.row.content,
      selection: null,
    });
    const queryClient = mountDrafts(null);
    const detail = await openPoolDraft(row);
    expect(detail.getAttribute("contenteditable")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));

    owner.rows = [listedOwnRow("a draft the pool serves")];
    ownerDirectory.dialable = true;
    mountOwnerMirror(queryClient);
    await waitFor(() => {
      expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.origin).toBe(
        "own",
      );
    });
    bindComposerDraftHost(CHAT_ID, OWNER_HOST);
    ownerDirectory.dialable = false;
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(CHAT_ID, typed("typed in the mounted composer"), null);
    });

    await waitFor(() => expect(owner.routes).toContain("owner:upsert"));
    expect(owner.routes).not.toContain("pool:upsert");
  });
});
