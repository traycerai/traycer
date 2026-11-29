import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
  type DraftDocument,
  type DraftWrite,
} from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  serializeDraftHeadDocument,
  serializeDraftHeadDocumentV11,
} from "@traycer/protocol/persistence/draft/document";
import type { WholeDraftMutation } from "@traycer/protocol/host/drafts/contracts";
import type { DraftHeadRecord } from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_DIALECT } from "@traycer/protocol/persistence/draft/version";
import { MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT } from "@traycer/protocol/host/drafts/index";
import userEvent from "@testing-library/user-event";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { useCloudDraftsIngest } from "@/hooks/drafts/use-cloud-drafts-ingest";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  releaseDraftMirrorSession,
  cloudDraftHeadSettled,
  draftsCloudScopeId,
  draftsDialogUsesPool,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { DraftMirrorSession } from "@/lib/drafts/draft-mirror-session";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { putImage } from "@/lib/composer/landing-image-store";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  controllableDraftStreamClient,
  type ControllableDraftTestStream,
  fakeDraftStreamClient,
} from "@/lib/drafts/__tests__/draft-mirror-test-stream";

/**
 * The real Drafts dialog over the real inventory, ingest hook, mirror
 * coordinator and stores. Only the pool's request surface is faked, and the
 * serving peer is pinned to the pool because that is the route under test.
 */

vi.mock("@/lib/host/serving-decision", async (load) => ({
  ...(await load<typeof import("@/lib/host/serving-decision")>()),
  useServingPeerHostId: () => POOL_HOST_ID,
}));
// The coordinator reads the owner's version from the published directory.
vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => pool.client,
  getHostBindingSnapshot: () => ({
    directory: {
      findById: (hostId: string) =>
        hostId === OWNER_HOST
          ? {
              version: ownerDirectory.version,
              transportDialability: ownerDirectory.dialable
                ? "dialable"
                : "not-dialable",
            }
          : null,
    },
  }),
}));
// The mirror session is acquired by the fixture itself on the pool requester.
vi.mock("@/hooks/drafts/use-draft-mirror-for-host", () => ({
  useDraftMirrorForHost: () => undefined,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (load) => ({
  ...(await load<typeof import("@/hooks/host/use-host-directory-entry")>()),
  useHostDirectoryEntry: () => ({ version: ownerDirectory.version }),
}));

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));

const USER = "user-1";
const SCOPE = "scp_realdrafts000000000001";
const OWNER_HOST = "host-owner";
const DRAFT_ID = "draft-pool-chat";
const CHAT_ID = "chat-1";
const EPIC_ID = "epic-1";
const ACK_STAMP = 100;
/** Far from any owner revision, so a pool acknowledgement can never pass for one. */
const POOL_SEQUENCE = 7_000;

const POOL_ENTRY = (() => {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("expected a pool entry");
  return entry;
})();

function chatHead(text: string): DraftHeadRecord {
  return {
    dialect: DRAFT_HEAD_DIALECT,
    schemaVersion: { major: 1, minor: 0 },
    kind: "draft",
    surfaceKind: "chat-composer",
    lastTouchedAt: 1,
    target: { epicId: EPIC_ID, chatId: CHAT_ID, blockId: null },
    hostLocal: { hostId: OWNER_HOST, workspace: null },
    portable: {
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function summaryFor(headSha256: string, version: number): CloudChatSummary {
  return {
    identity: { taskId: SCOPE, chatId: DRAFT_ID, ownerUserId: USER },
    ownerHostId: OWNER_HOST,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: version,
    headSha256,
    publishedAt: version,
    throughRecordSeq: version,
    isOwnedByViewer: true,
  };
}

/** The owner computer's version as the published directory shows it. */
const ownerDirectory = {
  version: MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT,
  dialable: false,
};

/** The owner computer's own mirror: what it lists and what it holds back. */
const owner = {
  rows: new Array<DraftDocument>(),
  blobHold: null as Promise<void> | null,
};

const pool = {
  /** Refusals the pool has sent back, counted as the handler throws. */
  refusals: 0,
  /** Every request the fixture saw, tagged with the route it arrived on. */
  routes: new Array<string>(),
  /** Holds `drafts.putBlob` on the pool route until it settles. */
  blobHold: null as Promise<void> | null,
  /** Digests whose read the pool has answered, after any hold. */
  answered: new Set<string>(),
  refuseUpsert: null as { readonly gate: Promise<void> } | null,
  heldUpsert: null as {
    readonly started: PromiseWithResolvers<DraftWrite>;
    readonly finish: PromiseWithResolvers<void>;
  } | null,
  mirror: null as DraftMirrorSession | null,
  stream: null as ControllableDraftTestStream | null,
  /** Own rows the pool lists from `drafts.list`. */
  listRows: new Array<DraftDocument>(),
  scopeId: SCOPE,
  client: null as HostClient<HostRpcRegistry> | null,
  wholeMutations: new Array<WholeDraftMutation>(),
  listed: new Array<CloudChatSummary>(),
  heads: new Map<string, string>(),
  /** A head whose read the pool holds back until its promise settles. */
  holds: new Map<string, Promise<void>>(),
  requests: new Array<string>(),
  upserts: new Array<DraftWrite>(),
};

/** Lists a new head, stamped `stamp`, as another device published it. */
async function publish(text: string, stamp: number): Promise<string> {
  const head = serializeDraftHeadDocument(chatHead(text));
  const digest = await webCryptoSha256Hex(utf8Bytes(head));
  pool.heads.set(digest, head);
  pool.listed = [summaryFor(digest, stamp)];
  return digest;
}

function buildPoolClient(
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "drafts.list": () => {
        pool.requests.push("drafts.list");
        return {
          drafts: [...pool.listRows],
          tombstones: [],
          snapshotSeq: 1,
          scopeId: pool.scopeId,
        };
      },
      "drafts.delete": () => {
        pool.routes.push("pool:delete");
        return { deleted: true };
      },
      "drafts.retract": () => {
        pool.routes.push("pool:retract");
        return { retracted: true };
      },
      "drafts.putBlob": async () => {
        pool.routes.push("pool:putBlob");
        if (pool.blobHold !== null) await pool.blobHold;
        return { ok: true as const };
      },
      "drafts.upsert": async ({ draft }) => {
        if (draft.kind !== "chat-composer")
          throw new Error("unexpected pool draft kind");
        pool.routes.push("pool:upsert");
        pool.requests.push("drafts.upsert");
        pool.upserts.push(draft);
        const held = pool.heldUpsert;
        if (held !== null) {
          pool.heldUpsert = null;
          held.started.resolve(draft);
          await held.finish.promise;
        }
        if (pool.refuseUpsert !== null) {
          await pool.refuseUpsert.gate;
          pool.refusals += 1;
          throw new HostRpcError({
            code: "update-required",
            message: "The owner computer needs an update.",
            requestId: "req-update-required",
            method: "drafts.upsert",
            fatalDetails: null,
          });
        }
        return {
          draft: {
            ...draft,
            kind: "chat-composer" as const,
            // The pool answers with its own sequence (the cloud head's
            // throughRecordSeq), never the owner's local revision.
            revision: POOL_SEQUENCE + pool.upserts.length,
            ownerHostId: OWNER_HOST,
            origin: "replica" as const,
            adoption: { state: "adopted" as const, hostId: OWNER_HOST },
            // The pool published the typed body: its stamp is ahead of every
            // head another device listed before the person typed.
            publication: {
              status: "current" as const,
              lastPublishedAt: ACK_STAMP,
              publishedRevision: POOL_SEQUENCE + pool.upserts.length,
              halted: null,
            },
          },
        };
      },
      "drafts.mutateWhole": (mutation) => {
        pool.wholeMutations.push(mutation);
        const { draftId } = mutation;
        if (!pool.listed.some(({ identity }) => identity.chatId === draftId))
          throw new Error("whole draft is absent");
        if (mutation.kind === "save")
          return {
            kind: "saved" as const,
            outcome: "written" as const,
            draftId,
          };
        pool.listed = pool.listed.filter(
          ({ identity }) => identity.chatId !== draftId,
        );
        return { kind: "deleted" as const, draftId };
      },
      "epic.listCloudChats": () => {
        pool.requests.push("epic.listCloudChats");
        return { chats: [...pool.listed] };
      },
      "epic.resolveCloudChatHead": async (identity) => {
        pool.requests.push("epic.resolveCloudChatHead");
        const chat = pool.listed.find(
          ({ identity: listed }) =>
            listed.taskId === identity.taskId &&
            listed.ownerUserId === identity.ownerUserId &&
            listed.chatId === identity.chatId,
        );
        const hold =
          chat?.headSha256 === undefined || chat.headSha256 === null
            ? undefined
            : pool.holds.get(chat.headSha256);
        if (hold !== undefined) await hold;
        if (chat?.headSha256) pool.answered.add(chat.headSha256);
        const head =
          chat?.headSha256 === undefined || chat.headSha256 === null
            ? undefined
            : pool.heads.get(chat.headSha256);
        if (chat === undefined || head === undefined)
          return { chat: null, outcome: { status: "missing" as const } };
        return {
          chat,
          outcome: {
            status: "ok" as const,
            head,
            headSha256: chat.headSha256 ?? "",
          },
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? POOL_ENTRY : null),
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER, username: USER, providerHandle: null },
      origin: "renderer",
    }),
  );
  return spine.createRequester(POOL_ENTRY);
}

const noop = (): void => undefined;

function typedDoc(text: string) {
  return {
    type: "doc" as const,
    content: [
      {
        type: "paragraph" as const,
        content: [{ type: "text" as const, text }],
      },
    ],
  };
}

function PoolIngest(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): null {
  useCloudDraftsIngest(props.client, POOL_HOST_ID);
  return null;
}

const OWNER_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: OWNER_HOST,
};
/** The owner's own revision, visibly unlike the pool's cloud sequence. */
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
      content: typedDoc(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function buildOwnerClient(
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-owner",
    handlers: {
      "drafts.list": () => ({
        drafts: [...owner.rows],
        tombstones: [],
        snapshotSeq: 1,
        scopeId: null,
      }),
      "drafts.putBlob": async () => {
        pool.routes.push("owner:putBlob");
        if (owner.blobHold !== null) await owner.blobHold;
        return { ok: true as const };
      },
      "drafts.upsert": ({ draft }) => {
        if (draft.kind !== "chat-composer")
          throw new Error("unexpected owner draft kind");
        pool.routes.push("owner:upsert");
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
              lastPublishedAt: ACK_STAMP,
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
  return spine.createRequester(OWNER_ENTRY);
}

function listedOwnRow(text: string): DraftDocument {
  return ownerRow(text, 10);
}

function mountOwnerMirror(queryClient: QueryClient): void {
  acquireDraftMirrorSession({
    hostId: OWNER_HOST,
    client: buildOwnerClient(queryClient),
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
  });
}

function mountDrafts(onClose: () => void): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const client = buildPoolClient(queryClient);
  pool.client = client;
  pool.stream = controllableDraftStreamClient();
  pool.mirror = acquireDraftMirrorSession({
    hostId: POOL_HOST_ID,
    client,
    streamClient: pool.stream.client,
    timing: undefined,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PoolIngest client={client} />
      <DraftsDialog
        entryPoint="menu"
        hostId={POOL_HOST_ID}
        activeEpicId={null}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return queryClient;
}

async function openPoolDraft(text: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByText(text));
  return screen.findByRole("textbox", { name: "Draft" });
}

function expectBackOnTheList(): void {
  expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
  expect(screen.getByPlaceholderText("Search drafts")).toBeTruthy();
}

beforeEach(() => {
  installFreshIndexedDb();
  resetDraftBlobTransportForTests();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({ drafts: {}, parkedPoolDrafts: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  pool.listed = [];
  pool.heads.clear();
  pool.holds.clear();
  pool.refuseUpsert = null;
  pool.heldUpsert = null;
  pool.mirror = null;
  pool.stream = null;
  pool.listRows.length = 0;
  pool.scopeId = SCOPE;
  pool.client = null;
  pool.wholeMutations.length = 0;
  pool.refusals = 0;
  pool.routes.length = 0;
  pool.blobHold = null;
  owner.blobHold = null;
  owner.rows = [];
  ownerDirectory.dialable = false;
  pool.answered.clear();
  ownerDirectory.version = MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT;
  pool.requests.length = 0;
  pool.upserts.length = 0;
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
  resetNegotiatedManifests();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
});

describe("the real Drafts dialog over a pool-served directory", () => {
  it("lists a pool chat draft read through the directory and opens it read-only in detail", async () => {
    await publish("a draft the pool serves", 10);

    mountDrafts(noop);

    await screen.findByText("a draft the pool serves");
    fireEvent.keyDown(screen.getByPlaceholderText("Search drafts"), {
      key: "Enter",
    });
    const editor = await screen.findByRole("textbox", { name: "Draft" });
    expect(editor.textContent).toBe("a draft the pool serves");
    expect(pool.requests).toEqual(
      expect.arrayContaining([
        "drafts.list",
        "epic.listCloudChats",
        "epic.resolveCloudChatHead",
      ]),
    );
  });

  it("returns to the list when the next directory listing omits the open draft", async () => {
    await publish("a draft the pool will drop", 10);
    const queryClient = mountDrafts(noop);
    await openPoolDraft("a draft the pool will drop");

    pool.listed = [];
    await act(async () => {
      await queryClient.refetchQueries();
    });

    await waitFor(expectBackOnTheList);
  });

  it("returns to the list when the person signs out from the menu while a draft is open", async () => {
    await publish("a draft open at sign-out", 10);
    const queryClient = mountDrafts(noop);
    await openPoolDraft("a draft open at sign-out");

    await act(async () => {
      await useSignOutConfirmStore.getState().signOut(queryClient, {
        signOut: () => {
          useAuthStore.getState().setSignedOut();
          return Promise.resolve(true);
        },
      });
    });

    await waitFor(expectBackOnTheList);
  });

  it("returns to the list when another account takes the window while a draft is open", async () => {
    await publish("a draft open at an account switch", 10);
    mountDrafts(noop);
    await openPoolDraft("a draft open at an account switch");

    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "user-2" },
          [],
        );
    });

    await waitFor(expectBackOnTheList);
  });

  it("keeps account A's typed whole-draft text out of account B's Drafts and landing store, and gives it back when A returns", async () => {
    const TEXT = "typed by account A";
    mountDrafts(noop);
    useLandingDraftStore.getState().installLandingDraft({
      id: "whole-account-a",
      wholeDraftAnnotations: [],
      content: typedDoc("the saved text"),
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      composerMode: "chat",
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
    // A types over the saved whole draft: a local edit the pool has not seen.
    act(() => {
      useLandingDraftStore
        .getState()
        .setDraftContent("whole-account-a", typedDoc(TEXT), null);
    });
    expect(await screen.findByText(TEXT)).toBeTruthy();

    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "user-2" },
          [],
        );
    });

    await waitFor(() => expect(screen.queryByText(TEXT)).toBeNull());
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === "whole-account-a"),
    ).toBe(false);

    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: USER, userName: "U", email: "u@example.com" },
          { userId: USER, username: USER },
          [],
        );
    });

    expect(await screen.findByText(TEXT)).toBeTruthy();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === "whole-account-a"),
    ).toBe(true);
  });

  async function editOpenDetail(editor: HTMLElement, text: string) {
    const user = userEvent.setup();
    act(() => {
      editor.focus();
      const selection = document.getSelection();
      const textNode = editor.querySelector("p")?.firstChild;
      if (selection === null || textNode === undefined || textNode === null)
        throw new Error("Draft editor selection is unavailable");
      selection.collapse(textNode, textNode.textContent?.length ?? 0);
    });
    await user.keyboard(text);
  }

  function waitForDraftAcknowledgement(): Promise<void> {
    return waitFor(() => {
      const draft = useComposerDraftStore.getState().drafts[CHAT_ID];
      expect(draft?.generation).toBe(draft?.syncedGeneration);
    });
  }

  async function typeIntoOpenDetail(editor: HTMLElement, text: string) {
    await editOpenDetail(editor, text);
    await waitFor(() => expect(pool.upserts).not.toHaveLength(0));
    await waitForDraftAcknowledgement();
  }

  async function startHeldRead(
    queryClient: QueryClient,
    text: string,
    stamp: number,
  ): Promise<{
    readonly release: PromiseWithResolvers<void>;
    readonly summary: CloudChatSummary;
    readonly digest: string;
  }> {
    const release = Promise.withResolvers<void>();
    const digest = await publish(text, stamp);
    const summary = pool.listed[0];
    pool.holds.set(digest, release.promise);
    const before = pool.requests.filter(
      (name) => name === "epic.resolveCloudChatHead",
    ).length;
    await act(async () => {
      await queryClient.refetchQueries();
    });
    await waitFor(() =>
      expect(
        pool.requests.filter((name) => name === "epic.resolveCloudChatHead"),
      ).toHaveLength(before + 1),
    );
    return { release, summary, digest };
  }

  /** Releases the held read and waits for the coordinator to settle its head. */
  async function settle(held: {
    readonly release: PromiseWithResolvers<void>;
    readonly summary: CloudChatSummary;
    readonly digest: string;
  }): Promise<void> {
    act(() => {
      held.release.resolve();
    });
    // The coordinator may already call the head settled (the acknowledged save
    // supersedes it), so the proof is the pool's answer actually leaving.
    await waitFor(() => expect(pool.answered.has(held.digest)).toBe(true));
    await waitFor(() => expect(cloudDraftHeadSettled(held.summary)).toBe(true));
  }

  function openText(): string {
    return screen.getByRole("textbox", { name: "Draft" }).textContent;
  }

  it("orders two edits in one millisecond and retries the newer text with its original stamp", async () => {
    await publish("start", 10);
    mountDrafts(noop);
    const editor = await openPoolDraft("start");
    const mirror = pool.mirror;
    if (mirror === null) throw new Error("pool mirror was not mounted");
    const editTime = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(editTime);
    try {
      const first = {
        started: Promise.withResolvers<DraftWrite>(),
        finish: Promise.withResolvers<void>(),
      };
      pool.heldUpsert = first;
      await editOpenDetail(editor, "a");
      const firstFlush = mirror.flush([DRAFT_ID]);
      const sentFirst = await first.started.promise;
      expect(sentFirst).toMatchObject({
        lastTouchedAt: editTime,
        portable: { content: typedDoc("starta") },
      });

      const second = {
        started: Promise.withResolvers<DraftWrite>(),
        finish: Promise.withResolvers<void>(),
      };
      pool.heldUpsert = second;
      await editOpenDetail(editor, "b");
      const secondFlush = mirror.flush([DRAFT_ID]);
      expect(pool.upserts).toEqual([sentFirst]);
      first.finish.resolve();
      const sentSecond = await second.started.promise;
      expect(sentSecond).toMatchObject({
        lastTouchedAt: editTime + 1,
        portable: { content: typedDoc("startab") },
      });

      second.finish.reject(new Error("pool paused the write"));
      await act(async () => {
        await Promise.all([firstFlush, secondFlush]);
        await mirror.flush([DRAFT_ID]);
      });
      expect(pool.upserts).toEqual([sentFirst, sentSecond, sentSecond]);
      await waitForDraftAcknowledgement();
      expect(openText()).toBe("startab");
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps an acknowledged typed save when an older cloud read from another device settles afterwards", async () => {
    await publish("the pool's first text", 10);
    const queryClient = mountDrafts(noop);
    const editor = await openPoolDraft("the pool's first text");
    expect(editor.getAttribute("contenteditable")).toBe("true");

    // A read of another device's head is in flight when the person types, and
    // the pool acknowledges the save with a stamp ahead of that head's.
    const held = await startHeldRead(queryClient, "an older text", 20);
    await typeIntoOpenDetail(editor, " and mine");
    await settle(held);

    expect(openText()).toContain("and mine");
  });

  it("keeps a newer independently published head when an older held read settles after it", async () => {
    await publish("the pool's first text", 10);
    const queryClient = mountDrafts(noop);
    const editor = await openPoolDraft("the pool's first text");

    const held = await startHeldRead(queryClient, "the held older text", 20);
    await typeIntoOpenDetail(editor, " and mine");
    // Another device then publishes a head stamped after the acknowledgement.
    await publish("the newest text", 200);
    await act(async () => {
      await queryClient.refetchQueries();
    });
    await waitFor(() => expect(openText()).toContain("the newest text"));

    await settle(held);

    expect(openText()).toContain("the newest text");
  });

  it("makes the open detail read-only when the pool answers update-required at the owner's current version", async () => {
    await publish("the pool's first text", 10);
    mountDrafts(noop);
    const editor = await openPoolDraft("the pool's first text");
    pool.refuseUpsert = { gate: Promise.resolve() };

    const user = userEvent.setup();
    act(() => {
      editor.focus();
      const selection = document.getSelection();
      const textNode = editor.querySelector("p")?.firstChild;
      if (selection === null || textNode === undefined || textNode === null)
        throw new Error("Draft editor selection is unavailable");
      selection.collapse(textNode, textNode.textContent?.length ?? 0);
    });
    await user.keyboard(" and mine");

    await waitFor(() =>
      expect(
        screen
          .getByRole("textbox", { name: "Draft" })
          .getAttribute("contenteditable"),
      ).toBe("false"),
    );
    expect(openText()).toContain("and mine");
  });

  it("does not mark the draft refused when update-required arrives after the owner's version moved", async () => {
    await publish("the pool's first text", 10);
    mountDrafts(noop);
    const editor = await openPoolDraft("the pool's first text");
    const refuse = Promise.withResolvers<void>();
    pool.refuseUpsert = { gate: refuse.promise };

    const user = userEvent.setup();
    act(() => {
      editor.focus();
      const selection = document.getSelection();
      const textNode = editor.querySelector("p")?.firstChild;
      if (selection === null || textNode === undefined || textNode === null)
        throw new Error("Draft editor selection is unavailable");
      selection.collapse(textNode, textNode.textContent?.length ?? 0);
    });
    await user.keyboard(" and mine");
    await waitFor(() => expect(pool.upserts).not.toHaveLength(0));

    // The owner computer updates while the pool's refusal is still on its way.
    ownerDirectory.version = "9.9.9";
    act(() => {
      refuse.resolve();
    });
    await waitFor(() => expect(pool.refusals).toBe(1));

    expect(
      screen
        .getByRole("textbox", { name: "Draft" })
        .getAttribute("contenteditable"),
    ).toBe("true");
    expect(openText()).toContain("and mine");
  });

  describe("the opened pool draft's controls", () => {
    const writeText = vi.fn<(text: string) => Promise<void>>();

    /** `userEvent.setup()` installs its own clipboard, so this goes in after it. */
    function installClipboard(): void {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
    }

    beforeEach(() => {
      writeText.mockReset();
      writeText.mockResolvedValue(undefined);
      installClipboard();
    });

    afterEach(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });

    function searchBox(): HTMLElement {
      return screen.getByPlaceholderText("Search drafts");
    }

    it("opens read-only with Copy and no Send, Save or Delete, and Escape and the Drafts button each return to the list without closing the dialog", async () => {
      ownerDirectory.version = "1.5.4";
      await publish("a draft the pool serves", 10);
      const onClose = vi.fn();
      mountDrafts(onClose);
      await screen.findByText("a draft the pool serves");
      await openPoolDraft("a draft the pool serves");
      const editor = screen.getByRole("textbox", { name: "Draft" });
      expect(editor.getAttribute("contenteditable")).toBe("false");
      expect(
        screen.queryByRole("button", { name: /send|save|delete/i }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
      expect(writeText).toHaveBeenCalledWith("a draft the pool serves");

      fireEvent.keyDown(editor, { key: "Escape" });
      expect(searchBox()).toBeTruthy();
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();

      await openPoolDraft("a draft the pool serves");
      fireEvent.click(screen.getByRole("button", { name: "Drafts" }));
      expect(searchBox()).toBeTruthy();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("copies the live text, typed text included, after the pool refuses editing", async () => {
      await publish("a draft the pool serves", 10);
      mountDrafts(noop);
      const editor = await openPoolDraft("a draft the pool serves");
      pool.refuseUpsert = { gate: Promise.resolve() };

      const user = userEvent.setup();
      act(() => {
        editor.focus();
        const selection = document.getSelection();
        const textNode = editor.querySelector("p")?.firstChild;
        if (selection === null || textNode === undefined || textNode === null)
          throw new Error("Draft editor selection is unavailable");
        selection.collapse(textNode, textNode.textContent?.length ?? 0);
      });
      await user.keyboard(" edited");
      await waitFor(() =>
        expect(
          screen
            .getByRole("textbox", { name: "Draft" })
            .getAttribute("contenteditable"),
        ).toBe("false"),
      );

      installClipboard();
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));

      expect(writeText).toHaveBeenCalledWith("a draft the pool serves edited");
      expect(
        screen.queryByRole("button", { name: /send|save|delete/i }),
      ).toBeNull();
    });
  });

  describe("when the route that serves the draft changes under a held image upload", () => {
    const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);

    function withImage(hash: string) {
      return {
        type: "doc" as const,
        content: [
          {
            type: "paragraph" as const,
            content: [
              { type: "text" as const, text: "an image arrives" },
              {
                type: "imageAttachment" as const,
                attrs: {
                  id: "img-1",
                  fileName: "shot.png",
                  mimeType: "image/png",
                  size: PNG.byteLength,
                  hash,
                },
              },
            ],
          },
        ],
      };
    }

    it("sends the save and its image to the owner computer when it becomes the authoritative route while the pool upload is held", async () => {
      await publish("the pool's first text", 10);
      const queryClient = mountDrafts(noop);
      await openPoolDraft("the pool's first text");
      const hash = await putImage(PNG);
      const release = Promise.withResolvers<void>();
      pool.blobHold = release.promise;

      act(() => {
        useComposerDraftStore
          .getState()
          .setSnapshot(CHAT_ID, withImage(hash), null);
      });
      await waitFor(() => expect(pool.routes).toContain("pool:putBlob"));

      // The owner computer is now reachable and lists the draft as its own.
      owner.rows = [ownerRow("the pool's first text", 10)];
      ownerDirectory.dialable = true;
      mountOwnerMirror(queryClient);
      await waitFor(() =>
        expect(draftsDialogUsesPool(DRAFT_ID, OWNER_HOST)).toBe(false),
      );
      act(() => {
        release.resolve();
      });

      await waitFor(() => expect(pool.routes).toContain("owner:upsert"));
      expect(pool.routes.indexOf("owner:putBlob")).toBeGreaterThanOrEqual(0);
      expect(pool.routes.indexOf("owner:putBlob")).toBeLessThan(
        pool.routes.indexOf("owner:upsert"),
      );
      expect(pool.routes).not.toContain("pool:upsert");
    });

    it("sends the save and its image to the pool when the owner computer stops being the authoritative route while its upload is held", async () => {
      await publish("the pool's first text", 10);
      const queryClient = mountDrafts(noop);
      await openPoolDraft("the pool's first text");
      owner.rows = [ownerRow("the pool's first text", 10)];
      ownerDirectory.dialable = true;
      mountOwnerMirror(queryClient);
      await waitFor(() =>
        expect(draftsDialogUsesPool(DRAFT_ID, OWNER_HOST)).toBe(false),
      );
      const hash = await putImage(PNG);
      const release = Promise.withResolvers<void>();
      owner.blobHold = release.promise;

      act(() => {
        useComposerDraftStore
          .getState()
          .setSnapshot(CHAT_ID, withImage(hash), null);
      });
      await waitFor(() => expect(pool.routes).toContain("owner:putBlob"));

      ownerDirectory.dialable = false;
      expect(draftsDialogUsesPool(DRAFT_ID, OWNER_HOST)).toBe(true);
      act(() => {
        release.resolve();
      });

      await waitFor(() => expect(pool.routes).toContain("pool:upsert"));
      expect(pool.routes.indexOf("pool:putBlob")).toBeGreaterThanOrEqual(0);
      expect(pool.routes.indexOf("pool:putBlob")).toBeLessThan(
        pool.routes.indexOf("pool:upsert"),
      );
      expect(pool.routes).not.toContain("owner:upsert");
    });
  });

  it("applies a later owner list over a pool acknowledgement whose sequence is far higher", async () => {
    await publish("the pool's first text", 10);
    const queryClient = mountDrafts(noop);
    const editor = await openPoolDraft("the pool's first text");
    await typeIntoOpenDetail(editor, " and mine");

    // The owner's own revision is far below the pool's cloud sequence, and its
    // publication stamp is the later one.
    owner.rows = [ownerRow("the owner's text after the acknowledgement", 300)];
    ownerDirectory.dialable = true;
    mountOwnerMirror(queryClient);

    await waitFor(() =>
      expect(openText()).toContain(
        "the owner's text after the acknowledgement",
      ),
    );
  });

  it("opens a cold whole head from Drafts, saves its retained edit after reconnect, and deletes it there", async () => {
    settleProcessHostRpcTierPlan(POOL_ENTRY);
    const draftId = "d2103039-b462-41bf-b19d-f95de6c5f043";
    const stored = serializeDraftHeadDocumentV11({
      dialect: DRAFT_HEAD_DIALECT,
      schemaVersion: { major: 1, minor: 1 },
      kind: "draft",
      surfaceKind: "landing",
      lastTouchedAt: 1,
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      target: { epicId: null, chatId: null, blockId: null },
      operationId: "32ab0194-29a7-490c-8074-d431fcf35641",
      requestSha256: "ab".repeat(32),
      portable: {
        content: typedDoc("cold whole draft"),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        closed: true,
        blobHashes: [],
        annotations: [],
      },
    });
    const digest = await webCryptoSha256Hex(utf8Bytes(stored));
    const summary = summaryFor(digest, 10);
    pool.heads.set(digest, stored);
    pool.listed = [
      {
        ...summary,
        ownerHostId: POOL_HOST_ID,
        identity: { ...summary.identity, chatId: draftId },
      },
    ];
    const onClose = vi.fn();
    mountDrafts(onClose);
    fireEvent.click(await screen.findByText("cold whole draft"));
    expect(onClose).toHaveBeenCalledOnce();
    const store = useLandingDraftStore.getState();
    expect(store.activeDraftId).toBe(draftId);
    expect(
      store.drafts.find(({ id }) => id === draftId)?.wholeDraftAnnotations,
    ).toEqual([]);
    const edited = typedDoc("offline whole edit");
    act(() => store.setDraftContent(draftId, edited, null));
    const edit = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === draftId);
    const mirror = pool.mirror;
    if (edit === undefined || mirror === null)
      throw new Error("whole editor or pool mirror is missing");
    await act(async () => mirror.flush([draftId]));
    expect(pool.wholeMutations).toEqual([]);

    const persisted = localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (persisted === null) throw new Error("whole edit is missing from disk");
    await act(async () => {
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, persisted);
      await useLandingDraftStore.persist.rehydrate();
    });
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
        ?.content,
    ).toEqual(edited);
    const stream = pool.stream;
    if (stream === null) throw new Error("pool stream was not mounted");
    const oldHead = Promise.withResolvers<void>();
    pool.holds.set(digest, oldHead.promise);
    const countReads = () =>
      pool.requests.filter((name) => name === "epic.resolveCloudChatHead")
        .length;
    const readsBefore = countReads();
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "drafts.mutateWhole": { major: 1, minor: 0 },
    });
    const oldSave = mirror.flush([draftId]);
    await waitFor(() => expect(countReads()).toBeGreaterThan(readsBefore));

    const currentScope = "scp_DRAFTSNEWPERSONALSCOPE";
    act(() => {
      pool.scopeId = currentScope;
      pool.listed = pool.listed.map((row) => ({
        ...row,
        identity: { ...row.identity, taskId: currentScope },
      }));
      stream.emit({
        kind: "scope",
        hasBinaryPayload: false,
        scopeId: currentScope,
      });
    });
    expect(draftsCloudScopeId(POOL_HOST_ID)).toBe(currentScope);
    await act(async () => {
      oldHead.resolve();
      await oldSave;
    });
    expect(pool.wholeMutations).toEqual([]);
    await act(async () => mirror.flush([draftId]));
    expect(pool.wholeMutations).toMatchObject([
      {
        kind: "save",
        draftId,
        editScopeId: currentScope,
        head: {
          lastTouchedAt: edit.lastTouchedAt,
          portable: { content: edited },
        },
      },
    ]);
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
        ?.syncedGeneration,
    ).toBe(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
        ?.generation,
    );
    const row = await screen.findByRole("option", {
      name: /offline whole edit/i,
    });
    fireEvent.click(within(row).getByRole("button", { name: "Delete draft" }));
    await waitFor(() =>
      expect(screen.queryByText("offline whole edit")).toBeNull(),
    );
    expect(pool.wholeMutations.at(-1)).toEqual({ kind: "delete", draftId });
  });
});

describe("holds on a pool-projected draft across accounts, deletes and owners", () => {
  /** An own row as a host lists it, at an explicit revision and stamp. */
  function listedRow(
    text: string,
    revision: number,
    publishedAt: number,
  ): DraftDocument {
    const row = ownerRow(text, publishedAt);
    return {
      ...row,
      revision,
      publication: { ...row.publication, publishedRevision: revision },
    };
  }

  it("shows the replacement account no preview or Copy of the draft the pool projected for the account that signed out, while the mirror is still held", async () => {
    await publish("a draft only the first account has", 10);
    const queryClient = mountDrafts(noop);
    await openPoolDraft("a draft only the first account has");
    owner.rows = [listedRow("a draft only the first account has", 2, 100)];
    ownerDirectory.dialable = true;
    mountOwnerMirror(queryClient);
    await waitFor(() =>
      expect(useComposerDraftStore.getState().drafts[CHAT_ID]?.origin).toBe(
        "own",
      ),
    );

    // The owner mirror stays mounted across the account change.
    // Its list eligibility must not expose the first account's projection.
    pool.listed = [];
    await act(async () => {
      await useSignOutConfirmStore.getState().signOut(queryClient, {
        signOut: () => {
          useAuthStore.getState().setSignedOut();
          return Promise.resolve(true);
        },
      });
    });
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "user-2" },
          [],
        );
    });

    await waitFor(() =>
      expect(
        screen.queryByText("a draft only the first account has"),
      ).toBeNull(),
    );
    expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy draft" })).toBeNull();
  });

  it("drops a head whose first read was held when the pool's delete frame arrived first, and shows no draft once the read is released and processed", async () => {
    const digest = await publish("a head deleted while its read was held", 10);
    const held = Promise.withResolvers<void>();
    pool.holds.set(digest, held.promise);
    mountDrafts(noop);
    await waitFor(() =>
      expect(pool.requests).toContain("epic.resolveCloudChatHead"),
    );
    const summary = pool.listed[0];

    // The pool deletes the draft on its stream while the read is in flight.
    act(() => {
      pool.stream?.emit({
        kind: "delete",
        hasBinaryPayload: false,
        storeSeq: 5,
        draftId: DRAFT_ID,
        revision: 1_000,
      });
    });
    act(() => {
      held.resolve();
    });
    await waitFor(() => expect(pool.answered.has(digest)).toBe(true));
    await waitFor(() => expect(cloudDraftHeadSettled(summary)).toBe(true));

    expect(
      screen.queryByText("a head deleted while its read was held"),
    ).toBeNull();
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]).toBeUndefined();
  });

  it.each(["bootstrap list", "stream"] as const)(
    "applies the owner's later publication at local revision 2 over a draft the pool's %s delivered at revision 900",
    async (source) => {
      const row = listedRow("the pool's text at revision 900", 900, 100);
      if (source === "bootstrap list") pool.listRows.push(row);
      const queryClient = mountDrafts(noop);
      if (source === "stream") {
        const stream = pool.stream;
        if (stream === null) throw new Error("pool stream was not mounted");
        await stream.ready;
        act(() =>
          stream.emit({
            kind: "upsert",
            hasBinaryPayload: false,
            storeSeq: 2,
            draftId: row.draftId,
            revision: row.revision,
            draft: row,
          }),
        );
      }
      await waitFor(() =>
        expect(
          useComposerDraftStore.getState().drafts[CHAT_ID]?.content,
        ).toEqual(typedDoc("the pool's text at revision 900")),
      );

      owner.rows = [listedRow("the owner's later text", 2, 300)];
      ownerDirectory.dialable = true;
      mountOwnerMirror(queryClient);

      await waitFor(() =>
        expect(
          useComposerDraftStore.getState().drafts[CHAT_ID]?.content,
        ).toEqual(typedDoc("the owner's later text")),
      );
    },
  );

  describe("with an image upload held on a dirty pool draft", () => {
    const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);

    function withImage(hash: string) {
      return {
        type: "doc" as const,
        content: [
          {
            type: "paragraph" as const,
            content: [
              { type: "text" as const, text: "an image arrives" },
              {
                type: "imageAttachment" as const,
                attrs: {
                  id: "img-1",
                  fileName: "shot.png",
                  mimeType: "image/png",
                  size: PNG.byteLength,
                  hash,
                },
              },
            ],
          },
        ],
      };
    }

    async function dirtyWithHeldUpload(): Promise<{
      readonly hash: string;
      readonly release: PromiseWithResolvers<void>;
    }> {
      await publish("the pool's first text", 10);
      mountDrafts(noop);
      await openPoolDraft("the pool's first text");
      const hash = await putImage(PNG);
      const release = Promise.withResolvers<void>();
      pool.blobHold = release.promise;
      act(() => {
        useComposerDraftStore
          .getState()
          .setSnapshot(CHAT_ID, withImage(hash), null);
      });
      await waitFor(() => expect(pool.routes).toContain("pool:putBlob"));
      return { hash, release };
    }

    it("sends the same edit from the replacement session when the session that held its image upload is released and reacquired", async () => {
      const { hash, release } = await dirtyWithHeldUpload();

      releaseDraftMirrorSession(POOL_HOST_ID);
      const client = pool.client;
      if (client === null) throw new Error("expected the pool client");
      const successor = controllableDraftStreamClient();
      pool.stream = successor;
      pool.mirror = acquireDraftMirrorSession({
        hostId: POOL_HOST_ID,
        client,
        streamClient: successor.client,
        timing: undefined,
      });
      await successor.ready;
      expect(pool.upserts).toHaveLength(0);
      act(() => {
        release.resolve();
      });

      await waitFor(() => expect(pool.upserts).not.toHaveLength(0));
      const [sent] = pool.upserts;
      if (sent.kind !== "chat-composer")
        throw new Error("unexpected draft kind");
      expect(JSON.stringify(sent.portable.content)).toContain(hash);
      expect(sent.portable.blobHashes).toContain(hash);
    });

    it("deletes the row from the list after Back while its image upload is still held", async () => {
      await dirtyWithHeldUpload();

      fireEvent.click(screen.getByRole("button", { name: "Drafts" }));
      fireEvent.click(
        within(
          await screen.findByRole("option", { name: /an image arrives/i }),
        ).getByRole("button", { name: "Delete draft" }),
      );

      await waitFor(() => expect(pool.routes).toContain("pool:retract"));
      await waitFor(() =>
        expect(screen.queryByText("an image arrives")).toBeNull(),
      );
    });
  });

  it("routes a mounted composer's save to its bound host after a Copy-only detail was opened and closed with Back", async () => {
    ownerDirectory.version = "1.5.4";
    await publish("a draft the pool serves", 10);
    const queryClient = mountDrafts(noop);
    const detail = await openPoolDraft("a draft the pool serves");
    expect(detail.getAttribute("contenteditable")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));

    // A composer for the chat mounts on the owner computer, which lists the
    // draft as its own, and the person types in it.
    owner.rows = [listedOwnRow("a draft the pool serves")];
    ownerDirectory.dialable = true;
    mountOwnerMirror(queryClient);
    bindComposerDraftHost(CHAT_ID, OWNER_HOST);
    await waitFor(() =>
      expect(draftsDialogUsesPool(DRAFT_ID, OWNER_HOST)).toBe(false),
    );
    // The directory has lost the owner route while its existing bound
    // composer session can still send. Only a dialog edit would use the pool.
    ownerDirectory.dialable = false;
    expect(draftsDialogUsesPool(DRAFT_ID, OWNER_HOST)).toBe(true);
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(CHAT_ID, typedDoc("typed in the mounted composer"), null);
    });

    await waitFor(() => expect(pool.routes).toContain("owner:upsert"));
    expect(pool.routes).not.toContain("pool:upsert");
  });

  it("shows account B nothing of A's pool projection or unsaved text after a restart that restores A's persisted composer, and gives A the same unsaved text back after a fresh verified pool read", async () => {
    const PROJECTED = "a draft the pool serves";
    const UNSAVED = "A's private unsaved text";
    await publish(PROJECTED, 10);
    const queryClient = mountDrafts(noop);
    mountOwnerMirror(queryClient);
    await openPoolDraft(PROJECTED);

    // A types over the projection and the pool never acknowledges it, so the
    // text stays unsaved.
    const held = {
      started: Promise.withResolvers<DraftWrite>(),
      finish: Promise.withResolvers<void>(),
    };
    pool.heldUpsert = held;
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(CHAT_ID, typedDoc(UNSAVED), null);
    });
    const mirror = pool.mirror;
    if (mirror === null) throw new Error("pool mirror was not mounted");
    const save = mirror.flush([DRAFT_ID]);
    await held.started.promise;
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));
    expect(await screen.findByText(UNSAVED)).toBeTruthy();
    const storageKey = useComposerDraftStore.persist.getOptions().name;
    if (storageKey === undefined) throw new Error("expected a storage key");
    const snapshot = window.localStorage.getItem(storageKey);
    if (snapshot === null) throw new Error("expected A's persisted composer");

    // B takes the window, and the app restarts with A's snapshot on disk.
    pool.listed = [];
    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-2", userName: "V", email: "v@example.com" },
          { userId: "user-2", username: "user-2" },
          [],
        );
    });
    act(() => {
      useComposerDraftStore.setState({
        drafts: {},
        parkedPoolDrafts: {},
        pendingSubmittedDraftDeletes: {},
      });
    });
    window.localStorage.setItem(storageKey, snapshot);
    await act(async () => {
      await useComposerDraftStore.persist.rehydrate();
    });

    await waitFor(() => {
      expect(screen.queryByText(PROJECTED)).toBeNull();
      expect(screen.queryByText(UNSAVED)).toBeNull();
    });
    expect(
      screen
        .queryAllByRole("option")
        .filter((option) => option.dataset.draftRowId === DRAFT_ID),
    ).toHaveLength(0);
    expect(useComposerDraftStore.getState().drafts[CHAT_ID]).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Copy draft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete draft", hidden: true }),
    ).toBeNull();

    await act(async () => {
      held.finish.resolve();
      await save;
    });
    const fresh = await publish("a different published head", 200);
    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: USER, userName: "U", email: "u@example.com" },
          { userId: USER, username: USER },
          [],
        );
    });
    await act(async () => {
      await queryClient.refetchQueries();
    });

    await waitFor(() => expect(pool.answered.has(fresh)).toBe(true));
    expect(await screen.findByText(UNSAVED)).toBeTruthy();
  });
});
