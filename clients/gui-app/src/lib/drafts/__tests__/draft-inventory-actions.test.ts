import { PRESTART_SETTINGS } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { writeHeldHashKeys } from "@/lib/composer/landing-image-store";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { annotationRecord } from "@/lib/persist/__tests__/chat-draft-send-recovery.fixture";
import { persistKey } from "@/lib/persist/keys";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  loadPhoneModules,
  signInVerified,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  CHECKED_STORE_ID,
  listDraftsOnHost,
  listedChatRow,
  listedReceiptRowKey,
  negotiateDraftDeleteVersions,
  publishedDeleteWitness,
  publishedRow,
  rawDeleteWitness,
  receiptRecords,
  replicaDocument,
  requireCheckedDeletePreconditions,
  seedReplicaRow,
  siblingComposerEdit,
  SUPPORTED_DELETE_VERSIONS,
  type DeleteVersions,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  canCheckDraftDelete,
  type CheckedDraftCommand,
  type DraftDeleteWitness,
} from "@/lib/drafts/checked-draft-delete";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import {
  deleteComposerDraftRow,
  deleteLandingDraftRow,
  deleteNewChatDraftRow,
  openChatDraftRow,
  openNewChatDraftRow,
  type DraftRowDeleteOutcome,
} from "@/lib/drafts/draft-inventory-actions";
import { fileHashesFromContent } from "@/lib/composer/file-attachments";
import { markLandingDraftsReady } from "@/lib/composer/landing-image-gc";
import {
  keptBySweep,
  keptFile,
} from "@/lib/composer/__tests__/draft-file-sweep";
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
import {
  drivenDraftStreamClient,
  fakeDraftStreamClient,
} from "@/lib/drafts/__tests__/draft-mirror-test-stream";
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
import {
  forgetDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  applyLandingDraftDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
  type LandingDraftWorkspaceSnapshot,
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
  storeId: string;
  upsertRevision: number;
  interruptListAfterRelease: string | null;
  readonly upserts: DraftWrite[];
  readonly deletes: string[];
  readonly retracts: string[];
  /** Every `drafts.deleteChecked` command that reached the host. */
  readonly checked: CheckedDraftCommand[];
  /** What the host answers a checked delete; `deleted` also removes the row. */
  checkedStatus: "deleted" | "conflict" | "unavailable";
  /** While set, the host holds its checked answer until this resolves. */
  checkedHold: PromiseWithResolvers<void> | null;
  readonly checkedReceived: PromiseWithResolvers<void>;
  /** While set, the host commits an upsert but holds its answer. */
  upsertHold: {
    readonly reached: PromiseWithResolvers<void>;
    readonly release: PromiseWithResolvers<void>;
  } | null;
  rows: DraftDocument[];
  tombstones: { draftId: string; revision: number }[];
}

function emptyLog(): HostLog {
  return {
    storeId: CHECKED_STORE_ID,
    upsertRevision: 1,
    interruptListAfterRelease: null,
    upserts: [],
    deletes: [],
    retracts: [],
    checked: [],
    checkedStatus: "deleted",
    checkedHold: null,
    checkedReceived: Promise.withResolvers<void>(),
    upsertHold: null,
    rows: [],
    tombstones: [],
  };
}

/**
 * The bare host client the actions reach for when the owner host has no mirror
 * session here - the whole point of the explicit routing (C1).
 */
function fakeClient(log: HostLog) {
  return withDraftTestRequestMethods({
    // The checked delete is sent only for the account and host it was made for.
    getRequestContextUserId: () => "user-1",
    getActiveHostId: () => HOST_ID,
    request: (method: string, params: unknown) => {
      if (method === "drafts.list") {
        const id = log.interruptListAfterRelease;
        if (id && !composerSubmittedDraftDeleteIsPending(id)) {
          log.interruptListAfterRelease = null;
          return Promise.reject(
            new Error("Disconnected after releasing selection"),
          );
        }
        return Promise.resolve({
          drafts: log.rows,
          tombstones: log.tombstones,
          snapshotSeq: Math.max(
            0,
            ...[...log.rows, ...log.tombstones].map((row) => row.revision),
          ),
          scopeId: null,
          storeId: log.storeId,
        });
      }
      if (method === "drafts.deleteChecked") {
        const command = params as CheckedDraftCommand;
        log.checked.push(command);
        log.checkedReceived.resolve();
        return (async () => {
          await log.checkedHold?.promise;
          const live = log.rows.find((row) => row.draftId === command.draftId);
          const status =
            log.checkedStatus === "deleted" &&
            (live?.revision !== command.expectedRevision ||
              command.storeId !== log.storeId)
              ? "conflict"
              : log.checkedStatus;
          if (status === "deleted")
            log.rows = log.rows.filter(
              (row) => row.draftId !== command.draftId,
            );
          return { operationId: command.operationId, status };
        })();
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
          revision: log.upsertRevision,
        };
        log.rows = [
          ...log.rows.filter((row) => row.draftId !== write.draftId),
          document,
        ];
        const hold = log.upsertHold;
        if (hold === null) return Promise.resolve({ draft: document });
        hold.reached.resolve();
        return hold.release.promise.then(() => ({ draft: document }));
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
  negotiateDraftDeleteVersions(HOST_ID, SUPPORTED_DELETE_VERSIONS);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  registerPersonalDraftComputers("user-1", [HOST_ID, OTHER_HOST_ID]);
});

afterEach(() => {
  resetNegotiatedManifests();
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
  forgetDraftComputers();
});

describe("deleteComposerDraftRow routes the host tombstone itself", () => {
  it("sends the checked delete on the owner host client when no session is mounted, and settles the fence", async () => {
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
        deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
      },
      client as never,
    );

    expect(outcome.deleted).toBe(true);
    await vi.waitFor(() => {
      expect(log.checked.map((command) => command.draftId)).toEqual([draftId]);
    });
    // Never the unconditional delete for a browser's own listed row.
    expect(log.deletes).toEqual([]);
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
    // The real inventory attaches the witness only while this host's session is live.
    const listed = listedChatRow(ADDRESS, HOST_ID);
    expect(listed.id).toBe(draftId);
    const { hostRevision } = publishedRow(ADDRESS, HOST_ID);
    expect(log.rows.map((row) => row.revision)).toEqual([hostRevision]);
    requireCheckedDeletePreconditions(HOST_ID, draftId);

    await deleteComposerDraftRow(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
        deleteWitness: listed.deleteWitness,
      },
      fakeClient(log) as never,
    );

    await vi.waitFor(() => {
      expect(log.checked.map((command) => command.draftId)).toEqual([draftId]);
    });
    expect(log.checked[0]).toMatchObject({
      hostId: HOST_ID,
      storeId: CHECKED_STORE_ID,
      expectedRevision: hostRevision,
    });
    expect(log.deletes).toEqual([]);
    expect(log.rows).toEqual([]);
    await vi.waitFor(() => {
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    });
  });

  it("retracts a foreign row instead of deleting it, and offers no Undo", async () => {
    const log = emptyLog();
    const draftId = "replica-draft";
    seedReplicaRow(ADDRESS, draftId, 4, OTHER_HOST_ID);
    await withAccountStorageLock(() => undefined);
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
    expect(log.checked).toEqual([]);
  });

  it("refuses a stale foreign delete without clearing the replacement draft", async () => {
    const log = emptyLog();
    const listedId = "replica-draft";
    seedReplicaRow(ADDRESS, listedId, 4, OTHER_HOST_ID);
    await withAccountStorageLock(() => undefined);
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
          {
            ...ADDRESS,
            draftId,
            ownerHostId: HOST_ID,
            foreign: false,
            deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
          },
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
          expect(log.checked).toEqual([]);
        } else {
          expect(outcome.deleted).toBe(true);
          expect(
            useComposerDraftStore.getState().drafts[key]?.draftId,
          ).toBeNull();
          await vi.waitFor(() => {
            expect(log.checked.map((command) => command.draftId)).toEqual([
              draftId,
            ]);
          });
          expect(log.deletes).toEqual([]);
        }
      } finally {
        release();
        locks.restore();
      }
    },
  );

  it("Undo restores the buffer and annotations and bumps resetEpoch so every mounted sibling sees it", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    const annotation = annotationRecord("a".repeat(64));
    useComposerDraftStore.getState().addBrowserAnnotation(ADDRESS, annotation);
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
        deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
      },
      fakeClient(log) as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect.soft(writeHeldHashKeys()).toContain(annotation.imageHash);
    expect(await outcome.undo(currentWritePress())).toBe(true);

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
    expect(after?.content).toEqual(typed("unsent"));
    // `clearDraft` bumps it once, the restore again - what matters is that the
    // restore is observable to a sibling composer that never re-rendered.
    expect(after?.resetEpoch ?? 0).toBeGreaterThan(epochBefore + 1);
    // A fresh identity: the old id is on its way out as a tombstone.
    expect(after?.draftId).not.toBe(draftId);
    expect(after?.browserAnnotations).toEqual([annotation]);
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
          deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
        },
        fakeClient(log) as never,
      );
      if (!outcome.deleted || outcome.undo === null) {
        throw new Error("expected an undoable delete");
      }
      await vi.waitFor(() => {
        expect(log.checked.map((command) => command.draftId)).toEqual([
          draftId,
        ]);
      });
      expect(log.deletes).toEqual([]);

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
          // The restore is synchronous; the answer waits for the refused save.
          const undone = outcome.undo(currentWritePress());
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
          // Its value reports the first, refused save; Retry is what lands it.
          await undone;
        } finally {
          allow();
          locks.restore();
          report.mockRestore();
        }
      } else expect(await outcome.undo(currentWritePress())).toBe(true);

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

function observeHostSettlement(draftId: string): Promise<void> {
  const settlement = Promise.withResolvers<void>();
  const unsubscribe = useComposerDraftStore.subscribe((state, previous) => {
    if (
      previous.pendingSubmittedDraftDeletes[draftId] !== undefined &&
      state.pendingSubmittedDraftDeletes[draftId] === undefined
    )
      settlement.resolve();
  });
  onTestFinished(unsubscribe);
  return settlement.promise;
}

describe("deleteComposerDraftRow when draft storage refuses the delete", () => {
  const owner = "user-1";
  const activeKey = phoneDraftRowKey(
    COMPOSER_DRAFTS_KEY,
    owner,
    "pending",
    "active",
  );
  // The listed delete holds its receipt in a reserved record; the address row
  // is not written by it, so refusing that row would refuse nothing.
  const receiptKey = (draftId: string) => listedReceiptRowKey(owner, draftId);
  const row = () => readComposerDraftSnapshot(ADDRESS);
  const grantEnded = () =>
    navigator.locks.request("traycer-account-retirement", () => undefined);

  /** The hosted draft's delete, started while storage refuses writes to `refused`. */
  async function refusedDelete(refused: (draftId: string) => string) {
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
    const refusedKey = refused(draftId);
    let denied = true;
    const write = localStorage.setItem.bind(localStorage);
    const writeSession = sessionStorage.setItem.bind(sessionStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage) return writeSession(key, value);
        if (denied && key === refusedKey)
          throw new DOMException("quota", "QuotaExceededError");
        write(key, value);
      });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const hostSettled = observeHostSettlement(draftId);
    const request = {
      ...ADDRESS,
      draftId,
      ownerHostId: HOST_ID,
      foreign: false,
      deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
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
      hostSettled,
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
    const attempt = await refusedDelete(() => activeKey);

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
    const attempt = await refusedDelete(receiptKey);
    await grantEnded();
    const active = localStorage.getItem(activeKey);
    expect(active).not.toBeNull();
    expect(attempt.settled()).toBe(0);
    expect(attempt.log.deletes).toEqual([]);

    // The refused receipt never reached storage, and no old reader can see it.
    expect(receiptRecords(attempt.draftId)).toEqual({ listed: 0, idOnly: 0 });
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
    expect(await outcome.undo(currentWritePress())).toBe(true);
    expect(row().draftId).not.toBeNull();
    expect(row().draftId).not.toBe(attempt.draftId);
    expect(row().content).toEqual(typed("unsent"));
    expect(attempt.log.checked.map((command) => command.draftId)).toEqual([
      attempt.draftId,
    ]);
    expect(attempt.log.deletes).toEqual([]);
  });

  it("offers no Undo when newer detached text is in the editor at settlement, and tells the host once", async () => {
    const attempt = await refusedDelete(receiptKey);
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
    expect(attempt.log.checked.map((command) => command.draftId)).toEqual([
      attempt.draftId,
    ]);
    expect(attempt.log.deletes).toEqual([]);
  });

  it.each(["owner switch", "Clear"])(
    "cancels a refused delete on %s: its result is a refusal and the host is never told",
    async (mode) => {
      const attempt = await refusedDelete(receiptKey);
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

describe("deleteNewChatDraftRow reaches the host with the modal unmounted", () => {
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
    store.setSettings(EPIC_ID, PRESTART_SETTINGS);
    store.setAccountFollowsDefault(EPIC_ID, true);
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
    expect(after?.settings).toEqual(PRESTART_SETTINGS);
    expect(after?.accountFollowsDefault).toBe(true);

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

describe("a New bot dialog draft's own host and set-aside folders", () => {
  it("end with the draft when it is deleted from the Drafts list, and Undo brings both back", () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    store.setContent(EPIC_ID, typed("later"));
    store.addResolvedFolders(
      EPIC_ID,
      { folders: [], folderInfoByPath: {}, primaryPath: null },
      [{ path: "/repo", name: "repo", repoIdentifier: null, hostId: HOST_ID }],
    );
    store.keepWorkspaceAside(EPIC_ID);
    store.setPlacedHost(EPIC_ID, { hostId: OTHER_HOST_ID, chosenBy: "person" });
    const before =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    const draftId = before?.draftId ?? null;
    if (before === undefined || draftId === null) {
      throw new Error("expected a patch");
    }
    expect(before.workspace).toBeNull();
    expect(before.keptWorkspace).toBeDefined();

    const outcome = deleteNewChatDraftRow(
      { epicId: EPIC_ID, draftId, ownerHostId: HOST_ID },
      fakeClient(log) as never,
      currentWritePress(),
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    const deleted =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    expect(outcome.undo(currentWritePress())).toBe(true);

    expect(deleted).toBeUndefined();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toMatchObject({
      placedHost: { hostId: OTHER_HOST_ID, chosenBy: "person" },
      keptWorkspace: before.keptWorkspace,
      workspace: null,
    });
  });

  async function expectUndoRestoresNewChatFolders(
    log: HostLog,
    expectedKeptWorkspace: LandingDraftWorkspaceSnapshot | null,
  ): Promise<void> {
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
    expect(after?.workspace).toEqual(before.workspace);
    if (expectedKeptWorkspace === null) expect(after?.keptWorkspace).toBeNull();
    else expect(after?.keptWorkspace).toEqual(expectedKeptWorkspace);

    await vi.waitFor(() => {
      expect(log.upserts.map((write) => write.kind)).toEqual(["new-chat"]);
    });
    expect(log.upserts[0]?.workspace).toEqual(expectedKeptWorkspace);
  }

  it("restores both the draft's sandbox folders and its set-aside computer folders on Undo, and republishes the computer's folders", async () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    const emptyWorkspace: LandingDraftWorkspaceSnapshot = {
      folders: [],
      folderInfoByPath: {},
      primaryPath: null,
    };
    store.setContent(EPIC_ID, typed("later"));
    store.addResolvedFolders(EPIC_ID, emptyWorkspace, [
      { path: "/repo", name: "repo", repoIdentifier: null, hostId: HOST_ID },
    ]);
    store.keepWorkspaceAside(EPIC_ID);
    store.setPlacedHost(EPIC_ID, { hostId: OTHER_HOST_ID, chosenBy: "person" });
    store.addResolvedFolders(EPIC_ID, emptyWorkspace, [
      {
        path: "/sandbox/repo",
        name: "sandbox-repo",
        repoIdentifier: null,
        hostId: OTHER_HOST_ID,
      },
    ]);
    const kept =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.keptWorkspace ?? null;
    if (kept === null) throw new Error("expected set-aside computer folders");

    await expectUndoRestoresNewChatFolders(log, kept);
  });

  it("keeps keptWorkspace null and omits sandbox folders from the republished document when set aside with none", async () => {
    const log = emptyLog();
    const store = useNewConversationModalStore.getState();
    store.setContent(EPIC_ID, typed("later"));
    store.setPlacedHost(EPIC_ID, { hostId: OTHER_HOST_ID, chosenBy: "person" });
    store.addResolvedFolders(
      EPIC_ID,
      { folders: [], folderInfoByPath: {}, primaryPath: null },
      [
        {
          path: "/sandbox/repo",
          name: "sandbox-repo",
          repoIdentifier: null,
          hostId: OTHER_HOST_ID,
        },
      ],
    );
    useNewConversationModalStore.setState((state) => {
      const current = state.draftPatchesByEpicId[EPIC_ID];
      if (current === undefined) return state;
      return {
        draftPatchesByEpicId: {
          ...state.draftPatchesByEpicId,
          [EPIC_ID]: { ...current, keptWorkspace: null },
        },
      };
    });

    await expectUndoRestoresNewChatFolders(log, null);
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

describe("opening a new-chat draft with or without a named computer", () => {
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

  it("opens a row with no owner host on the website, naming no computer", () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));

    const opened = openNewChatDraftRow(makeNavigate().navigate, {
      epicId: EPIC_ID,
      epicTitle: "Parser work",
      ownerHostId: null,
    });

    expect(opened).toBe(true);
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: EPIC_ID,
      hostId: null,
    });
  });

  it("opens the draft unnamed, whichever host keeps its copy, so the draft's own host or the rule answers", () => {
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
      hostId: null,
    });
  });
});

describe("Undo does not overwrite work typed after the delete", () => {
  it.each(["composer", "modal"])(
    "refuses a stale %s delete after Clear before its storage event",
    async (surface) => {
      const { phoneDraftLifetimeKey } =
        await import("@/lib/persist/phone-draft-journal");
      const log = emptyLog();
      const modal = useNewConversationModalStore;
      const composer = useComposerDraftStore;
      let witness: DraftDeleteWitness | null = null;
      if (surface === "modal")
        modal.getState().setContent(EPIC_ID, typed("before Clear"));
      else {
        // A published own row with its exact witness, so the Clear alone refuses.
        await publishChatDraft(log);
        releaseDraftMirrorSession(HOST_ID);
        witness = publishedDeleteWitness(HOST_ID, ADDRESS);
      }
      const upserts = log.upserts.length;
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
              {
                ...ADDRESS,
                draftId,
                ownerHostId: HOST_ID,
                foreign: false,
                deleteWitness: witness,
              },
              client as never,
            );
      expect(result).toEqual({ deleted: false });
      expect(current()).toBeUndefined();
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
      expect(log.deletes).toEqual([]);
      expect(log.checked).toEqual([]);
      expect(log.upserts).toHaveLength(upserts);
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
        deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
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

    expect(await outcome.undo(currentWritePress())).toBe(false);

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

describe("Restoring a deleted draft re-checks the mount guard after the blob-upload await", () => {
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
        deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
      },
      client as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    await vi.waitFor(() => {
      expect(log.checked.map((command) => command.draftId)).toEqual([draftId]);
    });
    expect(log.deletes).toEqual([]);

    expect(await outcome.undo(currentWritePress())).toBe(true);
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

describe("deleteComposerDraftRow without Web Locks", () => {
  const row = () => readComposerDraftSnapshot(ADDRESS);

  function withoutWebLocks(installedMobile: boolean) {
    // The file's storage-lock fixture restores the original descriptor.
    Reflect.deleteProperty(navigator, "locks");
    expect(navigator.locks).toBeUndefined();
    setMobileApp(installedMobile);
    onTestFinished(() => setMobileApp(false));
    if (installedMobile) {
      vi.stubGlobal("indexedDB", undefined);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
    } else installFreshIndexedDb();
  }

  async function hostedDraft(installedMobile: boolean) {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    withoutWebLocks(installedMobile);
    const request = {
      ...ADDRESS,
      draftId,
      ownerHostId: HOST_ID,
      foreign: false,
      // Installed mobile sends the plain delete; a browser needs the witness.
      deleteWitness: installedMobile
        ? null
        : publishedDeleteWitness(HOST_ID, ADDRESS),
    };
    const client = fakeClient(log);
    return {
      log,
      draftId,
      press: () => deleteComposerDraftRow(request, client as never),
    };
  }

  it("deletes inline on installed mobile without IndexedDB", async () => {
    const { draftId, log, press } = await hostedDraft(true);
    const hostSettled = observeHostSettlement(draftId);

    const deleting = press();
    expect(row().draftId).toBeNull();
    expect((await deleting).deleted).toBe(true);
    await hostSettled;
    expect(log.deletes).toEqual([draftId]);
    await useComposerDraftStore.persist.rehydrate();
    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(EMPTY_COMPOSER_DRAFT.content);
  });

  it("settles one host delete for two browser presses", async () => {
    const { draftId, log, press } = await hostedDraft(false);
    const hostSettled = observeHostSettlement(draftId);

    const outcomes = await Promise.all([press(), press()]);
    expect(outcomes.filter((outcome) => outcome.deleted)).toHaveLength(1);
    await hostSettled;
    expect(log.checked.map((command) => command.draftId)).toEqual([draftId]);
    expect(log.deletes).toEqual([]);
    await useComposerDraftStore.persist.rehydrate();
    expect(row().draftId).toBeNull();
  });

  it("preserves a sibling edit under the listed ID in a browser", async () => {
    const { draftId, log, press } = await hostedDraft(false);
    const { rowKey, bytes } = siblingComposerEdit(ADDRESS, draftId);
    localStorage.setItem(rowKey, bytes);

    const outcome = await press();
    await withAccountStorageLock(() => undefined);

    expect(outcome).toEqual({ deleted: false });
    expect(localStorage.getItem(rowKey)).toBe(bytes);
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    expect(log.deletes).toEqual([]);
    expect(log.checked).toEqual([]);
    await useComposerDraftStore.persist.rehydrate();
    expect(row().draftId).toBe(draftId);
    expect(row().content).toEqual(typed("sibling edit"));
  });

  it("keeps a saved draft when the browser refuses to open IndexedDB", async () => {
    const { draftId, log, press } = await hostedDraft(false);
    const faults = installFaultyIndexedDb("turns");
    onTestFinished(faults.restore);
    await withAccountStorageLock(() => undefined);
    faults.failNextOpenFor(persistKey("draft-turns"));

    const outcome = await press();

    expect(outcome).toEqual({ deleted: false });
    expect(row().draftId).toBe(draftId);
    expect(row().content).toEqual(typed("unsent"));
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    expect(log.deletes).toEqual([]);
    expect(log.checked).toEqual([]);
  });

  it("preserves later typing from a stale local composer under a fresh ID", async () => {
    withoutWebLocks(false);
    useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("unsent"), null);
    const draftId = row().draftId;
    if (!draftId) throw new Error("the edit minted no draft id");
    await withAccountStorageLock(() => undefined);
    // An independent composer of the same user, hydrated from the saved draft.
    const stale = await loadPhoneModules();
    signInVerified(stale.useAuthStore, "user-1", "user-1@example.test");
    await withAccountStorageLock(() => undefined);
    expect(stale.composerMod.readComposerDraftSnapshot(ADDRESS).draftId).toBe(
      draftId,
    );

    const outcome = await deleteComposerDraftRow(
      { ...ADDRESS, draftId, ownerHostId: null, foreign: false },
      null,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    await withAccountStorageLock(() => undefined);
    stale.composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("later text"), null);
    await withAccountStorageLock(() => undefined);
    const fresh = stale.composerMod.readComposerDraftSnapshot(ADDRESS).draftId;
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(draftId);
    // The deleting editor still shows the cleared row when Undo is pressed.
    expect(await outcome.undo(currentWritePress())).toBe(false);
    await stale.composerMod.useComposerDraftStore.persist.rehydrate();
    await useComposerDraftStore.persist.rehydrate();

    for (const read of [
      stale.composerMod.readComposerDraftSnapshot(ADDRESS),
      row(),
    ]) {
      expect(read.draftId).toBe(fresh);
      expect(read.content).toEqual(typed("later text"));
    }
  });
});

describe("a browser's checked Delete refuses without its exact witness", () => {
  async function listedOwnRow() {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    // The acknowledged revision of the row the host holds, not a literal.
    const { hostRevision } = publishedRow(ADDRESS, HOST_ID);
    expect(log.rows.map((row) => row.revision)).toEqual([hostRevision]);
    releaseDraftMirrorSession(HOST_ID);
    return { log, draftId, hostRevision };
  }

  /** The press sends nothing, keeps the saved draft and leaves no receipt. */
  async function expectRefused(
    log: HostLog,
    draftId: string,
    witness: DraftDeleteWitness | null,
  ): Promise<void> {
    const outcome = await deleteComposerDraftRow(
      {
        ...ADDRESS,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
        deleteWitness: witness,
      },
      fakeClient(log) as never,
    );
    expect(outcome).toEqual({ deleted: false });
    expect(log.checked).toEqual([]);
    expect(log.deletes).toEqual([]);
    expect(log.retracts).toEqual([]);
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    expect(receiptRecords(draftId)).toEqual({ listed: 0, idOnly: 0 });
    expect(readComposerDraftSnapshot(ADDRESS).draftId).toBe(draftId);
    expect(log.rows.map((row) => row.draftId)).toEqual([draftId]);
  }

  it("refuses a row listed without a witness", async () => {
    const { log, draftId } = await listedOwnRow();
    requireCheckedDeletePreconditions(HOST_ID, draftId);
    await expectRefused(log, draftId, null);
  });

  it.each<{ readonly name: string; readonly versions: DeleteVersions }>([
    {
      name: "an older list",
      versions: {
        list: { major: 2, minor: 1 },
        checked: { major: 1, minor: 0 },
      },
    },
    {
      name: "a host without the checked delete",
      versions: { list: { major: 2, minor: 2 }, checked: null },
    },
    {
      name: "a newer checked major",
      versions: {
        list: { major: 2, minor: 2 },
        checked: { major: 2, minor: 0 },
      },
    },
    { name: "an unnegotiated host", versions: { list: null, checked: null } },
  ])("never falls back to drafts.delete on $name", async ({ versions }) => {
    const { log, draftId, hostRevision } = await listedOwnRow();
    const witness = rawDeleteWitness(HOST_ID, draftId, hostRevision);
    negotiateDraftDeleteVersions(HOST_ID, versions);
    expect(canCheckDraftDelete(HOST_ID, draftId)).toBe(false);
    await expectRefused(log, draftId, witness);
  });

  it.each<{
    readonly name: string;
    readonly patch: (revision: number) => Partial<DraftDeleteWitness>;
  }>([
    {
      name: "another revision",
      patch: (revision) => ({ expectedRevision: revision + 1 }),
    },
    { name: "another host", patch: () => ({ hostId: OTHER_HOST_ID }) },
    { name: "another draft", patch: () => ({ draftId: "another-draft" }) },
    { name: "a lost selection", patch: () => ({ current: () => false }) },
  ])("refuses a witness for $name", async ({ patch }) => {
    const { log, draftId, hostRevision } = await listedOwnRow();
    requireCheckedDeletePreconditions(HOST_ID, draftId);
    await expectRefused(log, draftId, {
      ...rawDeleteWitness(HOST_ID, draftId, hostRevision),
      ...patch(hostRevision),
    });
  });

  it("refuses a witness captured before the account changed", async () => {
    const { log, draftId, hostRevision } = await listedOwnRow();
    requireCheckedDeletePreconditions(HOST_ID, draftId);
    const witness = rawDeleteWitness(HOST_ID, draftId, hostRevision);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-2", username: "user-2" },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    await expectRefused(log, draftId, witness);
  });

  async function pressAnsweredAs(status: "conflict" | "unavailable") {
    const log = emptyLog();
    const session = mountSession(log);
    const draftId = await publishChatDraft(log);
    const { hostRevision } = publishedRow(ADDRESS, HOST_ID);
    log.checkedStatus = status;
    const hold = Promise.withResolvers<void>();
    log.checkedHold = hold;
    const released =
      status === "conflict" ? observeHostSettlement(draftId) : null;
    const delivery = vi.spyOn(session, "deleteOnHostOutcome");
    onTestFinished(() => {
      delivery.mockRestore();
    });
    const witness = publishedDeleteWitness(HOST_ID, ADDRESS);
    expect(witness.expectedRevision).toBe(hostRevision);

    const outcome = await deleteComposerDraftRow(
      {
        ...ADDRESS,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
        deleteWitness: witness,
      },
      fakeClient(log) as never,
    );
    expect(outcome.deleted).toBe(true);
    // The host's answer is held: the command is out and the receipt is still
    // saved, where an older reader finds nothing it could act on.
    try {
      await log.checkedReceived.promise;
      expect(log.checked).toHaveLength(1);
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(true);
      expect(receiptRecords(draftId)).toEqual({ listed: 1, idOnly: 0 });
    } finally {
      hold.resolve();
    }
    const result = delivery.mock.results.at(0);
    if (result?.type !== "return") throw new Error("Missing checked delivery");
    // Neither answer confirms a deletion. Only conflict releases the receipt.
    expect(await result.value).toBe("failed");
    if (released) await released;
    expect(log.checked[0]).toMatchObject({
      draftId,
      expectedRevision: hostRevision,
    });
    expect(log.deletes).toEqual([]);
    expect(log.rows.map((row) => row.draftId)).toEqual([draftId]);
    return draftId;
  }

  it.each([
    { change: "edit", typing: false },
    { change: "edit", typing: true },
    { change: "delete", typing: false },
    { change: "delete", typing: true },
  ])(
    "reconciles a competing $change in the issuing window with typing $typing",
    async ({ change, typing }) => {
      const log = emptyLog();
      const opened = Promise.withResolvers<void>();
      const stream = drivenDraftStreamClient(() => opened.resolve());
      const session = acquireDraftMirrorSession({
        hostId: HOST_ID,
        client: fakeClient(log) as never,
        streamClient: stream.client,
        timing: { debounceMs: 0, maxWaitMs: 0 },
      });
      await opened.promise;
      const draftId = await publishChatDraft(log);
      const client = fakeClient(log);
      const press = () =>
        deleteComposerDraftRow(
          {
            ...ADDRESS,
            draftId,
            ownerHostId: HOST_ID,
            foreign: false,
            deleteWitness: listedChatRow(ADDRESS, HOST_ID).deleteWitness,
          },
          client as never,
        );
      const hold = Promise.withResolvers<void>();
      log.checkedHold = hold;
      const released = observeHostSettlement(draftId);
      expect((await press()).deleted).toBe(true);
      await log.checkedReceived.promise;
      const outcome = session.deleteOnHostOutcome(draftId, null);
      const first = log.rows[0];
      if (first.kind !== "chat-composer") throw new Error("Missing own draft");
      const next = {
        ...first,
        revision: first.revision + 1,
        portable: { ...first.portable, content: typed("other window") },
      };
      const frame = {
        hasBinaryPayload: false as const,
        draftId,
        revision: next.revision,
        storeSeq: next.revision,
      };
      if (change === "delete") {
        log.rows = [];
        log.tombstones = [{ draftId, revision: next.revision }];
        stream.emitFrame({ ...frame, kind: "delete" });
      } else {
        log.rows = [next];
        stream.emitFrame({ ...frame, kind: "upsert", draft: next });
      }
      await withAccountStorageLock(() => undefined);
      expect(readComposerDraftSnapshot(ADDRESS).draftId).toBeNull();
      if (typing) {
        useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("new local edit"), null);
        await withAccountStorageLock(() => undefined);
      }
      hold.resolve();
      expect(await outcome).toBe("failed");
      await released;
      await withAccountStorageLock(() => undefined);
      if (typing) {
        const local = readComposerDraftSnapshot(ADDRESS);
        expect(local.content).toEqual(typed("new local edit"));
        expect(local.draftId).not.toBe(draftId);
        expect(log.checked).toHaveLength(1);
      } else if (change === "delete") {
        expect(log.checked).toHaveLength(1);
        expect(readComposerDraftSnapshot(ADDRESS).draftId).toBeNull();
        await useComposerDraftStore.persist.rehydrate();
        expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
          EMPTY_COMPOSER_DRAFT.content,
        );
      } else {
        const row = readComposerDraftSnapshot(ADDRESS);
        expect(row.content).toEqual(next.portable.content);
        expect(row.hostRevision).toBe(next.revision);
        const done = observeHostSettlement(draftId);
        expect((await press()).deleted).toBe(true);
        await done;
        expect(log.checked.map((c) => c.expectedRevision)).toEqual([
          first.revision,
          next.revision,
        ]);
        expect(log.rows).toEqual([]);
      }
      expect(log.deletes).toEqual([]);
    },
  );

  it.each([
    { prior: 1, typing: false, interrupted: false, identical: false },
    { prior: 9, typing: false, interrupted: false, identical: false },
    { prior: 9, typing: true, interrupted: false, identical: false },
    { prior: 9, typing: false, interrupted: true, identical: false },
    { prior: 9, typing: false, interrupted: true, identical: true },
  ])(
    "releases a checked selection after a verified store replacement from revision $prior to 1, typing $typing, interrupted $interrupted, identical $identical",
    async ({ prior, typing, interrupted, identical }) => {
      const log = emptyLog();
      log.upsertRevision = prior;
      const session = mountSession(log);
      const draftId = await publishChatDraft(log);
      // Drop the publisher's reference, keeping just the session under test.
      releaseDraftMirrorSession(HOST_ID);
      const result = vi.spyOn(session, "deleteOnHostOutcome");
      onTestFinished(() => {
        result.mockRestore();
      });
      log.checkedStatus = "unavailable";
      const press = await deleteComposerDraftRow(
        {
          ...ADDRESS,
          draftId,
          ownerHostId: HOST_ID,
          foreign: false,
          deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
        },
        fakeClient(log) as never,
      );
      expect(press.deleted).toBe(true);
      await log.checkedReceived.promise;
      const call = result.mock.results.at(0);
      if (call?.type !== "return") throw new Error("Missing checked delivery");
      expect(await call.value).toBe("failed");
      const row = log.rows[0];
      if (row.kind !== "chat-composer") throw new Error("Missing own row");
      expect(row.revision).toBe(prior);
      if (typing) {
        useComposerDraftStore
          .getState()
          .setSnapshot(ADDRESS, typed("new typing"), null);
        await withAccountStorageLock(() => undefined);
      }
      log.rows = [
        {
          ...row,
          revision: 1,
          portable: { ...row.portable, content: typed("replacement store") },
        },
      ];
      const stale = log.rows;
      log.storeId = crypto.randomUUID();
      if (interrupted) log.interruptListAfterRelease = draftId;
      await session.refresh();
      if (interrupted) {
        expect(log.interruptListAfterRelease).toBeNull();
        if (identical) log.rows = [row];
        await useComposerDraftStore.persist.rehydrate();
        await session.refresh();
        expect(listedChatRow(ADDRESS, HOST_ID).id).toBe(draftId);
      }
      await withAccountStorageLock(() => undefined);
      expect(log.checked).toHaveLength(1);
      expect(log.deletes).toEqual([]);
      expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
      const expected = identical
        ? row.portable.content
        : typed(typing ? "new typing" : "replacement store");
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(expected);
      await useComposerDraftStore.persist.rehydrate();
      if (!typing)
        expect(publishedDeleteWitness(HOST_ID, ADDRESS).expectedRevision).toBe(
          identical ? prior : 1,
        );
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(expected);
      if (interrupted) {
        // The new store can later publish the old text with the same
        // revision. A stale snapshot must not reuse the previous exception.
        if (!identical) {
          log.rows = [row];
          await session.refresh();
        }
        expect(publishedRow(ADDRESS, HOST_ID).hostRevision).toBe(prior);
        releaseDraftMirrorSession(HOST_ID);
        await useComposerDraftStore.persist.rehydrate();
        log.rows = stale;
        const restarted = mountSession(log);
        expect(restarted).not.toBe(session);
        await restarted.refresh();
        expect(publishedRow(ADDRESS, HOST_ID).hostRevision).toBe(prior);
        expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
          row.portable.content,
        );
      }
    },
  );

  it("releases the receipt when the host answers conflict", async () => {
    const draftId = await pressAnsweredAs("conflict");
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(false);
    expect(receiptRecords(draftId)).toEqual({ listed: 0, idOnly: 0 });
  });

  it("holds the receipt when the host answers unavailable, and a reload still sees it", async () => {
    const draftId = await pressAnsweredAs("unavailable");
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(true);
    expect(receiptRecords(draftId)).toEqual({ listed: 1, idOnly: 0 });
    // Only the new client projects the reserved record back into its pending set.
    await useComposerDraftStore.persist.rehydrate();
    expect(composerSubmittedDraftDeleteIsPending(draftId)).toBe(true);
    expect(receiptRecords(draftId)).toEqual({ listed: 1, idOnly: 0 });
  });
});

describe("deleted chat drafts and the shared address row", () => {
  it.each([true, false])(
    "refuses Undo across a peer save and later submit with Web Locks %s",
    async (locks) => {
      const log = emptyLog();
      const draftId = await publishChatDraft(log);
      if (!locks) {
        Reflect.deleteProperty(navigator, "locks");
        installFreshIndexedDb();
      }
      const { rowKey, bytes } = siblingComposerEdit(ADDRESS, draftId);
      const settled = observeHostSettlement(draftId);
      const result = await deleteComposerDraftRow(
        {
          ...ADDRESS,
          draftId,
          ownerHostId: HOST_ID,
          foreign: false,
          deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
        },
        fakeClient(log) as never,
      );
      if (!result.deleted || !result.undo) throw new Error("Missing Undo");
      await settled;
      localStorage.setItem(rowKey, bytes);
      expect(await result.undo(currentWritePress())).toBe(false);
      await useComposerDraftStore.persist.rehydrate();
      const peer = readComposerDraftSnapshot(ADDRESS);
      expect(peer.content).toEqual(typed("sibling edit"));
      if (!peer.draftId || peer.draftId === draftId)
        throw new Error("Missing successor");
      useComposerDraftStore
        .getState()
        .fenceAndDetachSubmittedDraft(ADDRESS, peer.draftId, {
          clearAndRetire: HOST_ID,
        });
      await withAccountStorageLock(() => undefined);
      await useComposerDraftStore.persist.rehydrate();
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
        EMPTY_COMPOSER_DRAFT.content,
      );
      expect(log.upserts).toHaveLength(1);
    },
  );

  it.each([false, true])(
    "keeps an in-flight receipt when another chat rehydrates (retract %s)",
    async (retract) => {
      const log = emptyLog();
      const draftId = await publishChatDraft(log);
      const store = useComposerDraftStore.getState();
      const other = { ...ADDRESS, chatId: "other" };
      store.setSnapshot(other, typed("unrelated"), null);
      store.fenceAndDetachSubmittedDraft(ADDRESS, draftId, {
        hostId: HOST_ID,
        retract,
      });
      await withAccountStorageLock(() => undefined);
      const otherId = readComposerDraftSnapshot(other).draftId;
      if (!otherId) throw new Error("Missing other draft");
      const { rowKey, bytes } = siblingComposerEdit(other, otherId);
      const prior =
        useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId];
      expect(prior).toMatchObject({ hostId: HOST_ID, retract });
      localStorage.setItem(rowKey, bytes);
      await useComposerDraftStore.persist.rehydrate();
      expect(readComposerDraftSnapshot(other).content).toEqual(
        typed("sibling edit"),
      );
      expect(
        useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId],
      ).toBe(prior);
    },
  );

  it("leaves a replacement receipt untouched when a legacy retract settles before refresh", async () => {
    const owner = "user-1";
    const draftId = "replaced";
    const field = "pendingSubmittedDraftDeletes";
    const key = stampDraftKey(owner, draftId);
    const slot = phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, field, key);
    const legacy = { hostId: HOST_ID, retract: true };
    const saved = (receipt: object) =>
      JSON.stringify({ state: { [field]: { [key]: receipt } } });
    localStorage.setItem(slot, saved(legacy));
    await useComposerDraftStore.persist.rehydrate();
    const held = useComposerDraftStore.getState();
    expect(held.pendingSubmittedDraftDeletes[draftId]).toEqual(legacy);
    const replacement = { ...legacy, receiptId: crypto.randomUUID() };
    localStorage.setItem(slot, saved(replacement));
    held.completeSubmittedDraftDelete(draftId);
    await withAccountStorageLock(() => undefined);
    expect(localStorage.getItem(slot)).toBe(saved(replacement));
    await useComposerDraftStore.persist.rehydrate();
    expect(
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId],
    ).toEqual(replacement);
  });

  it("syncs a restored composer's fresh identity from a held ACK without overwriting a peer's saved row", async () => {
    const log = emptyLog();
    const draftId = await publishChatDraft(log);
    releaseDraftMirrorSession(HOST_ID);
    const hostSettled = observeHostSettlement(draftId);
    const outcome = await deleteComposerDraftRow(
      {
        ...ADDRESS,
        draftId,
        ownerHostId: HOST_ID,
        foreign: false,
        deleteWitness: publishedDeleteWitness(HOST_ID, ADDRESS),
      },
      fakeClient(log) as never,
    );
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    await hostSettled;
    const session = mountSession(log);
    bindComposerDraftHost(ADDRESS, HOST_ID);
    const hold = {
      reached: Promise.withResolvers<void>(),
      release: Promise.withResolvers<void>(),
    };
    log.upsertHold = hold;
    const undone = outcome.undo(currentWritePress());
    const restored = readComposerDraftSnapshot(ADDRESS).draftId;
    if (restored === null || restored === draftId)
      throw new Error("Missing fresh Undo");
    const acknowledged = session.flush([restored]);
    await hold.reached.promise;

    // The shared slot still contains the original. An older writer saves at
    // the final address or recovery write, after the ACK's last read.
    const { rowKey, bytes, undoKey } = siblingComposerEdit(ADDRESS, draftId);
    const write = localStorage.setItem.bind(localStorage);
    const writeSession = sessionStorage.setItem.bind(sessionStorage);
    let saved = false;
    let synced = false;
    const unsubscribe = useComposerDraftStore.subscribe(({ drafts }) => {
      const next = drafts[chatDraftKey(ADDRESS)];
      if (
        next?.draftId === restored &&
        next.ownerHostId === HOST_ID &&
        next.hostRevision === 1
      )
        synced = true;
    });
    const storage = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (
          !saved &&
          this === localStorage &&
          (key === rowKey || key === undoKey)
        ) {
          saved = true;
          write(rowKey, bytes);
        }
        if (this === sessionStorage) return writeSession(key, value);
        write(key, value);
      });
    try {
      hold.release.resolve();
      await acknowledged;
      await undone;
      await withAccountStorageLock(() => undefined);
    } finally {
      storage.mockRestore();
      unsubscribe();
      unbindComposerDraftHost(ADDRESS, HOST_ID);
    }
    expect(
      log.upserts.filter((write) => write.draftId === restored),
    ).toHaveLength(1);
    expect(synced).toBe(true);
    expect(saved).toBe(true);
    expect(localStorage.getItem(rowKey)).toBe(bytes);
    await useComposerDraftStore.persist.rehydrate();
    const peer = readComposerDraftSnapshot(ADDRESS);
    expect(peer.draftId).not.toBeNull();
    expect(peer.draftId).not.toBe(draftId);
    expect(peer.content).toEqual(typed("sibling edit"));
    expect(log.deletes).toEqual([]);
  });

  it("rejects the same replica after its retract settled, in memory and after rehydrate, then takes a higher revision", async () => {
    const log = emptyLog();
    const draftId = "replica-draft";
    seedReplicaRow(ADDRESS, draftId, 4, OTHER_HOST_ID);
    await withAccountStorageLock(() => undefined);
    const hostSettled = observeHostSettlement(draftId);
    expect(
      await deleteComposerDraftRow(
        {
          ...ADDRESS,
          draftId,
          ownerHostId: OTHER_HOST_ID,
          foreign: true,
        },
        fakeClient(log) as never,
      ),
    ).toEqual({ deleted: true, undo: null });
    await hostSettled;
    expect(log.retracts).toEqual([draftId]);
    const row = () => readComposerDraftSnapshot(ADDRESS);
    expect(row().draftId).toBeNull();

    // The same revision, delivered again by its host's listing.
    await listDraftsOnHost(
      [replicaDocument(draftId, 4, ADDRESS, OTHER_HOST_ID)],
      [],
      OTHER_HOST_ID,
    );
    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(EMPTY_COMPOSER_DRAFT.content);
    releaseDraftMirrorSession(OTHER_HOST_ID);
    await useComposerDraftStore.persist.rehydrate();
    await listDraftsOnHost(
      [replicaDocument(draftId, 4, ADDRESS, OTHER_HOST_ID)],
      [],
      OTHER_HOST_ID,
    );
    expect(row().draftId).toBeNull();
    expect(row().content).toEqual(EMPTY_COMPOSER_DRAFT.content);

    // A genuinely higher revision is a new document and installs.
    releaseDraftMirrorSession(OTHER_HOST_ID);
    await listDraftsOnHost(
      [replicaDocument(draftId, 5, ADDRESS, OTHER_HOST_ID)],
      [],
      OTHER_HOST_ID,
    );
    expect(row()).toMatchObject({
      draftId,
      origin: "replica",
      ownerHostId: OTHER_HOST_ID,
      hostRevision: 5,
    });
  });
});

interface DeletedFileDraft {
  readonly outcome: DraftRowDeleteOutcome;
  /** The files the draft of this kind names now. */
  readonly named: () => ReadonlyArray<string>;
  readonly drop: () => void;
}

const FILE_DRAFTS: ReadonlyArray<{
  readonly kind: string;
  readonly remove: (content: JsonContent) => Promise<DeletedFileDraft>;
}> = [
  {
    kind: "landing",
    remove: (content) => {
      const store = useLandingDraftStore.getState();
      const id = store.createDraft(null);
      useLandingDraftStore.getState().setDraftContent(id, content, null);
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      if (draft === undefined) throw new Error("expected a draft");
      return Promise.resolve({
        outcome: deleteLandingDraftRow(draft, null, null),
        named: () =>
          useLandingDraftStore
            .getState()
            .drafts.flatMap((entry) => fileHashesFromContent(entry.content)),
        drop: () => useLandingDraftStore.setState({ drafts: [] }),
      });
    },
  },
  {
    kind: "chat",
    remove: async (content) => {
      useComposerDraftStore.getState().setSnapshot(ADDRESS, content, null);
      const draftId = readComposerDraftSnapshot(ADDRESS).draftId;
      if (draftId === null) throw new Error("expected a draft id");
      return {
        outcome: await deleteComposerDraftRow(
          { ...ADDRESS, draftId, ownerHostId: null, foreign: false },
          null,
        ),
        named: () =>
          fileHashesFromContent(readComposerDraftSnapshot(ADDRESS).content),
        drop: () => useComposerDraftStore.setState({ drafts: {} }),
      };
    },
  },
  {
    kind: "new-chat",
    remove: (content) => {
      useNewConversationModalStore.getState().setContent(EPIC_ID, content);
      const patch = () =>
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
      const draftId = patch()?.draftId ?? null;
      if (draftId === null) throw new Error("expected a draft id");
      return Promise.resolve({
        outcome: deleteNewChatDraftRow(
          { epicId: EPIC_ID, draftId, ownerHostId: null },
          null,
          currentWritePress(),
        ),
        named: () => {
          const restored = patch()?.content ?? null;
          return restored === null ? [] : fileHashesFromContent(restored);
        },
        drop: () =>
          useNewConversationModalStore.setState({ draftPatchesByEpicId: {} }),
      });
    },
  },
];

describe("a deleted draft's attached file", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    markLandingDraftsReady();
  });

  it.each(FILE_DRAFTS)(
    "is kept while Undo of a $kind draft is offered, and after it is used",
    async ({ remove }) => {
      const file = await keptFile();
      const deleted = await remove(file.content);
      file.end();
      const { outcome } = deleted;
      if (!outcome.deleted || outcome.undo === null) {
        throw new Error("expected an undoable delete");
      }

      expect(await keptBySweep(file.hash)).toBe(true);
      expect(await outcome.undo(currentWritePress())).toBe(true);
      expect(deleted.named()).toEqual([file.hash]);
      expect(await keptBySweep(file.hash)).toBe(true);

      // Back in the draft, the file is the draft's to keep and nothing else's.
      deleted.drop();
      expect(await keptBySweep(file.hash)).toBe(false);
    },
  );

  it.each(FILE_DRAFTS)(
    "goes once the offer to undo a $kind draft's delete expires",
    async ({ remove }) => {
      const file = await keptFile();
      const { outcome } = await remove(file.content);
      file.end();
      if (!outcome.deleted || outcome.expireUndo === undefined) {
        throw new Error("expected an Undo that expires");
      }

      expect(await keptBySweep(file.hash)).toBe(true);
      outcome.expireUndo();
      expect(await keptBySweep(file.hash)).toBe(false);
    },
  );

  it("is not held by a delete that deletes nothing", async () => {
    const file = await keptFile();
    useComposerDraftStore.getState().setSnapshot(ADDRESS, file.content, null);
    file.end();
    const draftId = readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftId === null) throw new Error("expected a draft id");

    // A browser refuses a hosted row listed without its delete witness.
    const outcome = await deleteComposerDraftRow(
      { ...ADDRESS, draftId, ownerHostId: HOST_ID, foreign: false },
      null,
    );

    expect(outcome).toEqual({ deleted: false });
    expect(await keptBySweep(file.hash)).toBe(true);
    useComposerDraftStore.setState({ drafts: {} });
    expect(await keptBySweep(file.hash)).toBe(false);
  });

  it("releases held files when deleting a chat draft throws", async () => {
    const file = await keptFile();
    useComposerDraftStore.getState().setSnapshot(ADDRESS, file.content, null);
    file.end();
    const draftId = readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftId === null) throw new Error("expected a draft id");

    await expect(
      deleteComposerDraftRow(
        {
          ...ADDRESS,
          draftId,
          ownerHostId: HOST_ID,
          foreign: false,
          deleteWitness: {
            verify: () => Promise.reject(new Error("delete failed")),
          },
        },
        null,
      ),
    ).rejects.toThrow("delete failed");

    useComposerDraftStore.setState({ drafts: {} });
    expect(await keptBySweep(file.hash)).toBe(false);
  });

  it("releases held files when deleting a chat draft has no Undo to offer", async () => {
    const file = await keptFile();
    useComposerDraftStore.getState().setSnapshot(ADDRESS, file.content, null);
    file.end();
    const draftId = readComposerDraftSnapshot(ADDRESS).draftId;
    if (draftId === null) throw new Error("expected a draft id");

    const outcome = await deleteComposerDraftRow(
      { ...ADDRESS, draftId, ownerHostId: null, foreign: true },
      null,
    );

    expect(outcome).toEqual({ deleted: true, undo: null });
    expect(await keptBySweep(file.hash)).toBe(false);
  });
});
