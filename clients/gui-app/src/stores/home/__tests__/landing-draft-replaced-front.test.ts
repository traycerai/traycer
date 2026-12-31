import { keepUnsentLandingContent } from "@/stores/home/landing-draft-store";
import { forgetLandingSave } from "@/lib/drafts/landing-save-evidence";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import {
  checkedComputerDrafts,
  CHECKED_DRAFT_MANIFEST,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  registerPersonalDraftComputers,
  forgetDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  IStreamSession,
  ServerFrameHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { landingDraftKey, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  captureUnhandledRejections,
  drainRejections,
} from "@/lib/drafts/__tests__/unhandled-rejections";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { tabRefKey } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import {
  landingDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { setMobileApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingDraftOpenHere,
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

/** Refuses to grow the stored drafts, as a full storage does. */
function refuseLongLandingDraftWrites(): {
  readonly refusals: () => number;
  readonly restore: () => void;
} {
  const key = landingDraftKey(ACCOUNT_A);
  const storedLength = window.localStorage.getItem(key)?.length ?? 0;
  const setItem = Storage.prototype.setItem.bind(window.localStorage);
  let refusals = 0;
  const spy = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((writeKey, value) => {
      if (writeKey === key && value.length > storedLength) {
        refusals += 1;
        throw new DOMException("storage quota exceeded", "QuotaExceededError");
      }
      setItem(writeKey, value);
    });
  return { refusals: () => refusals, restore: () => spy.mockRestore() };
}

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

function stripKeys(): string[] {
  return useTabsStore.getState().stripOrder.map(tabRefKey);
}

function selectedRefKey(): string | null {
  const state = useTabsStore.getState();
  if (state.activeItemId === null) return null;
  const active = state.items.find(({ id }) => id === state.activeItemId);
  if (active === undefined) return null;
  if (active.kind === "tab") return tabRefKey(active.ref);
  const side = active[active.focusedSide];
  return side.kind === "tab" ? tabRefKey(side.ref) : null;
}

function addTaskTab(id: string): TabRef {
  useEpicCanvasStore.getState().openEpicTabWithId(id, `epic-${id}`, "Task");
  return { kind: "epic", id };
}

function selectRef(ref: TabRef): void {
  const activation = tabCommandCoordinator.activateTab({ kind: "ref", ref });
  if (activation === null)
    throw new Error(`could not select ${tabRefKey(ref)}`);
}

function expectLayout(
  refs: readonly TabRef[],
  selectedRef: TabRef | null,
  activeDraftId: string | null,
): void {
  expect(stripKeys()).toEqual(refs.map(tabRefKey));
  expect(selectedRefKey()).toBe(
    selectedRef === null ? null : tabRefKey(selectedRef),
  );
  expect(useLandingDraftStore.getState().activeDraftId).toBe(activeDraftId);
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
  await settleLandingAppliesForTests();
  expect(
    useLandingDraftStore.getState().drafts.some((draft) => draft.id === OLD_ID),
  ).toBe(true);
  openTab(OLD_ID, "old draft text");
  return stream;
}

async function loadRows(
  rows: readonly Extract<DraftDocument, { kind: "landing" }>[],
): Promise<ControlledStream> {
  const stream = await startSession(rows, [], HOST);
  await settleLandingAppliesForTests();
  expect(
    rows.every((row) =>
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === row.draftId),
    ),
  ).toBe(true);
  return stream;
}

function omitListedDraft(draftId: string): void {
  const state = useLandingDraftStore.getState();
  const draft = state.drafts.find(({ id }) => id === draftId);
  if (draft === undefined || draft.adoption.state !== "adopted")
    throw new Error("expected an adopted draft from the host listing");
  const omittedDrafts = new Map(state.omittedDrafts);
  omittedDrafts.set(draftId, {
    id: draftId,
    adoptionHostId: draft.adoption.hostId,
    closed:
      draft.pendingView?.kind === "close-requested"
        ? "requested"
        : draft.closed,
    closedOnThisDevice: draft.closedOnThisDevice === true,
  });
  useLandingDraftStore.setState({
    drafts: state.drafts.filter(({ id }) => id !== draftId),
    omittedDrafts,
  });
}

async function reloadLandingAndTabs(): Promise<void> {
  const tabKey = persistKey(STORE_KEYS.tabs);
  const storedDrafts = window.localStorage.getItem(landingDraftKey(ACCOUNT_A));
  const storedTabs = window.localStorage.getItem(tabKey);
  if (storedDrafts === null || storedTabs === null)
    throw new Error("the landing and tab stores did not persist before reload");
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
  const ready = Promise.withResolvers<void>();
  installTabSyncCoordinator({ readyPromise: ready.promise });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.setItem(landingDraftKey(ACCOUNT_A), storedDrafts);
  window.localStorage.setItem(tabKey, storedTabs);
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();
  ready.resolve();
  await ready.promise;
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

function replacementOf(
  id: string,
  predecessorId: string,
  value: string,
): Extract<DraftDocument, { kind: "landing" }> {
  return {
    ...landingDocument(id, 2, value),
    supersedes: predecessorId,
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
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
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
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  window.localStorage.clear();
});

describe("a replacement after an open draft is deleted", () => {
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
    { label: "overtaken", deleteFirst: false },
    { label: "deletion first", deleteFirst: true },
  ])(
    "keeps a background tab's place on desktop when $label",
    async ({ deleteFirst }) => {
      const stream = await loadRows([
        landingDocument(OLD_ID, 1, "background draft text"),
      ]);
      vi.useFakeTimers();
      openTab(OLD_ID, "background draft text");
      const task = addTaskTab("task-t");
      const x = addTaskTab("task-x");
      selectRef(task);
      const next = replacement("background-successor", "replacement text");

      if (deleteFirst) {
        emitDelete(stream, OLD_ID, 1);
        await flushFrameWork(50);
        emitUpsert(stream, next, 2);
      } else {
        emitUpsert(stream, next, 1);
        await flushFrameWork(2);
        emitDelete(stream, OLD_ID, 2);
      }
      await flushFrameWork(20);

      expectLayout([{ kind: "draft", id: next.draftId }, task, x], task, null);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === next.draftId)?.content,
      ).toEqual(typed("replacement text"));
    },
  );

  it.each([
    { label: "overtaken", deleteFirst: false },
    { label: "deletion first", deleteFirst: true },
  ])(
    "keeps the phone's background tab place when $label",
    async ({ deleteFirst }) => {
      setMobileApp(true);
      const stream = await loadRows([
        landingDocument(OLD_ID, 1, "phone background draft"),
      ]);
      vi.useFakeTimers();
      openTab(OLD_ID, "phone background draft");
      const task = addTaskTab("phone-task-t");
      selectRef(task);
      const next = replacement(
        "phone-background-successor",
        "phone replacement",
      );

      if (deleteFirst) {
        emitDelete(stream, OLD_ID, 1);
        await flushFrameWork(50);
        emitUpsert(stream, next, 2);
      } else {
        emitUpsert(stream, next, 1);
        await flushFrameWork(2);
        emitDelete(stream, OLD_ID, 2);
      }
      await flushFrameWork(20);

      expectLayout([{ kind: "draft", id: next.draftId }, task], task, null);
      expect(resumableLandingDraftId()).toBe(next.draftId);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === next.draftId)?.content,
      ).toEqual(typed("phone replacement"));
    },
  );

  it.each([
    {
      label: "A replacement first",
      replacementOrder: ["A", "B"] as const,
      deletionFirst: false,
    },
    {
      label: "B replacement first",
      replacementOrder: ["B", "A"] as const,
      deletionFirst: false,
    },
    {
      label: "both deletions first",
      replacementOrder: ["A", "B"] as const,
      deletionFirst: true,
    },
  ])(
    "restores both background tabs in order when $label",
    async ({ replacementOrder, deletionFirst }) => {
      const stream = await loadRows([
        landingDocument("draft-a", 1, "A text"),
        landingDocument("draft-b", 1, "B text"),
      ]);
      vi.useFakeTimers();
      openTab("draft-a", "A text");
      const task = addTaskTab("two-task-t");
      openTab("draft-b", "B text");
      const x = addTaskTab("two-task-x");
      selectRef(task);
      const successors = {
        A: replacementOf("draft-a-next", "draft-a", "A replacement"),
        B: replacementOf("draft-b-next", "draft-b", "B replacement"),
      };
      if (deletionFirst) {
        emitDelete(stream, "draft-a", 1);
        emitDelete(stream, "draft-b", 2);
        await flushFrameWork(50);
        replacementOrder.forEach((name, index) =>
          emitUpsert(stream, successors[name], index + 3),
        );
      } else {
        replacementOrder.forEach((name, index) =>
          emitUpsert(stream, successors[name], index + 1),
        );
        await flushFrameWork(2);
        emitDelete(stream, "draft-a", 3);
        emitDelete(stream, "draft-b", 4);
      }
      await flushFrameWork(20);

      expectLayout(
        [
          { kind: "draft", id: successors.A.draftId },
          task,
          { kind: "draft", id: successors.B.draftId },
          x,
        ],
        task,
        null,
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === successors.A.draftId)?.content,
      ).toEqual(typed("A replacement"));
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === successors.B.draftId)?.content,
      ).toEqual(typed("B replacement"));
    },
  );

  it.each([
    {
      label: "A replacement first, overtaken",
      replacementOrder: ["A", "B"] as const,
      deletionFirst: false,
    },
    {
      label: "B replacement first, overtaken",
      replacementOrder: ["B", "A"] as const,
      deletionFirst: false,
    },
    {
      label: "A replacement first after deletion",
      replacementOrder: ["A", "B"] as const,
      deletionFirst: true,
    },
  ])(
    "restores the active draft's place when $label",
    async ({ replacementOrder, deletionFirst }) => {
      const stream = await loadRows([
        landingDocument("front-a", 1, "A text"),
        landingDocument("background-b", 1, "B text"),
      ]);
      vi.useFakeTimers();
      openTab("background-b", "B text");
      openTab("front-a", "A text");
      const task = addTaskTab("active-task-t");
      selectRef({ kind: "draft", id: "front-a" });
      const successors = {
        A: replacementOf("front-a-next", "front-a", "A replacement"),
        B: replacementOf("background-b-next", "background-b", "B replacement"),
      };

      if (deletionFirst) {
        emitDelete(stream, "front-a", 1);
        emitDelete(stream, "background-b", 2);
        await flushFrameWork(50);
        replacementOrder.forEach((name, index) =>
          emitUpsert(stream, successors[name], index + 3),
        );
      } else {
        replacementOrder.forEach((name, index) =>
          emitUpsert(stream, successors[name], index + 1),
        );
        await flushFrameWork(2);
        emitDelete(stream, "front-a", 3);
        emitDelete(stream, "background-b", 4);
      }
      await flushFrameWork(20);

      expectLayout(
        [
          { kind: "draft", id: successors.B.draftId },
          { kind: "draft", id: successors.A.draftId },
          task,
        ],
        { kind: "draft", id: successors.A.draftId },
        successors.A.draftId,
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === successors.A.draftId)?.content,
      ).toEqual(typed("A replacement"));
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === successors.B.draftId)?.content,
      ).toEqual(typed("B replacement"));
    },
  );

  it.each([
    { label: "T selected", selectA: false },
    { label: "A selected", selectA: true },
  ])(
    "keeps the deleted draft's place while another open draft is re-keyed with $label",
    async ({ selectA }) => {
      const stream = await loadRows([
        landingDocument("place-c", 1, "C text"),
        landingDocument("place-a", 1, "A text"),
      ]);
      vi.useFakeTimers();
      openTab("place-c", "C text");
      openTab("place-a", "A text");
      const task = addTaskTab("place-task-t");
      selectRef(selectA ? { kind: "draft", id: "place-a" } : task);
      emitDelete(stream, "place-a", 1);
      await flushFrameWork(0);
      const cNext = replacementOf("place-c-next", "place-c", "C replacement");
      emitUpsert(stream, cNext, 2);
      await flushFrameWork(20);
      emitDelete(stream, "place-c", 3);
      await flushFrameWork(20);
      const aNext = replacementOf("place-a-next", "place-a", "A replacement");
      emitUpsert(stream, aNext, 4);
      await flushFrameWork(20);

      expectLayout(
        [
          { kind: "draft", id: cNext.draftId },
          { kind: "draft", id: aNext.draftId },
          task,
        ],
        selectA ? { kind: "draft", id: aNext.draftId } : task,
        selectA ? aNext.draftId : null,
      );
    },
  );

  it("restores a split draft as its own tab before the task side", async () => {
    const stream = await loadRows([
      landingDocument("split-a", 1, "split draft text"),
    ]);
    vi.useFakeTimers();
    const aRef: TabRef = { kind: "draft", id: "split-a" };
    openTab("split-a", "split draft text");
    const task = addTaskTab("split-task-t");
    const splitId = "draft-task-split";
    useTabsStore.getState().pair({
      left: aRef,
      right: task,
      splitId,
      leftRatio: 0.5,
    });
    useTabsStore.getState().focusSplitSide({ splitId, side: "right" });
    const x = addTaskTab("split-task-x");
    selectRef(task);
    const next = replacementOf("split-a-next", "split-a", "split replacement");
    emitUpsert(stream, next, 1);
    await flushFrameWork(2);
    emitDelete(stream, "split-a", 2);
    await flushFrameWork(20);

    expectLayout([{ kind: "draft", id: next.draftId }, task, x], task, null);
  });

  it("restores an omitted draft's place after a reload and another host's tombstone", async () => {
    await loadOldDraft();
    vi.useFakeTimers();
    const task = addTaskTab("omitted-task-t");
    selectRef(task);
    omitListedDraft(OLD_ID);
    await vi.waitFor(() => {
      expect(window.localStorage.getItem(landingDraftKey(ACCOUNT_A))).toContain(
        OLD_ID,
      );
    });
    await reloadLandingAndTabs();
    expectLayout([{ kind: "draft", id: OLD_ID }, task], task, null);

    await startSession([], [OLD_ID], "other-host");
    await vi.waitFor(() => {
      expect(useLandingDraftStore.getState().omittedDrafts.has(OLD_ID)).toBe(
        false,
      );
    });
    releaseDraftMirrorSession("other-host");
    vi.useRealTimers();
    const next = replacement("omitted-successor", "replacement after reload");
    await startSession([next], [], "third-host");
    expectLayout([{ kind: "draft", id: next.draftId }, task], task, null);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === next.draftId)?.content,
    ).toEqual(typed("replacement after reload"));
  });

  it("keeps X selected when the person chooses it before the replacement", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    openTab(OLD_ID, "old draft text");
    const task = addTaskTab("selection-task-t");
    const x = addTaskTab("selection-task-x");
    selectRef(task);
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    selectRef(x);
    const next = replacement("selection-successor", "selection replacement");
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "selection replacement", null);
    expectLayout([task, x], x, null);
  });

  it("does not restore a background tab the person closed before deletion", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    const task = addTaskTab("close-background-task-t");
    selectRef(task);
    tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    const next = replacement(
      "closed-background-successor",
      "closed replacement",
    );
    emitUpsert(stream, next, 2);
    await flushFrameWork(20);

    expectInDrafts(next.draftId, "closed replacement", null);
    expectLayout([task], task, null);
  });

  it("does not make a place from an absent listing for a background draft", async () => {
    await loadOldDraft();
    vi.useFakeTimers();
    const task = addTaskTab("absent-background-task-t");
    const x = addTaskTab("absent-background-task-x");
    selectRef(task);
    releaseDraftMirrorSession(HOST);
    vi.useRealTimers();
    await loadRows([]);
    expectLayout([task, x], task, null);
    releaseDraftMirrorSession(HOST);
    const next = replacement(
      "absent-background-successor",
      "absent replacement",
    );
    await startSession([next], [], "third-host");

    expectInDrafts(next.draftId, "absent replacement", null);
    expectLayout([task, x], task, null);
  });

  it("clears a background place across an account change", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    const task = addTaskTab("account-background-task-t");
    selectRef(task);
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    bindAccount(ACCOUNT_B);
    bindAccount(ACCOUNT_A);
    vi.useRealTimers();
    const next = replacement(
      "account-background-successor",
      "account replacement",
    );
    await startSession([next], [], "third-host");

    expectInDrafts(next.draftId, "account replacement", null);
    expectLayout([task], task, null);
  });

  it("keeps an already-local closed successor closed", async () => {
    const closedDocument = landingDocument(
      "already-closed-successor",
      1,
      "saved closed text",
    );
    const next = {
      ...closedDocument,
      portable: {
        ...closedDocument.portable,
        closed: true,
      },
    };
    const stream = await loadRows([
      landingDocument(OLD_ID, 1, "old draft text"),
      next,
    ]);
    openTab(next.draftId, "saved closed text");
    useLandingDraftStore.getState().closeDraft(next.draftId);
    vi.useFakeTimers();
    openTab(OLD_ID, "old draft text");
    const task = addTaskTab("closed-successor-task-t");
    selectRef(task);
    emitDelete(stream, OLD_ID, 1);
    await flushFrameWork(0);
    emitUpsert(
      stream,
      replacementOf("already-closed-successor", OLD_ID, "updated closed text"),
      2,
    );
    await flushFrameWork(20);

    expectLayout([task], task, null);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === next.draftId)?.closed,
    ).toBe(true);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === next.draftId)?.content,
    ).toEqual(typed("saved closed text"));
  });

  it.each([
    { label: "stored words", editorSnapshot: false },
    { label: "editor words", editorSnapshot: true },
  ])(
    "keeps unsent background $label in its place",
    async ({ editorSnapshot }) => {
      const stream = await loadOldDraft();
      const task = addTaskTab(`unsent-task-${String(editorSnapshot)}`);
      selectRef(task);
      const words = editorSnapshot ? "editor words" : "stored words";
      vi.useFakeTimers();
      if (editorSnapshot) {
        const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
        if (runtime === null) throw new Error("expected the draft runtime");
        runtime.setSnapshot(typed(words), null);
      } else {
        useLandingDraftStore
          .getState()
          .setDraftContent(OLD_ID, typed(words), null);
      }
      const next = replacement("unsent-background-successor", "host words");
      emitUpsert(stream, next, 1);
      await flushFrameWork(2);
      emitDelete(stream, OLD_ID, 2);
      await flushFrameWork(20);

      expectLayout([{ kind: "draft", id: OLD_ID }, task], task, null);
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === OLD_ID)
          ?.content,
      ).toEqual(typed(words));
      expectInDrafts(next.draftId, "host words", null);
    },
  );

  it("uses a deleted background place only for the first successor", async () => {
    const stream = await loadOldDraft();
    vi.useFakeTimers();
    const task = addTaskTab("one-use-task-t");
    const x = addTaskTab("one-use-task-x");
    selectRef(task);
    const first = replacement("one-use-first", "first replacement");
    emitUpsert(stream, first, 1);
    await flushFrameWork(2);
    emitDelete(stream, OLD_ID, 2);
    await flushFrameWork(20);
    const second = replacement("one-use-second", "second replacement");
    emitUpsert(stream, second, 3);
    await flushFrameWork(20);

    expectLayout([{ kind: "draft", id: first.draftId }, task, x], task, null);
    expectInDrafts(second.draftId, "second replacement", null);
  });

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

  it("returns a fast front replacement to its original strip place", async () => {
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
      next.draftId,
      "background-x",
    ]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "background-x")?.content,
    ).toEqual(typed("background X"));
  });

  it("keeps the replacement in front when another background draft is deleted between frames", async () => {
    const background = landingDocument("background-y", 1, "background Y");
    const stream = await loadRows([
      landingDocument(OLD_ID, 1, "old draft text"),
      background,
    ]);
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
    { label: "delete frame", listingTombstone: false, pendingText: true },
    { label: "delete frame", listingTombstone: false, pendingText: false },
    { label: "listed tombstone", listingTombstone: true, pendingText: true },
    { label: "listed tombstone", listingTombstone: true, pendingText: false },
  ])(
    "handles full storage for $label with pendingText=$pendingText",
    async ({ listingTombstone, pendingText }) => {
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
      if (runtime === null) throw new Error("expected the draft runtime");
      if (pendingText)
        runtime.setSnapshot(
          typed("all editor words survive full storage"),
          null,
        );
      else runtime.setSelection({ from: 4, to: 4 });

      const storage = refuseLongLandingDraftWrites();
      const unhandled = captureUnhandledRejections();
      onTestFinished(() => {
        unhandled.stop();
        storage.restore();
      });
      if (listingTombstone) {
        releaseDraftMirrorSession(HOST);
        await startSession([], [OLD_ID], HOST);
      } else {
        emitDelete(stream, OLD_ID, 1);
        await flushFrameWork(20);
      }

      expect(storage.refusals()).toBeGreaterThan(0);
      const draft = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === OLD_ID);
      if (pendingText) {
        expectOpenInFront(OLD_ID, "all editor words survive full storage", [
          OLD_ID,
        ]);
        if (draft === undefined) throw new Error("expected the open draft");
        expect(draft.generation).toBeGreaterThan(draft.syncedGeneration);
      } else {
        expect(stripIds()).not.toContain(OLD_ID);
        expect(draft).toBeUndefined();
      }

      vi.useRealTimers();
      await drainRejections();
      expect(unhandled.seen).toEqual([]);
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

  it("keeps a clean background draft's place when its replacement arrives", async () => {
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

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === next.draftId)?.content,
    ).toEqual(typed("replacement words"));
    expectLayout(
      [
        { kind: "draft", id: next.draftId },
        { kind: "draft", id: "front-x" },
      ],
      { kind: "draft", id: "front-x" },
      "front-x",
    );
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

it.each([
  "unchanged",
  "same-text",
  "changed",
  "relist-unchanged",
  "relist-changed",
  "edited",
])("keeps a background close across a checked save (%s)", async (order) => {
  registerPersonalDraftComputers(ACCOUNT_A, [HOST]);
  recordNegotiatedHostManifest(HOST, CHECKED_DRAFT_MANIFEST);
  onTestFinished(() => {
    resetNegotiatedManifests();
    forgetDraftComputers();
  });
  const computer = checkedComputerDrafts(HOST, ACCOUNT_A);
  computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "old words"));
  let live = mirrorComputer(mirror, computer);
  await live.listed;
  await settleLandingAppliesForTests();
  openTab(OLD_ID, "old words");
  if (order === "edited")
    useLandingDraftStore
      .getState()
      .setDraftContent(OLD_ID, typed("local words"), null);
  const task = addTaskTab("task");
  selectRef(task);
  if (order.startsWith("relist")) {
    live.release();
    live = mirrorComputer(mirror, computer);
  }
  const revision = order.endsWith("unchanged") ? 1 : 2;
  const words =
    order === "same-text" || revision === 1
      ? "old words"
      : "other computer typed";
  if (revision === 2)
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 2, words));
  tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
  expect(stripKeys()).toEqual(["epic:task"]);
  await live.listed;
  await live.session.flush([OLD_ID]);
  await live.session.drainWrites([OLD_ID]);
  await live.session.refresh();
  await settleLandingAppliesForTests();
  expect(stripKeys()).toEqual(["epic:task"]);
  const rows = useLandingDraftStore.getState().drafts;
  if (order === "edited") {
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id !== OLD_ID)).toMatchObject({
      closed: true,
      content: typed("local words"),
    });
    expect(computer.rows.get(OLD_ID)).toMatchObject({
      revision,
      portable: { content: typed(words) },
    });
    return;
  }
  expect(rows).toMatchObject([
    {
      id: OLD_ID,
      closed: true,
      content: typed(words),
      hostRevision: revision + 1,
    },
  ]);
  expect(computer.rows.get(OLD_ID)).toMatchObject({
    revision: revision + 1,
    portable: { closed: true, content: typed(words) },
  });
});

it("rolls back an independent copy when storage refuses the replacement", async () => {
  await loadOldDraft();
  const before = useLandingDraftStore.getState();
  const storage = refuseLongLandingDraftWrites();
  onTestFinished(storage.restore);
  expect(() =>
    before.forkDraft({ preserve: OLD_ID }, "refused-copy"),
  ).toThrow();
  expect(storage.refusals()).toBeGreaterThan(0);
  expectOpenInFront(OLD_ID, "old draft text", [OLD_ID]);
  expect(useLandingDraftStore.getState().drafts).toEqual(before.drafts);
  expect(useLandingDraftStore.getState().resumeDraftId).toBe(
    before.resumeDraftId,
  );
});

it.each(["open revert", "closed revert", "closed distinct", "view only"])(
  "keeps authored edits across a competing save (%s)",
  async (mode) => {
    registerPersonalDraftComputers(ACCOUNT_A, [HOST]);
    recordNegotiatedHostManifest(HOST, CHECKED_DRAFT_MANIFEST);
    onTestFinished(() => {
      resetNegotiatedManifests();
      forgetDraftComputers();
    });
    const computer = checkedComputerDrafts(HOST, ACCOUNT_A);
    const state = () => useLandingDraftStore.getState();
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "ship today"));
    const live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "ship today");
    if (mode !== "view only") {
      state().setDraftContent(OLD_ID, typed("ship tomorrow"), null);
      const lost = Promise.withResolvers<void>();
      computer.answers = lost.promise;
      computer.onStored = () => lost.reject(new Error("lost reply"));
      await live.session.flush([OLD_ID]);
      await live.session.drainWrites([OLD_ID]);
      expect(computer.rows.get(OLD_ID)).toMatchObject({
        revision: 2,
        portable: { content: typed("ship tomorrow") },
      });
      computer.answers = Promise.resolve();
      delete computer.onStored;
    }
    const local = mode === "closed distinct" ? "ship Wednesday" : "ship today";
    if (mode !== "view only")
      state().setDraftContent(OLD_ID, typed(local), null);
    if (mode !== "open revert") {
      const task = addTaskTab("task");
      selectRef(task);
      tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    }
    computer.rows.set(
      OLD_ID,
      landingDocument(OLD_ID, mode === "view only" ? 2 : 3, "ship next week"),
    );
    await live.session.flush([OLD_ID]);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    if (mode !== "view only")
      expect(state().drafts.find((d) => d.id !== OLD_ID)).toMatchObject({
        content: typed(local),
        closed: mode !== "open revert",
      });
    else expect(state().drafts).toHaveLength(1);
    expect(computer.rows.get(OLD_ID)).toMatchObject({
      portable: { content: typed("ship next week") },
    });
  },
);

it.each(
  ["refresh", "reconnect", "upgrade"].flatMap((order) =>
    ["folder", "blank", "close", "unchanged", "different"].map((change) => ({
      order,
      change,
    })),
  ),
)(
  "guards the installed edit when a store becomes known ($order, $change)",
  async ({ order, change }) => {
    registerPersonalDraftComputers(ACCOUNT_A, [HOST]);
    onTestFinished(() => {
      resetNegotiatedManifests();
      forgetDraftComputers();
    });
    recordNegotiatedHostManifest(HOST, {
      ...CHECKED_DRAFT_MANIFEST,
      "drafts.upsert": { major: 2, minor: order === "upgrade" ? 0 : 1 },
    });
    let id: string | null = null;
    const computer = {
      ...checkedComputerDrafts(HOST, ACCOUNT_A),
      timing: { debounceMs: 40, maxWaitMs: 120 },
      get storeId() {
        return id;
      },
    };
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "base"));
    mirror.bindLandingAdoptionHost(HOST);
    let live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "base");
    if (change === "close") {
      selectRef(addTaskTab("task"));
      tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    } else
      useLandingDraftStore
        .getState()
        .setDraftContent(OLD_ID, typed("written here"), null);
    await live.session.flush([OLD_ID]);
    await live.session.drainWrites([OLD_ID]);
    expect(computer.upserts).toEqual([]);
    if (order !== "refresh") live.release();
    const doc = landingDocument(OLD_ID, change === "different" ? 1 : 2, "");
    const peer = {
      ...doc,
      workspace:
        change === "blank"
          ? null
          : { folders: ["/peer"], primaryPath: "/peer", folderInfoByPath: {} },
      portable: {
        ...doc.portable,
        content: { type: "doc", content: [{ type: "paragraph" }] },
      },
    };
    if (change !== "unchanged") computer.rows.set(OLD_ID, peer);
    id = crypto.randomUUID();
    recordNegotiatedHostManifest(HOST, CHECKED_DRAFT_MANIFEST);
    if (order !== "refresh") {
      live = mirrorComputer(mirror, computer);
      await live.listed;
    }
    await live.session.refresh();
    await settleLandingAppliesForTests();
    if (change === "close") {
      await live.session.flush(null);
      await live.session.drainWrites([OLD_ID]);
      await settleLandingAppliesForTests();
      expect(stripKeys()).toEqual(["epic:task"]);
      const remaining = useLandingDraftStore.getState().drafts;
      expect(remaining).toMatchObject([
        { id: OLD_ID, hostRevision: 2, content: peer.portable.content },
      ]);
      expect(remaining.filter(landingDraftOpenHere)).toEqual([]);
      expect(remaining[0].syncedGeneration).toBe(remaining[0].generation);
    } else {
      await vi.waitFor(
        () =>
          expect(
            [...computer.rows.values()].map((r) =>
              r.kind === "landing" ? r.portable.content : null,
            ),
          ).toContainEqual(typed("written here")),
        { timeout: 2200, interval: 25 },
      );
    }
    if (change === "unchanged") {
      expect(computer.rows.get(OLD_ID)).toMatchObject({
        revision: 2,
        portable: { content: typed("written here") },
      });
      expect(computer.rows.size).toBe(1);
    } else expect(computer.rows.get(OLD_ID)).toEqual(peer);
  },
);

function bindCheckedComputer() {
  registerPersonalDraftComputers(ACCOUNT_A, [HOST]);
  recordNegotiatedHostManifest(HOST, CHECKED_DRAFT_MANIFEST);
  onTestFinished(() => {
    resetNegotiatedManifests();
    forgetDraftComputers();
    forgetLandingSave(OLD_ID, HOST);
  });
  return checkedComputerDrafts(HOST, ACCOUNT_A);
}

it.each(
  ["text", "folder", "setting"].flatMap((field) =>
    ["undo", "restart", "phone"].map((mode) => ({ field, mode })),
  ),
)(
  "preserves a deliberate $field revert before autosave ($mode)",
  async ({ field, mode }) => {
    setMobileApp(mode === "phone");
    const computer = bindCheckedComputer();
    const settings = {
      harnessId: "claude",
      model: "claude-opus-4-7",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    } as const;
    const folder = {
      path: "/tmp/workspace-a",
      name: "workspace-a",
      repoIdentifier: { owner: "traycerai", repo: "workspace-a" },
      hostId: null,
    };
    const state = useLandingDraftStore.getState;
    const seed = landingDocument(OLD_ID, 1, "ship today");
    computer.rows.set(
      OLD_ID,
      field === "setting"
        ? { ...seed, portable: { ...seed.portable, runSettings: settings } }
        : seed,
    );
    let live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "ship today");
    if (field === "folder") {
      state().addDraftResolvedFolders(OLD_ID, [folder]);
      state().removeDraftFolder(OLD_ID, folder.path);
    } else if (field === "setting") {
      state().setDraftSettings(OLD_ID, {
        ...settings,
        reasoningEffort: "medium",
      });
      state().setDraftSettings(OLD_ID, settings);
    } else {
      state().setDraftContent(OLD_ID, typed("ship tomorrow"), null);
      state().setDraftContent(OLD_ID, typed("ship today"), null);
    }
    const [target] = state().drafts;
    if (mode !== "undo") {
      live.release();
      draftRuntimeRegistry.resetForTesting();
      forgetLandingSave(OLD_ID, HOST);
      await reloadLandingAndTabs();
    }
    const peer = landingDocument(OLD_ID, 2, "ship next week");
    computer.rows.set(OLD_ID, peer);
    if (mode !== "undo") {
      live = mirrorComputer(mirror, computer);
      await live.listed;
    }
    await live.session.flush([OLD_ID]);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    expect(computer.rows.get(OLD_ID)).toEqual(peer);
    expect(state().drafts.find((row) => row.id !== OLD_ID)).toMatchObject({
      content: target.content,
      workspace: target.workspace,
      settings: target.settings,
    });
  },
);

it.each([
  "unknown-equal",
  "unknown-lower",
  "unknown-higher",
  "switch-equal",
  "switch-lower",
  "switch-higher",
  "same-store",
])(
  "reopens a closed draft with the current store's text (%s)",
  async (order) => {
    let id: string | null = order.startsWith("unknown")
      ? null
      : crypto.randomUUID();
    const computer = {
      ...bindCheckedComputer(),
      get storeId() {
        return id;
      },
    };
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 2, "base"));
    mirror.bindLandingAdoptionHost(HOST);
    let live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "base");
    selectRef(addTaskTab("task"));
    tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    expect(stripKeys()).toEqual(["epic:task"]);
    if (id === null) {
      await live.session.flush([OLD_ID]);
      await live.session.drainWrites([OLD_ID]);
      expect(computer.upserts).toEqual([]);
    }
    live.release();
    const rev =
      ["lower", "equal", "higher"].findIndex((level) => order.endsWith(level)) +
        1 || 3;
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, rev, "peer words"));
    if (order !== "same-store") id = crypto.randomUUID();
    live = mirrorComputer(mirror, computer);
    await live.listed;
    await live.session.refresh();
    await settleLandingAppliesForTests();
    await live.session.flush(null);
    await live.session.drainWrites([...computer.rows.keys()]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    expect(stripKeys()).toEqual(["epic:task"]);
    openTab(OLD_ID, "base");
    await live.session.flush(null);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    expect(computer.rows.get(OLD_ID)).toMatchObject({
      portable: { content: typed("peer words") },
    });
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { id: OLD_ID, content: typed("peer words") },
    ]);
  },
);

it.each(["during", "after"])(
  "keeps refused Send text when a peer deletion arrives %s create",
  async (order) => {
    const stream = await loadOldDraft();
    const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
    const attempt = runtime?.startSubmission(
      {
        refKey: "draft:test",
        activeItemId: "tab:draft:test",
        focusedRefKey: "draft:test",
        layoutRevision: "test-layout",
      },
      null,
    );
    if (!attempt || !runtime?.markCreateStarted(attempt))
      throw new Error("expected a started create");
    if (order === "during") {
      emitDelete(stream, OLD_ID, 1);
      await settleLandingAppliesForTests();
      expect(stripIds()).toEqual([OLD_ID]);
    }
    keepUnsentLandingContent(attempt);
    draftRuntimeRegistry.complete(attempt);
    if (order === "after") emitDelete(stream, OLD_ID, 1);
    await vi.waitFor(() => expect(stripIds()).not.toContain(OLD_ID));
    const [copy] = useLandingDraftStore.getState().drafts;
    expect(copy).toMatchObject({
      content: typed("old draft text"),
      supersedes: null,
    });
    expect(stripIds()).toEqual([copy.id]);
    expect(selectedRefKey()).toBe("draft:" + copy.id);
  },
);

it.each(["live", "reload after refusal", "listing before refusal"])(
  "keeps a refused Send open through a peer close (%s)",
  async (order) => {
    const computer = bindCheckedComputer();
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "old draft text"));
    mirror.bindLandingAdoptionHost(HOST);
    let live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "old draft text");
    const reload = async () => {
      live.release();
      draftRuntimeRegistry.resetForTesting();
      forgetLandingSave(OLD_ID, HOST);
      await reloadLandingAndTabs();
    };
    const peerClosed = landingDocument(OLD_ID, 2, "old draft text");
    const closed = {
      ...peerClosed,
      portable: { ...peerClosed.portable, closed: true },
    };
    computer.rows.set(OLD_ID, closed);

    if (order === "listing before refusal") {
      await reload();
      live = mirrorComputer(mirror, computer);
      await live.listed;
      await settleLandingAppliesForTests();
    }
    const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
    const attempt = runtime?.startSubmission(
      {
        refKey: "draft:" + OLD_ID,
        activeItemId: useTabsStore.getState().activeItemId,
        focusedRefKey: "draft:" + OLD_ID,
        layoutRevision: "test-layout",
      },
      null,
    );
    if (!attempt || !runtime?.markCreateStarted(attempt))
      throw new Error("expected a started create");

    keepUnsentLandingContent(attempt);
    draftRuntimeRegistry.complete(attempt);

    if (order === "reload after refusal") {
      await reload();
      mirror.bindLandingAdoptionHost(HOST);
      live = mirrorComputer(mirror, computer);
      await live.listed;
      await settleLandingAppliesForTests();
    } else if (order === "listing before refusal") {
      mirror.bindLandingAdoptionHost(HOST);
    } else {
      await live.session.refresh();
    }
    await live.session.flush([OLD_ID]);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();

    const { activeDraftId, drafts } = useLandingDraftStore.getState();
    expect(activeDraftId).toBe(OLD_ID);
    expect(drafts.find((row) => row.id === OLD_ID)?.closed).toBe(false);
    expectOpenInFront(OLD_ID, "old draft text", [OLD_ID]);
    expect([...computer.rows.values()]).toEqual([closed]);
  },
);

it.each(["peer-first", "clear-first"])(
  "preserves an unseen save on empty close (%s)",
  async (order) => {
    registerPersonalDraftComputers(ACCOUNT_A, [HOST]);
    recordNegotiatedHostManifest(HOST, CHECKED_DRAFT_MANIFEST);
    onTestFinished(() => {
      resetNegotiatedManifests();
      forgetDraftComputers();
    });
    const computer = checkedComputerDrafts(HOST, ACCOUNT_A);
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "base"));
    mirror.bindLandingAdoptionHost(HOST);
    const live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === OLD_ID)
        ?.hostRevision,
    ).toBe(1);
    openTab(OLD_ID, "base");
    const newer = landingDocument(OLD_ID, 2, "other");
    if (order === "peer-first") computer.rows.set(OLD_ID, newer);
    useLandingDraftStore
      .getState()
      .setDraftContent(
        OLD_ID,
        { type: "doc", content: [{ type: "paragraph" }] },
        null,
      );
    if (order === "clear-first") computer.rows.set(OLD_ID, newer);
    selectRef(addTaskTab("task"));
    tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    await live.session.flush(null);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    await live.session.flush(null);
    await live.session.drainWrites([OLD_ID]);
    expect(stripIds()).toEqual([]);
    expect(computer.rows.get(OLD_ID)).toEqual(newer);
    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { closedOnThisDevice: true, content: typed("other") },
    ]);
  },
);

it.each(["reconnect and restart", "close and reopen"])(
  "keeps a refused Send in its own tab through %s",
  async (order) => {
    const computer = bindCheckedComputer();
    computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "base"));
    mirror.bindLandingAdoptionHost(HOST);
    let live = mirrorComputer(mirror, computer);
    await live.listed;
    await settleLandingAppliesForTests();
    openTab(OLD_ID, "base");
    const runtime = draftRuntimeRegistry.getOrHydrate(OLD_ID);
    const attempt = runtime?.startSubmission(
      {
        refKey: "draft:" + OLD_ID,
        activeItemId: useTabsStore.getState().activeItemId,
        focusedRefKey: "draft:" + OLD_ID,
        layoutRevision: "test-layout",
      },
      null,
    );
    if (!attempt || !runtime?.markCreateStarted(attempt))
      throw new Error("expected a started create");
    if (order === "close and reopen") {
      selectRef(addTaskTab("task"));
      tabCommandCoordinator.closeRef({ kind: "draft", id: OLD_ID });
    }
    keepUnsentLandingContent(attempt);
    draftRuntimeRegistry.complete(attempt);
    const peer = landingDocument(OLD_ID, 2, "other");
    computer.rows.set(OLD_ID, peer);
    if (order === "close and reopen") openTab(OLD_ID, "base");
    else {
      live.release();
      live = mirrorComputer(mirror, computer);
      await live.listed;
      await settleLandingAppliesForTests();
      live.release();
      draftRuntimeRegistry.resetForTesting();
      await reloadLandingAndTabs();
      mirror.bindLandingAdoptionHost(HOST);
      live = mirrorComputer(mirror, computer);
      await live.listed;
      await settleLandingAppliesForTests();
    }
    await live.session.flush(null);
    await live.session.drainWrites([OLD_ID]);
    await live.session.refresh();
    await settleLandingAppliesForTests();
    await live.session.flush(null);
    await live.session.drainWrites([...computer.rows.keys()]);
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    expect(drafts.find((row) => row.id === activeDraftId)?.content).toEqual(
      typed("base"),
    );
    expect(activeDraftId).not.toBe(OLD_ID);
    expect(computer.rows.get(OLD_ID)).toEqual(peer);
  },
);

async function conflictCopyDuringListing() {
  const computer = bindCheckedComputer();
  computer.rows.set(OLD_ID, landingDocument(OLD_ID, 1, "base"));
  mirror.bindLandingAdoptionHost(HOST);
  const live = mirrorComputer(mirror, computer);
  await live.listed;
  await settleLandingAppliesForTests();
  openTab(OLD_ID, "base");
  computer.rows.set(OLD_ID, landingDocument(OLD_ID, 2, "other"));
  const captured = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  computer.beforeListReply = () => {
    captured.resolve();
    return release.promise;
  };
  useLandingDraftStore.getState().setDraftContent(OLD_ID, typed("local"), null);
  // The rejected save makes the copy and requests a fresh listing.
  await live.session.flush([OLD_ID]);
  await captured.promise;
  const [copy] = stripIds();
  expect(copy).not.toBe(OLD_ID);
  onTestFinished(() => release.resolve());
  return { computer, live, release, copy };
}

it("keeps the saved conflict copy focused when an earlier listing arrives", async () => {
  const { computer, live, release, copy } = await conflictCopyDuringListing();
  try {
    await live.session.flush([copy]);
    await live.session.drainWrites([copy]);
    expect(computer.rows.get(copy)).toMatchObject({
      kind: "landing",
      portable: { content: typed("local") },
    });
    expect(selectedRefKey()).toBe("draft:" + copy);
  } finally {
    release.resolve();
  }
  await live.session.refresh();
  await settleLandingAppliesForTests();
  expect(stripIds()).toEqual([copy]);
  await live.session.refresh();
  await settleLandingAppliesForTests();
  expect(selectedRefKey()).toBe("draft:" + copy);
  expect(computer.rows.get(OLD_ID)).toMatchObject({
    kind: "landing",
    portable: { content: typed("other") },
  });
});

it.each([
  "before reply",
  "after reply",
  "after listing",
  "later typing",
  "busy at reply",
  "no delete",
])(
  "orders a peer deletion of a newly saved copy against a stale listing (%s)",
  async (order) => {
    const { computer, live, release, copy } = await conflictCopyDuringListing();
    const stored = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    onTestFinished(() => answer.resolve());
    computer.onStored = () => stored.resolve();
    computer.answers = answer.promise;
    const erase = () => {
      expect(computer.rows.delete(copy)).toBe(true);
      live.emitFrame({
        kind: "delete",
        draftId: copy,
        revision: 2,
        storeSeq: 3,
        hasBinaryPayload: false,
      });
    };
    const writing = live.session.flush([copy]);
    await stored.promise;
    const saved = computer.rows.get(copy);
    if (!saved) throw new Error("missing saved copy");
    live.emitFrame({
      kind: "upsert",
      draftId: copy,
      revision: 1,
      storeSeq: 2,
      draft: saved,
      hasBinaryPayload: false,
    });
    if (order === "before reply" || order === "later typing") erase();
    if (order === "later typing")
      useLandingDraftStore
        .getState()
        .setDraftContent(copy, typed("more typing"), null);
    if (order === "busy at reply") {
      const runtime = draftRuntimeRegistry.attach(copy);
      if (!runtime) throw new Error("missing copy editor");
      const finish = runtime.beginWork();
      const synced = Promise.withResolvers<void>();
      const stop = useLandingDraftStore.subscribe(({ drafts }) => {
        if (drafts.find((d) => d.id === copy)?.hostRevision === 1)
          synced.resolve();
      });
      try {
        erase();
        expect(stripIds()).toEqual([copy]);
        answer.resolve();
        await synced.promise;
        // The acknowledgement applies the newer deletion even while
        // local work is live, before another listing can arrive.
        expect(stripIds()).not.toContain(copy);
      } finally {
        stop();
        finish();
        draftRuntimeRegistry.detachRuntime(runtime);
      }
    }
    answer.resolve();
    await writing;
    await live.session.drainWrites([copy]);
    if (order === "after reply") erase();
    const seen = Promise.withResolvers<void>();
    const stop = mirror.subscribeDraftMirrorSessions(() => seen.resolve());
    release.resolve();
    await seen.promise;
    stop();
    if (order === "after listing") erase();
    await settleLandingAppliesForTests();
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    if (order === "later typing") {
      expect(drafts.find((d) => d.id === activeDraftId)?.content).toEqual(
        typed("more typing"),
      );
      await live.session.flush(null);
      await live.session.drainWrites([copy]);
      await live.session.flush(null);
      const focused = useLandingDraftStore.getState().activeDraftId;
      expect(computer.rows.has(copy)).toBe(false);
      expect(computer.rows.get(focused ?? "")).toMatchObject({
        kind: "landing",
        portable: { content: typed("more typing") },
      });
    } else if (order === "no delete") {
      expect(stripIds()).toEqual([copy]);
      expect(activeDraftId).toBe(copy);
    } else {
      expect(drafts.some((d) => d.id === copy)).toBe(false);
      expect(stripIds()).not.toContain(copy);
    }
  },
);
