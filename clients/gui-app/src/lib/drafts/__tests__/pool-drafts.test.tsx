import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  serializeDraftHeadDocument,
  serializeDraftHeadDocumentV11,
} from "@traycer/protocol/persistence/draft/document";
import type {
  DraftComposerHeadV11,
  DraftHeadRecord,
} from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_SCHEMA_VERSION_V11 } from "@traycer/protocol/persistence/draft/version";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry as ProtocolHostRpcRegistry } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  LANDING_DRAFT_PERSIST_KEY,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const fixtureState = vi.hoisted(() => ({
  client: null as HostRequester<ProtocolHostRpcRegistry> | null,
  auth: null as { getIdentityGeneration: () => number } | null,
  directory: null as {
    findById: (hostId: string) => { version: string } | null;
  } | null,
}));

vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => fixtureState.client,
  getHostBindingSnapshot: () => ({
    auth: fixtureState.auth,
    directory: fixtureState.directory,
  }),
}));
vi.mock("@/lib/host/binding-host-client", async (load) => ({
  ...(await load<typeof import("@/lib/host/binding-host-client")>()),
  resolvePoolTierHostClient: () => fixtureState.client,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (load) => ({
    ...(await load<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({ pool: {} }),
  }),
);
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const USER = "pool-drafts-user";
const SCOPE = "scp_TESTDRAFTSSCOPEID000001";
const DRAFT = "a2be8181-7802-4761-b0aa-99784022b2a1";
const OWNER_HOST = "owner-computer-1";
const IDENTITY = {
  accountId: USER,
  scopeId: SCOPE,
  draftId: DRAFT,
  ownerHostId: OWNER_HOST,
};

function content(text: string) {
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

function headRecord(text: string, lastTouchedAt: number): DraftHeadRecord {
  return {
    dialect: "draft/v1",
    schemaVersion: { major: 1, minor: 0 },
    kind: "draft",
    surfaceKind: "chat-composer",
    lastTouchedAt,
    target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
    hostLocal: { hostId: OWNER_HOST, workspace: null },
    portable: {
      content: content(text),
      selection: { from: 1, to: 1 },
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function summary(
  headSha256: string,
  ownerHostId: string,
  scopeId: string,
): CloudChatSummary {
  return {
    identity: { taskId: scopeId, chatId: DRAFT, ownerUserId: USER },
    ownerHostId,
    createdAt: 1,
    visibility: "private",
    title: "Chat title",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256,
    publishedAt: 1,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
}

interface RpcState {
  scope: string | null;
  rows: CloudChatSummary[];
  head: string;
  headSha256: string;
  deleted: boolean;
  notFoundOnUpsert: boolean;
  upsertFailures: number;
  ownerVersion: string | null;
  ownerHostId: string;
  upserts: Array<{
    scopeId: string | undefined;
    draft: {
      draftId: string;
      lastTouchedAt: number;
      portable: { content: unknown; selection: unknown };
    };
  }>;
  retracts: Array<{ draftId: string; scopeId: string | undefined }>;
  wholeDeletes: Array<{ draftId: string; scopeId: string }>;
  requests: string[];
  cloudChatsResponses: number;
  gate: { promise: Promise<void>; release: () => void } | null;
  cloudChatsGate: { promise: Promise<void>; release: () => void } | null;
  headGate: { promise: Promise<void>; release: () => void } | null;
  profileGate: { promise: Promise<void>; release: () => void } | null;
  upsertDispatch: { promise: Promise<void>; release: () => void } | null;
  upsertAckGate: { promise: Promise<void>; release: () => void } | null;
  scopeAfterUpsert: string | null;
  wholeDeleteGate: { promise: Promise<void>; release: () => void } | null;
  wholeDeleteErrorCode: string | null;
  incarnation: number;
}

function gate(): NonNullable<RpcState["gate"]> {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, release: resolve };
}

function createFixture(state: RpcState) {
  const queryClient = createAppQueryClient();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: (() => {
        let id = 0;
        return () => `pool-drafts-${++id}`;
      })(),
      handlers: {
        "drafts.list": async () => {
          state.requests.push("drafts.list");
          const pause = state.gate;
          state.gate = null;
          await pause?.promise;
          return {
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: state.scope,
          };
        },
        "providers.list": async () => {
          state.requests.push("providers.list");
          const pause = state.profileGate;
          state.profileGate = null;
          await pause?.promise;
          state.requests.push("providers.list:resolved");
          return { providers: [], native: null };
        },
        "epic.listCloudChats": async () => {
          state.requests.push("epic.listCloudChats");
          await state.cloudChatsGate?.promise;
          state.cloudChatsResponses += 1;
          return { chats: state.rows };
        },
        "epic.resolveCloudChatHead": async (params) => {
          state.requests.push(`epic.resolveCloudChatHead:${params.chatId}`);
          await state.headGate?.promise;
          if (state.deleted)
            return { chat: null, outcome: { status: "missing" } };
          return {
            chat: summary(
              state.headSha256,
              state.ownerHostId,
              state.scope ?? SCOPE,
            ),
            outcome: {
              status: "ok",
              head: state.head,
              headSha256: state.headSha256,
            },
          };
        },
        "drafts.mutateWhole": async (mutation) => {
          if (mutation.kind !== "delete")
            throw new Error("unexpected whole draft save");
          const { draftId, scopeId } = mutation;
          state.wholeDeletes.push({ draftId, scopeId });
          state.requests.push("drafts.mutateWhole:delete");
          const pause = state.wholeDeleteGate;
          state.wholeDeleteGate = null;
          await pause?.promise;
          if (state.scope !== scopeId) {
            const staleAuthority = HostRpcError.fromWireEnvelope(
              {
                code: "CHAT_PUBLICATION_STALE_AUTHORITY",
                message: "The pool scope changed before the delete arrived",
              },
              "pool-drafts-whole-delete-stale-authority",
              "drafts.mutateWhole",
            );
            state.wholeDeleteErrorCode = staleAuthority.code;
            throw staleAuthority;
          }
          state.deleted = true;
          return { kind: "deleted", draftId };
        },
        "drafts.retract": ({ draftId, scopeId }) => {
          state.retracts.push({ draftId, scopeId });
          state.deleted = true;
          return Promise.resolve({ retracted: true });
        },
        "drafts.upsert": async ({ draft, scopeId }) => {
          if (draft.kind !== "chat-composer")
            throw new Error("expected an ordinary chat draft");
          state.upserts.push({ draft, scopeId });
          if (state.scopeAfterUpsert !== null) {
            state.scope = state.scopeAfterUpsert;
            state.scopeAfterUpsert = null;
            state.requests.push(
              "drafts.upsert:CHAT_PUBLICATION_STALE_AUTHORITY",
            );
            const dispatch = state.upsertDispatch;
            state.upsertDispatch = null;
            dispatch?.release();
            return Promise.reject(
              HostRpcError.fromWireEnvelope(
                {
                  code: "CHAT_PUBLICATION_STALE_AUTHORITY",
                  message: "The pool scope changed before the save arrived",
                },
                "pool-drafts-stale-authority",
                "drafts.upsert",
              ),
            );
          }
          if (state.notFoundOnUpsert) {
            state.deleted = true;
            return Promise.reject(
              new HostRpcError({
                code: "NOT_FOUND",
                message: "Draft was deleted",
                requestId: "pool-drafts-upsert",
                method: "drafts.upsert",
                fatalDetails: null,
              }),
            );
          }
          if (state.upsertFailures > 0) {
            state.upsertFailures -= 1;
            throw new HostRpcError({
              code: "RPC_ERROR",
              message: "Temporary save refusal",
              requestId: "pool-drafts-upsert",
              method: "drafts.upsert",
              fatalDetails: null,
            });
          }
          await state.upsertAckGate?.promise;
          return {
            draft: {
              ...draft,
              revision: 2,
              ownerHostId: OWNER_HOST,
              origin: "replica",
              adoption: { state: "adopted", hostId: OWNER_HOST },
              publication: {
                status: "current",
                lastPublishedAt: 1,
                publishedRevision: 1,
                halted: null,
              },
            },
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-token",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  fixtureState.client = client;
  fixtureState.auth = { getIdentityGeneration: () => state.incarnation };
  fixtureState.directory = {
    findById: (hostId) =>
      hostId === OWNER_HOST && state.ownerVersion !== null
        ? { version: state.ownerVersion }
        : null,
  };
  return { client, queryClient };
}

function freshState(): RpcState {
  const serialized = serializeDraftHeadDocument(
    headRecord("saved on owner", 10),
  );
  return {
    scope: SCOPE,
    rows: [],
    head: serialized,
    headSha256: "",
    deleted: false,
    notFoundOnUpsert: false,
    upsertFailures: 0,
    ownerVersion: "1.5.5-staging.338",
    ownerHostId: OWNER_HOST,
    upserts: [],
    retracts: [],
    wholeDeletes: [],
    requests: [],
    cloudChatsResponses: 0,
    gate: null,
    cloudChatsGate: null,
    headGate: null,
    profileGate: null,
    upsertDispatch: null,
    upsertAckGate: null,
    scopeAfterUpsert: null,
    wholeDeleteGate: null,
    wholeDeleteErrorCode: null,
    incarnation: 1,
  };
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@example.com` },
      { userId: USER, username: USER },
      [],
    );
  useLandingDraftStore.setState({ poolChatDraftEdits: [] });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  fixtureState.client = null;
  fixtureState.auth = null;
  fixtureState.directory = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useLandingDraftStore.setState({ poolChatDraftEdits: [] });
  window.localStorage.clear();
});

describe("Shape S pool drafts", () => {
  it("shares one bounded list read between viewers and projects no inventory into composer or disk", async () => {
    const state = freshState();
    const { client } = createFixture(state);
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    const digest = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.headSha256 = digest;
    state.rows = [summary(digest, OWNER_HOST, SCOPE)];
    const { usePoolDraftList } = await import("@/lib/drafts/pool-drafts");
    const first = renderHook(() => usePoolDraftList(USER, true));
    const second = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() => expect(first.result.current.rows).toHaveLength(1));
    expect(second.result.current.rows).toHaveLength(1);
    expect(
      state.requests.filter((request) => request === "epic.listCloudChats"),
    ).toHaveLength(1);
    expect(client).toBeDefined();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(useLandingDraftStore.getState().poolChatDraftEdits).toEqual([]);
    expect(
      window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY),
    ).not.toContain("saved on owner");
    first.unmount();
    second.unmount();
  });

  it("keeps a verified newer list head for preview and Copy when an older save ACK arrives", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    const initialHead = serializeDraftHeadDocument(
      headRecord("initial published head", 10),
    );
    state.head = initialHead;
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(initialHead));
    state.rows = [summary(state.headSha256, OWNER_HOST, SCOPE)];

    const initialScopeGate = gate();
    const ackGate = gate();
    const afterAckListGate = gate();
    state.gate = initialScopeGate;
    state.upsertAckGate = ackGate;
    const { queryClient } = createFixture(state);
    const { usePoolDraftList, savePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    const clipboardWrite = vi.fn<(value: string) => Promise<void>>();
    clipboardWrite.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <DraftsDialog
            entryPoint="menu"
            hostId={POOL_HOST_ID}
            activeEpicId={null}
            onClose={() => undefined}
          />
        </QueryClientProvider>,
      );
      const otherDraftsViewer = renderHook(() => usePoolDraftList(USER, true));
      await waitFor(() =>
        expect(
          state.requests.filter((request) => request === "drafts.list"),
        ).toHaveLength(1),
      );
      initialScopeGate.release();
      await waitFor(() =>
        expect(otherDraftsViewer.result.current.rows).toHaveLength(1),
      );
      expect(screen.getByTestId("draft-row-content").textContent).toContain(
        "initial published head",
      );

      const clock = vi.spyOn(Date, "now").mockReturnValue(100);
      savePoolDraftEdit(
        IDENTITY,
        content("older acknowledged head"),
        { from: 1, to: 1 },
        10,
      );
      const pendingEdit = useLandingDraftStore
        .getState()
        .poolChatDraftEdits.at(0);
      clock.mockRestore();
      if (pendingEdit === undefined)
        throw new Error("the delayed pool edit was not parked");
      await waitFor(() => expect(state.upserts).toHaveLength(1));
      expect(state.upserts[0]?.draft.lastTouchedAt).toBe(pendingEdit.stamp);
      expect(state.upserts[0]?.draft.portable.content).toEqual(
        content("older acknowledged head"),
      );
      expect(state.upserts[0]?.scopeId).toBe(SCOPE);

      const newerText = "verified newer head";
      const newerHead = serializeDraftHeadDocument(
        headRecord(newerText, pendingEdit.stamp + 10),
      );
      state.head = newerHead;
      state.headSha256 = await webCryptoSha256Hex(utf8Bytes(newerHead));
      state.rows = [summary(state.headSha256, OWNER_HOST, SCOPE)];
      await otherDraftsViewer.result.current.refresh();
      expect(
        state.requests.filter((request) => request === "epic.listCloudChats"),
      ).toHaveLength(2);

      state.cloudChatsGate = afterAckListGate;
      const listReadsBeforeAck = state.requests.filter(
        (request) => request === "epic.listCloudChats",
      ).length;
      const listResponsesBeforeAck = state.cloudChatsResponses;
      ackGate.release();
      await waitFor(() =>
        expect(useLandingDraftStore.getState().poolChatDraftEdits).toEqual([]),
      );
      await waitFor(() =>
        expect(
          state.requests.filter((request) => request === "epic.listCloudChats")
            .length,
        ).toBeGreaterThan(listReadsBeforeAck),
      );
      expect(state.cloudChatsResponses).toBe(listResponsesBeforeAck);

      expect(otherDraftsViewer.result.current.rows[0]?.row.preview).toBe(
        newerText,
      );
      expect(screen.getByTestId("draft-row-content").textContent).toContain(
        newerText,
      );
      fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));
      await waitFor(() =>
        expect(clipboardWrite).toHaveBeenCalledWith(newerText),
      );
      await waitFor(() =>
        expect(
          state.requests.filter((request) => request === "epic.listCloudChats")
            .length,
        ).toBeGreaterThan(listReadsBeforeAck + 1),
      );

      afterAckListGate.release();
      await waitFor(() =>
        expect(state.cloudChatsResponses).toBeGreaterThanOrEqual(
          listResponsesBeforeAck + 2,
        ),
      );
      await waitFor(() =>
        expect(otherDraftsViewer.result.current.rows[0]?.row.preview).toBe(
          newerText,
        ),
      );
      otherDraftsViewer.unmount();
    } finally {
      initialScopeGate.release();
      ackGate.release();
      afterAckListGate.release();
    }
  });

  it("shows the exact current head when the directory summary has an older digest", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    const listedHead = serializeDraftHeadDocument(
      headRecord("directory snapshot", 10),
    );
    const currentHead = serializeDraftHeadDocument(
      headRecord("exact current head", 11),
    );
    const listedDigest = await webCryptoSha256Hex(utf8Bytes(listedHead));
    state.rows = [summary(listedDigest, OWNER_HOST, SCOPE)];
    state.head = currentHead;
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(currentHead));
    createFixture(state);
    const { usePoolDraftList } = await import("@/lib/drafts/pool-drafts");
    const view = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() =>
      expect(view.result.current.rows[0]?.row.content).toEqual(
        content("exact current head"),
      ),
    );
    view.unmount();
  });

  it("stamps a save after the exact opened head even when the directory row and clock lag", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    const directoryStamp = 10;
    const directoryHead = serializeDraftHeadDocument(
      headRecord("directory version", directoryStamp),
    );
    const exactStamp = 50_000;
    state.rows = [
      summary(
        await webCryptoSha256Hex(utf8Bytes(directoryHead)),
        OWNER_HOST,
        SCOPE,
      ),
    ];
    state.head = serializeDraftHeadDocument(
      headRecord("exact opened version", exactStamp),
    );
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    createFixture(state);
    const { readPoolDraft, savePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    const opened = await readPoolDraft(IDENTITY, new AbortController().signal);
    if (opened?.kind !== "ordinary")
      throw new Error("the exact ordinary draft head did not open");
    const openedHeadStamp = opened.row.row.lastTouchedAt;
    expect(openedHeadStamp).toBeGreaterThan(directoryStamp);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1);
    savePoolDraftEdit(
      IDENTITY,
      content("edit after exact head"),
      { from: 2, to: 8 },
      openedHeadStamp,
    );
    clock.mockRestore();
    await waitFor(() => expect(state.upserts).toHaveLength(1));
    expect(state.upserts[0]?.draft.lastTouchedAt).toBe(openedHeadStamp + 1);
    expect(state.upserts[0]?.scopeId).toBe(SCOPE);
  });

  it("rejects an open that resolves after the row was deleted", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    const pause = gate();
    state.headGate = pause;
    createFixture(state);
    const { readPoolDraft, deletePoolDraft } =
      await import("@/lib/drafts/pool-drafts");
    const opening = readPoolDraft(IDENTITY, new AbortController().signal);
    await waitFor(() =>
      expect(state.requests).toContain(`epic.resolveCloudChatHead:${DRAFT}`),
    );
    const row = {
      identity: IDENTITY,
      kind: "ordinary" as const,
      row: {
        id: DRAFT,
        kind: "chat" as const,
        content: content("saved on owner"),
        preview: "saved on owner",
        lastTouchedAt: 10,
        open: false,
        foreign: true,
        ownerHostId: OWNER_HOST,
        chatId: "chat-1",
        chatTitle: "Chat title",
        epicId: "epic-1",
        epicTitle: "Task",
      },
    };
    state.deleted = false;
    await deletePoolDraft(row);
    expect(state.retracts).toEqual([{ draftId: DRAFT, scopeId: SCOPE }]);
    pause.release();
    expect(await opening).toBeNull();
  });

  it("keeps a replacement whole row when delete reaches the transport after scope rotation", async () => {
    const state = freshState();
    state.ownerHostId = POOL_HOST_ID;
    const wholeHead: DraftComposerHeadV11 = {
      dialect: "draft/v1",
      schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
      kind: "draft",
      surfaceKind: "landing",
      lastTouchedAt: 10,
      target: { epicId: null, chatId: null, blockId: null },
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content: content("whole draft in the original scope"),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        annotations: [],
        closed: true,
      },
    };
    state.head = serializeDraftHeadDocumentV11({
      ...wholeHead,
      operationId: "2c066e78-6103-43dc-8f47-35ca5a337c3a",
      requestSha256: "ab".repeat(32),
    });
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    createFixture(state);
    const { deletePoolDraft, readPoolWholeDraftById } =
      await import("@/lib/drafts/pool-drafts");
    const opened = await readPoolWholeDraftById(USER, DRAFT);
    if (opened?.kind !== "whole")
      throw new Error("the original whole draft did not open");

    const replacementScope = "scp_REPLACEDDRAFTSSCOPE0001";
    const pause = gate();
    state.wholeDeleteGate = pause;
    const deleting = deletePoolDraft(opened.row);
    await waitFor(() =>
      expect(state.requests.at(-1)).toBe("drafts.mutateWhole:delete"),
    );
    expect(state.requests.slice(-2)).toEqual([
      "drafts.list",
      "drafts.mutateWhole:delete",
    ]);
    expect(state.wholeDeletes).toEqual([{ draftId: DRAFT, scopeId: SCOPE }]);

    state.scope = replacementScope;
    pause.release();
    expect(await deleting).toBe(false);
    expect(state.wholeDeleteErrorCode).toBe("CHAT_PUBLICATION_STALE_AUTHORITY");
    expect(state.deleted).toBe(false);

    const replacement = await readPoolWholeDraftById(USER, DRAFT);
    if (replacement?.kind !== "whole")
      throw new Error("the replacement whole draft could not be read");
    expect(replacement.row.identity.scopeId).toBe(replacementScope);
    expect(replacement.head.portable.content).toEqual(
      content("whole draft in the original scope"),
    );
  });

  it("removes a deleted row and does not republish a list response already in flight", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.rows = [summary(state.headSha256, OWNER_HOST, SCOPE)];
    createFixture(state);
    const { usePoolDraftList, deletePoolDraft } =
      await import("@/lib/drafts/pool-drafts");
    const view = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() => expect(view.result.current.rows).toHaveLength(1));
    const row = view.result.current.rows[0];
    const scopeReadsBeforeRefresh = state.requests.filter(
      (request) => request === "drafts.list",
    ).length;
    const pause = gate();
    state.gate = pause;
    const refresh = view.result.current.refresh();
    await waitFor(() =>
      expect(
        state.requests.filter((request) => request === "drafts.list").length,
      ).toBeGreaterThan(scopeReadsBeforeRefresh),
    );
    expect(await deletePoolDraft(row)).toBe(true);
    expect(view.result.current.rows).toEqual([]);
    pause.release();
    await refresh;
    expect(view.result.current.rows).toEqual([]);
    view.unmount();
  });

  it("overlays pending content only on the matching pool identity", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.rows = [summary(state.headSha256, OWNER_HOST, SCOPE)];
    state.ownerVersion = null;
    createFixture(state);
    const { usePoolDraftList, savePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    const view = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() => expect(view.result.current.rows).toHaveLength(1));
    savePoolDraftEdit(
      IDENTITY,
      content("pending overlay"),
      { from: 3, to: 7 },
      10,
    );
    await waitFor(() =>
      expect(view.result.current.rows[0]?.row.content).toEqual(
        content("pending overlay"),
      ),
    );
    view.unmount();
  });

  it("keeps the edit parked when the upsert reaches a replaced scope", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    const dispatch = gate();
    state.upsertDispatch = dispatch;
    state.scopeAfterUpsert = "scp_REPLACEDDRAFTSSCOPE0001";
    createFixture(state);
    const { savePoolDraftEdit, usePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    const edit = renderHook(() => usePoolDraftEdit(IDENTITY));
    savePoolDraftEdit(
      IDENTITY,
      content("keep after stale authority"),
      null,
      10,
    );

    await dispatch.promise;
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0]?.scopeId).toBe(SCOPE);
    expect(state.scope).toBe("scp_REPLACEDDRAFTSSCOPE0001");
    await waitFor(() =>
      expect(edit.result.current).toMatchObject({
        content: content("keep after stale authority"),
        scopeReplaced: true,
      }),
    );
    expect(state.requests).toContain(
      "drafts.upsert:CHAT_PUBLICATION_STALE_AUTHORITY",
    );
    expect(state.requests.slice(-2)).toEqual([
      "drafts.upsert:CHAT_PUBLICATION_STALE_AUTHORITY",
      "drafts.list",
    ]);
    expect(useLandingDraftStore.getState().poolChatDraftEdits).toMatchObject([
      {
        identity: IDENTITY,
        content: content("keep after stale authority"),
      },
    ]);
    edit.unmount();
  });

  it("fences Return-by-id when the auth incarnation changes during its head read", async () => {
    const state = freshState();
    const wholeHead: DraftComposerHeadV11 = {
      dialect: "draft/v1",
      schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
      kind: "draft",
      surfaceKind: "landing",
      lastTouchedAt: 10,
      target: { epicId: null, chatId: null, blockId: null },
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content: content("whole draft"),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        annotations: [],
        closed: true,
      },
    };
    state.ownerHostId = POOL_HOST_ID;
    state.head = serializeDraftHeadDocumentV11({
      ...wholeHead,
      operationId: "b0719ffc-c7f5-43bb-af46-215949395da0",
      requestSha256: "ab".repeat(32),
    });
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    const pause = gate();
    state.headGate = pause;
    createFixture(state);
    const { readPoolWholeDraftById } = await import("@/lib/drafts/pool-drafts");
    const reading = readPoolWholeDraftById(USER, DRAFT);
    await waitFor(() =>
      expect(state.requests).toContain(`epic.resolveCloudChatHead:${DRAFT}`),
    );
    state.incarnation += 1;
    pause.release();
    expect(await reading).toBeNull();
  });

  it("rejects a whole Return-by-id when scope changes during profile restoration", async () => {
    const state = freshState();
    const profileGate = gate();
    state.profileGate = profileGate;
    state.ownerHostId = POOL_HOST_ID;
    const wholeHead: DraftComposerHeadV11 = {
      dialect: "draft/v1",
      schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
      kind: "draft",
      surfaceKind: "landing",
      lastTouchedAt: 10,
      target: { epicId: null, chatId: null, blockId: null },
      hostLocal: { hostId: POOL_HOST_ID, workspace: null },
      portable: {
        content: content("whole draft with a bound environment profile"),
        selection: null,
        runSettings: {
          ultracode: false,
          harnessId: "claude",
          model: "sonnet-4.5",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
          profileBinding: {
            kind: "environment-profile",
            environmentProfileId: "00000000-0000-4000-8000-000000000001",
          },
        },
        composerMode: "chat",
        blobHashes: [],
        annotations: [],
        closed: true,
      },
    };
    state.head = serializeDraftHeadDocumentV11({
      ...wholeHead,
      operationId: "af806ae1-8a66-4f19-b8ef-0e125d6a172f",
      requestSha256: "ef".repeat(32),
    });
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    createFixture(state);
    const { readPoolWholeDraftById } = await import("@/lib/drafts/pool-drafts");
    const reading = readPoolWholeDraftById(USER, DRAFT);
    try {
      await waitFor(() => expect(state.requests).toContain("providers.list"));
      state.scope = "scp_REPLACEDDRAFTSSCOPE0001";
    } finally {
      profileGate.release();
    }
    expect(await reading).toBeNull();
    expect(state.requests).toEqual([
      "drafts.list",
      `epic.resolveCloudChatHead:${DRAFT}`,
      "providers.list",
      "providers.list:resolved",
      "drafts.list",
    ]);
  });

  it("persists account scoped text and replays the same stamp and selection after rehydration", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.ownerVersion = null;
    createFixture(state);
    const { savePoolDraftEdit, drainPoolDraftEdits } =
      await import("@/lib/drafts/pool-drafts");
    savePoolDraftEdit(
      IDENTITY,
      content("offline edit"),
      { from: 2, to: 8 },
      10,
    );
    await waitFor(() =>
      expect(useLandingDraftStore.getState().poolChatDraftEdits).toHaveLength(
        1,
      ),
    );
    const edit = useLandingDraftStore.getState().poolChatDraftEdits[0];
    const stamp = edit.stamp;
    await waitFor(() =>
      expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toContain(
        "offline edit",
      ),
    );
    const persisted = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    if (persisted === null)
      throw new Error("pending pool edit was not persisted");
    useLandingDraftStore.setState({ poolChatDraftEdits: [] });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, persisted);
    await useLandingDraftStore.persist.rehydrate();
    state.ownerVersion = "1.5.5-staging.338";
    await drainPoolDraftEdits(USER);
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0]?.draft).toMatchObject({
      draftId: DRAFT,
      lastTouchedAt: stamp,
      portable: {
        content: content("offline edit"),
        selection: { from: 2, to: 8 },
      },
    });
    expect(state.upserts[0]?.scopeId).toBe(SCOPE);
    expect(useLandingDraftStore.getState().poolChatDraftEdits).toEqual([]);
  });

  it("replays a transiently refused save when the Drafts list is reopened", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.rows = [summary(state.headSha256, OWNER_HOST, SCOPE)];
    state.upsertFailures = 1;
    createFixture(state);
    const { usePoolDraftList, savePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    const closedList = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() => expect(closedList.result.current.rows).toHaveLength(1));
    savePoolDraftEdit(
      IDENTITY,
      content("retry this text"),
      { from: 2, to: 9 },
      10,
    );
    await waitFor(() => expect(state.upserts).toHaveLength(1));
    const firstAttempt = state.upserts[0].draft;
    expect(state.upsertFailures).toBe(0);
    expect(useLandingDraftStore.getState().poolChatDraftEdits).toHaveLength(1);
    closedList.unmount();

    const reopenedList = renderHook(() => usePoolDraftList(USER, true));
    await waitFor(() =>
      expect(reopenedList.result.current.rows).toHaveLength(1),
    );
    await waitFor(() => expect(state.upserts).toHaveLength(2));
    expect(state.upserts[1]?.draft).toMatchObject({
      draftId: DRAFT,
      lastTouchedAt: firstAttempt.lastTouchedAt,
      portable: {
        content: content("retry this text"),
        selection: { from: 2, to: 9 },
      },
    });
    expect(state.upserts.map(({ scopeId }) => scopeId)).toEqual([SCOPE, SCOPE]);
    reopenedList.unmount();
  });

  it("keeps a pending edit when the account's pool scope has rotated", async () => {
    const state = freshState();
    state.scope = "scp_REPLACEDDRAFTSSCOPE0001";
    createFixture(state);
    const { savePoolDraftEdit, drainPoolDraftEdits, usePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    savePoolDraftEdit(IDENTITY, content("still local"), null, 10);
    await waitFor(() =>
      expect(useLandingDraftStore.getState().poolChatDraftEdits).toHaveLength(
        1,
      ),
    );
    await drainPoolDraftEdits(USER);
    const edit = renderHook(() => usePoolDraftEdit(IDENTITY));
    expect(edit.result.current).toMatchObject({
      content: content("still local"),
      scopeReplaced: true,
    });
    expect(state.upserts).toEqual([]);
    edit.unmount();
  });

  it("does not expose one account's pending text after the signed-in account changes", async () => {
    const state = freshState();
    createFixture(state);
    const { savePoolDraftEdit, usePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    savePoolDraftEdit(IDENTITY, content("private pending text"), null, 10);
    const stored = useLandingDraftStore.getState().poolChatDraftEdits[0];
    expect(stored.identity.accountId).toBe(USER);
    useAuthStore.getState().setSignedIn(
      {
        userId: "another-user",
        userName: "Another",
        email: "another@example.com",
      },
      { userId: "another-user", username: "Another" },
      [],
    );
    const edit = renderHook(() => usePoolDraftEdit(IDENTITY));
    expect(edit.result.current).toBeNull();
    edit.unmount();
  });

  it("retains the edit text as deleted when the pool reports that its id is gone", async () => {
    const state = freshState();
    const { webCryptoSha256Hex, utf8Bytes } =
      await import("@traycer-clients/shared/cloud-chat/bytes");
    state.headSha256 = await webCryptoSha256Hex(utf8Bytes(state.head));
    state.ownerVersion = "1.5.5-staging.338";
    state.notFoundOnUpsert = true;
    createFixture(state);
    const { savePoolDraftEdit, drainPoolDraftEdits, usePoolDraftEdit } =
      await import("@/lib/drafts/pool-drafts");
    savePoolDraftEdit(IDENTITY, content("keep in editor"), null, 10);
    await waitFor(() =>
      expect(useLandingDraftStore.getState().poolChatDraftEdits).toHaveLength(
        1,
      ),
    );
    await drainPoolDraftEdits(USER);
    const edit = renderHook(() => usePoolDraftEdit(IDENTITY));
    expect(edit.result.current).toMatchObject({
      content: content("keep in editor"),
      deleted: true,
    });
    expect(useLandingDraftStore.getState().poolChatDraftEdits).toHaveLength(1);
    edit.unmount();
  });
});
