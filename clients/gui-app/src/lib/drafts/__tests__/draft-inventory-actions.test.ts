import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { siblingComposerEdit } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import {
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
  openChatDraftRow,
  openNewChatDraftRow,
} from "@/lib/drafts/draft-inventory-actions";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  bindNewChatDraftHost,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  unbindComposerDraftHost,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  landingDraftIsRetired,
  resetLandingDraftRetirementsForTests,
} from "@/lib/drafts/landing-draft-retirement";
import {
  composerSubmittedDraftDeleteIsPending,
  EMPTY_COMPOSER_DRAFT,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  applyLandingDraftDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";

function currentWritePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

// Passthrough by default; the finding-2 tests below gate a single call so a
// surface can bind WHILE the upload is still in flight - the exact race the
// `stillUnmounted` re-check exists for.
const draftBlobTransportMocks = vi.hoisted(() => ({
  putDraftBlobsForWrite:
    vi.fn<
      typeof import("@/lib/drafts/draft-blob-transport").putDraftBlobsForWrite
    >(),
}));
vi.mock("@/lib/drafts/draft-blob-transport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/drafts/draft-blob-transport")>();
  draftBlobTransportMocks.putDraftBlobsForWrite.mockImplementation(
    actual.putDraftBlobsForWrite,
  );
  return {
    ...actual,
    putDraftBlobsForWrite: draftBlobTransportMocks.putDraftBlobsForWrite,
  };
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const HOST_ID = "host-actions";
const OTHER_HOST_ID = "host-other";
const CHAT_ID = "chat-actions";
const EPIC_ID = "epic-actions";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };

function typed(text: string) {
  return {
    type: "doc" as const,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

interface HostLog {
  readonly upserts: DraftWrite[];
  readonly deletes: string[];
  readonly retracts: string[];
  rows: DraftDocument[];
}

function emptyLog(): HostLog {
  return { upserts: [], deletes: [], retracts: [], rows: [] };
}

/**
 * The bare host client the actions reach for when the owner host has no mirror
 * session here - the whole point of the explicit routing (C1).
 */
function fakeClient(log: HostLog) {
  return withDraftTestRequestMethods({
    request: (method: string, params: unknown) => {
      if (method === "drafts.list") {
        return Promise.resolve({
          drafts: log.rows,
          tombstones: [],
          snapshotSeq: 0,
          scopeId: null,
        });
      }
      if (method === "drafts.upsert") {
        const write = (params as { draft: DraftWrite }).draft;
        log.upserts.push(write);
        const document: DraftDocument = {
          ...write,
          ownerHostId: HOST_ID,
          origin: "own",
          adoption: { state: "adopted", hostId: HOST_ID },
          publication: {
            status: "unpublished",
            lastPublishedAt: null,
            publishedRevision: null,
            halted: null,
          },
          revision: 1,
        };
        log.rows = [
          ...log.rows.filter((row) => row.draftId !== write.draftId),
          document,
        ];
        return Promise.resolve({ draft: document });
      }
      if (method === "drafts.delete") {
        const draftId = (params as { draftId: string }).draftId;
        log.deletes.push(draftId);
        const had = log.rows.some((row) => row.draftId === draftId);
        log.rows = log.rows.filter((row) => row.draftId !== draftId);
        return Promise.resolve({ deleted: had });
      }
      if (method === "drafts.retract") {
        const draftId = (params as { draftId: string }).draftId;
        log.retracts.push(draftId);
        return Promise.resolve({ retracted: true });
      }
      return Promise.reject(new Error(`unexpected ${String(method)}`));
    },
  });
}

function mountSession(log: HostLog) {
  return acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: fakeClient(log) as never,
    streamClient: fakeDraftStreamClient(),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
}

/** A chat draft published to the host, with its composer then UNMOUNTED. */
async function publishChatDraft(log: HostLog): Promise<string> {
  const session = mountSession(log);
  const store = useComposerDraftStore.getState();
  bindComposerDraftHost(ADDRESS, HOST_ID);
  store.setSnapshot(ADDRESS, typed("unsent"), null);
  const draftId =
    useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.draftId;
  if (draftId === undefined || draftId === null) {
    throw new Error("expected a draft id");
  }
  await session.flush([draftId]);
  expect(log.rows.map((row) => row.draftId)).toEqual([draftId]);
  // The tile closes: the coordinator can no longer resolve a host for this
  // chat's draft, which is exactly the state the drafts list acts in.
  unbindComposerDraftHost(ADDRESS, HOST_ID);
  return draftId;
}

beforeEach(installDraftStorageLock);
beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  resetLandingDraftRetirementsForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useNewConversationModalStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  window.localStorage.clear();
});

describe("deleteComposerDraftRow routes the host tombstone itself (critique C1)", () => {
  it("sends drafts.delete on the owner host client when no session is mounted, and settles the fence", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    // Only the session for this host is gone now; the row and its id remain.
    releaseDraftMirrorSession(HOST_ID);
    const client = fakeClient(log);

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
      },
      client as never,
    );

    expect(outcome.deleted).toBe(true);
    await vi.waitFor(() => {
      expect(log.deletes).toEqual([draftId]);
    });
    expect(log.rows).toEqual([]);
    // The receipt the fence recorded is settled by the host's answer, so no
    // later session re-sends it.
    await vi.waitFor(() => {
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    });
    // The local row is empty and has surrendered its identity.
    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
    expect(after?.draftId).toBeNull();
  });

  it("goes through the mounted session for the host when there is one", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);

    await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
      },
      fakeClient(log) as never,
    );

    await vi.waitFor(() => {
      expect(log.deletes).toEqual([draftId]);
    });
    expect(log.rows).toEqual([]);
    await vi.waitFor(() => {
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    });
  });

  it("retracts a foreign row instead of deleting it, and offers no Undo", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    const client = fakeClient(log);

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: OTHER_HOST_ID,
        foreign: true,
      },
      client as never,
    );

    expect(outcome).toEqual({ deleted: true, undo: null });
    await vi.waitFor(() => {
      expect(log.retracts).toEqual([draftId]);
    });
    expect(log.deletes).toEqual([]);
  });

  it("refuses a stale foreign delete without clearing the replacement draft", async () => {
    const log = emptyLog();
    const listedId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    // Another edit replaced the row's identity after the list was drawn.
    useComposerDraftStore.getState().detachDraftIdentity(ADDRESS);
    useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("newer text"), null);
    const replaced =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId: listedId,
        ownerHostId: OTHER_HOST_ID,
        foreign: true,
      },
      fakeClient(log) as never,
    );

    expect(outcome).toEqual({ deleted: false });
    expect(log.retracts).toEqual([]);
    expect(composerSubmittedDraftDeleteIsPending(listedId)).toBe(false);
    expect(useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]).toBe(
      replaced,
    );
    expect(replaced?.content).toEqual(typed("newer text"));
  });

  it.each([
    { state: "changed", edited: true },
    { state: "unchanged", edited: false },
  ])(
    "checks a $state saved document under the same ID when deletion gets the grant",
    async ({ edited }) => {
      const log = emptyLog();
      const draftId = await publishChatDraft(log);
      releaseDraftMirrorSession(HOST_ID);
      const { rowKey, bytes } = siblingComposerEdit(ADDRESS, draftId);
      const key = chatDraftKey(ADDRESS);
      const listed = useComposerDraftStore.getState().drafts[key];
      const locks = installFakeWebLocks();
      const release = locks.holdGrants();
      try {
        const deleting = deleteComposerDraftRow(
          { ...ADDRESS, draftId, ownerHostId: HOST_ID, foreign: false },
          fakeClient(log) as never,
        );
        if (edited) localStorage.setItem(rowKey, bytes);
        expect(useComposerDraftStore.getState().drafts[key]).toBe(listed);
        expect(log.deletes).toEqual([]);
        release();
        const outcome = await deleting;

        if (edited) {
          expect(outcome).toEqual({ deleted: false });
          expect(localStorage.getItem(rowKey)).toBe(bytes);
          expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
          expect(log.deletes).toEqual([]);
        } else {
          expect(outcome.deleted).toBe(true);
          expect(
            useComposerDraftStore.getState().drafts[key]?.draftId,
          ).toBeNull();
          await vi.waitFor(() => {
            expect(log.deletes).toEqual([draftId]);
          });
        }
      } finally {
        release();
        locks.restore();
      }
    },
  );

  it("Undo restores the buffer and bumps resetEpoch so every mounted sibling sees it", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    const epochBefore =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
        ?.resetEpoch ?? 0;

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
      },
      fakeClient(log) as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(currentWritePress())).toBe(true);

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
    expect(after?.content).toEqual(typed("unsent"));
    // `clearDraft` bumps it once, the restore again - what matters is that the
    // restore is observable to a sibling composer that never re-rendered.
    expect(after?.resetEpoch ?? 0).toBeGreaterThan(epochBefore + 1);
    // A fresh identity: the old id is on its way out as a tombstone.
    expect(after?.draftId).not.toBe(draftId);
  });

  it.each(["initial save", "Retry"])(
    "Undo of an unmounted chat publishes the replacement once on %s and lists it again",
    async (mode) => {
      const log = emptyLog();
      const draftId = await publishChatDraft(log);
      releaseDraftMirrorSession(HOST_ID);

      const outcome = await deleteComposerDraftRow(
        {
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          draftId,
          ownerHostId: HOST_ID,
          foreign: false,
        },
        fakeClient(log) as never,
      );
      if (!outcome.deleted || outcome.undo === null) {
        throw new Error("expected an undoable delete");
      }
      await vi.waitFor(() => {
        expect(log.deletes).toEqual([draftId]);
      });

      if (mode === "Retry") {
        const { pendingPhoneDraftWrite } =
          await import("@/lib/persist/phone-draft-commits");
        const report = vi.spyOn(
          await import("@/lib/reportable-error-toast"),
          "reportableErrorToast",
        );
        const locks = installFakeWebLocks();
        const allow = locks.refuseRequests();
        try {
          expect(outcome.undo(currentWritePress())).toBe(true);
          const replacement =
            useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
              ?.draftId;
          if (!replacement) throw new Error("Missing restored chat");
          expect(await pendingPhoneDraftWrite(replacement)).toBe(false);
          expect(log.upserts.map((write) => write.draftId)).toEqual([draftId]);
          const action = report.mock.calls.find(
            ([message]) => message === "Your draft hasn't been saved.",
          )?.[1]?.action;
          allow();
          const retry = saveRetry(action);
          retry();
          retry();
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
        } finally {
          allow();
          locks.restore();
          report.mockRestore();
        }
      } else expect(outcome.undo(currentWritePress())).toBe(true);

      // The fence left the row with no owner and no route (the composer is
      // unmounted, so `composerHostByDraftKey` has nothing for it). Without the
      // explicit upsert the restored row would sit local forever.
      await vi.waitFor(() => {
        expect(log.upserts.map((write) => write.kind)).toEqual([
          "chat-composer",
          "chat-composer",
        ]);
      });
      const restoredId =
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.draftId;
      expect(log.rows.map((row) => row.draftId)).toEqual([restoredId]);
      await vi.waitFor(() => {
        expect(
          useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]
            ?.ownerHostId,
        ).toBe(HOST_ID);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.origin,
      ).toBe("own");

      // And with the owner back, the read model lists it again.
      const rows = listDraftInventory({
        scope: { surface: "landing", activeDraftId: null },
        filter: "all",
        landing: [],
        composer: useComposerDraftStore.getState().drafts,
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set([HOST_ID]),
      });
      expect(rows.map((row) => row.id)).toEqual([restoredId]);
    },
  );
});

function saveRetry(action: unknown): () => void {
  if (
    typeof action !== "object" ||
    action === null ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  )
    throw new Error("Missing save Retry");
  const click = action.onClick;
  return () => {
    Reflect.apply(click, action, [
      new MouseEvent("click", { cancelable: true }),
    ]);
  };
}

async function changeBeforeRetry(mode: string): Promise<void> {
  const { phoneDraftLifetimeKey } =
    await import("@/lib/persist/phone-draft-journal");
  if (mode === "replacement")
    useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("newer work"));
  if (mode === "Clear") {
    localStorage.clear();
    localStorage.setItem(phoneDraftLifetimeKey, "cleared-while-refused");
  }
  if (mode === "owner switch") {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-2", username: "user-2" },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
  }
  await navigator.locks
    .request("traycer-account-retirement", () => undefined)
    .catch(() => undefined);
}

describe("deleteComposerDraftRow when draft storage refuses the delete", () => {
  const owner = "user-1";
  const activeKey = phoneDraftRowKey(
    COMPOSER_DRAFTS_KEY,
    owner,
    "pending",
    "active",
  );
  const rowKey = phoneDraftRowKey(
    COMPOSER_DRAFTS_KEY,
    owner,
    "drafts",
    stampDraftKey(owner, chatDraftKey(ADDRESS)),
  );
  const row = () => readComposerDraftSnapshot(ADDRESS);
  const grantEnded = () =>
    navigator.locks.request("traycer-account-retirement", () => undefined);

  /** The hosted draft's delete, started while storage refuses writes to `refused`. */
  async function refusedDelete(refused: string) {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    const report = vi.spyOn(
      await import("@/lib/reportable-error-toast"),
      "reportableErrorToast",
    );
    onTestFinished(() => {
      report.mockRestore();
    });
    let denied = true;
    const write = localStorage.setItem.bind(localStorage);
    const writeSession = sessionStorage.setItem.bind(sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage) return writeSession(key, value);
        if (denied && key === refused)
          throw new DOMException("quota", "QuotaExceededError");
        write(key, value);
      });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const settlement = Promise.withResolvers<void>();
    const unsubscribe = useComposerDraftStore.subscribe((state, previous) => {
      if (
        previous.pendingSubmittedDraftDeletes[draftId] !== undefined &&
        state.pendingSubmittedDraftDeletes[draftId] === undefined
      )
        settlement.resolve();
    });
    onTestFinished(unsubscribe);
    const request = {
      ...ADDRESS,
      draftId,
      ownerHostId: HOST_ID,
      foreign: false,
    };
    const client = fakeClient(log);
    const act = () =>
      Promise.resolve(deleteComposerDraftRow(request, client as never));
    let settled = 0;
    const deleting = act().then((outcome) => {
      settled += 1;
      return outcome;
    });
    return {
      log,
      draftId,
      deleting,
      hostSettled: settlement.promise,
      act,
      allow: () => {
        denied = false;
      },
      settled: () => settled,
      retry: () => {
        const action = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action;
        saveRetry(action)();
      },
      reported: () => report.mock.calls.length,
    };
  }

  it("fails a delete whose journal append is rejected: nothing is retried or sent", async () => {
    const attempt = await refusedDelete(activeKey);

    expect(await attempt.deleting).toEqual({ deleted: false });
    attempt.allow();
    expect(localStorage.getItem(activeKey)).toBeNull();
    expect(row().draftId).toBe(attempt.draftId);
    expect(row().content).toEqual(typed("unsent"));
    expect(composerSubmittedDraftDeleteIsPending(attempt.draftId)).toBe(false);
    expect(attempt.reported()).toBe(0);
    expect(attempt.log.deletes).toEqual([]);
  });

  it("keeps a delete pending when only its drain is refused, refuses a second delete, then settles once and offers an effective Undo", async () => {
    const attempt = await refusedDelete(rowKey);
    await grantEnded();
    const active = localStorage.getItem(activeKey);
    expect(active).not.toBeNull();
    expect(attempt.settled()).toBe(0);
    expect(attempt.log.deletes).toEqual([]);

    expect(await attempt.act()).toEqual({ deleted: false });
    expect(localStorage.getItem(activeKey)).toBe(active);
    expect(attempt.settled()).toBe(0);

    attempt.allow();
    attempt.retry();
    const outcome = await attempt.deleting;

    expect(attempt.settled()).toBe(1);
    expect(localStorage.getItem(activeKey)).toBeNull();
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(EMPTY_COMPOSER_DRAFT.content);
    await attempt.hostSettled;
    expect(outcome.undo(currentWritePress())).toBe(true);
    expect(row().draftId).not.toBeNull();
    expect(row().draftId).not.toBe(attempt.draftId);
    expect(row().content).toEqual(typed("unsent"));
    expect(attempt.log.deletes).toEqual([attempt.draftId]);
  });

  it("offers no Undo when newer detached text is in the editor at settlement, and tells the host once", async () => {
    const attempt = await refusedDelete(rowKey);
    await grantEnded();
    attempt.allow();
    // The inline grant completes before the action resumes to offer Undo.
    attempt.retry();
    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(EMPTY_COMPOSER_DRAFT.content);
    const store = useComposerDraftStore.getState();
    store.setSnapshot(ADDRESS, typed("newer text"), null);
    const newerId = row().draftId;
    if (!newerId) throw new Error("the newer edit minted no draft id");
    store.fenceAndDetachSubmittedDraft(ADDRESS, newerId, null);

    expect(await attempt.deleting).toEqual({ deleted: true, undo: null });

    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(typed("newer text"));
    await attempt.hostSettled;
    expect(attempt.log.deletes).toEqual([attempt.draftId]);
  });

  it.each(["owner switch", "Clear"])(
    "cancels a refused delete on %s: its result is a refusal and the host is never told",
    async (mode) => {
      const attempt = await refusedDelete(rowKey);
      await grantEnded();
      if (mode === "Clear") {
        await changeBeforeRetry(mode);
      } else {
        // The first account's pending bytes may recover for it later.
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "user-2", username: "user-2" },
        });
      }
      attempt.allow();
      attempt.retry();

      expect(await attempt.deleting).toEqual({ deleted: false });
      expect(attempt.settled()).toBe(1);
      expect(attempt.log.deletes).toEqual([]);
      expect(composerSubmittedDraftDeleteIsPending(attempt.draftId)).toBe(
        false,
      );
    },
  );
});

describe("deleteNewChatDraftRow reaches the host with the modal unmounted (critique C2)", () => {
  it.each(["mounted", "unmounted", "unmounted with immediate Undo"])(
    "withholds the delete when recovery supersedes removal (%s)",
    async (mode) => {
      const log = emptyLog();
      const session = mountSession(log);
      bindNewChatDraftHost(EPIC_ID, HOST_ID);
      const store = useNewConversationModalStore;
      store.getState().setContent(EPIC_ID, typed("first"));
      const id = store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!id) throw new Error("No draft");
      await session.flush([id]);
      if (mode !== "mounted") unbindNewChatDraftHost(EPIC_ID, HOST_ID);
      const {
        phoneDraftRowKey,
        phoneDraftChange,
        availablePhoneDraftLifetime,
      } = await import("@/lib/persist/phone-draft-journal");
      const { NEW_CONVERSATION_DRAFTS_KEY: name } =
        await import("@/stores/epics/new-conversation-modal-store");
      const { stampDraftKey } =
        await import("@traycer-clients/shared/draft-entry-operations");
      const owner = "user-1";
      const field = "draftPatchesByEpicId";
      const key = stampDraftKey(owner, EPIC_ID);
      const original = store.getState().draftPatchesByEpicId[EPIC_ID];
      if (!original) throw new Error("No original");
      const before = localStorage.getItem(
        phoneDraftRowKey(name, owner, field, key),
      );
      const content = typed("recovered edit");
      const value = JSON.stringify({
        state: {
          [field]: {
            [key]: {
              ...original,
              content,
              generation: original.generation + 1,
            },
          },
        },
      });
      localStorage.setItem(
        phoneDraftRowKey(name, owner, "pending", "active"),
        JSON.stringify({
          lifetime: availablePhoneDraftLifetime(),
          changes: [phoneDraftChange({ field, key }, value, before, before)],
        }),
      );
      const locks = installFakeWebLocks();
      const release = locks.holdGrants();
      try {
        await store.persist.rehydrate();
        const outcome = deleteNewChatDraftRow(
          { epicId: EPIC_ID, draftId: id, ownerHostId: HOST_ID },
          fakeClient(log) as never,
          currentWritePress(),
        );
        const press = currentWritePress();
        const beforeUndo = log.upserts.slice();
        const { pendingPhoneDraftWrite } =
          await import("@/lib/persist/phone-draft-commits");
        const blobs = draftBlobTransportMocks.putDraftBlobsForWrite;
        const beforePreparation = blobs.mock.calls.length;
        let attemptedId: string | null = null;
        if (mode === "unmounted with immediate Undo") {
          if (!outcome.deleted || !outcome.undo) throw new Error("No Undo");
          expect(outcome.undo(press)).toBe(true);
          attemptedId =
            store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId ?? null;
          expect(attemptedId).toBeTruthy();
        }
        const barrier = navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        const savedUndo =
          attemptedId === null ? null : pendingPhoneDraftWrite(attemptedId);
        release();
        await barrier;
        if (mode === "unmounted with immediate Undo") {
          expect(await savedUndo).toBe(true);
          const prepared = blobs.mock.calls
            .slice(beforePreparation)
            .map(([, , write]) => write.draftId);
          expect(prepared).not.toContain(attemptedId);
        }
        expect(press.legs.mayHaveSent()).toBe(false);
        expect(log.upserts).toEqual(beforeUndo);
        expect(store.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject({
          draftId: id,
          content,
        });
        expect(log.deletes).toEqual([]);
        if (mode === "unmounted with immediate Undo") {
          store.getState().clearDraft(EPIC_ID, null);
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          const restored = store.getState().draftPatchesByEpicId[EPIC_ID];
          if (!restored?.draftId) throw new Error("Missing recovered Undo");
          expect(restored.content).toEqual(typed("first"));
          expect([id, attemptedId]).not.toContain(restored.draftId);
          store.getState().clearDraft(EPIC_ID, null);
          await navigator.locks.request(
            "traycer-account-retirement",
            () => undefined,
          );
          expect(
            store.getState().draftPatchesByEpicId[EPIC_ID],
          ).toBeUndefined();
        }
      } finally {
        release();
        locks.restore();
      }
    },
  );
  it.each(["mounted", "unmounted"])(
    "delays a %s modal delete until local removal succeeds",
    async (mode) => {
      const log = emptyLog();
      const session = mountSession(log);
      bindNewChatDraftHost(EPIC_ID, HOST_ID);
      useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, typed("keep until saved"));
      const id =
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
          ?.draftId;
      if (!id) throw new Error("Missing modal draft");
      await session.flush([id]);
      if (mode === "unmounted") unbindNewChatDraftHost(EPIC_ID, HOST_ID);
      const locks = installFakeWebLocks();
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      const release = locks.refuseRequests();
      try {
        deleteNewChatDraftRow(
          { epicId: EPIC_ID, draftId: id, ownerHostId: HOST_ID },
          fakeClient(log) as never,
          currentWritePress(),
        );
        await navigator.locks
          .request("traycer-account-retirement", () => undefined)
          .catch(() => undefined);
        expect(log.deletes).toEqual([]);
        release();
        const action = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action;
        saveRetry(action)();
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        await vi.waitFor(() => expect(log.deletes).toEqual([id]));
      } finally {
        release();
        locks.restore();
        report.mockRestore();
      }
    },
  );
  it.each(["current", "replacement", "Clear", "owner switch"])(
    "retries unmounted modal Undo only for its saved document (%s)",
    async (mode) => {
      const { afterPhoneDraftSave, pendingPhoneDraftWrite } =
        await import("@/lib/persist/phone-draft-commits");
      const log = emptyLog();
      const store = useNewConversationModalStore;
      const text = typed("unsent modal");
      store.getState().setContent(EPIC_ID, text);
      const current = () => store.getState().draftPatchesByEpicId[EPIC_ID];
      const draftId = current()?.draftId;
      if (!draftId) throw new Error("Missing initial modal");
      const outcome = deleteNewChatDraftRow(
        { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
        fakeClient(log) as never,
        currentWritePress(),
      );
      if (!outcome.deleted || !outcome.undo)
        throw new Error("No undoable modal");
      expect(log.deletes).toEqual([draftId]);
      const report = vi.spyOn(
        await import("@/lib/reportable-error-toast"),
        "reportableErrorToast",
      );
      const locks = installFakeWebLocks();
      const allow = locks.refuseRequests();
      const press = currentWritePress();
      const blobs = draftBlobTransportMocks.putDraftBlobsForWrite;
      const start = blobs.mock.calls.length;
      const visible = () =>
        listDraftInventory({
          scope: { surface: "landing", activeDraftId: null },
          filter: "all",
          landing: [],
          composer: {},
          newChat: store.getState().draftPatchesByEpicId,
          openChatDraftKeys: new Set(),
          liveSessionHostIds: new Set([HOST_ID]),
        });
      const installed = Promise.withResolvers<void>();
      const unsubscribe = store.subscribe((state) => {
        if (state.draftPatchesByEpicId[EPIC_ID]?.ownerHostId === HOST_ID)
          installed.resolve();
      });
      try {
        expect(outcome.undo(press)).toBe(true);
        const restoredId = current()?.draftId;
        if (!restoredId) throw new Error("Missing replacement");
        expect(restoredId).not.toBe(draftId);
        expect(await pendingPhoneDraftWrite(restoredId)).toBe(false);
        expect(visible()).toEqual([]);
        const action = report.mock.calls.find(
          ([message]) => message === "Your draft hasn't been saved.",
        )?.[1]?.action;
        const retry = saveRetry(action);
        retry();
        await navigator.locks
          .request("traycer-account-retirement", () => undefined)
          .catch(() => undefined);
        expect(current()?.content).toEqual(text);
        expect(blobs.mock.calls.slice(start)).toEqual([]);
        expect(press.legs.mayHaveSent()).toBe(false);
        const saved = Promise.withResolvers<void>();
        afterPhoneDraftSave(restoredId, saved.resolve);
        await changeBeforeRetry(mode);
        allow();
        retry();
        retry();
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        if (mode === "current" || mode === "replacement") await saved.promise;
        expect(pendingPhoneDraftWrite(restoredId)).toBeNull();
        if (mode !== "current") {
          expect(press.legs.mayHaveSent()).toBe(false);
          expect(log.upserts).toEqual([]);
          expect(blobs.mock.calls.slice(start)).toEqual([]);
          if (mode === "replacement")
            expect(current()?.content).toEqual(typed("newer work"));
          return;
        }
        expect(
          blobs.mock.calls.slice(start).map(([, , write]) => write.draftId),
        ).toEqual([restoredId]);
        await installed.promise;
        retry();
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        expect(visible()).toMatchObject([
          { id: restoredId, content: text, ownerHostId: HOST_ID },
        ]);
        expect(log.upserts).toMatchObject([
          { draftId: restoredId, portable: { content: text } },
        ]);
      } finally {
        unsubscribe();
        allow();
        locks.restore();
        report.mockRestore();
      }
    },
  );

  it("sends drafts.delete and the row does not come back on a later session", async () => {
    const log = emptyLog();
    const session = mountSession(log);
    bindNewChatDraftHost(EPIC_ID, HOST_ID);
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.draftId ?? null;
    if (draftId === null) throw new Error("expected a draft id");
    await session.flush([draftId]);
    expect(log.rows.map((row) => row.draftId)).toEqual([draftId]);
    // The modal closes. The host's session is still up (another tab in the
    // epic), but the epic's binding is gone - so `clearDraft`'s routed delete
    // resolves no host, and only this action's explicit request reaches it.
    unbindNewChatDraftHost(EPIC_ID, HOST_ID);

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
      fakeClient(log) as never,
      currentWritePress(),
    );

    expect(outcome.deleted).toBe(true);
    await vi.waitFor(() => {
      expect(log.deletes).toEqual([draftId]);
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();

    // The bootstrap replay is the channel a surviving host row would reach
    // `applyNewChatHostDocument` through. There is nothing left to replay.
    releaseDraftMirrorSession(HOST_ID);
    mountSession(log);
    await vi.waitFor(() => {
      expect(log.rows).toEqual([]);
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
  });

  it("Undo puts the patch back with its settings and workspace, and republishes it under the owner", async () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    store.setContent(EPIC_ID, typed("later"));
    store.addResolvedFolders(
      EPIC_ID,
      { folders: [], folderInfoByPath: {}, primaryPath: null },
      [
        {
          path: "/repo",
          name: "repo",
          repoIdentifier: null,
          hostId: HOST_ID,
        },
      ],
    );
    const before =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    const draftId = before?.draftId ?? null;
    if (before === undefined || draftId === null) {
      throw new Error("expected a patch");
    }

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
      fakeClient(log) as never,
      currentWritePress(),
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(currentWritePress())).toBe(true);

    const after =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    expect(after?.content).toEqual(typed("later"));
    expect(after?.workspace).toEqual(before.workspace);

    // No modal is mounted for this epic, so nothing routes the restore: the
    // replacement row is written on the owner host's client here, and the
    // answer is what gives the patch an owner again (without one it lists
    // nowhere).
    await vi.waitFor(() => {
      expect(log.upserts.map((write) => write.kind)).toEqual(["new-chat"]);
    });
    expect(log.upserts[0]?.draftId).toBe(after?.draftId);
    expect(log.upserts[0]?.draftId).not.toBe(draftId);
    await vi.waitFor(() => {
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
          ?.ownerHostId,
      ).toBe(HOST_ID);
    });
  });
});

describe("deleteLandingDraftRow", () => {
  it("does not restore A's deleted draft when its Undo runs after B admission", () => {
    const authBefore = useAuthStore.getState();
    const accountBindingBefore = preferenceStorage.boundAccountPreferences();
    const desktopPreferences = vi
      .spyOn(preferenceStorage, "accountPreferencesServedByMainProcess")
      .mockReturnValue(true);
    const patches: DesktopPerWindowStatePatch[] = [];
    setLandingDraftDesktopProjectionBridge({
      update: (patch) => {
        patches.push(patch);
        return Promise.resolve();
      },
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });

    try {
      const draftId = "undo-after-account-change";
      const content = typed("synthetic saved content");
      const accountA: DesktopPerWindowSnapshot = {
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        landingDrafts: [
          {
            id: draftId,
            content,
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: false,
          },
        ],
        activeLandingDraftId: draftId,
      };
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-a",
          userName: "Account A",
          email: "account-a-contact",
        },
        contextMetadata: { userId: "account-a", username: "Account A" },
      });
      preferenceStorage.bindAccountPreferences({
        accountId: "account-a",
        legacyEmail: null,
      });
      applyLandingDraftDesktopProjection(accountA);
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      if (draft === undefined) throw new Error("expected the saved draft");
      expect(draft.content).toEqual(content);

      const outcome = deleteLandingDraftRow(draft, null, null);
      if (!outcome.deleted || outcome.undo === null) {
        throw new Error("expected an undoable delete");
      }
      expect(useLandingDraftStore.getState().drafts).toEqual([]);

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-b",
          userName: "Account B",
          email: "account-b-contact",
        },
        contextMetadata: { userId: "account-b", username: "Account B" },
      });
      preferenceStorage.bindAccountPreferences({
        accountId: "account-b",
        legacyEmail: null,
      });
      applyLandingDraftDesktopProjection({
        ...accountA,
        revision: 2,
        landingDrafts: [],
        activeLandingDraftId: null,
      });
      patches.length = 0;

      expect.soft(outcome.undo(currentWritePress())).toBe(false);
      expect.soft(useLandingDraftStore.getState().drafts).toEqual([]);
      expect.soft(useLandingDraftStore.getState().activeDraftId).toBeNull();
      expect.soft(patches).toEqual([]);
    } finally {
      setLandingDraftDesktopProjectionBridge(null);
      desktopPreferences.mockRestore();
      preferenceStorage.bindAccountPreferences(accountBindingBefore);
      useAuthStore.setState(authBefore, true);
    }
  });

  it("Undo re-installs the draft under a fresh id, keeping it put away", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(id, typed("kept"), null);
    useLandingDraftStore.getState().closeDraft(id);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    if (draft === undefined) throw new Error("expected a draft");
    expect(draft.closed).toBe(true);

    const outcome = deleteLandingDraftRow(draft, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(useLandingDraftStore.getState().drafts).toEqual([]);

    expect(outcome.undo(currentWritePress())).toBe(true);

    const restored = useLandingDraftStore.getState().drafts;
    expect(restored).toHaveLength(1);
    // A retirement receipt was written for the old id, so re-creating under it
    // would silently no-op - the fresh id is a constraint, not a preference.
    expect(landingDraftIsRetired(id)).toBe(true);
    expect(restored[0]?.id).not.toBe(id);
    expect(restored[0]?.closed).toBe(true);
    expect(restored[0]?.content).toEqual(typed("kept"));
    // Undo must never hijack the composer the user is typing in.
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
  });

  it("Undo keeps the host the draft was opened for", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((entry) =>
        entry.id === id ? { ...entry, namedHostId: "host-a" } : entry,
      ),
    }));
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    if (draft === undefined) throw new Error("expected a draft");
    const outcome = deleteLandingDraftRow(draft, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(currentWritePress())).toBe(true);
    expect(useLandingDraftStore.getState().drafts[0]?.namedHostId).toBe(
      "host-a",
    );
  });

  it("deletes nothing when there is no host to route through and the row is not ours alone", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(id, typed("kept"), null);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    if (draft === undefined) throw new Error("expected a draft");

    const outcome = deleteLandingDraftRow(
      { ...draft, ownerHostId: OTHER_HOST_ID, origin: "replica" },
      null,
      null,
    );

    expect(outcome).toEqual({ deleted: false });
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("drops a foreign row's local mirror at once (D17a), no retract awaited", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(id, typed("kept"), null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              origin: "replica" as const,
              ownerHostId: OTHER_HOST_ID,
            }
          : entry,
      ),
    }));
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    if (draft === undefined) throw new Error("expected a draft");

    const outcome = deleteLandingDraftRow(draft, HOST_ID, null);

    expect(outcome).toEqual({ deleted: true, undo: null });
    // No `await`: the local mirror and its tab are gone in this same tick,
    // not once a cloud retract answers.
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingDraftIsRetired(id)).toBe(true);
  });
});

/**
 * The real navigation seam - controller, coordinator and canvas store - with
 * only the router's navigate promise faked, because the bug being pinned here
 * is precisely that `openTile` alone creates the tile and never navigates when
 * the router is somewhere else.
 */
describe("openChatDraftRow navigates to the chat's epic, not just its canvas", () => {
  function makeNavigate() {
    const calls: NavigateOptions[] = [];
    const navigate = ((options: NavigateOptions) => {
      calls.push(options);
      return Promise.resolve();
    }) as UseNavigateResult<string>;
    return { calls, navigate };
  }

  function chatRow() {
    return {
      chatId: CHAT_ID,
      epicId: EPIC_ID,
      epicTitle: "Parser work",
      chatTitle: "Refactor the parser",
      ownerHostId: HOST_ID,
    };
  }

  function openedTile(tabId: string) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const entries = Object.entries(canvas?.tilesByInstanceId ?? {});
    return entries.find(([, tile]) => tile?.id === CHAT_ID) ?? null;
  }

  beforeEach(async () => {
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      stripOrder: [],
      systemTabs: { history: null, settings: null },
    });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetTabSyncCoordinatorForTesting();
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await Promise.resolve();
    await Promise.resolve();
  });

  it("from the landing page: creates the epic tab, opens the tile there, and routes to it", () => {
    const nav = makeNavigate();

    expect(openChatDraftRow(nav.navigate, chatRow())).toBe(true);

    const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(EPIC_ID);
    expect(tabId).not.toBeNull();
    if (tabId === null) throw new Error("expected an epic tab");
    const tile = openedTile(tabId);
    expect(tile).not.toBeNull();
    if (tile === null) throw new Error("expected the chat tile");
    expect(tile[1]).toMatchObject({
      id: CHAT_ID,
      type: "chat",
      name: "Refactor the parser",
      hostId: HOST_ID,
    });
    // The half that `openTile` alone never did: one route write, carrying the
    // tab AND the tile it just opened.
    expect(nav.calls).toHaveLength(1);
    expect(nav.calls[0]?.params).toEqual({ epicId: EPIC_ID, tabId });
    const search = nav.calls[0]?.search;
    expect(isRecord(search) ? search.focusTileInstanceId : null).toBe(tile[0]);
  });

  it("from another epic: routes to the row's epic tab rather than leaving the user where they are", () => {
    const otherTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-elsewhere", "Elsewhere");
    const nav = makeNavigate();

    expect(openChatDraftRow(nav.navigate, chatRow())).toBe(true);

    const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(EPIC_ID);
    expect(tabId).not.toBeNull();
    if (tabId === null) throw new Error("expected an epic tab");
    expect(tabId).not.toBe(otherTabId);
    expect(openedTile(tabId)).not.toBeNull();
    expect(nav.calls).toHaveLength(1);
    expect(nav.calls[0]?.params).toEqual({ epicId: EPIC_ID, tabId });
  });

  it("refuses only the unaddressable row - a missing chat is the tile's own story to tell", () => {
    const nav = makeNavigate();

    const opened = openChatDraftRow(nav.navigate, {
      ...chatRow(),
      ownerHostId: null,
    });

    expect(opened).toBe(false);
    expect(nav.calls).toEqual([]);
  });
});

describe("openNewChatDraftRow requires the row's owner host (review finding 3)", () => {
  function makeNavigate() {
    const calls: NavigateOptions[] = [];
    const navigate = ((options: NavigateOptions) => {
      calls.push(options);
      return Promise.resolve();
    }) as UseNavigateResult<string>;
    return { calls, navigate };
  }

  beforeEach(async () => {
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      stripOrder: [],
      systemTabs: { history: null, settings: null },
    });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetTabSyncCoordinatorForTesting();
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await Promise.resolve();
    await Promise.resolve();
  });

  afterEach(() => {
    useNewConversationModalOpenStore.getState().close();
  });

  it("refuses a row with no owner host, opening neither the tab nor the modal", () => {
    const nav = makeNavigate();

    const opened = openNewChatDraftRow(nav.navigate, {
      epicId: EPIC_ID,
      epicTitle: "Parser work",
      ownerHostId: null,
    });

    expect(opened).toBe(false);
    expect(nav.calls).toEqual([]);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("names the row's owner host on the modal request, not wherever the epic session resolves", () => {
    const nav = makeNavigate();

    const opened = openNewChatDraftRow(nav.navigate, {
      epicId: EPIC_ID,
      epicTitle: "Parser work",
      ownerHostId: OTHER_HOST_ID,
    });

    expect(opened).toBe(true);
    expect(nav.calls).toHaveLength(1);
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: EPIC_ID,
      hostId: OTHER_HOST_ID,
    });
  });

  it("opens a draft another account's give-back left on its owner host, not unnamed onto that sandbox", () => {
    function signInAs(userId: string): void {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
    }
    signInAs("user-a");
    const drafts = useNewConversationModalStore.getState();
    drafts.setContent(EPIC_ID, {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
    });
    drafts.setReturnedSandbox(EPIC_ID, {
      target: {
        kind: "existing",
        hostId: "sbx-host",
        sandboxId: "sbx-1",
        name: "build-box",
        configuration: { kind: "personal" },
        verb: "resume",
      },
      clientRequestId: null,
    });
    const row = {
      epicId: EPIC_ID,
      epicTitle: "Parser work",
      ownerHostId: OTHER_HOST_ID,
    };

    signInAs("user-b");
    openNewChatDraftRow(makeNavigate().navigate, row);
    const forOther = useNewConversationModalOpenStore.getState().request;
    useNewConversationModalOpenStore.getState().close();
    signInAs("user-a");
    openNewChatDraftRow(makeNavigate().navigate, row);
    const forOwn = useNewConversationModalOpenStore.getState().request;
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    useNewConversationModalStore.getState().resetForTests();

    expect(forOther).toMatchObject({ hostId: OTHER_HOST_ID });
    expect(forOwn).toMatchObject({ hostId: null });
  });
});

describe("Undo does not overwrite work typed after the delete (review finding 1)", () => {
  it.each(["composer", "modal"])(
    "refuses a stale %s delete after Clear before its storage event",
    async (surface) => {
      const { phoneDraftLifetimeKey } =
        await import("@/lib/persist/phone-draft-journal");
      const log = emptyLog();
      const modal = useNewConversationModalStore;
      const composer = useComposerDraftStore;
      if (surface === "modal")
        modal.getState().setContent(EPIC_ID, typed("before Clear"));
      else
        composer.getState().setSnapshot(ADDRESS, typed("before Clear"), null);
      const current = () =>
        surface === "modal"
          ? modal.getState().draftPatchesByEpicId[EPIC_ID]
          : composer.getState().drafts[chatDraftKey(ADDRESS)];
      const draftId = current()?.draftId;
      if (!draftId) throw new Error("No target");
      localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, "clear-before-delete");
      expect(current()?.draftId).toBe(draftId);
      const client = fakeClient(log);
      const result =
        surface === "modal"
          ? deleteNewChatDraftRow(
              { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
              client as never,
              currentWritePress(),
            )
          : await deleteComposerDraftRow(
              { ...ADDRESS, draftId, ownerHostId: HOST_ID, foreign: false },
              client as never,
            );
      expect(result).toEqual({ deleted: false });
      expect(current()).toBeUndefined();
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
      expect(log.deletes).toEqual([]);
      expect(log.upserts).toEqual([]);
    },
  );

  it.each(["composer", "modal"])(
    "keeps a replacement when the requested %s ID no longer matches",
    async (surface) => {
      const log = emptyLog();
      const modal = useNewConversationModalStore;
      const composer = useComposerDraftStore;
      const replacement = typed("replacement");
      if (surface === "modal")
        modal.getState().setContent(EPIC_ID, replacement);
      else composer.getState().setSnapshot(ADDRESS, replacement, null);
      const current = () =>
        surface === "modal"
          ? modal.getState().draftPatchesByEpicId[EPIC_ID]
          : composer.getState().drafts[chatDraftKey(ADDRESS)];
      const live = current();
      if (!live?.draftId) throw new Error("No replacement");
      const draftId = "superseded";
      expect(live.draftId).not.toBe(draftId);
      const client = fakeClient(log);
      const result =
        surface === "modal"
          ? deleteNewChatDraftRow(
              { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
              client as never,
              currentWritePress(),
            )
          : await deleteComposerDraftRow(
              { ...ADDRESS, draftId, ownerHostId: HOST_ID, foreign: false },
              client as never,
            );
      expect(result).toEqual({ deleted: false });
      expect(current()).toBe(live);
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
      expect(log.deletes).toEqual([]);
      expect(log.upserts).toEqual([]);
    },
  );
  it.each(["delivered", "delayed", "interrupted", "unreadable"])(
    "denies modal Undo after a sibling Clear (%s)",
    async (mode) => {
      const { phoneDraftLifetimeKey } =
        await import("@/lib/persist/phone-draft-journal");
      const log = emptyLog();
      const store = useNewConversationModalStore;
      store.getState().setContent(EPIC_ID, typed("removed before Clear"));
      const draftId = store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!draftId) throw new Error("Missing draft");
      const outcome = deleteNewChatDraftRow(
        { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
        fakeClient(log) as never,
        currentWritePress(),
      );
      if (!outcome.deleted || !outcome.undo) throw new Error("Missing Undo");
      expect(store.getState().draftPatchesByEpicId[EPIC_ID]).toBeUndefined();
      expect(log.deletes).toEqual([draftId]);
      const token =
        mode === "interrupted" ? "clearing:interrupted" : "next-lifetime";
      if (mode !== "interrupted") localStorage.clear();
      localStorage.setItem(phoneDraftLifetimeKey, token);
      if (mode === "delivered")
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: phoneDraftLifetimeKey,
            newValue: token,
            storageArea: localStorage,
          }),
        );
      const press = currentWritePress();
      const read = localStorage.getItem.bind(localStorage);
      const readSession = sessionStorage.getItem.bind(sessionStorage);
      let denied = false;
      const spy = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key) {
          if (this === sessionStorage) return readSession(key);
          if (mode === "unreadable" && key === phoneDraftLifetimeKey) {
            denied = true;
            throw new Error("Clear token unavailable");
          }
          return read(key);
        });
      try {
        expect(outcome.undo(press)).toBe(false);
        expect(denied).toBe(mode === "unreadable");
      } finally {
        spy.mockRestore();
      }
      expect(store.getState().draftPatchesByEpicId[EPIC_ID]).toBeUndefined();
      expect(press.legs.mayHaveSent()).toBe(false);
      expect(log.upserts).toEqual([]);
    },
  );

  it.each(["during upload", "same ID during upload", "before acknowledgement"])(
    "protects the live modal when Undo is superseded %s",
    async (mode) => {
      const log = emptyLog();
      const store = useNewConversationModalStore;
      store.getState().setContent(EPIC_ID, typed("old content"));
      const draftId = store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!draftId) throw new Error("Missing draft");
      const outcome = deleteNewChatDraftRow(
        { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
        fakeClient(log) as never,
        currentWritePress(),
      );
      if (!outcome.deleted || !outcome.undo) throw new Error("Missing Undo");
      const press = currentWritePress();
      const uploaded = Promise.withResolvers<never[]>();
      const uploading = Promise.withResolvers<void>();
      draftBlobTransportMocks.putDraftBlobsForWrite.mockImplementationOnce(
        () => {
          uploading.resolve();
          return uploaded.promise;
        },
      );
      const replacement = typed("newer text at the same address");
      function install() {
        const current = store.getState().draftPatchesByEpicId[EPIC_ID];
        if (!current) throw new Error("No Undo candidate");
        store.setState({
          draftPatchesByEpicId: {
            [EPIC_ID]: {
              ...current,
              draftId:
                mode === "same ID during upload"
                  ? current.draftId
                  : "live-modal",
              content: replacement,
            },
          },
        });
      }
      const send = press.legs.send.bind(press.legs);
      const answered = Promise.withResolvers<void>();
      press.legs.send = <T>(leg: () => Promise<T>) => {
        const pending = send(leg);
        if (mode === "before acknowledgement") install();
        answered.resolve(pending.then(() => undefined));
        return pending;
      };
      expect(outcome.undo(press)).toBe(true);
      await uploading.promise;
      const attempted = store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
      if (!attempted) throw new Error("Missing restored ID");
      if (mode !== "before acknowledgement") install();
      uploaded.resolve([]);
      await uploaded.promise;
      if (mode === "before acknowledgement") await answered.promise;
      expect(log.upserts).toHaveLength(
        mode === "before acknowledgement" ? 1 : 0,
      );
      expect(store.getState().draftPatchesByEpicId[EPIC_ID]).toMatchObject({
        draftId: mode === "same ID during upload" ? attempted : "live-modal",
        content: replacement,
        ownerHostId: null,
      });
    },
  );

  it("chat: a replacement typed before Undo is preserved, not stomped by the deleted snapshot", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
      },
      fakeClient(log) as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }

    // The user types into the now-empty buffer before pressing Undo - the
    // ordinary edit path, not an external replacement.
    useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("new work"), null);

    expect(outcome.undo(currentWritePress())).toBe(false);

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
    expect(after?.content).toEqual(typed("new work"));
  });

  it("new-agent: a replacement typed before Undo is preserved, not stomped by the deleted patch", () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    store.setContent(EPIC_ID, typed("later"));
    const before =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    const draftId = before?.draftId ?? null;
    if (before === undefined || draftId === null) {
      throw new Error("expected a patch");
    }

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
      fakeClient(log) as never,
      currentWritePress(),
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }

    // The user reopens the modal and types before pressing Undo.
    useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("replacement"));

    expect(outcome.undo(currentWritePress())).toBe(false);

    const after =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    expect(after?.content).toEqual(typed("replacement"));
  });
});

describe("Restoring a deleted draft re-checks the mount guard after the blob-upload await (review finding 2)", () => {
  it("chat: a session that binds mid-upload wins - the direct restore never also publishes", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    const client = fakeClient(log);
    const requestSpy = vi.spyOn(client, "requestAsVersion");
    let resolveBlobs: () => void = () => undefined;
    draftBlobTransportMocks.putDraftBlobsForWrite.mockClear();
    draftBlobTransportMocks.putDraftBlobsForWrite.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBlobs = () => resolve([]);
        }),
    );

    const outcome = await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
      },
      client as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    await vi.waitFor(() => {
      expect(log.deletes).toEqual([draftId]);
    });

    expect(outcome.undo(currentWritePress())).toBe(true);
    await vi.waitFor(() => {
      expect(draftBlobTransportMocks.putDraftBlobsForWrite).toHaveBeenCalled();
    });
    expect(requestSpy.mock.calls.map(([method]) => method)).not.toContain(
      "drafts.upsert",
    );

    // A session for the chat's host binds WHILE the upload is still
    // in-flight - the exact race the guard exists for.
    bindComposerDraftHost(ADDRESS, HOST_ID);
    resolveBlobs();
    await vi.waitFor(() => {
      expect(draftBlobTransportMocks.putDraftBlobsForWrite).toHaveResolvedTimes(
        1,
      );
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(requestSpy.mock.calls.map(([method]) => method)).not.toContain(
      "drafts.upsert",
    );
  });

  it("new-agent: a modal that binds mid-upload wins - the direct restore never also publishes", async () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    store.setContent(EPIC_ID, typed("later"));
    const before =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    const draftId = before?.draftId ?? null;
    if (before === undefined || draftId === null) {
      throw new Error("expected a patch");
    }
    const client = fakeClient(log);
    const requestSpy = vi.spyOn(client, "requestAsVersion");
    let resolveBlobs: () => void = () => undefined;
    draftBlobTransportMocks.putDraftBlobsForWrite.mockClear();
    draftBlobTransportMocks.putDraftBlobsForWrite.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBlobs = () => resolve([]);
        }),
    );

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
      client as never,
      currentWritePress(),
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }

    expect(outcome.undo(currentWritePress())).toBe(true);
    await vi.waitFor(() => {
      expect(draftBlobTransportMocks.putDraftBlobsForWrite).toHaveBeenCalled();
    });
    expect(requestSpy.mock.calls.map(([method]) => method)).not.toContain(
      "drafts.upsert",
    );

    // A modal for the epic binds WHILE the upload is still in-flight.
    bindNewChatDraftHost(EPIC_ID, HOST_ID);
    resolveBlobs();
    await vi.waitFor(() => {
      expect(draftBlobTransportMocks.putDraftBlobsForWrite).toHaveResolvedTimes(
        1,
      );
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(requestSpy.mock.calls.map(([method]) => method)).not.toContain(
      "drafts.upsert",
    );
  });
});
