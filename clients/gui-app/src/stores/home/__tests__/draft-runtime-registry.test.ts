import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import {
  landingDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { setDraftLocalEditListener } from "@/lib/drafts/draft-local-edits";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import {
  draftRuntimeRegistry,
  type DraftSubmissionPlacement,
} from "@/stores/home/draft-runtime-registry";
import * as landingDraftContent from "@/stores/home/landing-draft-content";
import {
  applyLandingDraftDesktopProjection,
  applyLandingHostDelete,
  applyLandingHostDocument,
  applyLandingHostDocuments,
  collectLandingDirtyWrites,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";

const TEST_OWNER = "draft-runtime-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(TEST_OWNER);

const PLACEMENT: DraftSubmissionPlacement = {
  refKey: "draft:test",
  activeItemId: "tab:draft:test",
  focusedRefKey: "draft:test",
  layoutRevision: "test-layout",
};

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function expectPersistedLandingDraft(
  draftId: string,
  expectedContent: JsonContent,
  generation: number,
  selection: DraftSelection | null,
): void {
  const serialized = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (serialized === null)
    throw new Error("expected the landing draft localStorage record");
  const persisted: unknown = JSON.parse(serialized);
  expect(persisted).toMatchObject({
    state: {
      drafts: [
        {
          id: draftId,
          content: expectedContent,
          selection,
          generation,
          syncedGeneration: 0,
        },
      ],
    },
  });
}

function imageContent(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `image-${hash}`,
              fileName: "image.png",
              hash,
              mimeType: "image/png",
              size: 1,
            },
          },
        ],
      },
    ],
  };
}

/**
 * ~2 MiB inline-image document. Large enough that accidental whole-document
 * `JSON.stringify` on a selection-only flush shows up as O(document) work.
 * Mirrors the `multiMegabyteImageDoc` helper.
 */
function multiMegabyteImageDoc(): JsonContent {
  const b64content = "B".repeat(2 * 1024 * 1024);
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "megabyte",
              fileName: "megabyte.png",
              hash: null,
              b64content,
              mimeType: "image/png",
              size: b64content.length,
            },
          },
        ],
      },
    ],
  };
}

/**
 * Counts `JSON.stringify` calls that directly serialize `content` (the old
 * `sameJsonContent` shape). Zustand persist may still stringify the store
 * envelope - that is durability, not a content-comparison path.
 */
function contentComparisonStringifies(
  spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } },
  contentValue: JsonContent,
): number {
  return spy.mock.calls.filter((call) => call[0] === contentValue).length;
}

/**
 * Wire the real landing-draft store as the registry source. Module load does
 * this once; tests that reconfigure for write spies must restore afterward.
 * Spying zustand action methods directly is unreliable: `setState` copies the
 * spy onto the next state object and `vi.restoreAllMocks` cannot unwind it.
 */
function configureLandingDraftSource(): void {
  draftRuntimeRegistry.configure({
    read: (draftId) => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      return draft === undefined
        ? null
        : { content: draft.content, selection: draft.selection };
    },
    write: (draftId, content, selection) => {
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, content, selection);
    },
    writeSelection: (draftId, selection) => {
      useLandingDraftStore.getState().setDraftSelection(draftId, selection);
    },
  });
}

/** Spies at the registry source boundary (stable across zustand setState). */
function spyRegistryWrites() {
  const setDraftContentSpy = vi.fn(
    (
      _draftId: string,
      _content: JsonContent,
      _selection: DraftSelection | null,
    ) => {
      // Record-only spy; the real store write runs below.
    },
  );
  const setDraftSelectionSpy = vi.fn(
    (_draftId: string, _selection: DraftSelection | null) => {
      // Record-only spy; the real store write runs below.
    },
  );
  draftRuntimeRegistry.configure({
    read: (draftId) => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
      return draft === undefined
        ? null
        : { content: draft.content, selection: draft.selection };
    },
    write: (draftId, content, selection) => {
      setDraftContentSpy(draftId, content, selection);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, content, selection);
    },
    writeSelection: (draftId, selection) => {
      setDraftSelectionSpy(draftId, selection);
      useLandingDraftStore.getState().setDraftSelection(draftId, selection);
    },
  });
  return { setDraftContentSpy, setDraftSelectionSpy };
}

describe("DraftRuntimeRegistry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: TEST_OWNER, userName: TEST_OWNER, email: "" },
      contextMetadata: { userId: TEST_OWNER, username: TEST_OWNER },
    });
    draftRuntimeRegistry.resetForTesting();
    configureLandingDraftSource();
    resetLandingDraftsForTests();
  });

  afterEach(() => {
    draftRuntimeRegistry.resetForTesting();
    configureLandingDraftSource();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    vi.useRealTimers();
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("checks work on the replacement editor before resuming an install", async () => {
    const id = "draft-a";
    useLandingDraftStore.getState().createDraftWithId(id, null);
    const first = draftRuntimeRegistry.attach(id);
    if (!first) throw new Error("missing first editor");
    const release = first.beginWork();
    const install = vi.fn();
    const ready = draftRuntimeRegistry.afterEditorWork(
      id,
      draftRuntimeRegistry.operationLifetime(),
      install,
    );
    draftRuntimeRegistry.detachRuntime(first);
    const replacement = draftRuntimeRegistry.attach(id);
    if (!replacement) throw new Error("missing replacement editor");
    expect(replacement).not.toBe(first);
    const complete = replacement.beginWork();
    await Promise.resolve();
    expect(install).not.toHaveBeenCalled();
    complete();
    await ready;
    release();
    expect(install).toHaveBeenCalledTimes(1);
  });

  it("cancels an install when the account goes away before the resume turn", async () => {
    const id = "draft-a";
    useLandingDraftStore.getState().createDraftWithId(id, null);
    const runtime = draftRuntimeRegistry.attach(id);
    if (!runtime) throw new Error("missing editor");
    const release = runtime.beginWork();
    const install = vi.fn();
    const ready = draftRuntimeRegistry.afterEditorWork(
      id,
      draftRuntimeRegistry.operationLifetime(),
      install,
    );
    release();
    draftRuntimeRegistry.teardown();
    await ready;
    expect(install).not.toHaveBeenCalled();
  });

  it("keeps two visible draft mirrors and their pending writes independent", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().createDraftWithId("draft-b", null);
    const draftA = draftRuntimeRegistry.attach("draft-a");
    const draftB = draftRuntimeRegistry.attach("draft-b");
    if (draftA === null || draftB === null) {
      throw new Error("expected keyed draft runtimes");
    }

    draftA.setSnapshot(content("alpha"), null);
    draftB.setSnapshot(content("bravo"), null);
    draftRuntimeRegistry.detach("draft-a");

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.content,
    ).toEqual(content("alpha"));
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-b")?.content,
    ).not.toEqual(content("bravo"));

    vi.advanceTimersByTime(300);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-b")?.content,
    ).toEqual(content("bravo"));
  });

  it("hydrates each runtime from its own durable draft rather than another mirror", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().createDraftWithId("draft-b", null);
    useLandingDraftStore
      .getState()
      .setDraftContent("draft-a", content("persisted alpha"), null);
    useLandingDraftStore
      .getState()
      .setDraftContent("draft-b", content("persisted bravo"), null);

    const draftA = draftRuntimeRegistry.getOrHydrate("draft-a");
    const draftB = draftRuntimeRegistry.getOrHydrate("draft-b");
    if (draftA === null || draftB === null) {
      throw new Error("expected keyed draft runtimes");
    }

    expect(draftA.store.getState().content).toEqual(content("persisted alpha"));
    expect(draftB.store.getState().content).toEqual(content("persisted bravo"));
  });

  it("allows one attempt per exact draft and aborts a close before create", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const first = runtime.startSubmission(PLACEMENT, null);
    if (first === null) throw new Error("expected first submission attempt");

    expect(runtime.startSubmission(PLACEMENT, null)).toBeNull();
    draftRuntimeRegistry.close("draft-a");

    expect(first.abortController.signal.aborted).toBe(true);
    expect(runtime.canStartCreate(first)).toBe(false);
  });

  it("flushes every pending runtime writer during window teardown", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("flush before teardown"), null);
    draftRuntimeRegistry.teardown();

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.content,
    ).toEqual(content("flush before teardown"));
  });

  it("aggregates live roots from every runtime instead of one active composer", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().createDraftWithId("draft-b", null);
    const draftA = draftRuntimeRegistry.attach("draft-a");
    const draftB = draftRuntimeRegistry.attach("draft-b");
    if (draftA === null || draftB === null) {
      throw new Error("expected keyed draft runtimes");
    }

    draftA.setSnapshot(imageContent("hash-a"), null);
    draftB.setSnapshot(imageContent("hash-b"), null);

    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["hash-a", "hash-b"]),
    );
  });

  it("keeps an in-flight submission snapshot rooted after its live mirror changes", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(imageContent("submit-hash"), null);
    const attempt = runtime.startSubmission(PLACEMENT, null);
    if (attempt === null) throw new Error("expected submission attempt");
    runtime.setSnapshot(content("new live text"), null);

    expect(draftRuntimeRegistry.liveImageRoots()).toContain("submit-hash");
    draftRuntimeRegistry.complete(attempt);
    expect(draftRuntimeRegistry.liveImageRoots()).not.toContain("submit-hash");
  });

  it("keeps a submission current when only the caret moves after submit", () => {
    // Under the event-driven contract, `setSnapshot` is only called for real
    // document mutations (Tiptap's `docChanged`-gated `update`). The old
    // `setEditable` phantom that re-emitted identical content through
    // `setSnapshot` can no longer happen: production passes
    // `setEditable(!disabled, false)` and selection moves go through
    // `setSelection`. A caret-only path after submit must keep settlement
    // current; a real document edit still retires the placement.
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("send me"), null);
    const attempt = runtime.startSubmission(PLACEMENT, null);
    if (attempt === null) throw new Error("expected submission attempt");

    runtime.setSelection({ from: 2, to: 2 });

    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "current",
    });

    // A real edit still retires the placement.
    runtime.setSnapshot(content("send me too"), null);
    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "content-changed",
    });
  });

  it("settles content-changed for an edit after the submission: what keeps a New task draft's marker on its newer text", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");
    runtime.setSnapshot(content("send me"), null);
    const attempt = runtime.startSubmission(PLACEMENT, null);
    if (attempt === null) throw new Error("expected submission attempt");
    expect(runtime.markCreateStarted(attempt)).toBe(true);

    runtime.setSnapshot(content("and then this"), null);

    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "content-changed",
    });
  });

  it.each([["pagehide"], ["beforeunload"]])(
    "writes a draft's pending edit as the page goes (%s), inside its debounce, into the stored New task draft",
    (event) => {
      useLandingDraftStore.getState().createDraftWithId("draft-a", null);
      useLandingDraftStore.getState().setDraftIntro("draft-a", {
        kind: "task",
        badgeColor: null,
        openedAt: 1,
        accountId: null,
        hostId: null,
      });
      const runtime = draftRuntimeRegistry.attach("draft-a");
      if (runtime === null) throw new Error("expected keyed draft runtime");
      runtime.setSnapshot(content("typed just now"), null);

      window.dispatchEvent(new Event(event));

      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === "draft-a")?.content,
      ).toEqual(content("typed just now"));
      expect(
        window.localStorage.getItem(`${LANDING_DRAFT_PERSIST_KEY}:device-only`),
      ).toContain("typed just now");
    },
  );

  it("settles closed when the runtime is closed even though the row remains", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("send me"), null);
    const attempt = runtime.startSubmission(PLACEMENT, null);
    if (attempt === null) throw new Error("expected submission attempt");
    expect(runtime.markCreateStarted(attempt)).toBe(true);

    useLandingDraftStore.getState().closeDraft("draft-a");
    expect(
      useLandingDraftStore.getState().drafts.some((d) => d.id === "draft-a"),
    ).toBe(true);
    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "closed",
    });
  });

  it("still settles content-changed when the user edits and then closes", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("send me"), null);
    const attempt = runtime.startSubmission(PLACEMENT, null);
    if (attempt === null) throw new Error("expected submission attempt");
    expect(runtime.markCreateStarted(attempt)).toBe(true);

    runtime.setSnapshot(content("send me too"), null);
    useLandingDraftStore.getState().closeDraft("draft-a");
    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "content-changed",
    });
  });

  it("tracks a caret move without counting it as a content change", () => {
    // Selection-only updates must go through `setSelection`: update the
    // stored caret (draft restores it on reopen) without bumping the
    // revision an in-flight submission is pinned to, and still schedule the
    // debounced durable flush so the selection lands in the landing draft.
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("caret"), { from: 1, to: 1 });
    const revision = runtime.store.getState().contentRevision;

    runtime.setSelection({ from: 3, to: 5 });

    expect(runtime.store.getState().selection).toEqual({ from: 3, to: 5 });
    expect(runtime.store.getState().contentRevision).toBe(revision);

    vi.advanceTimersByTime(300);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.selection,
    ).toEqual({ from: 3, to: 5 });
  });

  it("releases a retired attempt by identity after same-id rehydration without touching the new runtime", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const retired = draftRuntimeRegistry.attach("draft-a");
    if (retired === null) throw new Error("expected retired runtime");
    retired.setSnapshot(imageContent("retired-hash"), null);
    const retiredAttempt = retired.startSubmission(PLACEMENT, null);
    if (retiredAttempt === null || !retired.markCreateStarted(retiredAttempt)) {
      throw new Error("expected committed retired attempt");
    }
    draftRuntimeRegistry.teardown();

    const currentContent = imageContent("current-hash");
    useLandingDraftStore
      .getState()
      .setDraftContent("draft-a", currentContent, null);
    const current = draftRuntimeRegistry.attach("draft-a");
    if (current === null) throw new Error("expected current runtime");

    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["retired-hash", "current-hash"]),
    );
    draftRuntimeRegistry.complete(retiredAttempt);

    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["current-hash"]),
    );
    expect(current.store.getState()).toMatchObject({
      content: currentContent,
      isSubmitting: false,
    });
    expect(draftRuntimeRegistry.getOrHydrate("draft-a")).toBe(current);
  });

  it("keeps an older retired generation rooted when a newer same-id generation settles first", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const firstRuntime = draftRuntimeRegistry.attach("draft-a");
    if (firstRuntime === null) throw new Error("expected first runtime");
    firstRuntime.setSnapshot(imageContent("first-hash"), null);
    const firstAttempt = firstRuntime.startSubmission(PLACEMENT, null);
    if (
      firstAttempt === null ||
      !firstRuntime.markCreateStarted(firstAttempt)
    ) {
      throw new Error("expected first committed attempt");
    }
    draftRuntimeRegistry.teardown();

    useLandingDraftStore
      .getState()
      .setDraftContent("draft-a", imageContent("second-hash"), null);
    const secondRuntime = draftRuntimeRegistry.attach("draft-a");
    if (secondRuntime === null) throw new Error("expected second runtime");
    const secondAttempt = secondRuntime.startSubmission(PLACEMENT, null);
    if (
      secondAttempt === null ||
      !secondRuntime.markCreateStarted(secondAttempt)
    ) {
      throw new Error("expected second committed attempt");
    }
    draftRuntimeRegistry.teardown();

    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["first-hash", "second-hash"]),
    );
    draftRuntimeRegistry.complete(secondAttempt);
    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["first-hash"]),
    );
    draftRuntimeRegistry.complete(firstAttempt);
    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(new Set());
  });

  it("selection-only flush after debounce never compares multi-megabyte content", () => {
    // An earlier pass proved the *synchronous* setSelection path stays cheap; this
    // advances fake timers through the real 300ms debounce and proves the
    // *deferred* write also goes through writeSelection / setDraftSelection
    // without sameJsonContent or a direct content JSON.stringify.
    useLandingDraftStore.getState().createDraftWithId("draft-mega", null);
    const runtime = draftRuntimeRegistry.attach("draft-mega");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const megaContent = multiMegabyteImageDoc();
    runtime.setSnapshot(megaContent, { from: 1, to: 1 });
    vi.advanceTimersByTime(300);

    const durableAfterSeed = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-mega");
    expect(durableAfterSeed?.content).toBe(megaContent);
    expect(durableAfterSeed?.selection).toEqual({ from: 1, to: 1 });

    const sameJsonSpy = vi.spyOn(landingDraftContent, "sameJsonContent");
    const stringifySpy = vi.spyOn(JSON, "stringify");
    const sameJsonBefore = sameJsonSpy.mock.calls.length;
    const comparisonsBefore = contentComparisonStringifies(
      stringifySpy,
      megaContent,
    );

    const selections = [
      { from: 2, to: 2 },
      { from: 3, to: 3 },
      { from: 1, to: 4 },
      { from: 5, to: 5 },
    ] as const;
    for (const selection of selections) {
      runtime.setSelection(selection);
    }

    vi.advanceTimersByTime(300);

    expect(sameJsonSpy.mock.calls.length).toBe(sameJsonBefore);
    expect(contentComparisonStringifies(stringifySpy, megaContent)).toBe(
      comparisonsBefore,
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-mega")?.selection,
    ).toEqual({ from: 5, to: 5 });
  });

  it("flushes a pending local edit before planning a host document", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const localContent = content("local edit in flight");
    const localSelection = { from: 4, to: 4 };
    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    runtime.setSnapshot(localContent, localSelection);
    const hostDocument = landingDocument("draft-a", 2, "new host body");
    expect(
      applyLandingHostDocument(hostDocument, hostDocument.portable.content),
    ).toBe(true);

    expect(setDraftContentSpy).toHaveBeenCalledExactlyOnceWith(
      "draft-a",
      localContent,
      localSelection,
    );
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();
    const durable = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-a");
    expect(durable).toMatchObject({
      content: localContent,
      selection: localSelection,
      // The uninstalled document does not number these local words.
      hostRevision: 0,
    });
    expect(durable?.generation).toBeGreaterThan(durable?.syncedGeneration ?? 0);
    expect(runtime.store.getState()).toMatchObject({
      content: localContent,
      selection: localSelection,
    });
    vi.advanceTimersByTime(300);
    expect(setDraftContentSpy).toHaveBeenCalledTimes(1);
  });

  it("retries a published local edit after its landing storage write fails", () => {
    const draftId = "draft-storage-retry";
    const durableA = content("durable body A");
    const localB = content("queued local body B");
    const localC = content("newer local body C");
    const retriedSelection = { from: 6, to: 6 };
    const initial = landingDocument(draftId, 1, "durable body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );

    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const localEditNotifications: string[] = [];
    setDraftLocalEditListener((id) => localEditNotifications.push(id));
    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    try {
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      runtime.setSnapshot(localB, null);
      setItemSpy.mockImplementationOnce((key, value) => {
        if (key === LANDING_DRAFT_PERSIST_KEY) throw storageFailure;
        originalSetItem(key, value);
      });
      const replacement = landingDocument(draftId, 2, "new host body");

      expect(() =>
        applyLandingHostDocument(replacement, replacement.portable.content),
      ).toThrow(storageFailure);
      expect(setItemSpy).toHaveBeenCalledExactlyOnceWith(
        LANDING_DRAFT_PERSIST_KEY,
        expect.any(String),
      );
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      const publishedB = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
      expect(publishedB).toMatchObject({
        content: localB,
        generation: 1,
        syncedGeneration: 0,
        hostRevision: 1,
      });
      expect(collectLandingDirtyWrites(OWNER_HOST_ID)).toMatchObject([
        {
          draft: {
            id: draftId,
            content: localB,
            generation: 1,
            syncedGeneration: 0,
          },
        },
      ]);

      runtime.setSelection(retriedSelection);
      runtime.flush();

      expect(setItemSpy).toHaveBeenCalledTimes(2);
      expectPersistedLandingDraft(draftId, localB, 1, retriedSelection);
      expect(localEditNotifications).toEqual([draftId]);
      expect(collectLandingDirtyWrites(OWNER_HOST_ID)).toMatchObject([
        {
          draft: {
            id: draftId,
            content: localB,
            generation: 1,
            syncedGeneration: 0,
          },
        },
      ]);

      runtime.setSnapshot(localC, { from: 3, to: 3 });
      expect(
        applyLandingHostDocument(replacement, replacement.portable.content),
      ).toBe(true);

      expectPersistedLandingDraft(draftId, localC, 2, { from: 3, to: 3 });
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ content: localC, generation: 2, syncedGeneration: 0 });
      expect(localEditNotifications).toEqual([draftId, draftId]);
    } finally {
      setItemSpy.mockRestore();
      resetDraftMirrorCoordinatorForTests();
    }
  });

  it("retries a failed preflight write at debounce", () => {
    const draftId = "draft-storage-preflight-debounce-retry";
    const durableA = content("durable body A");
    const localB = content("queued local body B");
    const initial = landingDocument(draftId, 1, "durable body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );

    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const localEditNotifications: string[] = [];
    setDraftLocalEditListener((id) => localEditNotifications.push(id));
    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    let refuseLandingWrites = false;
    let failedLandingWrites = 0;
    let successfulLandingWrites = 0;
    setItemSpy.mockImplementation((key, value) => {
      if (key === LANDING_DRAFT_PERSIST_KEY) {
        if (refuseLandingWrites) {
          failedLandingWrites += 1;
          throw storageFailure;
        }
        successfulLandingWrites += 1;
      }
      originalSetItem(key, value);
    });

    try {
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      runtime.setSnapshot(localB, null);
      refuseLandingWrites = true;
      const hostB = landingDocument(draftId, 2, "host body B");
      expect(() =>
        applyLandingHostDocument(hostB, hostB.portable.content),
      ).toThrow(storageFailure);
      expect(failedLandingWrites).toBe(1);
      expect(localEditNotifications).toEqual([]);

      refuseLandingWrites = false;
      vi.advanceTimersByTime(300);

      expect(successfulLandingWrites).toBe(1);
      expectPersistedLandingDraft(draftId, localB, 1, null);
      expect(localEditNotifications).toEqual([draftId]);
      expect(collectLandingDirtyWrites(OWNER_HOST_ID)).toMatchObject([
        {
          draft: {
            id: draftId,
            content: localB,
            generation: 1,
            syncedGeneration: 0,
          },
        },
      ]);
    } finally {
      setItemSpy.mockRestore();
      resetDraftMirrorCoordinatorForTests();
    }
  });

  it("does not retry a failed old runtime body over a newer landing-store edit", () => {
    const draftId = "draft-storage-retry-newer-store-body";
    const durableA = content("durable body A");
    const pendingB = content("pending runtime body B");
    const newerC = content("newer store body C");
    const initial = landingDocument(draftId, 1, "durable body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );

    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const notifiedBodies: JsonContent[] = [];
    setDraftLocalEditListener((id) => {
      if (id !== draftId) return;
      const row = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === id);
      if (row !== undefined) notifiedBodies.push(row.content);
    });
    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    try {
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      runtime.setSnapshot(pendingB, null);
      setItemSpy.mockImplementationOnce((key, value) => {
        if (key === LANDING_DRAFT_PERSIST_KEY) throw storageFailure;
        originalSetItem(key, value);
      });
      const incoming = landingDocument(draftId, 2, "host body");

      expect(() =>
        applyLandingHostDocument(incoming, incoming.portable.content),
      ).toThrow(storageFailure);
      expect(setItemSpy).toHaveBeenCalledExactlyOnceWith(
        LANDING_DRAFT_PERSIST_KEY,
        expect.any(String),
      );
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({
        content: pendingB,
        generation: 1,
        syncedGeneration: 0,
      });

      const notificationCountBeforeC = notifiedBodies.length;
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, newerC, { from: 3, to: 3 });
      expectPersistedLandingDraft(draftId, newerC, 2, { from: 3, to: 3 });
      expect(notifiedBodies.slice(notificationCountBeforeC)).toEqual([newerC]);
      const notificationCountAfterC = notifiedBodies.length;

      setItemSpy.mockRestore();
      runtime.flush();

      expectPersistedLandingDraft(draftId, newerC, 2, { from: 3, to: 3 });
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ content: newerC, generation: 2, syncedGeneration: 0 });
      expect(notifiedBodies.slice(notificationCountAfterC)).toEqual([]);
    } finally {
      setItemSpy.mockRestore();
      resetDraftMirrorCoordinatorForTests();
    }
  });

  it.each([
    {
      scenario: "C saves before the outer B persistence fails",
      refuseNestedCWrite: false,
      expectedFailedWrites: 1,
      expectedSuccessfulWritesBeforeRetry: 1,
      expectedPersistedBeforeRetry: "C",
      expectedNotificationsBeforeRetry: 1,
      expectedWritesAfterRetry: 2,
    },
    {
      scenario: "both the nested C and outer B writes fail",
      refuseNestedCWrite: true,
      expectedFailedWrites: 2,
      expectedSuccessfulWritesBeforeRetry: 0,
      expectedPersistedBeforeRetry: "A",
      expectedNotificationsBeforeRetry: 0,
      expectedWritesAfterRetry: 3,
    },
  ] as const)(
    "recovers a reentrant C edit when $scenario",
    ({
      refuseNestedCWrite,
      expectedFailedWrites,
      expectedSuccessfulWritesBeforeRetry,
      expectedPersistedBeforeRetry,
      expectedNotificationsBeforeRetry,
      expectedWritesAfterRetry,
    }) => {
      const draftId = "draft-storage-retry-reentrant-store-edit";
      const durableA = content("durable body A");
      const pendingB = content("pending runtime body B");
      const newerC = content("synchronous store body C");
      const newerSelection = { from: 3, to: 3 };
      const initial = landingDocument(draftId, 1, "durable body A");
      expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
        true,
      );

      const runtime = draftRuntimeRegistry.attach(draftId);
      if (runtime === null) throw new Error("expected keyed draft runtime");
      const notifiedRows: Array<{
        readonly content: JsonContent;
        readonly selection: DraftSelection | null;
        readonly generation: number;
      }> = [];
      setDraftLocalEditListener((id) => {
        if (id !== draftId) return;
        const row = useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === id);
        if (row !== undefined)
          notifiedRows.push({
            content: row.content,
            selection: row.selection,
            generation: row.generation,
          });
      });
      let newerBodyInstalled = false;
      let installingNewerBody = false;
      let nestedWriteFailure: unknown;
      const unsubscribe = useLandingDraftStore.subscribe((state) => {
        if (newerBodyInstalled) return;
        const row = state.drafts.find((draft) => draft.id === draftId);
        if (row?.content !== pendingB) return;
        newerBodyInstalled = true;
        installingNewerBody = true;
        try {
          state.setDraftContent(draftId, newerC, newerSelection);
        } catch (error: unknown) {
          nestedWriteFailure = error;
        } finally {
          installingNewerBody = false;
        }
      });
      const storageFailure = new Error("landing localStorage write failed");
      const originalSetItem = window.localStorage.setItem.bind(
        window.localStorage,
      );
      const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
      let refuseLandingWrites = true;
      let failedLandingWrites = 0;
      let successfulLandingWrites = 0;
      const payloadBodies: Array<"B" | "C" | "other"> = [];

      try {
        expectPersistedLandingDraft(draftId, durableA, 0, null);
        runtime.setSnapshot(pendingB, null);
        setItemSpy.mockImplementation((key, value) => {
          if (key === LANDING_DRAFT_PERSIST_KEY) {
            let body: "B" | "C" | "other" = "other";
            if (value.includes("synchronous store body C")) {
              body = "C";
            } else if (value.includes("pending runtime body B")) {
              body = "B";
            }
            payloadBodies.push(body);
            if (
              refuseLandingWrites &&
              (refuseNestedCWrite || !installingNewerBody)
            ) {
              failedLandingWrites += 1;
              throw storageFailure;
            }
            successfulLandingWrites += 1;
          }
          originalSetItem(key, value);
        });
        const incoming = landingDocument(draftId, 2, "host body");

        expect(() =>
          applyLandingHostDocument(incoming, incoming.portable.content),
        ).toThrow(storageFailure);
        expect(newerBodyInstalled).toBe(true);
        if (refuseNestedCWrite) {
          expect(nestedWriteFailure).toBe(storageFailure);
        } else {
          expect(nestedWriteFailure).toBeUndefined();
        }
        expect(failedLandingWrites).toBe(expectedFailedWrites);
        expect(payloadBodies).toEqual(["C", "C"]);
        expectPersistedLandingDraft(
          draftId,
          expectedPersistedBeforeRetry === "C" ? newerC : durableA,
          expectedPersistedBeforeRetry === "C" ? 2 : 0,
          expectedPersistedBeforeRetry === "C" ? newerSelection : null,
        );
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find((draft) => draft.id === draftId),
        ).toMatchObject({
          content: newerC,
          selection: newerSelection,
          generation: 2,
          syncedGeneration: 0,
        });
        expect(notifiedRows).toHaveLength(expectedNotificationsBeforeRetry);
        if (expectedNotificationsBeforeRetry === 1) {
          expect(notifiedRows).toEqual([
            {
              content: newerC,
              selection: newerSelection,
              generation: 2,
            },
          ]);
        }

        refuseLandingWrites = false;
        runtime.flush();

        expectPersistedLandingDraft(draftId, newerC, 2, newerSelection);
        expect(successfulLandingWrites).toBe(
          expectedSuccessfulWritesBeforeRetry + Number(refuseNestedCWrite),
        );
        expect(payloadBodies).toEqual(
          Array.from({ length: expectedWritesAfterRetry }, () => "C"),
        );
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find((draft) => draft.id === draftId),
        ).toMatchObject({
          content: newerC,
          generation: 2,
          syncedGeneration: 0,
        });
        expect(notifiedRows).toEqual([
          {
            content: newerC,
            selection: newerSelection,
            generation: 2,
          },
        ]);
      } finally {
        unsubscribe();
        setItemSpy.mockRestore();
        resetDraftMirrorCoordinatorForTests();
      }
    },
  );

  it("drops a failed body retry after the host retires its draft", () => {
    const draftId = "draft-storage-retry-retired";
    const durableA = content("durable body A");
    const pendingB = content("pending runtime body B");
    const initial = landingDocument(draftId, 1, "durable body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );

    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const storageFailure = new Error("landing localStorage quota exceeded");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    let failedBodyWriteAttempts = 0;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    try {
      expectPersistedLandingDraft(draftId, durableA, 0, null);
      runtime.setSnapshot(pendingB, null);
      setItemSpy.mockImplementation((key, value) => {
        if (
          key === LANDING_DRAFT_PERSIST_KEY &&
          value.includes("pending runtime body B")
        ) {
          failedBodyWriteAttempts += 1;
          throw storageFailure;
        }
        originalSetItem(key, value);
      });
      const incoming = landingDocument(draftId, 2, "host body");
      expect(() =>
        applyLandingHostDocument(incoming, incoming.portable.content),
      ).toThrow(storageFailure);
      expect(failedBodyWriteAttempts).toBe(1);
      runtime.setSelection({ from: 4, to: 4 });

      expect(() => applyLandingHostDelete(draftId)).not.toThrow();

      expect(landingDraftIsRetired(draftId)).toBe(true);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.some((draft) => draft.id === draftId),
      ).toBe(false);
      const serialized = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      if (serialized === null)
        throw new Error("expected the deleted landing projection");
      const persisted: unknown = JSON.parse(serialized);
      expect(persisted).toMatchObject({ state: { drafts: [] } });
      expect(failedBodyWriteAttempts).toBe(1);
      expect(
        setItemSpy.mock.calls.filter(
          ([key]) => key === LANDING_DRAFT_PERSIST_KEY,
        ),
      ).toHaveLength(2);
    } finally {
      setItemSpy.mockRestore();
      resetDraftMirrorCoordinatorForTests();
    }
  });

  it("does not preflight a pending edit for an older host revision", () => {
    const initial = landingDocument("draft-a", 5, "current host body");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const localContent = content("local edit in flight");
    const localSelection = { from: 4, to: 4 };
    const { setDraftContentSpy } = spyRegistryWrites();
    runtime.setSnapshot(localContent, localSelection);

    const stale = landingDocument("draft-a", 4, "stale host body");
    expect(applyLandingHostDocument(stale, stale.portable.content)).toBe(false);
    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.content,
    ).toEqual(initial.portable.content);

    vi.advanceTimersByTime(300);
    expect(setDraftContentSpy).toHaveBeenCalledExactlyOnceWith(
      "draft-a",
      localContent,
      localSelection,
    );
  });

  it("returns stale batch revisions before later preflight errors", () => {
    const draftId = "draft-batch-preflight-error-frontier";
    const initial = landingDocument(draftId, 5, "current host body");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const { setDraftContentSpy } = spyRegistryWrites();
    const localContent = content("local edit in flight");
    runtime.setSnapshot(localContent, { from: 4, to: 4 });

    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    setItemSpy.mockImplementation((key, value) => {
      if (key === LANDING_DRAFT_PERSIST_KEY) throw storageFailure;
      originalSetItem(key, value);
    });

    try {
      const stale = landingDocument(draftId, 4, "stale host body");
      const eligible = landingDocument(draftId, 6, "eligible host body");
      expect(applyLandingHostDocuments([stale, eligible])).toEqual([
        { taken: false },
        { error: storageFailure },
      ]);
      expect(setItemSpy).toHaveBeenCalledExactlyOnceWith(
        LANDING_DRAFT_PERSIST_KEY,
        expect.any(String),
      );
      expect(setDraftContentSpy).toHaveBeenCalledExactlyOnceWith(
        draftId,
        localContent,
        { from: 4, to: 4 },
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ hostRevision: 5, content: localContent });
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("retains an accepted host projection until its exact consumer observes it", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.getOrHydrate("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");
    expect(runtime.attached()).toBe(false);

    const accepted = landingDocument("draft-a", 2, "body B");
    expect(applyLandingHostDocument(accepted, accepted.portable.content)).toBe(
      true,
    );
    const projection = runtime.pendingHostProjection();
    if (projection === null)
      throw new Error("expected accepted host projection to remain pending");
    expect(projection).toEqual({ bodyChanged: true });

    expect(runtime.consumeHostProjection({ bodyChanged: true })).toBe(false);
    expect(runtime.pendingHostProjection()).toBe(projection);
    expect(runtime.consumeHostProjection(projection)).toBe(true);
    expect(runtime.pendingHostProjection()).toBeNull();
  });

  it("keeps a superseding host projection when an older consumer finishes late", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.getOrHydrate("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const first = landingDocument("draft-a", 2, "body B");
    expect(applyLandingHostDocument(first, first.portable.content)).toBe(true);
    const firstProjection = runtime.pendingHostProjection();
    if (firstProjection === null)
      throw new Error("expected first host projection");

    const second = landingDocument("draft-a", 3, "body C");
    expect(applyLandingHostDocument(second, second.portable.content)).toBe(
      true,
    );
    const secondProjection = runtime.pendingHostProjection();
    if (secondProjection === null)
      throw new Error("expected superseding host projection");
    expect(secondProjection).not.toBe(firstProjection);
    expect(runtime.consumeHostProjection(firstProjection)).toBe(false);
    expect(runtime.pendingHostProjection()).toBe(secondProjection);
    expect(runtime.consumeHostProjection(secondProjection)).toBe(true);
    expect(runtime.pendingHostProjection()).toBeNull();
  });

  it("retires a pending projection when a recovery upgrade applies", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const hostBodyB = content("host body B");
    runtime.applyHostDocument(hostBodyB, { from: 1, to: 1 }, true);
    expect(runtime.pendingHostProjection()).toMatchObject({
      bodyChanged: true,
    });
    const recoveredBodyC = content("recovered body C");
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(hostBodyB),
        recoveredBodyC,
        vi.fn(),
      ),
    ).toBe(true);
    expect(runtime.pendingHostProjection()).toBeNull();
    expect(runtime.store.getState().content).toEqual(recoveredBodyC);
  });

  it("clears pending projections on selection and document edits", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.applyHostDocument(content("host body D"), { from: 2, to: 2 }, true);
    expect(runtime.pendingHostProjection()).toMatchObject({
      bodyChanged: true,
    });
    runtime.setSelection({ from: 4, to: 4 });
    expect(runtime.pendingHostProjection()).toBeNull();

    runtime.applyHostDocument(content("host body E"), { from: 3, to: 3 }, true);
    expect(runtime.pendingHostProjection()).toMatchObject({
      bodyChanged: true,
    });
    const localBody = content("genuine local edit");
    runtime.setSnapshot(localBody, { from: 5, to: 5 });
    expect(runtime.pendingHostProjection()).toBeNull();
    vi.advanceTimersByTime(300);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.content,
    ).toEqual(localBody);
  });

  it("clears a pending host projection when the person closes the draft", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const accepted = landingDocument("draft-a", 2, "accepted host body");
    expect(applyLandingHostDocument(accepted, accepted.portable.content)).toBe(
      true,
    );
    expect(runtime.pendingHostProjection()).toMatchObject({
      bodyChanged: true,
    });

    useLandingDraftStore.getState().closeDraft("draft-a");

    expect(runtime.pendingHostProjection()).toBeNull();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.closed,
    ).toBe(true);
  });

  it("keeps the final host selection across an A to B to A landing batch", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const { setDraftSelectionSpy } = spyRegistryWrites();
    runtime.setSelection({ from: 6, to: 6 });

    const copy = (
      revision: number,
      text: string,
      selection: DraftSelection | null,
    ) => {
      const document = landingDocument("draft-a", revision, text);
      return {
        ...document,
        portable: { ...document.portable, selection },
      };
    };
    const finalSelection = { from: 9, to: 9 };
    expect(
      applyLandingHostDocuments([
        copy(2, "body A", { from: 3, to: 3 }),
        copy(3, "body B", { from: 4, to: 4 }),
        copy(4, "body A", finalSelection),
      ]),
    ).toEqual([{ taken: true }, { taken: true }, { taken: true }]);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a"),
    ).toMatchObject({
      content: initial.portable.content,
      selection: finalSelection,
    });
    expect(runtime.store.getState()).toMatchObject({
      content: initial.portable.content,
      selection: finalSelection,
    });
    vi.advanceTimersByTime(300);
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();
  });

  it("keeps B recovery confirmation when an intermediate closed C is replaced by reopened B", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const recoveredB = content("body B");
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredB,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;

    const closedBBase = landingDocument("draft-a", 2, "body B");
    const closedB = {
      ...closedBBase,
      portable: {
        ...closedBBase.portable,
        content: recoveredB,
        closed: true,
      },
    };
    expect(applyLandingHostDocument(closedB, recoveredB)).toBe(true);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a"),
    ).toMatchObject({ content: recoveredB, closed: true });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();

    const closedCBase = landingDocument("draft-a", 3, "intermediate body C");
    const closedC = {
      ...closedCBase,
      portable: {
        ...closedCBase.portable,
        content: content("intermediate body C"),
        closed: true,
      },
    };
    const reopenedBBase = landingDocument("draft-a", 4, "body B");
    const reopenedB = {
      ...reopenedBBase,
      portable: { ...reopenedBBase.portable, content: recoveredB },
    };
    expect(applyLandingHostDocuments([closedC, reopenedB])).toEqual([
      { taken: true },
      { taken: true },
    ]);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a"),
    ).toMatchObject({
      content: recoveredB,
      closed: false,
      hostRevision: 4,
    });
    expect(runtime.store.getState()).toMatchObject({
      content: recoveredB,
      contentRevision: recoveryRevision,
    });
    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(recoveryConfirmed).not.toHaveBeenCalled();

    runtime.confirmRecoveryUpgrade(recoveryRevision);
    expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
    expect(runtime.hasPendingRecovery()).toBe(false);
  });

  it("does not turn a null host selection into local recency or a content write", () => {
    const initial = landingDocument("draft-a", 1, "initial body");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");
    runtime.setSelection({ from: 5, to: 5 });

    const incoming = landingDocument("draft-a", 2, "accepted body");
    expect(
      applyLandingHostDocument(
        {
          ...incoming,
          portable: { ...incoming.portable, selection: null },
        },
        incoming.portable.content,
      ),
    ).toBe(true);

    const row = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-a");
    expect(row).toMatchObject({
      content: incoming.portable.content,
      selection: null,
      lastTouchedAt: incoming.lastTouchedAt,
      generation: row?.syncedGeneration,
    });
    expect(collectLandingDirtyWrites("host-owner")).toEqual([]);
    expect(runtime.store.getState().selection).toBeNull();
  });

  it("isolates a throwing pending writer to its own host row in a batch", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().createDraftWithId("draft-b", null);
    const runtimeA = draftRuntimeRegistry.attach("draft-a");
    const runtimeB = draftRuntimeRegistry.attach("draft-b");
    if (runtimeA === null || runtimeB === null)
      throw new Error("expected keyed draft runtimes");
    const failure = new Error("draft-a local write failed");
    let failWrite = true;
    draftRuntimeRegistry.configure({
      read: (draftId) => {
        const draft = useLandingDraftStore
          .getState()
          .drafts.find((entry) => entry.id === draftId);
        return draft === undefined
          ? null
          : { content: draft.content, selection: draft.selection };
      },
      write: (draftId, nextContent, selection) => {
        if (draftId === "draft-a" && failWrite) {
          runtimeA.setSelection({ from: 1, to: 1 });
          throw failure;
        }
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, nextContent, selection);
      },
      writeSelection: (draftId, selection) => {
        useLandingDraftStore.getState().setDraftSelection(draftId, selection);
      },
    });
    runtimeA.setSnapshot(content("pending local A"), null);

    const incomingA = landingDocument("draft-a", 1, "host A");
    const incomingB = landingDocument("draft-b", 1, "host B");
    const results = applyLandingHostDocuments([incomingA, incomingB]);

    expect(results[0]).toEqual({ error: failure });
    expect(results[1]).toEqual({ taken: true });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.content,
    ).not.toEqual(incomingA.portable.content);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-b")?.content,
    ).toEqual(incomingB.portable.content);
    failWrite = false;
    runtimeA.flush();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a"),
    ).toMatchObject({
      content: content("pending local A"),
      selection: { from: 1, to: 1 },
    });
  });

  it.each(["single", "batch"] as const)(
    "applies the accepted host caret when workspace changes through the %s path",
    (path) => {
      const initial = landingDocument("draft-a", 1, "same body");
      expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
        true,
      );
      const runtime = draftRuntimeRegistry.attach("draft-a");
      if (runtime === null) throw new Error("expected keyed draft runtime");
      runtime.setSelection({ from: 5, to: 5 });
      const hostSelection = { from: 2, to: 2 };
      const changed = {
        ...initial,
        revision: 2,
        workspace: {
          folders: ["/project"],
          folderInfoByPath: {
            "/project": {
              path: "/project",
              name: "project",
              repoIdentifier: null,
              hostId: initial.ownerHostId,
            },
          },
          primaryPath: "/project",
        },
        portable: { ...initial.portable, selection: hostSelection },
      };
      if (path === "single") {
        expect(
          applyLandingHostDocument(changed, changed.portable.content),
        ).toBe(true);
      } else {
        expect(applyLandingHostDocuments([changed])).toEqual([{ taken: true }]);
      }
      expect(runtime.store.getState().selection).toEqual(hostSelection);
      vi.advanceTimersByTime(300);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === "draft-a")?.selection,
      ).toEqual(hostSelection);
      expect(collectLandingDirtyWrites(initial.ownerHostId)).toEqual([]);
    },
  );

  it("projects host selection after a workspace-only save failure", () => {
    const draftId = "draft-workspace-selection-storage-retry";
    const initial = landingDocument(draftId, 1, "same body");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach(draftId);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const localSelection = { from: 5, to: 5 };
    const hostSelection = { from: 2, to: 2 };
    runtime.setSelection(localSelection);
    runtime.flush();

    const changed = {
      ...initial,
      revision: 2,
      workspace: {
        folders: ["/project"],
        folderInfoByPath: {
          "/project": {
            path: "/project",
            name: "project",
            repoIdentifier: null,
            hostId: initial.ownerHostId,
          },
        },
        primaryPath: "/project",
      },
      portable: { ...initial.portable, selection: hostSelection },
    };
    const storageFailure = new Error("landing localStorage write failed");
    const originalSetItem = window.localStorage.setItem.bind(
      window.localStorage,
    );
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    let refusedWrite = false;
    setItemSpy.mockImplementation((key, value) => {
      if (key === LANDING_DRAFT_PERSIST_KEY && !refusedWrite) {
        refusedWrite = true;
        throw storageFailure;
      }
      originalSetItem(key, value);
    });

    try {
      expect(() =>
        applyLandingHostDocument(changed, changed.portable.content),
      ).toThrow(storageFailure);
      expect(refusedWrite).toBe(true);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({
        hostRevision: 2,
        selection: hostSelection,
        workspace: changed.workspace,
      });
      expect(runtime.store.getState().selection).toEqual(hostSelection);

      expect(applyLandingHostDocument(changed, changed.portable.content)).toBe(
        true,
      );
      expect(runtime.store.getState().selection).toEqual(hostSelection);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ hostRevision: 2, selection: hostSelection });

      const echo = {
        ...changed,
        revision: 3,
        portable: {
          ...changed.portable,
          selection: { from: 7, to: 7 },
        },
      };
      expect(applyLandingHostDocument(echo, echo.portable.content)).toBe(true);
      expect(runtime.store.getState().selection).toEqual(hostSelection);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId),
      ).toMatchObject({ hostRevision: 3, selection: hostSelection });
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("discards a pending caret for the old body when a changed host body applies", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const hostContent = content("accepted host body");
    const hostSelection = { from: 8, to: 8 };
    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    runtime.setSelection({ from: 5, to: 5 });
    runtime.applyHostDocument(hostContent, hostSelection, true);
    vi.advanceTimersByTime(300);

    expect(runtime.store.getState()).toMatchObject({
      content: hostContent,
      selection: hostSelection,
    });
    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();
  });

  it("drops an outstanding recovery confirmation when a changed host body replaces it", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const recoveredContent = content("recovered local body");
    const hostContent = content("host body");
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredContent,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;

    expect(runtime.hasPendingRecovery()).toBe(true);
    draftRuntimeRegistry.applyHostDocument(
      "draft-a",
      hostContent,
      { from: 1, to: 1 },
      true,
    );

    expect(runtime.store.getState()).toMatchObject({
      content: hostContent,
    });
    expect(runtime.store.getState().contentRevision).toBeGreaterThan(
      recoveryRevision,
    );
    expect(runtime.hasPendingRecovery()).toBe(false);
    runtime.confirmRecoveryUpgrade(recoveryRevision);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
  });

  it("keeps an outstanding recovery confirmation for an equal host echo", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const localSelection = { from: 2, to: 2 };
    runtime.setSelection(localSelection);
    vi.advanceTimersByTime(300);
    const recoveredContent = content("recovered local body");
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredContent,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;

    draftRuntimeRegistry.applyHostDocument(
      "draft-a",
      recoveredContent,
      { from: 4, to: 4 },
      false,
    );

    expect(runtime.hasPendingRecovery()).toBe(true);
    expect(runtime.store.getState()).toMatchObject({
      content: recoveredContent,
      selection: localSelection,
      recoveryRevision,
    });
    expect(recoveryConfirmed).not.toHaveBeenCalled();
  });

  it("confirms a recovery only for its current editor revision and only once", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const recoveryConfirmed = vi.fn();
    const recoveredContent = content("recovered body");
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredContent,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const recoveryRevision = runtime.store.getState().contentRevision;

    runtime.confirmRecoveryUpgrade(recoveryRevision - 1);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    runtime.confirmRecoveryUpgrade(recoveryRevision);
    runtime.confirmRecoveryUpgrade(recoveryRevision);

    expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
  });

  it("retires recovery and caret state before a changed host close detaches the runtime", () => {
    const initial = landingDocument("draft-a", 1, "body A");
    expect(applyLandingHostDocument(initial, initial.portable.content)).toBe(
      true,
    );
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");
    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    const recoveredContent = content("recovery body B");
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredContent,
        recoveryConfirmed,
      ),
    ).toBe(true);
    const oldSelection = { from: 5, to: 5 };
    runtime.setSelection(oldSelection);

    const hostContent = content("closed host body C");
    const hostSelection = { from: 9, to: 9 };
    const closedDocument = landingDocument("draft-a", 2, "closed host body C");
    const acceptedClose = {
      ...closedDocument,
      portable: {
        ...closedDocument.portable,
        content: hostContent,
        selection: hostSelection,
        closed: true,
      },
    };
    let observedClosedRow = false;
    const unsubscribe = useLandingDraftStore.subscribe((state) => {
      const row = state.drafts.find((draft) => draft.id === "draft-a");
      if (!row?.closed) return;
      observedClosedRow = true;
      expect(row).toMatchObject({
        content: hostContent,
        selection: hostSelection,
      });
      unsubscribe();
      draftRuntimeRegistry.detach("draft-a");
    });

    expect(applyLandingHostDocument(acceptedClose, hostContent)).toBe(true);
    unsubscribe();
    vi.advanceTimersByTime(300);

    expect(observedClosedRow).toBe(true);
    expect(runtime.attached()).toBe(false);
    expect(runtime.hasPendingRecovery()).toBe(false);
    expect(recoveryConfirmed).not.toHaveBeenCalled();
    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a"),
    ).toMatchObject({
      content: hostContent,
      selection: hostSelection,
      closed: true,
    });
  });

  it("detaches safely from a synchronous close-state subscriber", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const settled = vi.fn();
    const attempt = runtime.startSubmission(PLACEMENT, settled);
    if (attempt === null) throw new Error("expected a pending submission");
    const recoveredContent = content("recovered body");
    const recoveryConfirmed = vi.fn();
    expect(
      runtime.applyRecoveryUpgrade(
        landingDraftContentFingerprint(runtime.store.getState().content),
        recoveredContent,
        recoveryConfirmed,
      ),
    ).toBe(true);

    const stop = runtime.store.subscribe((state) => {
      if (state.isSubmitting) return;
      stop();
      draftRuntimeRegistry.detach("draft-a");
    });
    runtime.close();

    expect(runtime.attached()).toBe(false);
    expect(runtime.hasPendingRecovery()).toBe(false);
    expect(recoveryConfirmed).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(false);
  });

  it("coalesces a selection into a pending document write as one setDraftContent", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const contentA = content("alpha body");
    const selA = { from: 1, to: 1 };
    const selB = { from: 4, to: 7 };

    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    runtime.setSnapshot(contentA, selA);
    runtime.setSelection(selB);
    // Both still pending - nothing durable yet.
    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);

    expect(setDraftContentSpy).toHaveBeenCalledTimes(1);
    expect(setDraftContentSpy).toHaveBeenCalledWith("draft-a", contentA, selB);
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();

    const durable = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-a");
    expect(durable?.content).toEqual(contentA);
    expect(durable?.selection).toEqual(selB);
  });

  it("setSnapshot supersedes a pending selection-only write with one document write", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const contentA = content("snapshot wins");
    const selA = { from: 2, to: 2 };
    const selB = { from: 9, to: 9 };

    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    runtime.setSelection(selB);
    runtime.setSnapshot(contentA, selA);

    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);

    // Document write fully replaces the earlier selection-only intent - one
    // write lands contentA + selA; no separate setDraftSelection flush.
    expect(setDraftContentSpy).toHaveBeenCalledTimes(1);
    expect(setDraftContentSpy).toHaveBeenCalledWith("draft-a", contentA, selA);
    expect(setDraftSelectionSpy).not.toHaveBeenCalled();

    const durable = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "draft-a");
    expect(durable?.content).toEqual(contentA);
    expect(durable?.selection).toEqual(selA);
  });

  it("detach flushes a selection-only pending write through setDraftSelection", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    runtime.setSnapshot(content("seed"), { from: 1, to: 1 });
    vi.advanceTimersByTime(300);

    const { setDraftContentSpy, setDraftSelectionSpy } = spyRegistryWrites();

    const nextSelection = { from: 3, to: 6 };
    runtime.setSelection(nextSelection);
    // Synchronous detach flush - do not advance timers.
    draftRuntimeRegistry.detach("draft-a");

    expect(setDraftContentSpy).not.toHaveBeenCalled();
    expect(setDraftSelectionSpy).toHaveBeenCalledTimes(1);
    expect(setDraftSelectionSpy).toHaveBeenCalledWith("draft-a", nextSelection);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "draft-a")?.selection,
    ).toEqual(nextSelection);
  });

  it("roots and contents stay correct for a pending selection-only write", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const runtime = draftRuntimeRegistry.attach("draft-a");
    if (runtime === null) throw new Error("expected keyed draft runtime");

    const seeded = imageContent("live-hash");
    runtime.setSnapshot(seeded, { from: 1, to: 1 });
    vi.advanceTimersByTime(300);

    const rootsBefore = new Set(runtime.roots());
    const contentsBefore = runtime.contents();
    expect(rootsBefore).toEqual(new Set(["live-hash"]));
    expect(contentsBefore).toEqual([seeded]);

    runtime.setSelection({ from: 2, to: 2 });

    // Pending selection-only has no `.content` - must not throw or invent a
    // phantom root; store live content/attachmentRoots already cover it.
    expect(() => runtime.roots()).not.toThrow();
    expect(() => runtime.contents()).not.toThrow();
    expect(runtime.roots()).toEqual(rootsBefore);
    expect(runtime.contents()).toEqual(contentsBefore);
    expect(draftRuntimeRegistry.liveImageRoots()).toEqual(
      new Set(["live-hash"]),
    );
    expect(draftRuntimeRegistry.liveContents()).toEqual([seeded]);
  });

  // Owner ruling for unsent drafts: "Clear them in every window".
  it("drops every runtime when its window hears another window's Clear, writing nothing and rooting no image it held", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      useLandingDraftStore.getState().createDraftWithId("draft-a", null);
      const runtime = draftRuntimeRegistry.attach("draft-a");
      if (runtime === null) throw new Error("expected keyed draft runtime");
      runtime.setSnapshot(imageContent("cleared-hash"), null);
      expect(draftRuntimeRegistry.liveImageRoots()).toContain("cleared-hash");

      await main.service.clear({ requestId: "clear" });
      vi.advanceTimersByTime(300);

      expect(draftRuntimeRegistry.liveImageRoots()).toEqual(new Set());
      expect(draftRuntimeRegistry.getOrHydrate("draft-a")).toBeNull();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
    } finally {
      await main.close();
    }
  });

  it("drops the runtimes from before a Clear its window's landing projection applied first, and keeps what a new runtime types before the Clear's notice", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      useLandingDraftStore.getState().createDraftWithId("draft-a", null);
      const old = draftRuntimeRegistry.attach("draft-a");
      if (old === null) throw new Error("expected keyed draft runtime");
      old.setSnapshot(imageContent("cleared-hash"), null);
      main.bridge.holdCleared = true;

      const { revision } = await main.service.clear({ requestId: "clear" });
      applyLandingDraftDesktopProjection({
        landingClearRevision: revision,
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        landingDrafts: [],
        activeLandingDraftId: null,
      });

      expect(draftRuntimeRegistry.liveImageRoots()).toEqual(new Set());
      expect(draftRuntimeRegistry.getOrHydrate("draft-a")).toBeNull();
      useLandingDraftStore.getState().createDraftWithId("draft-b", null);
      const fresh = draftRuntimeRegistry.attach("draft-b");
      if (fresh === null) throw new Error("expected keyed draft runtime");
      fresh.setSnapshot(content("typed after the projection"), null);
      main.bridge.releaseCleared();
      await vi.advanceTimersByTimeAsync(300);

      expect(
        useLandingDraftStore
          .getState()
          .drafts.map(({ id, content: kept }) => [id, kept]),
      ).toEqual([["draft-b", content("typed after the projection")]]);
    } finally {
      await main.close();
    }
  });
});
