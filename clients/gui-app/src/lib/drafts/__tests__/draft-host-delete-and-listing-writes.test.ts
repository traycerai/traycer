import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
  submitComposerDraft,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDocument,
  listDrafts,
  seedComposerRow,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { STORE_KEYS, persistKey } from "@/lib/persist/keys";
import {
  applyComposerHostDocument,
  composerDraftRememberSynced,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

const HOST_ID = "host-delete";
const ADDRESS = { epicId: "epic-delete", chatId: "chat-delete" };
const KEY = chatDraftKey(ADDRESS);
const COMPOSER_KEY = persistKey(STORE_KEYS.composerDraftByTask);

function writesTo(
  setItem: { readonly mock: { readonly calls: ReadonlyArray<unknown[]> } },
  key: string,
): number {
  return setItem.mock.calls.filter((call) => call[0] === key).length;
}

interface HostLog {
  readonly upserts: DraftWrite[];
  deleteFailures: number;
}

/** A host that keeps no rows: it lists nothing, echoes upserts, and deletes. */
function mountHost(log: HostLog) {
  const subscribed = Promise.withResolvers<void>();
  const session = acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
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
          return Promise.resolve({ draft: document });
        }
        if (method === "drafts.delete") {
          if (log.deleteFailures > 0) {
            log.deleteFailures -= 1;
            return Promise.reject(new Error("offline"));
          }
          return Promise.resolve({ deleted: true });
        }
        return Promise.reject(new Error(`unexpected ${String(method)}`));
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => {
      subscribed.resolve();
    }),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return { session, subscribed: subscribed.promise };
}

function readRow() {
  return useComposerDraftStore.getState().drafts[KEY];
}

/** A composer row typed here, bound to the host and acknowledged by it. */
async function syncedRow(log: HostLog) {
  bindComposerDraftHost(ADDRESS, HOST_ID);
  useComposerDraftStore.getState().setSnapshot(ADDRESS, typed("hello"), null);
  const draftId = readRow()?.draftId;
  if (draftId === null || draftId === undefined)
    throw new Error("the composer minted no draft id");
  const { session, subscribed } = mountHost(log);
  await subscribed;
  await session.flush([draftId]);
  expect(log.upserts.map((write) => write.draftId)).toEqual([draftId]);
  return { session, draftId };
}

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  vi.restoreAllMocks();
});

describe("a host delete landing on a synced composer row", () => {
  it("is not applied again by a second listing of the same tombstone", async () => {
    const log: HostLog = { upserts: [], deleteFailures: 0 };
    const { draftId } = await syncedRow(log);

    await listDrafts([], [draftId]);
    const cleared = readRow();
    expect(cleared?.draftId).toBeNull();
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts([], [draftId]);

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(0);
    expect(readRow()).toBe(cleared);
  });

  it("mints a new draft id for the next edit, and the upsert carries it", async () => {
    const log: HostLog = { upserts: [], deleteFailures: 0 };
    const { session, draftId } = await syncedRow(log);
    await listDrafts([], [draftId]);
    const upsertsBefore = log.upserts.length;

    useComposerDraftStore.getState().setSnapshot(ADDRESS, typed("again"), null);
    const nextId = readRow()?.draftId;
    if (nextId === null || nextId === undefined)
      throw new Error("the next edit minted no draft id");
    await session.flush([nextId]);

    expect(nextId).not.toBe(draftId);
    expect(
      log.upserts.slice(upsertsBefore).map((write) => write.draftId),
    ).toEqual([nextId]);
  });

  it("never collects the deleted id for upload after a caret move in the cleared composer", async () => {
    const log: HostLog = { upserts: [], deleteFailures: 0 };
    const { draftId } = await syncedRow(log);
    await listDrafts([], [draftId]);

    // The composer's tab is on the host the row is bound to, as when it is open.
    useComposerDraftStore
      .getState()
      .setSelection(ADDRESS, { from: 3, to: 3 }, HOST_ID);

    expect(
      collectDraftMirrorDirtyWrites(HOST_ID).map(
        (entry) => entry.write.draftId,
      ),
    ).not.toContain(draftId);
  });

  it("is never collected for upload after the cleared row is saved and loaded again", async () => {
    const log: HostLog = { upserts: [], deleteFailures: 0 };
    const { draftId } = await syncedRow(log);
    // A second chat with an unsent edit: what the collector returns after the
    // load is that row alone.
    const other = { epicId: "epic-delete", chatId: "chat-other" };
    bindComposerDraftHost(other, HOST_ID);
    useComposerDraftStore.getState().setSnapshot(other, typed("unsent"), null);
    const otherId =
      useComposerDraftStore.getState().drafts[chatDraftKey(other)]?.draftId;
    await listDrafts([], [draftId]);
    const saved = window.localStorage.getItem(COMPOSER_KEY);
    if (saved === null) throw new Error("the store persisted nothing");
    useComposerDraftStore.setState({ drafts: {} });
    window.localStorage.setItem(COMPOSER_KEY, saved);

    await useComposerDraftStore.persist.rehydrate();

    expect(readRow()?.draftId).toBeNull();
    expect(
      collectDraftMirrorDirtyWrites(HOST_ID).map(
        (entry) => entry.write.draftId,
      ),
    ).toEqual([otherId]);
  });

  it("leaves a submit in flight as it was: the tombstone completes the pending delete only", async () => {
    const log: HostLog = { upserts: [], deleteFailures: 1 };
    const { draftId } = await syncedRow(log);
    await submitComposerDraft(ADDRESS);
    expect(
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId],
    ).toEqual({ hostId: HOST_ID, retract: false });
    const row = readRow();
    expect(row?.draftId).not.toBe(draftId);

    await listDrafts([], [draftId]);

    expect(
      useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId],
    ).toBeUndefined();
    expect(readRow()).toBe(row);
  });
});

describe("a listing of several live composer rows", () => {
  const COUNT = 5;
  const rowIds = Array.from({ length: COUNT }, (_, n) => `live-${String(n)}`);
  const address = (n: number) => ({
    epicId: "epic-live",
    chatId: `chat-live-${String(n)}`,
  });
  const documents = () =>
    rowIds.map((id, n) => composerDocument(id, 2, address(n)));
  const seed = () => {
    rowIds.forEach((id, n) => {
      seedComposerRow(address(n), id, 1);
    });
    // The acknowledgement is what clears this pointer, so it tells the two
    // writes of a listing apart.
    useComposerDraftStore.setState((state) => ({
      drafts: Object.fromEntries(
        Object.entries(state.drafts).map(([key, row], n) => [
          key,
          row === undefined
            ? row
            : { ...row, supersedes: `prior-${String(n)}` },
        ]),
      ),
    }));
  };

  it("writes the composer store twice: the installs, then the acknowledgements", async () => {
    seed();
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts(documents(), []);

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(2);
  });

  it("saves the record that applying the rows one at a time saves", async () => {
    seed();
    const seeded = useComposerDraftStore.getState().drafts;

    await listDrafts(documents(), []);
    const batched = window.localStorage.getItem(COMPOSER_KEY);

    useComposerDraftStore.setState({ drafts: seeded });
    for (const document of documents()) {
      applyComposerHostDocument(document);
      composerDraftRememberSynced(
        document.draftId,
        document.revision,
        Number.POSITIVE_INFINITY,
        document.ownerHostId,
      );
    }

    expect(batched).not.toBeNull();
    expect(window.localStorage.getItem(COMPOSER_KEY)).toBe(batched);
  });

  it("shows a reader every row installed, then every row acknowledged", async () => {
    seed();
    const observed: Array<
      ReadonlyArray<{ readonly content: unknown; readonly supersedes: unknown }>
    > = [];
    const unsubscribe = useComposerDraftStore.subscribe((state) => {
      observed.push(
        rowIds.map((_, n) => ({
          content: state.drafts[chatDraftKey(address(n))]?.content,
          supersedes: state.drafts[chatDraftKey(address(n))]?.supersedes,
        })),
      );
    });

    await listDrafts(documents(), []);
    unsubscribe();

    expect(observed).toEqual([
      rowIds.map((_, n) => ({
        content: typed("listed"),
        supersedes: `prior-${String(n)}`,
      })),
      rowIds.map(() => ({ content: typed("listed"), supersedes: null })),
    ]);
  });
});
