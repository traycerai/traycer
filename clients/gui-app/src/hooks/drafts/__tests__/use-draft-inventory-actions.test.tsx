import { act, renderHook, waitFor } from "@testing-library/react";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  pendingSubmittedDraftDelete,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  keptBySweep,
  keptFile,
} from "@/lib/composer/__tests__/draft-file-sweep";
import { markLandingDraftsReady } from "@/lib/composer/landing-image-gc";
import {
  CHECKED_STORE_ID,
  negotiateDraftDeleteVersions,
  OWNER_HOST_ID,
  publishedDeleteWitness,
  receiptRecords,
  seedComposerRow,
  SUPPORTED_DELETE_VERSIONS,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import * as inventoryActions from "@/lib/drafts/draft-inventory-actions";
import { isMobileApp } from "@/lib/mobile-app";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type InstallLandingDraftInput,
} from "@/stores/home/landing-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const navigateMock = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

const activateTabIntentMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return { ...actual, activateTabIntent: activateTabIntentMock };
});

// This hook's own job is resolving a host CLIENT for the row's owner; that
// resolution is exercised directly against a fake host in
// `lib/drafts/__tests__/draft-inventory-actions.test.ts`. Here the boundary is
// mocked so these tests stay about what THIS file adds: the analytics call
// and the (surface, input) it threads through.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));

const toastFn = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
vi.mock("sonner", () => ({ toast: toastFn }));

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

type LandingRow = Extract<DraftInventoryRow, { readonly kind: "landing" }>;
type ChatRow = Extract<DraftInventoryRow, { readonly kind: "chat" }>;
type NewChatRow = Extract<DraftInventoryRow, { readonly kind: "new-chat" }>;

function landingRow(
  overrides: Partial<LandingRow> & { readonly id: string },
): LandingRow {
  return {
    kind: "landing",
    preview: "a landing draft",
    content: typed("a landing draft"),
    lastTouchedAt: Date.now() - 1_000,
    open: false,
    foreign: false,
    ownerHostId: null,
    ...overrides,
  };
}

function chatRow(
  overrides: Partial<ChatRow> & { readonly id: string },
): ChatRow {
  return {
    kind: "chat",
    preview: "a chat draft",
    content: typed("a chat draft"),
    lastTouchedAt: Date.now() - 1_000,
    open: false,
    foreign: false,
    chatId: "chat-1",
    epicId: "epic-1",
    ownerHostId: "host-a",
    chatTitle: "Sibling chat",
    epicTitle: "Payments",
    ...overrides,
  };
}

function newChatRow(
  overrides: Partial<NewChatRow> & { readonly id: string },
): NewChatRow {
  return {
    kind: "new-chat",
    preview: "a new agent draft",
    content: typed("a new agent draft"),
    lastTouchedAt: Date.now() - 1_000,
    open: false,
    foreign: false,
    epicId: "epic-2",
    ownerHostId: "host-a",
    epicTitle: "Billing",
    ...overrides,
  };
}

function installLandingDraft(
  id: string,
  overrides: Partial<InstallLandingDraftInput>,
): void {
  useLandingDraftStore.getState().installLandingDraft({
    id,
    content: typed("landing content"),
    selection: null,
    lastTouchedAt: Date.now() - 1_000,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
    ...overrides,
  });
}

const clipboardWriteText = vi.fn(() => Promise.resolve());

beforeEach(() => {
  navigateMock.mockReset();
  activateTabIntentMock.mockReset();
  toastFn.mockClear();
  toastFn.success.mockClear();
  toastFn.error.mockClear();
  clipboardWriteText.mockReset();
  clipboardWriteText.mockImplementation(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWriteText },
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  useNewConversationModalOpenStore.setState({ request: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useDraftInventoryActions", () => {
  it("openRow fires draft_opened for a landing row and reopens it", () => {
    installLandingDraft("d-landing", { closed: true });
    const row = landingRow({ id: "d-landing", open: true });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.openRow(row, "pointer", false);
    });

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftOpened, {
      surface: "start_page",
      draft_kind: "start_page",
      input: "pointer",
      already_open: true,
      draft_age: "under_1h",
      used_search: false,
    });
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === "d-landing")
        ?.closed,
    ).toBe(false);
  });

  it("openRow fires draft_opened for a chat row and activates its tab", () => {
    const row = chatRow({ id: "d-chat", open: true });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions("host-effective", "avatar_menu"),
    );

    act(() => {
      result.current.openRow(row, "keyboard", false);
    });

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftOpened, {
      surface: "avatar_menu",
      draft_kind: "chat",
      input: "keyboard",
      already_open: true,
      draft_age: "under_1h",
      used_search: false,
    });
    expect(activateTabIntentMock).toHaveBeenCalledTimes(1);
  });

  it("openRow fires draft_opened for a new-agent row and opens the new-conversation modal", () => {
    const row = newChatRow({
      id: "d-new-chat",
      open: false,
      epicId: "epic-open-test",
    });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions("host-effective", "avatar_menu"),
    );

    act(() => {
      result.current.openRow(row, "pointer", false);
    });

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftOpened, {
      surface: "avatar_menu",
      draft_kind: "new_agent",
      input: "pointer",
      already_open: false,
      draft_age: "under_1h",
      used_search: false,
    });
    expect(useNewConversationModalOpenStore.getState().request?.epicId).toBe(
      "epic-open-test",
    );
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-open-test",
      parentId: null,
      hostId: row.ownerHostId,
    });
    expect(
      useNewConversationModalOpenStore.getState().request?.requiresNamedHost,
    ).toBeUndefined();
  });

  it("copyRow fires draft_copied only after the clipboard write resolves", async () => {
    const row = landingRow({ id: "d-copy", content: typed("copy me") });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.copyRow(row, "pointer");
    });

    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.DraftCopied,
      expect.anything(),
    );

    await waitFor(() => {
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftCopied, {
        surface: "start_page",
        draft_kind: "start_page",
        input: "pointer",
      });
    });
    expect(clipboardWriteText).toHaveBeenCalledWith("copy me");
  });

  it("does not fire draft_copied when the clipboard write rejects", async () => {
    clipboardWriteText.mockImplementation(() =>
      Promise.reject(new Error("denied")),
    );
    const row = landingRow({ id: "d-copy-fail" });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.copyRow(row, "pointer");
    });

    await waitFor(() => {
      expect(toastFn.error).toHaveBeenCalled();
    });
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.DraftCopied,
      expect.anything(),
    );
  });

  // The bucket math is a private 7-line helper (`draftAge`), so its four
  // branches are proven here, at their exact lower boundary: `< N` means the
  // boundary value itself belongs to the NEXT bucket, not the current one.
  const FIXED_NOW = 1_700_000_000_000;

  describe("draft_age at its exact bucket boundaries", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_NOW);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ["under_1h", FIXED_NOW - 59 * 60 * 1_000],
      ["1h_24h", FIXED_NOW - 3_600_000],
      ["1d_7d", FIXED_NOW - 24 * 3_600_000],
      ["over_7d", FIXED_NOW - 168 * 3_600_000],
    ] as const)("classifies draft_age as %s", (expected, lastTouchedAt) => {
      const row = landingRow({ id: `age-${expected}`, lastTouchedAt });
      const trackSpy = vi
        .spyOn(Analytics.getInstance(), "track")
        .mockImplementation(() => true);
      const { result } = renderHook(() =>
        useDraftInventoryActions(null, "start_page"),
      );

      act(() => {
        result.current.openRow(row, "pointer", false);
      });

      expect(trackSpy).toHaveBeenCalledWith(
        AnalyticsEvent.DraftOpened,
        expect.objectContaining({ draft_age: expected }),
      );
    });
  });

  it("deleteRow fires draft_deleted with undo_offered true for an own landing row", () => {
    installLandingDraft("d-delete", {});
    const row = landingRow({ id: "d-delete" });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.deleteRow(row, "pointer");
    });

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftDeleted, {
      surface: "start_page",
      draft_kind: "start_page",
      input: "pointer",
      undo_offered: true,
      draft_age: "under_1h",
    });
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === "d-delete"),
    ).toBeUndefined();
  });

  it("clicking Undo on the delete toast fires draft_delete_undone and restores the row", () => {
    installLandingDraft("d-undo", {});
    const row = landingRow({ id: "d-undo" });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.deleteRow(row, "pointer");
    });

    const lastToastCall = toastFn.mock.calls.at(-1) as
      | [string, { action?: { onClick?: () => void } }]
      | undefined;
    const onUndo = lastToastCall?.[1]?.action?.onClick;
    expect(onUndo).toBeDefined();

    trackSpy.mockClear();
    act(() => {
      onUndo?.();
    });

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftDeleteUndone, {
      surface: "start_page",
      draft_kind: "start_page",
    });
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("shows a skip toast and fires no draft_delete_undone when Undo cannot apply", async ({
    onTestFinished,
  }) => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "undo-owner", username: "undo-owner" },
    });
    onTestFinished(() => {
      useAuthStore.getState().setSignedOut();
    });
    onTestFinished(installDraftStorageLock());
    const address = { epicId: "epic-undo-skip", chatId: "chat-undo-skip" };
    negotiateDraftDeleteVersions(OWNER_HOST_ID, SUPPORTED_DELETE_VERSIONS);
    onTestFinished(() => resetNegotiatedManifests());
    seedComposerRow(address, "skip-undo", 1);
    await withAccountStorageLock(() => undefined);
    const stored =
      useComposerDraftStore.getState().drafts[chatDraftKey(address)];
    if (stored === undefined || stored.draftId === null) {
      throw new Error("expected a draft id");
    }
    const row = chatRow({
      ownerHostId: OWNER_HOST_ID,
      deleteWitness: publishedDeleteWitness(OWNER_HOST_ID, address),
      id: stored.draftId,
      chatId: "chat-undo-skip",
      epicId: "epic-undo-skip",
      content: stored.content,
      lastTouchedAt: stored.lastTouchedAt,
    });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "avatar_menu"),
    );

    act(() => {
      result.current.deleteRow(row, "pointer");
    });
    await waitFor(() => {
      expect(toastFn).toHaveBeenCalledWith("Deleted", expect.anything());
    });
    // The user reopens the chat and types before pressing Undo.
    act(() => {
      useComposerDraftStore
        .getState()
        .setSnapshot(address, typed("new work"), null);
    });

    const lastToastCall = toastFn.mock.calls.at(-1) as
      | [string, { action?: { onClick?: () => void } }]
      | undefined;
    const onUndo = lastToastCall?.[1]?.action?.onClick;
    expect(onUndo).toBeDefined();
    trackSpy.mockClear();

    act(() => {
      onUndo?.();
    });

    expect(toastFn).toHaveBeenCalledWith(
      "Undo skipped. You typed something new here.",
    );
    expect(trackSpy).not.toHaveBeenCalledWith(
      AnalyticsEvent.DraftDeleteUndone,
      expect.anything(),
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual(typed("new work"));

    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
  });

  it("does not fire draft_deleted when the row no longer exists in the store", () => {
    const row = landingRow({ id: "already-gone" });
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "start_page"),
    );

    act(() => {
      result.current.deleteRow(row, "pointer");
    });

    expect(trackSpy).not.toHaveBeenCalled();
  });
});

describe("browser composer deletion without Web Locks", () => {
  const address = { epicId: "epic-web-delete", chatId: "chat-web-delete" };
  const DRAFT_ID = "draft-web-delete";
  let faulty: FaultyIndexedDb;
  let webLocks: FakeWebLocks;

  beforeEach(() => {
    window.localStorage.clear();
    installFreshIndexedDb();
    faulty = installFaultyIndexedDb("turns");
    webLocks = installFakeWebLocks();
    webLocks.remove();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "web-owner", username: "web-owner" },
    });
  });

  afterEach(() => {
    resetNegotiatedManifests();
    faulty.restore();
    webLocks.restore();
    useAuthStore.getState().setSignedOut();
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    window.localStorage.clear();
  });

  async function listedHostedRow() {
    negotiateDraftDeleteVersions(OWNER_HOST_ID, SUPPORTED_DELETE_VERSIONS);
    const key = seedComposerRow(address, DRAFT_ID, 1);
    await withAccountStorageLock(() => undefined);
    const stored = useComposerDraftStore.getState().drafts[key];
    if (stored?.draftId !== DRAFT_ID) throw new Error("Missing hosted draft");
    expect(isMobileApp()).toBe(false);
    expect(navigator.locks).toBeUndefined();
    return {
      stored,
      row: chatRow({
        id: DRAFT_ID,
        ...address,
        content: stored.content,
        lastTouchedAt: stored.lastTouchedAt,
        ownerHostId: OWNER_HOST_ID,
        // What the live list gives an own, synced row: the exact version.
        deleteWitness: publishedDeleteWitness(OWNER_HOST_ID, address),
      }),
    };
  }

  function pressDelete(row: ChatRow) {
    const deleting = vi.spyOn(inventoryActions, "deleteComposerDraftRow");
    const trackSpy = vi
      .spyOn(Analytics.getInstance(), "track")
      .mockImplementation(() => true);
    const { result } = renderHook(() =>
      useDraftInventoryActions(null, "avatar_menu"),
    );
    act(() => {
      result.current.deleteRow(row, "pointer");
    });
    // The hook's own continuation was queued on this same result first.
    const call = deleting.mock.results.at(0);
    const outcome: unknown = call?.type === "return" ? call.value : undefined;
    return { deleting, trackSpy, outcome };
  }

  function deletedToast() {
    const calls: readonly (readonly unknown[])[] = toastFn.mock.calls;
    return calls.find(([title]) => title === "Deleted");
  }

  it("records the delete receipt and offers Undo", async () => {
    const { row, stored } = await listedHostedRow();
    const { trackSpy, outcome } = pressDelete(row);

    expect(await outcome).toMatchObject({ deleted: true });
    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftDeleted, {
      surface: "avatar_menu",
      draft_kind: "chat",
      input: "pointer",
      undo_offered: true,
      draft_age: "under_1h",
    });
    expect(deletedToast()).toMatchObject([
      "Deleted",
      { action: { label: "Undo" } },
    ]);
    expect(pendingSubmittedDraftDelete(DRAFT_ID)).toMatchObject({
      hostId: OWNER_HOST_ID,
      retract: false,
      checked: {
        storeId: CHECKED_STORE_ID,
        hostId: OWNER_HOST_ID,
        draftId: DRAFT_ID,
        expectedRevision: stored.hostRevision,
      },
    });
    // The receipt is the reserved record, never an ID-only entry.
    expect(receiptRecords(DRAFT_ID)).toEqual({ listed: 1, idOnly: 0 });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.draftId,
    ).toBeNull();
  });

  it.each(["onAutoClose", "onDismiss"] as const)(
    "stops keeping a deleted draft's file when the toast reports %s",
    async (gone) => {
      markLandingDraftsReady();
      const file = await keptFile();
      const { row } = await listedHostedRow();
      const key = chatDraftKey(address);
      useComposerDraftStore.setState((state) => {
        const listed = state.drafts[key];
        if (listed === undefined) throw new Error("Missing hosted draft");
        return {
          drafts: {
            ...state.drafts,
            [key]: { ...listed, content: file.content },
          },
        };
      });
      await withAccountStorageLock(() => undefined);
      file.end();
      // The row the list draws is the stored draft's own document.
      const stored = useComposerDraftStore.getState().drafts[key];
      if (stored === undefined) throw new Error("Missing hosted draft");
      const { outcome } = pressDelete({ ...row, content: stored.content });
      expect(await outcome).toMatchObject({ deleted: true });
      const deleted = toastFn.mock.calls.find(
        ([title]) => title === "Deleted",
      ) as [string, { [name in typeof gone]?: () => void }] | undefined;
      const close = deleted?.[1][gone];
      if (close === undefined) throw new Error("expected a toast that ends");

      expect(await keptBySweep(file.hash)).toBe(true);
      act(() => {
        close();
      });
      expect(await keptBySweep(file.hash)).toBe(false);
    },
  );

  it.each(["without a witness", "an unsupported host"])(
    "refuses a browser press %s and records no receipt",
    async (reason) => {
      const { row, stored } = await listedHostedRow();
      if (reason === "an unsupported host")
        negotiateDraftDeleteVersions(OWNER_HOST_ID, {
          list: { major: 2, minor: 1 },
          checked: { major: 1, minor: 0 },
        });
      const pressed = pressDelete(
        reason === "without a witness" ? { ...row, deleteWitness: null } : row,
      );

      expect(await pressed.outcome).toEqual({ deleted: false });
      expect(pendingSubmittedDraftDelete(DRAFT_ID)).toBeNull();
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(address)],
      ).toBe(stored);
      expect(pressed.trackSpy).not.toHaveBeenCalledWith(
        AnalyticsEvent.DraftDeleted,
        expect.anything(),
      );
      expect(deletedToast()).toBeUndefined();
      // The mounted hook says why, instead of failing silently.
      expect(toastFn).toHaveBeenCalledWith(
        "Couldn’t verify this draft. It wasn’t deleted.",
      );
      expect(receiptRecords(DRAFT_ID)).toEqual({ listed: 0, idOnly: 0 });
    },
  );

  it.each(["aborted admission", "stale list"])(
    "keeps the row and reports no success for %s",
    async (reason) => {
      const { row, stored } = await listedHostedRow();
      if (reason === "aborted admission") faulty.arm(() => true);
      else {
        useComposerDraftStore
          .getState()
          .setSnapshot(address, typed("typed after the list"), null);
        await withAccountStorageLock(() => undefined);
      }

      const { deleting, trackSpy, outcome } = pressDelete(row);
      const current = () =>
        useComposerDraftStore.getState().drafts[chatDraftKey(address)];
      if (reason === "aborted admission") {
        expect(await outcome).toEqual({ deleted: false });
        expect(faulty.writes()).toBeGreaterThan(0);
        expect(current()).toBe(stored);
      } else {
        expect(deleting).not.toHaveBeenCalled();
        expect(current()).toMatchObject({
          draftId: DRAFT_ID,
          content: typed("typed after the list"),
        });
      }
      expect(trackSpy).not.toHaveBeenCalledWith(
        AnalyticsEvent.DraftDeleted,
        expect.anything(),
      );
      expect(deletedToast()).toBeUndefined();
      expect(pendingSubmittedDraftDelete(DRAFT_ID)).toBeNull();
    },
  );
});
