/**
 * A New task pressed over an empty draft the mirror holds, on
 * the installed mobile app. Drives the real navigation controller, tab command
 * coordinator, landing draft store and draft runtime registry; only the
 * router's navigate promise is faked.
 */
import type { UseNavigateResult } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { setMobileApp } from "@/lib/mobile-app";
import {
  __resetTabNavigationControllerForTesting,
  activateTabIntent,
  navigateToTabIntent,
} from "@/lib/tab-navigation";
import {
  draftTabIntent,
  newDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { landingDraftKey } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDocument,
  applyLandingHostDocuments,
  collectLandingDirtyWrites,
  isOpenLandingDraft,
  resumableLandingDraftId,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { flattenLayoutRefs, tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { openIntroDraft } from "../intro-drafts";

const HOST = "host-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey("user-1");
const ADOPTED = "adopted-empty";

const PENDING_FILE = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: null,
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: 12,
            uploadState: "pending",
          },
        },
      ],
    },
  ],
};

const COMPLETE_FILE = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: "a".repeat(64),
            fileName: "notes.txt",
            mediaType: "text/plain",
            size: 12,
          },
        },
      ],
    },
  ],
};

const TYPED = {
  type: "doc" as const,
  content: [
    { type: "paragraph", content: [{ type: "text", text: "kept text" }] },
  ],
};

const navigate = (() =>
  new Promise<void>(() => undefined)) as UseNavigateResult<string>;

function hostDocument(
  id: string,
  revision: number,
  overrides: Partial<DraftDocument>,
): Extract<DraftDocument, { kind: "landing" }> {
  const base = landingDocument(id, revision, "");
  return {
    ...base,
    portable: { ...base.portable, content: EMPTY_LANDING_DRAFT_CONTENT },
    ...overrides,
  } as Extract<DraftDocument, { kind: "landing" }>;
}

function rows(): readonly LandingDraftTab[] {
  return useLandingDraftStore.getState().drafts;
}

function rowOf(id: string): LandingDraftTab | undefined {
  return rows().find((draft) => draft.id === id);
}

function openIds(): string[] {
  return rows()
    .filter(isOpenLandingDraft)
    .map(({ id }) => id);
}

function markedRows(): LandingDraftTab[] {
  return rows().filter((draft) => draft.intro !== undefined);
}

/** The synced draft is this device's open, active, resumed draft and its tab. */
function openAdoptedAsResume(
  document: Extract<DraftDocument, { kind: "landing" }>,
): void {
  expect(applyLandingHostDocuments([document])).toEqual([{ taken: true }]);
  const ref = { kind: "draft" as const, id: document.draftId };
  useLandingDraftStore.setState({
    activeDraftId: document.draftId,
    resumeDraftId: document.draftId,
  });
  const layout = {
    version: 2 as const,
    items: [{ kind: "tab" as const, id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    systemTabs: { history: null, settings: null },
  };
  useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
}

function press(): void {
  openIntroDraft(navigate, undefined);
}

function resetStores(): void {
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftRetirementsForTests();
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  window.localStorage.clear();
}

beforeEach(async () => {
  resetStores();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "" },
      { userId: "user-1", username: "U" },
      [],
    );
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
  setMobileApp(true);
});

afterEach(() => {
  setMobileApp(false);
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
  resetStores();
});

describe("New task over an empty synced draft on the mobile app", () => {
  it("marks a fresh draft, and the synced one is closed on this device", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));

    press();

    const marked = markedRows();
    expect(marked).toHaveLength(1);
    const fresh = marked.at(0);
    if (fresh === undefined) throw new Error("expected a marked draft");
    expect(fresh.id).not.toBe(ADOPTED);
    expect(fresh.intro?.kind).toBe("task");
    expect(rowOf(ADOPTED)?.intro).toBeUndefined();
    expect(rowOf(ADOPTED)?.closedOnThisDevice).toBe(true);
    expect(openIds()).toEqual([fresh.id]);
  });

  it("keeps the marker and the upload when the synced draft's document is replayed while it is held", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    press();
    const fresh = markedRows().at(0);
    if (fresh === undefined) throw new Error("expected a marked draft");
    const intro = fresh.intro;
    const adoptedBefore = rowOf(ADOPTED);
    const runtime = draftRuntimeRegistry.getOrHydrate(fresh.id);
    if (runtime === null) throw new Error("expected a runtime");

    const release = runtime.beginWork();
    runtime.setSnapshot(PENDING_FILE, null);
    expect(applyLandingHostDocuments([hostDocument(ADOPTED, 3, {})])).toEqual([
      { taken: true },
    ]);
    expect(
      applyLandingHostDocument(
        hostDocument(ADOPTED, 3, {}),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    runtime.setSnapshot(COMPLETE_FILE, null);
    release();
    draftRuntimeRegistry.flushAll();

    expect(rowOf(fresh.id)?.intro).toEqual(intro);
    expect(rowOf(fresh.id)?.content).toEqual(COMPLETE_FILE);
    expect(
      collectLandingDirtyWrites(HOST).map(({ draft }) => draft.id),
    ).not.toContain(fresh.id);
    expect(rowOf(ADOPTED)?.intro).toBeUndefined();
    expect(rowOf(ADOPTED)?.content).toEqual(adoptedBefore?.content);
    expect(rowOf(ADOPTED)?.hostRevision).toBe(adoptedBefore?.hostRevision);
    expect(openIds()).toEqual([fresh.id]);
  });

  it("keeps the marker and the upload when the replay comes before anything is typed", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    press();
    const fresh = markedRows().at(0);
    if (fresh === undefined) throw new Error("expected a marked draft");
    const intro = fresh.intro;
    const runtime = draftRuntimeRegistry.getOrHydrate(fresh.id);
    if (runtime === null) throw new Error("expected a runtime");

    applyLandingHostDocuments([hostDocument(ADOPTED, 3, {})]);
    runtime.setSnapshot(COMPLETE_FILE, null);
    draftRuntimeRegistry.flushAll();

    expect(rowOf(fresh.id)?.intro).toEqual(intro);
    expect(rowOf(fresh.id)?.content).toEqual(COMPLETE_FILE);
    expect(
      collectLandingDirtyWrites(HOST).map(({ draft }) => draft.id),
    ).not.toContain(fresh.id);
  });

  it("pressing it again lands on the same marked draft, and a plain new-draft activation resumes it", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    press();
    const fresh = markedRows().at(0);
    if (fresh === undefined) throw new Error("expected a marked draft");

    press();
    expect(openIds()).toEqual([fresh.id]);
    expect(markedRows().map(({ id }) => id)).toEqual([fresh.id]);

    navigateToTabIntent(navigate, newDraftTabIntent(null), undefined);

    expect(
      rows()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([ADOPTED, fresh.id].sort());
    expect(openIds()).toEqual([fresh.id]);
    expect(resumableLandingDraftId()).toBe(fresh.id);
    expect(rowOf(fresh.id)?.intro).toBeDefined();
  });

  it("lists no empty closed synced draft in the Drafts list", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    press();

    const listed = [
      ...listDraftInventory({
        scope: {
          surface: "landing",
          activeDraftId: useLandingDraftStore.getState().activeDraftId,
        },
        filter: "current",
        landing: rows(),
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }),
    ].map(({ id }) => id);

    expect(listed).not.toContain(ADOPTED);
  });
});

describe("New task over a synced empty draft that work is still reaching", () => {
  it("resumes it for an edit the editor has not written yet, keeping the edit", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    const runtime = draftRuntimeRegistry.getOrHydrate(ADOPTED);
    if (runtime === null) throw new Error("expected a runtime");
    runtime.setSnapshot(TYPED, null);
    const idsBefore = rows().map(({ id }) => id);

    press();

    expect(rows().map(({ id }) => id)).toEqual(idsBefore);
    expect(openIds()).toEqual([ADOPTED]);
    draftRuntimeRegistry.flushAll();
    expect(rowOf(ADOPTED)?.content).toEqual(TYPED);
  });

  it("resumes it while an upload is held, keeping what lands", () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    const runtime = draftRuntimeRegistry.getOrHydrate(ADOPTED);
    if (runtime === null) throw new Error("expected a runtime");
    const release = runtime.beginWork();
    const idsBefore = rows().map(({ id }) => id);

    press();

    expect(rows().map(({ id }) => id)).toEqual(idsBefore);
    expect(openIds()).toEqual([ADOPTED]);
    runtime.setSnapshot(COMPLETE_FILE, null);
    release();
    draftRuntimeRegistry.flushAll();
    expect(rowOf(ADOPTED)?.content).toEqual(COMPLETE_FILE);
    expect(openIds()).toEqual([ADOPTED]);
  });
});

describe("what the press still does as before", () => {
  it("reuses an untouched, never-synced resume draft on mobile and marks it", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setResumeDraft(id);

    press();

    expect(rows().map((draft) => draft.id)).toEqual([id]);
    expect(rowOf(id)?.intro?.kind).toBe("task");
  });

  it("resumes a synced draft that has text, and does not mark it", () => {
    const document = hostDocument(ADOPTED, 3, {});
    openAdoptedAsResume({
      ...document,
      portable: { ...document.portable, content: TYPED },
    });

    press();

    expect(rows().map((draft) => draft.id)).toEqual([ADOPTED]);
    expect(rowOf(ADOPTED)?.intro).toBeUndefined();
    expect(openIds()).toEqual([ADOPTED]);
  });

  it("mints a fresh marked draft off mobile, as before", () => {
    setMobileApp(false);
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));

    press();

    const marked = markedRows();
    expect(marked).toHaveLength(1);
    expect(marked[0]?.id).not.toBe(ADOPTED);
  });
});

describe("New task pressed over an older marked draft the mirror holds", () => {
  function markAsTask(id: string): void {
    useLandingDraftStore.getState().setDraftIntro(id, {
      kind: "task",
      badgeColor: null,
      openedAt: 1,
      accountId: "user-1",
      hostId: null,
    });
  }

  /** A reload: the store starts empty and reads both saved halves back. */
  async function rehydrate(): Promise<void> {
    const keys = [
      LANDING_DRAFT_PERSIST_KEY,
      `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
    ];
    const saved = keys.map(
      (key) => [key, window.localStorage.getItem(key)] as const,
    );
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
    for (const [key, value] of saved) {
      if (value !== null) window.localStorage.setItem(key, value);
    }
    await useLandingDraftStore.persist.rehydrate();
  }

  it("opens a fresh draft and leaves the synced one to the mirror", async () => {
    openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
    markAsTask(ADOPTED);
    await rehydrate();
    const before = rowOf(ADOPTED);
    expect(before?.adoption.state).toBe("adopted");

    press();

    const active = useLandingDraftStore.getState().activeDraftId;
    if (active === null) throw new Error("expected an active draft");
    expect(active).not.toBe(ADOPTED);
    expect(rowOf(active)?.intro?.kind).toBe("task");
    expect(rowOf(ADOPTED)?.content).toEqual(before?.content);
    expect(rowOf(ADOPTED)?.adoption.state).toBe("adopted");
    expect(rowOf(ADOPTED)?.closedOnThisDevice).toBe(true);
    expect(openIds()).toEqual([active]);
    const listed = [
      ...listDraftInventory({
        scope: { surface: "landing", activeDraftId: active },
        filter: "current",
        landing: rows(),
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }),
    ].map(({ id }) => id);
    expect(listed).not.toContain(ADOPTED);
  });

  it.each(["an unwritten edit", "an upload hold"] as const)(
    "reopens a synced marked draft with %s in place",
    (work) => {
      openAdoptedAsResume(hostDocument(ADOPTED, 3, {}));
      markAsTask(ADOPTED);
      const marker = rowOf(ADOPTED)?.intro;
      const runtime = draftRuntimeRegistry.getOrHydrate(ADOPTED);
      if (runtime === null) throw new Error("expected a runtime");
      const release =
        work === "an upload hold" ? runtime.beginWork() : () => undefined;
      if (work === "an unwritten edit") runtime.setSnapshot(TYPED, null);
      const idsBefore = rows().map(({ id }) => id);

      press();

      expect(rows().map(({ id }) => id)).toEqual(idsBefore);
      expect(openIds()).toEqual([ADOPTED]);
      expect(rowOf(ADOPTED)?.intro).toEqual(marker);
      release();
    },
  );

  it("lands back on a typed new task after returning from an opened synced draft and releasing its upload hold", async () => {
    openIntroDraft(navigate, undefined);
    const taskId = useLandingDraftStore.getState().activeDraftId;
    if (taskId === null) throw new Error("expected an active draft");
    useLandingDraftStore.getState().setDraftContent(taskId, TYPED, null);
    const runtime = draftRuntimeRegistry.getOrHydrate(taskId);
    if (runtime === null) throw new Error("expected a runtime");
    const release = runtime.beginWork();

    expect(applyLandingHostDocuments([hostDocument(ADOPTED, 3, {})])).toEqual([
      { taken: true },
    ]);
    openLandingDraft(navigate, ADOPTED);
    activateTabIntent(navigate, draftTabIntent(taskId), undefined);
    release();
    await vi.waitFor(() => {
      expect(openIds()).toEqual([taskId]);
    });
    const idsBefore = rows().map(({ id }) => id);

    press();

    expect(useLandingDraftStore.getState().activeDraftId).toBe(taskId);
    expect(rows().map(({ id }) => id)).toEqual(idsBefore);
    expect(openIds()).toEqual([taskId]);
    expect(rowOf(taskId)?.content).toEqual(TYPED);
  });
});
