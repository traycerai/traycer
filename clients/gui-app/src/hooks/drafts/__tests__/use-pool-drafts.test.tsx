import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import * as hostRouting from "@traycer-clients/shared/host-client/host-rpc-routing";

import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { ComposerDraftsControl } from "@/components/composer/drafts/composer-drafts-control";
import { HostStarting } from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import {
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  EMPTY_COMPOSER_DRAFT,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  usePoolDraftEditableHere,
  usePoolDrafts,
  useSavePoolDraft,
} from "@/hooks/drafts/use-pool-drafts";
import {
  composerDocument,
  landingDocument,
  newChatDocument,
  OWNER_HOST_ID,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { isPoolDraftRow, type PoolDraft } from "@/lib/drafts/pool-drafts";
import { useDraftInventory } from "@/hooks/drafts/use-draft-inventory";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { serializeDraftHeadDocument } from "@traycer/protocol/persistence/draft/document";
import type { DraftHeadRecord } from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_SCHEMA_VERSION } from "@traycer/protocol/persistence/draft/version";
import { draftsCloudScopeId } from "@/lib/drafts/draft-mirror-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useReopenedLandingDraftsStore } from "@/stores/home/reopened-landing-drafts-store";
import { toast } from "sonner";
import {
  applyNewChatHostDocument,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const surface = vi.hoisted(() => ({ client: null as object | null }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ hostClient: surface.client }),
}));
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigateMock }));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

function chatDraft(): PoolDraft {
  const draft = composerDocument("draft-1", 1, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  if (draft.kind !== "chat-composer") throw new Error("fixture kind");
  return draft;
}

/**
 * A surface client bound to `activeHostId` (another computer, or none while
 * the cloud serves). Only the pool requester it hands out may answer.
 */
function installSurface(activeHostId: string | null) {
  const surfaceRequest = vi.fn();
  const answers: Record<string, unknown> = {
    "drafts.list": { drafts: [chatDraft()], scopeId: "scp_test" },
    "drafts.delete": { deleted: true },
  };
  // An upsert echoes the draft it was given, as the pool does.
  const poolRequest = vi.fn(
    (method: string, params: { readonly draft?: DraftWrite }) =>
      Promise.resolve(
        method === "drafts.upsert"
          ? { draft: { ...chatDraft(), ...params.draft } }
          : (answers[method] ?? {}),
      ),
  );
  const headRequest = vi.fn();
  const requestUser = vi.fn(() => "viewer");
  surface.client = {
    getActiveHostId: () => activeHostId,
    createRequesterForHostId: (hostId: string | null) => ({
      getActiveHostId: () => hostId,
      getRequestContextUserId: requestUser,
      requestAsVersion: hostId === POOL_HOST_ID ? poolRequest : surfaceRequest,
      requestWithSignal: hostId === POOL_HOST_ID ? headRequest : surfaceRequest,
    }),
  };
  return { surfaceRequest, poolRequest, headRequest, answers, requestUser };
}

function newChatPoolDraft(
  draftId: string,
): Extract<DraftDocument, { kind: "new-chat" }> {
  const draft = newChatDocument(draftId, 1, "epic-1");
  if (draft.kind !== "new-chat") throw new Error("Expected a new-chat draft");
  return draft;
}

function seedCleanNewChatMirror(
  draft: Extract<DraftDocument, { kind: "new-chat" }>,
): void {
  seedNewChatMirror(draft, {});
}

function seedNewChatMirror(
  draft: Extract<DraftDocument, { kind: "new-chat" }>,
  overrides: Partial<NewConversationModalDraftPatch>,
): void {
  const epicId = draft.target.epicId;
  if (epicId === null) throw new Error("Expected a new-chat epic");
  useNewConversationModalStore.setState({
    draftPatchesByEpicId: {
      [epicId]: {
        content: draft.portable.content,
        selection: null,
        settings: null,
        workspace: null,
        revision: 1,
        draftId: draft.draftId,
        hostRevision: draft.revision,
        lastTouchedAt: draft.lastTouchedAt,
        generation: 1,
        syncedGeneration: 1,
        epicTitle: null,
        ownerHostId: draft.ownerHostId,
        ...overrides,
      },
    },
  });
}

function withPool(present: boolean): void {
  vi.spyOn(hostRouting, "readProcessHostRpcTierPlan").mockReturnValue(
    hostRouting.createHostRpcTierPlan(
      present ? poolHostDirectoryEntry("wss://pool.example.invalid/rpc") : null,
    ),
  );
}

function headRecord(hostLocal: {
  readonly hostId: string;
  readonly handsBackPoolEdits?: true;
}): Extract<DraftHeadRecord, { kind: "draft" }> {
  const { target, portable } = chatDraft();
  return {
    dialect: "draft/v1",
    schemaVersion: DRAFT_HEAD_SCHEMA_VERSION,
    kind: "draft",
    surfaceKind: "chat-composer",
    lastTouchedAt: 1,
    target,
    hostLocal: { ...hostLocal, workspace: null },
    portable,
  };
}

async function headAnswer(record: DraftHeadRecord) {
  const head = serializeDraftHeadDocument(record);
  const headSha256 = await webCryptoSha256Hex(utf8Bytes(head));
  return { outcome: { status: "ok", head, headSha256 } };
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

async function listedRow() {
  const { result } = renderHook(
    () => useDraftInventory({ surface: "landing", activeDraftId: null }, "all"),
    { wrapper },
  );
  await waitFor(() => expect(result.current).toHaveLength(1));
  const [row] = result.current;
  if (!isPoolDraftRow(row)) throw new Error("Expected a published draft");
  return row;
}

beforeEach(() => {
  queryClient = new QueryClient();
  navigateMock.mockClear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useNewConversationModalStore.getState().resetForTests();
  vi.restoreAllMocks();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  useReopenedLandingDraftsStore.setState(
    useReopenedLandingDraftsStore.getInitialState(),
    true,
  );
});

describe("pool drafts hooks", () => {
  it.each([
    ["another computer serves", "host-other"],
    ["no computer serves", null],
  ])(
    "lists through the pool when %s without fetching individual heads",
    async (_name, activeHostId) => {
      withPool(true);
      const { surfaceRequest, poolRequest, headRequest } =
        installSurface(activeHostId);
      expect((await listedRow()).preview).toBe("listed");
      expect(surfaceRequest).not.toHaveBeenCalled();
      expect(headRequest).not.toHaveBeenCalled();
      expect(poolRequest).toHaveBeenCalledTimes(1);
    },
  );

  it("asks nobody while disabled or when this build has no pool", () => {
    withPool(true);
    const disabled = installSurface("host-other");
    const off = renderHook(() => usePoolDrafts(false), { wrapper });
    withPool(false);
    const noPool = installSurface("host-other");
    const absent = renderHook(() => usePoolDrafts(true), { wrapper });
    expect(off.result.current.fetchStatus).toBe("idle");
    expect(absent.result.current.fetchStatus).toBe("idle");
    expect(disabled.poolRequest).not.toHaveBeenCalled();
    expect(noPool.poolRequest).not.toHaveBeenCalled();
    expect(noPool.surfaceRequest).not.toHaveBeenCalled();
  });

  it.each([
    { hostId: null, destination: "Drafts" },
    { hostId: "host-a", destination: "the Start page" },
  ])(
    "opens the picker's offline mirror in $destination when the serving computer is $hostId",
    async ({ hostId }) => {
      withPool(true);
      mountTestSelectionAuthority(
        hostId === null
          ? { hosts: [] }
          : {
              hosts: [
                { hostId, kind: "remote", route: "relay", teamOwned: false },
              ],
              readyComputers: [hostId],
            },
      );
      const { poolRequest, headRequest } = installSurface(hostId);
      const draft = landingDocument("pool-landing", 2, "text from the pool");
      const mirror = landingDocument(draft.draftId, 1, "stale local mirror");
      applyLandingHostDocument(
        {
          ...mirror,
          origin: "replica",
          portable: { ...mirror.portable, closed: true },
        },
        mirror.portable.content,
      );
      poolRequest.mockResolvedValue({ drafts: [draft], scopeId: "scp_test" });
      headRequest.mockResolvedValue(
        await headAnswer({
          ...headRecord({ hostId: OWNER_HOST_ID, handsBackPoolEdits: true }),
          surfaceKind: "landing",
          target: draft.target,
          portable: draft.portable,
        }),
      );
      const listing = renderHook(() => usePoolDrafts(true), { wrapper });
      await waitFor(() => expect(listing.result.current.isSuccess).toBe(true));
      render(
        <HostStarting starting={false}>
          <ComposerDraftsControl
            scope={{ surface: "landing", activeDraftId: null }}
            hostId={hostId}
            pickerStore={createComposerPickerStore()}
            editorRef={{ current: null }}
            active
          />
        </HostStarting>,
        { wrapper },
      );
      fireEvent.click(screen.getByRole("button", { name: /drafts/i }));
      expect(poolRequest).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(window, { key: "Enter" });
      if (hostId !== null) {
        expect(useLandingDraftStore.getState().activeDraftId).toBe(
          mirror.draftId,
        );
        expect(headRequest).not.toHaveBeenCalled();
        return;
      }
      expect(
        screen.getByRole("button", { name: "Back to drafts" }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(
          screen.getByRole("textbox", { name: "Draft" }).textContent,
        ).toContain("text from the pool"),
      );
      expect(navigateMock).not.toHaveBeenCalled();
      expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    },
  );

  it("replaces only the saved row in the cached list, re-lists on refresh, then on delete", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const other = composerDocument("draft-2", 1, {
      epicId: "epic-1",
      chatId: "chat-2",
    });
    if (other.kind !== "chat-composer") throw new Error("fixture kind");
    answers["drafts.list"] = {
      drafts: [chatDraft(), other],
      scopeId: "scp_test",
    };
    const queryKey = [
      ...hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.list"),
      "viewer",
    ];
    const listed = renderHook(
      () =>
        useDraftInventory({ surface: "landing", activeDraftId: null }, "all"),
      { wrapper },
    );
    await waitFor(() => expect(listed.result.current).toHaveLength(2));
    const row = listed.result.current.find((entry) => entry.id === "draft-1");
    if (row === undefined || !isPoolDraftRow(row))
      throw new Error("Expected a published draft");
    const { result } = renderHook(
      () => ({
        save: useSavePoolDraft(),
        actions: useDraftInventoryActions(null, "avatar_menu"),
      }),
      { wrapper },
    );
    act(() => result.current.actions.openRow(row, "pointer", false));
    expect(navigateMock).not.toHaveBeenCalled();
    for (const text of ["edited", "edited again"]) {
      await act(async () => {
        await expect(
          result.current.save.mutateAsync({
            draft: row.poolDraft,
            content: typed(text),
            press: result.current.save.capture(),
          }),
        ).resolves.toBe("saved");
      });
    }
    const cached = queryClient.getQueryData<{
      drafts: ReadonlyArray<PoolDraft>;
    }>(queryKey);
    expect(
      cached?.drafts.map((draft) => [draft.draftId, draft.portable.content]),
    ).toEqual([
      ["draft-1", typed("edited again")],
      ["draft-2", other.portable.content],
    ]);
    expect(poolRequest.mock.calls.map(([method]) => method)).toEqual([
      "drafts.list",
      "drafts.upsert",
      "drafts.upsert",
    ]);

    act(() => result.current.save.refresh());
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(4));

    const track = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    act(() => {
      result.current.actions.deleteRow(row, "pointer");
    });
    await waitFor(() => {
      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.DraftDeleted,
        expect.objectContaining({ undo_offered: false }),
      );
    });
    expect(poolRequest.mock.calls.map(([method]) => method)).toEqual([
      "drafts.list",
      "drafts.upsert",
      "drafts.upsert",
      "drafts.list",
      "drafts.delete",
      "drafts.list",
    ]);
  });

  it("removes a clean local new-chat mirror after the pool confirms delete", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const cloudDraft = newChatPoolDraft("new-chat-pool");
    answers["drafts.list"] = {
      drafts: [cloudDraft],
      scopeId: "scp_test",
    };
    seedCleanNewChatMirror(cloudDraft);
    useNewConversationModalStore
      .getState()
      .setSelection("epic-1", { from: 1, to: 1 });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: cloudDraft.draftId,
      content: cloudDraft.portable.content,
      ownerHostId: cloudDraft.ownerHostId,
      generation: 1,
      syncedGeneration: 1,
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.lastTouchedAt,
    ).toBeGreaterThan(cloudDraft.lastTouchedAt);
    const row = await listedRow();
    if (!isPoolDraftRow(row) || row.kind !== "new-chat")
      throw new Error("Expected the published new-chat row");
    const { result } = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

    act(() => result.current.deleteRow(row, "pointer"));
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
  });

  it("reports both cloud draft deletions when their shared observer settles", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const newChat = newChatPoolDraft("pool-new-chat-overlap");
    answers["drafts.list"] = {
      drafts: [chatDraft(), newChat],
      scopeId: "scp_test",
    };
    const rowsHook = renderHook(
      () =>
        useDraftInventory({ surface: "landing", activeDraftId: null }, "all"),
      { wrapper },
    );
    await waitFor(() => expect(rowsHook.result.current).toHaveLength(2));
    const [firstRow, secondRow] = rowsHook.result.current;

    const first = Promise.withResolvers<{ deleted: boolean }>();
    const second = Promise.withResolvers<{ deleted: boolean }>();
    const pendingDeletes = [first.promise, second.promise];
    poolRequest.mockImplementation((method) =>
      method === "drafts.delete"
        ? (pendingDeletes.shift() ?? Promise.resolve({ deleted: false }))
        : Promise.resolve(answers[method] ?? {}),
    );
    const track = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const actions = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    act(() => {
      actions.result.current.deleteRow(firstRow, "pointer");
      actions.result.current.deleteRow(secondRow, "pointer");
    });
    await waitFor(() =>
      expect(
        poolRequest.mock.calls.filter(([method]) => method === "drafts.delete"),
      ).toHaveLength(2),
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };
    await act(async () => {
      second.resolve({ deleted: true });
      first.resolve({ deleted: true });
      await Promise.all([first.promise, second.promise]);
    });

    await waitFor(() => {
      expect(
        track.mock.calls.filter(
          ([event]) => event === AnalyticsEvent.DraftDeleted,
        ),
      ).toHaveLength(2);
    });
    expect(toast).toHaveBeenCalledTimes(2);
    expect(track.mock.calls).toEqual(
      expect.arrayContaining([
        [
          AnalyticsEvent.DraftDeleted,
          expect.objectContaining({ draft_kind: "chat" }),
        ],
        [
          AnalyticsEvent.DraftDeleted,
          expect.objectContaining({ draft_kind: "new_agent" }),
        ],
      ]),
    );
  });

  it("keeps a dirty new-chat mirror older than the pool row after delete", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const cloudDraft = newChatPoolDraft("new-chat-pool-dirty");
    const dirtyContent = typed("edit made before the cloud row changed");
    answers["drafts.list"] = {
      drafts: [cloudDraft],
      scopeId: "scp_test",
    };
    seedNewChatMirror(cloudDraft, {
      content: dirtyContent,
      generation: 2,
      syncedGeneration: 1,
      lastTouchedAt: cloudDraft.lastTouchedAt - 1,
    });
    const row = await listedRow();
    if (!isPoolDraftRow(row) || row.kind !== "new-chat")
      throw new Error("Expected the published new-chat row");
    const { result } = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

    act(() => result.current.deleteRow(row, "pointer"));
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: cloudDraft.draftId,
      content: dirtyContent,
      ownerHostId: cloudDraft.ownerHostId,
      lastTouchedAt: cloudDraft.lastTouchedAt - 1,
      generation: 2,
      syncedGeneration: 1,
    });
  });

  it.each(["published head", "caret move"] as const)(
    "clears the matching clean mirror when a %s lands during delete",
    async (race) => {
      withPool(true);
      const { poolRequest, answers } = installSurface(null);
      const bodyA = typed("clean local body A");
      const bodyB = typed("newer published body B");
      const cloudDraft = newChatPoolDraft("new-chat-pool-head-race");
      const listedDraft = {
        ...cloudDraft,
        portable: { ...cloudDraft.portable, content: bodyB },
      };
      answers["drafts.list"] = {
        drafts: [listedDraft],
        scopeId: "scp_test",
      };
      seedNewChatMirror(listedDraft, {
        content: bodyA,
        lastTouchedAt: 0,
      });
      const row = await listedRow();
      if (!isPoolDraftRow(row) || row.kind !== "new-chat")
        throw new Error("Expected the published new-chat row");
      const deletion = Promise.withResolvers<{ deleted: boolean }>();
      poolRequest.mockImplementation((method) => {
        if (method === "drafts.delete") return deletion.promise;
        return Promise.resolve(answers[method] ?? {});
      });
      const { result } = renderHook(
        () => useDraftInventoryActions(null, "avatar_menu"),
        { wrapper },
      );
      answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

      act(() => result.current.deleteRow(row, "pointer"));
      await waitFor(() =>
        expect(poolRequest.mock.calls[1]?.[0]).toBe("drafts.delete"),
      );
      if (race === "published head") {
        const arrivingHead: DraftDocument = {
          ...listedDraft,
          revision: 0,
          origin: "replica",
        };
        act(() => {
          expect(applyNewChatHostDocument(arrivingHead)).toBe(true);
        });
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "epic-1"
          ],
        ).toMatchObject({
          draftId: listedDraft.draftId,
          content: bodyB,
          ownerHostId: listedDraft.ownerHostId,
          generation: 1,
          syncedGeneration: 1,
        });
      } else {
        act(() => {
          useNewConversationModalStore
            .getState()
            .setSelection("epic-1", { from: 1, to: 1 });
        });
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            "epic-1"
          ],
        ).toMatchObject({
          draftId: listedDraft.draftId,
          content: bodyA,
          ownerHostId: listedDraft.ownerHostId,
          generation: 1,
          syncedGeneration: 1,
        });
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
            ?.lastTouchedAt,
        ).toBeGreaterThan(listedDraft.lastTouchedAt);
      }

      deletion.resolve({ deleted: true });
      await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toBeUndefined();
    },
  );

  it("keeps a newer owner mirror and rejects the deleted id's delayed head", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const cloudDraft = newChatPoolDraft("new-chat-pool-late-head");
    answers["drafts.list"] = {
      drafts: [cloudDraft],
      scopeId: "scp_test",
    };
    const row = await listedRow();
    if (!isPoolDraftRow(row) || row.kind !== "new-chat")
      throw new Error("Expected the published new-chat row");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
    const deletion = Promise.withResolvers<{ deleted: boolean }>();
    poolRequest.mockImplementation((method) => {
      if (method === "drafts.delete") return deletion.promise;
      return Promise.resolve(answers[method] ?? {});
    });
    const { result } = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

    act(() => result.current.deleteRow(row, "pointer"));
    await waitFor(() =>
      expect(poolRequest.mock.calls[1]?.[0]).toBe("drafts.delete"),
    );
    const newerOwnerDraft = newChatPoolDraft("new-chat-owner-after-delete");
    expect(applyNewChatHostDocument(newerOwnerDraft)).toBe(true);
    deletion.resolve({ deleted: true });
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

    const lateHead = {
      ...cloudDraft,
      revision: cloudDraft.revision + 1,
      lastTouchedAt: cloudDraft.lastTouchedAt + 1,
    };
    expect(applyNewChatHostDocument(lateHead)).toBe(false);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId,
    ).toBe(newerOwnerDraft.draftId);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.draftId,
    ).not.toBe(cloudDraft.draftId);
  });

  it.each([
    "target-chat",
    "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
  ])("clears only the clean mirror at %s on pool delete", async (chatId) => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const address = { epicId: "epic-1", chatId };
    const firstHolderAddress = { epicId: "epic-1", chatId: "first-holder" };
    const cloudDraft = composerDocument("shared-chat-draft", 1, address);
    if (cloudDraft.kind !== "chat-composer")
      throw new Error("Expected a published chat draft");
    answers["drafts.list"] = {
      drafts: [cloudDraft],
      scopeId: "scp_test",
    };
    const firstContent = typed("unrelated dirty chat");
    const firstKey = chatDraftKey(firstHolderAddress);
    const targetKey = chatDraftKey(address);
    const sharedMirror = {
      ...EMPTY_COMPOSER_DRAFT,
      draftId: cloudDraft.draftId,
      hostRevision: cloudDraft.revision,
      lastTouchedAt: cloudDraft.lastTouchedAt,
      ownerHostId: cloudDraft.ownerHostId,
      origin: cloudDraft.origin,
    };
    useComposerDraftStore.setState({
      drafts: {
        [firstKey]: {
          ...sharedMirror,
          content: firstContent,
          lastTouchedAt: cloudDraft.lastTouchedAt + 1,
          generation: 2,
          syncedGeneration: 1,
        },
        [targetKey]: {
          ...sharedMirror,
          content: cloudDraft.portable.content,
          generation: 1,
          syncedGeneration: 1,
        },
      },
    });
    const row = await listedRow();
    if (!isPoolDraftRow(row) || row.kind !== "chat")
      throw new Error("Expected the published chat row");
    const { result } = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

    act(() => result.current.deleteRow(row, "pointer"));
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

    const drafts = useComposerDraftStore.getState().drafts;
    expect(drafts[targetKey]).toMatchObject({
      draftId: null,
      content: EMPTY_COMPOSER_DRAFT.content,
    });
    expect(drafts[firstKey]).toMatchObject({
      draftId: cloudDraft.draftId,
      content: firstContent,
      generation: 2,
      syncedGeneration: 1,
    });
  });

  it("preserves a new-chat edit made while the pool delete is in flight", async () => {
    withPool(true);
    const { poolRequest, answers } = installSurface(null);
    const cloudDraft = newChatPoolDraft("new-chat-pool-race");
    answers["drafts.list"] = {
      drafts: [cloudDraft],
      scopeId: "scp_test",
    };
    seedCleanNewChatMirror(cloudDraft);
    const row = await listedRow();
    if (!isPoolDraftRow(row) || row.kind !== "new-chat")
      throw new Error("Expected the published new-chat row");
    const deletion = Promise.withResolvers<{ deleted: boolean }>();
    poolRequest.mockImplementation((method) => {
      if (method === "drafts.delete") return deletion.promise;
      return Promise.resolve(answers[method] ?? {});
    });
    const { result } = renderHook(
      () => useDraftInventoryActions(null, "avatar_menu"),
      { wrapper },
    );
    answers["drafts.list"] = { drafts: [], scopeId: "scp_test" };

    act(() => result.current.deleteRow(row, "pointer"));
    await waitFor(() =>
      expect(poolRequest.mock.calls[1]?.[0]).toBe("drafts.delete"),
    );
    act(() => {
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", typed("newer edit"));
    });
    deletion.resolve({ deleted: true });
    await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(3));

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toMatchObject({
      draftId: cloudDraft.draftId,
      content: typed("newer edit"),
      ownerHostId: cloudDraft.ownerHostId,
      generation: 2,
      syncedGeneration: 1,
    });
  });

  it("does not send a pending save on the next viewer's ready client", async () => {
    withPool(true);
    const { poolRequest, requestUser } = installSurface(null);
    const row = await listedRow();
    const { result } = renderHook(() => useSavePoolDraft(), { wrapper });
    const press = result.current.capture();
    act(() => {
      requestUser.mockReturnValue("other");
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "other" },
      });
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          draft: row.poolDraft,
          content: typed("late"),
          press,
        }),
      ).rejects.toBeDefined();
    });
    expect(
      poolRequest.mock.calls.filter(([method]) => method === "drafts.upsert"),
    ).toEqual([]);
  });

  it.each(["failed", "absent"])(
    "keeps a %s pool delete silent",
    async (outcome) => {
      withPool(true);
      const { answers, poolRequest } = installSurface(null);
      answers["drafts.delete"] = { deleted: false };
      const row = await listedRow();
      const { result } = renderHook(
        () => useDraftInventoryActions(null, "avatar_menu"),
        { wrapper },
      );
      const track = vi
        .spyOn(Analytics.getInstance(), "track")
        .mockImplementation(() => true);
      if (outcome === "failed")
        poolRequest.mockRejectedValueOnce(new Error("delete failed"));
      act(() => {
        result.current.deleteRow(row, "pointer");
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(poolRequest.mock.calls[1]?.[0]).toBe("drafts.delete");
      expect(toast).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(track).not.toHaveBeenCalledWith(
        AnalyticsEvent.DraftDeleted,
        expect.anything(),
      );
    },
  );

  it("keeps an editable draft editable while the pool is briefly unavailable", async () => {
    withPool(true);
    const { headRequest } = installSurface(null);
    const row = await listedRow();
    headRequest.mockResolvedValue(
      await headAnswer(
        headRecord({ hostId: OWNER_HOST_ID, handsBackPoolEdits: true }),
      ),
    );
    const hook = renderHook(() => usePoolDraftEditableHere(row), { wrapper });
    await waitFor(() => expect(hook.result.current).toBe(true));

    withPool(false);
    hook.rerender();
    expect(hook.result.current).toBe(true);

    withPool(true);
    hook.rerender();
    expect(hook.result.current).toBe(true);
  });

  it.each([
    { hostId: OWNER_HOST_ID, marked: true, editable: true },
    { hostId: OWNER_HOST_ID, marked: false, editable: false },
    { hostId: "host-other", marked: true, editable: false },
  ])(
    "checks the opened head from $hostId (marked $marked) before enabling edits",
    async ({ hostId, marked, editable }) => {
      withPool(true);
      const { headRequest } = installSurface(null);
      const row = await listedRow();
      const record = headRecord(
        marked ? { hostId, handsBackPoolEdits: true } : { hostId },
      );
      headRequest.mockResolvedValue(await headAnswer(record));
      const hook = renderHook(() => usePoolDraftEditableHere(row), { wrapper });
      const method = "epic.resolveCloudChatHead";
      // Copy only is also the pending state. Check the settled answer.
      await waitFor(() => {
        const head = queryClient.getQueryCache().find({
          queryKey: hostQueryKeys.methodScope(POOL_HOST_ID, method),
          exact: false,
        });
        expect(head?.state.status).toBe("success");
      });
      hook.rerender();
      expect(hook.result.current).toBe(editable);
      expect(headRequest).toHaveBeenCalledWith(
        method,
        { taskId: "scp_test", ownerUserId: "viewer", chatId: "draft-1" },
        expect.any(AbortSignal),
      );
    },
  );

  describe("the pool's drafts scope", () => {
    const scopeNow = () => draftsCloudScopeId(POOL_HOST_ID);

    it("is recorded after a list and cleared on a user switch and on sign-out", async () => {
      withPool(true);
      installSurface(null);
      await listedRow();
      await waitFor(() => expect(scopeNow()).toBe("scp_test"));

      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "other", username: "other" },
        });
      });
      expect(scopeNow()).toBeNull();

      // Back as the viewer the fake answers for: the scope is recorded again.
      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "viewer", username: "viewer" },
        });
      });
      await listedRow();
      await waitFor(() => expect(scopeNow()).toBe("scp_test"));
      act(() => {
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      });
      expect(scopeNow()).toBeNull();
    });

    it("ignores a list that answers after the viewer changed", async () => {
      withPool(true);
      const answer = Promise.withResolvers<void>();
      const { poolRequest } = installSurface(null);
      poolRequest.mockImplementationOnce(() =>
        answer.promise.then(() => ({ drafts: [], scopeId: "scp_old" })),
      );
      renderHook(() => usePoolDrafts(true), { wrapper });
      await waitFor(() => expect(poolRequest).toHaveBeenCalledTimes(1));
      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "other", username: "other" },
        });
      });
      answer.resolve();
      await waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(scopeNow()).toBeNull();
    });
  });
});

it("moves the draft list observer when the account changes on the same requester", () => {
  withPool(true);
  const { requestUser } = installSurface("host-other");
  // Keep the list disabled to exercise its key without fetching any drafts.
  renderHook(() => usePoolDrafts(false), { wrapper });
  function observedViewers() {
    return queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.getObserversCount() > 0)
      .map((query) => query.queryKey.at(-1));
  }
  expect(observedViewers()).toEqual(["viewer"]);
  act(() => {
    requestUser.mockReturnValue("next");
    useAuthStore.setState({
      contextMetadata: { userId: "next", username: "next" },
    });
  });
  expect(observedViewers()).toEqual(["next"]);
});
