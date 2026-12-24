import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  applyIncomingDraftDocument,
  LANDING_APPLY_WINDOW_MS,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  listDraftsOnHost,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { useAuthStore } from "@/stores/auth/auth-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import { watchLandingDraftOpen } from "@/stores/home/landing-draft-owner-watch";
import {
  applyLandingHostDocuments,
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { browserLandingDraftKey } from "@/stores/home/__tests__/browser-draft-storage.fixture";

const HOST_ID = "host-held-batch";
const DRAFT_ID = "draft-held-batch";

const document: Extract<DraftDocument, { readonly kind: "landing" }> = {
  draftId: DRAFT_ID,
  kind: "landing",
  target: { epicId: null, chatId: null, blockId: null },
  revision: 3,
  lastTouchedAt: 1,
  workspace: null,
  supersedes: null,
  ownerHostId: HOST_ID,
  origin: "own",
  adoption: { state: "adopted", hostId: HOST_ID },
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
  portable: {
    content: EMPTY_LANDING_DRAFT_CONTENT,
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

const EMPTY_VIEW: LandingSendsView = {
  coverage: "complete",
  retiredDraftIds: [],
  deliveryRevision: 0,
  deliveries: [],
};

/** Main's landing sends, with a pre-upgrade delivery that has no delete route. */
function installMain(): {
  readonly deliver: () => void;
  readonly loseNextCheck: (draftId: string) => void;
  readonly resolvedTargets: () => readonly LandingSendsRequest[];
} {
  let delivered = false;
  let loseCheck: string | null = null;
  let view = EMPTY_VIEW;
  let listener: ((next: LandingSendsView) => void) | null = null;
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    switch (request.kind) {
      case "retirement-view":
        return {
          kind: "retirement-view",
          deliveries: view,
          snapshot: { revision: 1, retiredIds: delivered ? [DRAFT_ID] : [] },
        };
      case "check-drafts":
        return {
          kind: "drafts-checked",
          allowedIds: request.draftIds.filter(
            (id) => !delivered || id !== DRAFT_ID,
          ),
        };
      case "check-draft":
        if (request.draftId === loseCheck) {
          loseCheck = null;
          return { kind: "unavailable", reason: "reply lost" };
        }
        return { kind: "draft-checked", delivered };
      case "list":
        return { kind: "listed", view };
      case "resolve-delete-target":
        return { kind: "delete-target-resolved", view };
      default:
        return { kind: "unavailable", reason: "fixture" };
    }
  });
  installDesktopLandingSends({
    call,
    onChange: (next) => {
      listener = next;
      return { dispose: () => undefined };
    },
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  return {
    loseNextCheck: (id) => {
      loseCheck = id;
    },
    deliver: () => {
      delivered = true;
      view = {
        ...EMPTY_VIEW,
        deliveryRevision: 1,
        deliveries: [
          { draftId: DRAFT_ID, revision: 3, deleteTarget: null, final: false },
        ],
      };
      listener?.(view);
    },
    resolvedTargets: () =>
      call.mock.calls
        .map(([request]) => request)
        .filter((request) => request.kind === "resolve-delete-target"),
  };
}

function signInAs(userId: string): void {
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
}

beforeEach(() => {
  installFreshIndexedDb();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  signInAs("account-a");
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState({ contextMetadata: null });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
});

it.each([
  { switchedTo: null, expected: [{ accountId: "account-a" }] },
  { switchedTo: "account-b", expected: [] },
])(
  "binds a delivery heard during a held batch to the apply's account only (switched to $switchedTo)",
  async ({ switchedTo, expected }) => {
    const main = installMain();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const applied = applyIncomingDraftDocument(document).then(() => {
      settled = true;
    });
    // Past its reads, the document waits for the batch's timer.
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    main.deliver();
    if (switchedTo !== null) signInAs(switchedTo);
    await vi.advanceTimersByTimeAsync(16);
    await applied;

    expect(main.resolvedTargets()).toEqual(
      expected.map(({ accountId }) => ({
        kind: "resolve-delete-target",
        draftId: DRAFT_ID,
        hostId: HOST_ID,
        accountId,
      })),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === DRAFT_ID),
    ).toBe(false);
  },
);

it("writes a landing turn once and preserves sequential order and last-write wins", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const documents = [
    { ...document, draftId: "batch-first", lastTouchedAt: 1 },
    { ...document, draftId: "batch-same", revision: 1, lastTouchedAt: 2 },
    {
      ...document,
      draftId: "batch-same",
      revision: 2,
      lastTouchedAt: 3,
    },
    { ...document, draftId: "batch-last", lastTouchedAt: 4 },
  ];

  for (const row of documents)
    applyLandingHostDocument(row, row.portable.content);
  const sequential = useLandingDraftStore.getState();
  const expected = {
    ids: sequential.drafts.map((draft) => draft.id),
    revisions: sequential.drafts.map((draft) => draft.hostRevision),
    activeDraftId: sequential.activeDraftId,
    resumeDraftId: sequential.resumeDraftId,
  };

  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    resumeDraftId: null,
  });
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
  let notifications = 0;
  const unsubscribe = useLandingDraftStore.subscribe(() => {
    notifications += 1;
  });
  onTestFinished(unsubscribe);
  const applies = documents.map((row) => applyIncomingDraftDocument(row));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(16);
  await Promise.all(applies);

  const actual = useLandingDraftStore.getState();
  expect(actual.drafts.map((draft) => draft.id)).toEqual(expected.ids);
  // The batch lands in one store write on desktop.
  expect(notifications).toBe(1);
  expect({
    ids: actual.drafts.map((draft) => draft.id),
    revisions: actual.drafts.map((draft) => draft.hostRevision),
    activeDraftId: actual.activeDraftId,
    resumeDraftId: actual.resumeDraftId,
  }).toEqual(expected);
  expect(
    actual.drafts.find((draft) => draft.id === "batch-same")?.hostRevision,
  ).toBe(2);
});

it("writes rows around a dirty merge and keeps local content with host placement", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const localContent = typed("local edit");
  const hostContent = typed("host copy");
  applyLandingHostDocument(
    {
      ...document,
      draftId: "dirty-middle",
      portable: { ...document.portable, content: hostContent },
    },
    hostContent,
  );
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) =>
      draft.id === "dirty-middle"
        ? {
            ...draft,
            content: localContent,
            generation: draft.syncedGeneration + 1,
          }
        : draft,
    ),
  }));
  const documents: DraftDocument[] = [
    { ...document, draftId: "before-dirty" },
    {
      ...document,
      draftId: "dirty-middle",
      revision: 4,
      lastTouchedAt: 40,
      adoption: { state: "adopted", hostId: "new-placement-host" },
      portable: { ...document.portable, content: hostContent },
    },
    { ...document, draftId: "after-dirty" },
  ];
  const applies = documents.map((row) => applyIncomingDraftDocument(row));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(16);
  await Promise.all(applies);

  const rows = useLandingDraftStore.getState().drafts;
  expect(rows.map((draft) => draft.id)).toEqual([
    "dirty-middle",
    "before-dirty",
    "after-dirty",
  ]);
  expect(rows.find((draft) => draft.id === "dirty-middle")).toMatchObject({
    content: localContent,
    lastTouchedAt: 1,
    adoption: { state: "adopted", hostId: "new-placement-host" },
    hostRevision: 4,
  });
});

it("refuses an older document without interrupting the other rows in its turn", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const current = { ...document, draftId: "revision-fenced", revision: 3 };
  applyLandingHostDocument(current, current.portable.content);
  const older = { ...current, revision: 2, lastTouchedAt: 0 };
  const documents = [
    { ...document, draftId: "revision-before" },
    older,
    { ...document, draftId: "revision-after" },
  ];
  const applies = documents.map((row) => applyIncomingDraftDocument(row));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(16);
  await Promise.all(applies);

  expect(applyLandingHostDocuments([older])).toEqual([{ taken: false }]);
  expect(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  ).toEqual(["revision-fenced", "revision-before", "revision-after"]);
  expect(
    useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "revision-fenced")?.hostRevision,
  ).toBe(3);
});

it("abandons the old turn on reset and gives the next turn its own window", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const halfTurn = LANDING_APPLY_WINDOW_MS / 2;
  const abandoned = applyIncomingDraftDocument(document);
  await vi.advanceTimersByTimeAsync(halfTurn);
  const oldTurn = settleLandingAppliesForTests();
  resetDraftMirrorCoordinatorForTests();
  await Promise.all([oldTurn, abandoned]);

  const next = applyIncomingDraftDocument({
    ...document,
    draftId: "next-turn",
  });
  await vi.advanceTimersByTimeAsync(halfTurn);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  await vi.advanceTimersByTimeAsync(halfTurn);
  await next;
  expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
    "next-turn",
  ]);
});

it("publishes a draft's close to its stage owner before a same-turn reopen", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  applyLandingHostDocument(document, document.portable.content);
  useLandingDraftStore.getState().openDraft(document.draftId);
  const onGone = vi.fn();
  onTestFinished(watchLandingDraftOpen(document.draftId)(onGone));
  expect(onGone).not.toHaveBeenCalled();

  const closed = applyIncomingDraftDocument({
    ...document,
    revision: 4,
    portable: { ...document.portable, closed: true },
  });
  const reopened = applyIncomingDraftDocument({ ...document, revision: 5 });
  await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS);
  await Promise.all([closed, reopened]);

  // The watcher calls on every closed-here store update; a host reopen does not open this device's tab.
  expect(onGone).toHaveBeenCalledTimes(2);
  expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
    closed: false,
    closedOnThisDevice: true,
    hostRevision: 5,
  });
});

it("rejects a failed dirty merge without rejecting or skipping its neighbours", async () => {
  installMain();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  applyLandingHostDocument(document, document.portable.content);
  useLandingDraftStore.setState((state) => ({
    drafts: state.drafts.map((draft) => ({ ...draft, generation: 1 })),
  }));

  const failure = new DOMException("Quota exceeded", "QuotaExceededError");
  const setItem = Storage.prototype.setItem.bind(window.localStorage);
  let failed = false;
  const draftStorageKey = browserLandingDraftKey();
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((key, value) => {
      if (
        !failed &&
        key === draftStorageKey &&
        value.includes("quota-test-host")
      ) {
        failed = true;
        throw failure;
      }
      setItem(key, value);
    });
  onTestFinished(() => storage.mockRestore());

  const results = Promise.allSettled([
    applyIncomingDraftDocument({ ...document, draftId: "quota-before" }),
    applyIncomingDraftDocument({
      ...document,
      revision: 4,
      adoption: { state: "adopted", hostId: "quota-test-host" },
    }),
    applyIncomingDraftDocument({ ...document, draftId: "quota-after" }),
  ]);
  await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS);

  expect(await results).toEqual([
    { status: "fulfilled", value: undefined },
    { status: "rejected", reason: failure },
    { status: "fulfilled", value: undefined },
  ]);
  expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
    document.draftId,
    "quota-before",
    "quota-after",
  ]);
});

it("does not acknowledge an unsent landing edit on a lost listing admission reply", async () => {
  const main = installMain();
  const local = typed("local change");
  const unsubscribe = useLandingDraftStore.subscribe(({ drafts }) => {
    if (!drafts.some((entry) => entry.id === DRAFT_ID)) return;
    unsubscribe();
    useLandingDraftStore.setState({
      drafts: drafts.map((entry) =>
        entry.id === DRAFT_ID
          ? {
              ...entry,
              content: local,
              generation: entry.syncedGeneration + 1,
              localContentGeneration: entry.syncedGeneration + 1,
            }
          : entry,
      ),
    });
    main.loseNextCheck(DRAFT_ID);
  });
  onTestFinished(unsubscribe);
  await listDraftsOnHost(
    [{ ...document, draftId: "listed-first" }, document],
    [],
    HOST_ID,
  );
  const row = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === DRAFT_ID);
  if (row === undefined) throw new Error("missing listed draft");
  expect(row.content).toEqual(local);
  expect(row.generation).toBeGreaterThan(row.syncedGeneration);
  expect(row.localContentGeneration).toBe(row.generation);
});
