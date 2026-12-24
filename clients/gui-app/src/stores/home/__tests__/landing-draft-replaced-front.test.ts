import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  IStreamSession,
  ServerFrameHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  landingDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { setMobileApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  resumableLandingDraftId,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

const ACCOUNT_A = "replaced-front-account-a";
const ACCOUNT_B = "replaced-front-account-b";
const HOST = OWNER_HOST_ID;
const OLD_ID = "replaced-front-old";

function typed(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

interface ControlledStream {
  readonly client: never;
  readonly started: Promise<void>;
  readonly emit: (frame: Parameters<ServerFrameHandler>[0]) => void;
}

function controlledStream(): ControlledStream {
  const started = Promise.withResolvers<void>();
  let onFrame: ServerFrameHandler | null = null;
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) => {
      onFrame = handler;
    },
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return {
    client: {
      subscribeAtVersion: () => {
        started.resolve();
        return session;
      },
    } as never,
    started: started.promise,
    emit: (frame) => onFrame?.(frame, null),
  };
}

function bindAccount(accountId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: accountId, userName: accountId, email: "" },
    contextMetadata: { userId: accountId, username: accountId },
  });
}

function stripIds(): string[] {
  return useTabsStore
    .getState()
    .stripOrder.filter((ref) => ref.kind === "draft")
    .map(({ id }) => id);
}

function frontId(): string | null {
  const state = useTabsStore.getState();
  const active = state.items.find(({ id }) => id === state.activeItemId);
  return active?.kind === "tab" && active.ref.kind === "draft"
    ? active.ref.id
    : null;
}

function openTab(id: string, value: string): void {
  const store = useLandingDraftStore.getState();
  if (!store.drafts.some((draft) => draft.id === id)) {
    store.createDraftWithId(id, null);
    useLandingDraftStore.getState().setDraftContent(id, typed(value), null);
  }
  useLandingDraftStore.getState().openDraft(id);
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: id,
    settings: null,
    create: true,
  });
}

async function startSession(
  rows: readonly DraftDocument[],
  tombstoneIds: readonly string[],
  hostId: string,
): Promise<ControlledStream> {
  const stream = controlledStream();
  acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (method: string) =>
        method === "drafts.list"
          ? Promise.resolve({
              drafts: rows,
              tombstones: tombstoneIds.map((draftId, index) => ({
                draftId,
                revision: index + 2,
              })),
              snapshotSeq: 0,
              scopeId: null,
            })
          : Promise.reject(new Error(`unexpected ${method}`)),
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  await stream.started;
  return stream;
}

async function loadOldDraft(): Promise<ControlledStream> {
  const stream = await startSession(
    [landingDocument(OLD_ID, 1, "old draft text")],
    [],
    HOST,
  );
  await vi.waitFor(() => {
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === OLD_ID),
    ).toBe(true);
  });
  openTab(OLD_ID, "old draft text");
  return stream;
}

function replacement(
  id: string,
  value: string,
): Extract<DraftDocument, { kind: "landing" }> {
  return {
    ...landingDocument(id, 2, value),
    supersedes: OLD_ID,
  };
}

function emitUpsert(
  stream: ControlledStream,
  document: Extract<DraftDocument, { kind: "landing" }>,
  storeSeq: number,
): void {
  stream.emit({
    kind: "upsert",
    hasBinaryPayload: false,
    storeSeq,
    draftId: document.draftId,
    revision: document.revision,
    draft: document,
  });
}

function emitDelete(
  stream: ControlledStream,
  draftId: string,
  storeSeq: number,
): void {
  stream.emit({
    kind: "delete",
    hasBinaryPayload: false,
    storeSeq,
    draftId,
    revision: 2,
  });
}

async function flushFrameWork(milliseconds: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(milliseconds);
}

function expectInDrafts(
  id: string,
  value: string,
  activeId: string | null,
): void {
  expect(stripIds()).not.toContain(id);
  expect(frontId()).toBe(activeId);
  expect(
    useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
      ?.content,
  ).toEqual(typed(value));
  expect(
    listDraftInventory({
      scope: { surface: "landing", activeDraftId: activeId },
      filter: "current",
      landing: useLandingDraftStore.getState().drafts,
      composer: {},
      newChat: {},
      openChatDraftKeys: new Set(),
      liveSessionHostIds: new Set(),
    }).map(({ id: rowId }) => rowId),
  ).toContain(id);
}

function expectOpenInFront(
  id: string,
  value: string,
  expectedStrip: readonly string[],
): void {
  expect(stripIds()).toEqual(expectedStrip);
  expect(frontId()).toBe(id);
  expect(
    useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
      ?.content,
  ).toEqual(typed(value));
}

beforeEach(async () => {
  setMobileApp(false);
  window.localStorage.clear();
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  draftRuntimeRegistry.resetForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  bindAccount(ACCOUNT_A);
  __resetTabSyncCoordinatorForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
});

afterEach(() => {
  vi.useRealTimers();
  setMobileApp(false);
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  draftRuntimeRegistry.resetForTesting();
  __resetTabSyncCoordinatorForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  window.localStorage.clear();
});

describe("a replacement after a front draft is deleted", () => {
  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])(
    "installs the replacement after a 2 ms delete on $label",
    async ({ mobile }) => {
      setMobileApp(mobile);
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      const next = replacement("replacement-after-delete", "replacement words");
      emitUpsert(stream, next, 1);
      await flushFrameWork(2);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.some((draft) => draft.id === next.draftId),
      ).toBe(false);
      emitDelete(stream, OLD_ID, 2);
      await flushFrameWork(20);

      expectOpenInFront(next.draftId, "replacement words", [next.draftId]);
      if (mobile) expect(resumableLandingDraftId()).toBe(next.draftId);
    },
  );

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])(
    "installs the replacement 50 ms after deletion on $label",
    async ({ mobile }) => {
      setMobileApp(mobile);
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      emitDelete(stream, OLD_ID, 1);
      await flushFrameWork(50);
      const next = replacement("replacement-after-delete", "replacement words");
      emitUpsert(stream, next, 2);
      await flushFrameWork(20);

      expectOpenInFront(next.draftId, "replacement words", [next.draftId]);
      if (mobile) expect(resumableLandingDraftId()).toBe(next.draftId);
    },
  );

  it("keeps the background tab when a fast replacement takes the deleted front", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab("background-x", "background X");
    openTab(OLD_ID, "old draft text");
    const next = replacement("replacement-with-background", "new front words");
    emitUpsert(stream, next, 1);
    await flushFrameWork(2);
    emitDelete(stream, OLD_ID, 2);
    await flushFrameWork(20);

    expectOpenInFront(next.draftId, "new front words", [
      "background-x",
      next.draftId,
    ]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "background-x")?.content,
    ).toEqual(typed("background X"));
  });

  it("keeps the replacement in front when another background draft is deleted between frames", async () => {
    const background = landingDocument("background-y", 1, "background Y");
    const stream = await startSession(
      [landingDocument(OLD_ID, 1, "old draft text"), background],
      [],
      HOST,
    );
    await vi.waitFor(() => {
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual(expect.arrayContaining([OLD_ID, "background-y"]));
    });
    vi.useFakeTimers();
    openTab("background-y", "background Y");
    openTab(OLD_ID, "old draft text");
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    emitDelete(stream, "background-y", 2);
    await flushFrameWork(50);
    const next = replacement(
      "replacement-after-second-delete",
      "new front words",
    );
    emitUpsert(stream, next, 3);
    await flushFrameWork(20);

    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === "background-y"),
    ).toBe(false);
    expectOpenInFront(next.draftId, "new front words", [next.draftId]);
  });

  it.each([
    {
      label: "delete frame",
      platform: "desktop",
      mobile: false,
      listingTombstone: false,
    },
    {
      label: "delete frame",
      platform: "phone",
      mobile: true,
      listingTombstone: false,
    },
    {
      label: "listed tombstone",
      platform: "desktop",
      mobile: false,
      listingTombstone: true,
    },
    {
      label: "listed tombstone",
      platform: "phone",
      mobile: true,
      listingTombstone: true,
    },
  ])(
    "keeps pending editor text ahead of the $label on $platform",
    async ({ mobile, listingTombstone }) => {
      setMobileApp(mobile);
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
      if (runtime === null) throw new Error("expected the draft runtime");
      runtime.setSnapshot(typed("all words still in the editor"), null);
      if (listingTombstone) {
        releaseDraftMirrorSession(HOST);
        const listed = await startSession([], [OLD_ID], HOST);
        const next = replacement(
          "replacement-after-pending-edit",
          "different host words",
        );
        emitUpsert(listed, next, 2);
        await flushFrameWork(20);
      } else {
        emitDelete(stream, OLD_ID, 1);
        await flushFrameWork(0);
        const next = replacement(
          "replacement-after-pending-edit",
          "different host words",
        );
        emitUpsert(stream, next, 2);
        await flushFrameWork(20);
      }

      expectOpenInFront(OLD_ID, "all words still in the editor", [OLD_ID]);
      expectInDrafts(
        "replacement-after-pending-edit",
        "different host words",
        OLD_ID,
      );
      if (mobile) expect(resumableLandingDraftId()).toBe(OLD_ID);
    },
  );

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])("keeps a stored unsent edit on $label", async ({ mobile }) => {
    setMobileApp(mobile);
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    useLandingDraftStore
      .getState()
      .setDraftContent(OLD_ID, typed("stored unsent words"), null);
    const next = replacement(
      "replacement-after-stored-edit",
      "different host words",
    );
    emitUpsert(stream, next, 1);
    await flushFrameWork(2);
    emitDelete(stream, OLD_ID, 2);
    await flushFrameWork(20);

    expectOpenInFront(OLD_ID, "stored unsent words", [OLD_ID]);
    expectInDrafts(next.draftId, "different host words", OLD_ID);
    if (mobile) expect(resumableLandingDraftId()).toBe(OLD_ID);
  });

  it("drops the one-use record when the person chooses Z", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab("strip-z", "Z words");
    openTab("strip-x", "X words");
    openTab(OLD_ID, "old draft text");
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    openTab("strip-z", "Z words");
    const next = replacement("replacement-after-z", "replacement words");
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "replacement words", "strip-z");
    expect(stripIds()).toEqual(["strip-z", "strip-x"]);
  });

  it("drops the one-use record when the person chooses Z and then X", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab("strip-z", "Z words");
    openTab("strip-x", "X words");
    openTab(OLD_ID, "old draft text");
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    openTab("strip-z", "Z words");
    openTab("strip-x", "X words");
    const next = replacement("replacement-after-x", "replacement words");
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "replacement words", "strip-x");
    expect(stripIds()).toEqual(["strip-z", "strip-x"]);
  });

  it("drops the one-use record when the tab that came forward is closed", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab("close-forwarded", "forwarded words");
    openTab(OLD_ID, "old draft text");
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    tabCommandCoordinator.closeRef({ kind: "draft", id: "close-forwarded" });
    const next = replacement("replacement-after-close", "replacement words");
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "replacement words", null);
    expect(stripIds()).toEqual([]);
  });

  it("does not remember a front draft the person closed before host deletion", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    const next = replacement(
      "replacement-after-front-close",
      "replacement words",
    );
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "replacement words", null);
    expect(stripIds()).toEqual([]);
  });

  it("does not remember a clean draft that was behind X when deleted", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab("front-x", "X words");
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    const next = replacement(
      "replacement-after-background-delete",
      "replacement words",
    );
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "replacement words", "front-x");
    expect(stripIds()).toEqual(["front-x"]);
  });

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])(
    "clears the one-use record across an account change on $label",
    async ({ mobile }) => {
      setMobileApp(mobile);
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      emitDelete(stream, OLD_ID, 1);
      await flushFrameWork(0);
      bindAccount(ACCOUNT_B);
      bindAccount(ACCOUNT_A);
      const resumed = await startSession([], [], HOST);
      const next = replacement(
        "replacement-after-account-switch",
        "replacement words",
      );
      emitUpsert(resumed, next, 2);
      await flushFrameWork(20);

      expectInDrafts(next.draftId, "replacement words", null);
      expect(stripIds()).toEqual([]);
    },
  );

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])("uses the deletion record only once on $label", async ({ mobile }) => {
    setMobileApp(mobile);
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(50);
    const first = replacement("first-replacement", "first replacement words");
    emitUpsert(stream, first, 2);
    await flushFrameWork(20);
    const second = replacement(
      "second-replacement",
      "second replacement words",
    );
    emitUpsert(stream, second, 3);
    await flushFrameWork(20);

    expectOpenInFront(first.draftId, "first replacement words", [
      first.draftId,
    ]);
    expectInDrafts(second.draftId, "second replacement words", first.draftId);
    if (mobile) expect(resumableLandingDraftId()).toBe(first.draftId);
  });
});
