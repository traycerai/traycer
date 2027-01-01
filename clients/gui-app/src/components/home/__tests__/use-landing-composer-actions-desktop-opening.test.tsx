/**
 * A desktop Send opens the new task on its first message's chat while the
 * sandbox starts, and takes that chat away again when the host refuses the
 * task's create. The handoff's answers are main's; the held send, the opening
 * record, the tabs and the canvas are the window's own.
 */
import {
  deferred,
  landingMocks,
  queryClientWrapper,
  setupLandingComposerActions,
  SUBMITTED_PROMPT,
  useTestPlacementTarget,
} from "./use-landing-composer-actions.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { createLandingAttachmentFixture } from "./landing-attachment-fixture";
import type { DesktopLandingHandoff } from "@/components/home/hooks/desktop-landing-handoff";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import { followOpeningSends } from "@/lib/sandboxes/opening-send-delivery";
import * as sandboxTiming from "@/lib/sandboxes/sandbox-delivery-timing";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingSandboxSendChatId } from "@/lib/sandboxes/pending-sandbox-send";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import * as drafts from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  readOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { flattenLayoutRefs, tabItemId, tabRefKey } from "@/stores/tabs/layout";
import { readTabStripLayout, useTabsStore } from "@/stores/tabs/store";
import { returnedSandboxMessageLine } from "@/lib/sandboxes/sandbox-strings";
import type { TabRef } from "@/stores/tabs/types";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { toast } from "sonner";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const SOURCE_DRAFT_ID = "draft-source";
const RETURNED_DRAFT_ID = "draft-returned";
const SEND_ID = "send-1";
const CHAT_ID = pendingSandboxSendChatId(SEND_ID);

/** The handoff a pressed desktop Send holds; main takes a refused send out of the store. */
function desktopHandoff() {
  let state: "pre" | "consumed" = "pre";
  return {
    draftId: SOURCE_DRAFT_ID,
    current: () => true,
    consume: () => {
      state = "consumed";
      drafts.useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.filter(({ id }) => id !== SOURCE_DRAFT_ID),
        activeDraftId: null,
      }));
      return "consumed" as const;
    },
    consumptionState: () => state,
    postConsumeCurrent: () => true,
    removeSource: () => Promise.resolve(true),
    issueCurrent: () => true,
    unwindBeforeConsume: () => true,
    recoverUnissued: vi.fn(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
      return Promise.resolve(RETURNED_DRAFT_ID);
    }),
    markCreateIssued: () => undefined,
    confirmAccepted: vi.fn(() => Promise.resolve(true)),
    finishConfirmation: vi.fn(),
  } satisfies DesktopLandingHandoff;
}

/** The task the Send created, once its handoff was asked for it. */
let sentEpicId: string | null = null;

function showDraftTab(draftId: string): void {
  drafts.useLandingDraftStore.getState().createDraftWithId(draftId, null);
  const ref = { kind: "draft" as const, id: draftId };
  useTabsStore.setState((state) => ({
    items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [...state.stripOrder, ref],
  }));
}

const CREATE_REFUSAL = {
  roomInfo: null,
  refusal: {
    kind: "local-store-unavailable",
    message: "Traycer can't open this device's local store.",
    remedy: "Quit the other Traycer on this machine, then rebind.",
  },
} as const;

/** The host refuses the task's create, and the Send ends. */
async function refuseCreate(
  refuse: { readonly resolve: (value: unknown) => void },
  pressed: { readonly done: Promise<unknown> },
): Promise<void> {
  await act(async () => {
    refuse.resolve(CREATE_REFUSAL);
    await pressed.done;
  });
}

/** Main's Start-page draft for the returned message reaches this window. */
function deliverReturnedDraft(): void {
  act(() => {
    drafts.useLandingDraftStore
      .getState()
      .createDraftWithId(RETURNED_DRAFT_ID, null);
  });
}

function stripKeys(): string[] {
  return flattenLayoutRefs(readTabStripLayout()).map(tabRefKey);
}

function shownItemId(): string | null {
  return readTabStripLayout().activeItemId;
}

const draftKey = (id: string): string => tabRefKey({ kind: "draft", id });

/** The strip ref of the tab another task was opened in. */
function epicRef(epicId: string): TabRef {
  const { tabsById } = useEpicCanvasStore.getState();
  const tabId = Object.keys(tabsById).find(
    (id) => tabsById[id]?.epicId === epicId,
  );
  if (tabId === undefined) throw new Error(`no tab for ${epicId}`);
  return { kind: "epic", id: tabId };
}

function epicTabKey(epicId: string): string {
  return tabRefKey(epicRef(epicId));
}

function showEpicTab(epicId: string): void {
  useEpicCanvasStore.getState().openEpicTab(epicId, "Other task");
}

/** The tiles of the tab Send opened, with the roles of its panes. */
function taskCanvas() {
  const { tabsById, canvasByTabId } = useEpicCanvasStore.getState();
  const tabId = Object.keys(tabsById).find(
    (id) => tabsById[id]?.epicId === sentEpicId,
  );
  if (tabId === undefined) return null;
  const canvas = canvasByTabId[tabId];
  if (canvas === undefined) return null;
  return {
    tabId,
    panes: collectPanes(canvas.root),
    tiles: Object.values(canvas.tilesByInstanceId),
  };
}

interface SurroundingTabs {
  readonly before: ReadonlyArray<string>;
  readonly after: ReadonlyArray<string>;
}

async function sendWhileCreating(signal: AbortSignal, around: SurroundingTabs) {
  const send = await pressSend(signal, around, null);
  await send.createAsked;
  return send;
}

async function pressSend(
  signal: AbortSignal,
  around: SurroundingTabs,
  write: Promise<void> | null,
) {
  const attachment = await createLandingAttachmentFixture({
    userId: "user-landing",
    token: "landing-token",
    hostId: landingMocks.getActiveHostId(),
    teamEnvironments: [],
  });
  onTestFinished(() => attachment.dispose());
  landingMocks.writePressBinding = { auth: attachment.auth };
  const bound = await openBoundLandingWindow(signal, {
    accountId: "user-landing",
    windowId: "default",
    directory: null,
    bindSends: true,
  });
  installDesktopUndeliveredSends({
    call: () => ({ kind: "unavailable", reason: "not read here" }),
    onChange: () => ({ dispose: () => undefined }),
  });
  onTestFinished(() => resetUndeliveredSendsForTests());
  around.before.forEach(showEpicTab);
  showDraftTab(SOURCE_DRAFT_ID);
  around.after.forEach(showEpicTab);
  // Where each tab stands in the strip is the order they were named in.
  const refs: TabRef[] = [
    ...around.before.map((id) => epicRef(id)),
    { kind: "draft", id: SOURCE_DRAFT_ID },
    ...around.after.map((id) => epicRef(id)),
  ];
  useTabsStore.setState({
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: tabItemId({ kind: "draft", id: SOURCE_DRAFT_ID }),
    stripOrder: refs,
  });

  // A navigation the router finishes, as it does in the app.
  landingMocks.navigate.mockImplementation(() => Promise.resolve());
  const desktop = desktopHandoff();
  const created = deferred<unknown>();
  const createAsked = deferred<void>();
  landingMocks.request.mockImplementation((method) => {
    if (method !== "epic.create") return Promise.resolve({ roomInfo: null });
    createAsked.resolve();
    return created.promise;
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  onTestFinished(() => queryClient.clear());
  const wrapper = queryClientWrapper(queryClient);
  const target = renderHook(() => useTestPlacementTarget(), { wrapper }).result
    .current;
  const { result } = renderHook(() => useLandingComposerActions(target), {
    wrapper,
  });
  if (write !== null) {
    const windows = bound.desktop.windows;
    const update = windows.update.bind(windows);
    const held = vi
      .spyOn(windows, "update")
      .mockImplementation(async (...args) => {
        await write;
        return update(...args);
      });
    onTestFinished(() => held.mockRestore());
  }
  const current = (): boolean => true;
  const pressed: { done: Promise<unknown> } = { done: Promise.resolve() };
  act(() => {
    pressed.done = Promise.resolve(
      result.current.startTaskOnStagedSandbox({
        stagedDesktop: true,
        stagedCurrent: current,
        stagedIssueCurrent: current,
        stagedConsumeCurrent: current,
        stagedRecoveryCurrent: current,
        onTransferStopped: () => undefined,
        draftId: SOURCE_DRAFT_ID,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand: (epicId) => {
          sentEpicId = epicId;
          const send = pendingSend({
            id: SEND_ID,
            userId: "user-landing",
            epicId,
            epicConfirmed: false,
          });
          usePendingSandboxSendStore.getState().add(send);
          return {
            sendId: SEND_ID,
            desktop,
            isCurrent: current,
            confirm: () => undefined,
            giveBack: () => null,
          };
        },
      }),
    );
  });
  return {
    desktop,
    refuse: created,
    pressed,
    createAsked: createAsked.promise,
  };
}

describe("a desktop Send opens the new task on its first message", () => {
  setupLandingComposerActions();
  beforeEach(() => {
    sentEpicId = null;
    usePendingSandboxSendStore.setState({ sends: {} });
    clearOpeningSends();
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
      canvasByTabId: {},
    });
  });

  it("shows the opening tile with its record before the create answers, and takes both away when the host refuses the task", async ({
    signal,
  }) => {
    const stopFollowing = followOpeningSends();
    onTestFinished(stopFollowing);
    const { desktop, refuse, pressed } = await sendWhileCreating(signal, {
      before: [],
      after: [],
    });

    const canvas = taskCanvas();
    if (canvas === null) throw new Error("expected the task's tab to open");
    expect(canvas.tiles).toEqual([
      expect.objectContaining({
        type: "chat-opening",
        id: CHAT_ID,
        name: "New bot",
      }),
    ]);
    expect(canvas.panes.map(({ role }) => role)).toEqual(["bots"]);
    expect(readOpeningSend(CHAT_ID)).toMatchObject({
      sendId: SEND_ID,
      instanceId: canvas.tiles.at(0)?.instanceId,
    });

    await refuseCreate(refuse, pressed);

    expect(desktop.recoverUnissued).toHaveBeenCalledTimes(1);
    expect(readOpeningSend(CHAT_ID)).toBeNull();
    expect(taskCanvas()?.tiles).toEqual([]);
  });

  it.for(["saved", "rejected"])(
    "starts timing before the draft flush and ends it once when the write is %s",
    async (outcome, { signal }) => {
      const watched = vi.spyOn(sandboxTiming, "watchSandboxFlush");
      const dropped = vi.spyOn(sandboxTiming, "dropSandboxCreateTiming");
      const marked = vi.spyOn(sandboxTiming, "markSandboxCreate");
      const completed = () =>
        marked.mock.calls.filter(([, step]) => step === "draftFlushed");
      const flushing = deferred<void>();
      const write = deferred<void>();
      const flush = drafts.flushLandingDraftProjection;
      const barrier = vi
        .spyOn(drafts, "flushLandingDraftProjection")
        .mockImplementation(() => {
          const pending = flush();
          flushing.resolve();
          return pending;
        });
      onTestFinished(() => {
        write.resolve();
        barrier.mockRestore();
        marked.mockRestore();
        dropped.mockRestore();
        watched.mockRestore();
      });
      const { refuse, pressed, createAsked } = await pressSend(
        signal,
        { before: [], after: [] },
        write.promise,
      );
      await flushing.promise;
      expect(watched).toHaveBeenCalledExactlyOnceWith(SEND_ID);
      expect(completed()).toEqual([]);
      expect(dropped).not.toHaveBeenCalled();

      if (outcome === "rejected") {
        const failure = new Error("draft write rejected");
        await act(async () => {
          write.reject(failure);
          await expect(pressed.done).rejects.toBe(failure);
        });
        expect(completed()).toEqual([]);
      } else {
        await act(async () => {
          write.resolve();
          await createAsked;
        });
        expect(completed()).toEqual([[SEND_ID, "draftFlushed"]]);
        expect(dropped).not.toHaveBeenCalled();
        await refuseCreate(refuse, pressed);
      }
      expect(dropped).toHaveBeenCalledExactlyOnceWith(SEND_ID);
    },
  );

  it("says it couldn't finish when the source row is back by the time the task is created", async ({
    signal,
  }) => {
    const {
      desktop,
      refuse: created,
      pressed,
    } = await sendWhileCreating(signal, { before: [], after: [] });
    act(() => {
      drafts.useLandingDraftStore
        .getState()
        .createDraftWithId(SOURCE_DRAFT_ID, null);
    });

    await act(async () => {
      created.resolve({ roomInfo: null });
      await pressed.done;
    });

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't finish sending this message.",
    );
    expect(desktop.confirmAccepted).not.toHaveBeenCalled();
  });

  describe("when the host refuses the task's create", () => {
    const BESIDE: EpicCanvasTileRef = {
      type: "spec",
      id: "spec-1",
      instanceId: "beside-tile",
      name: "Spec",
      hostId: "host-1",
    };
    const around = { before: ["epic-before"], after: ["epic-after"] };

    beforeEach(() => {
      vi.mocked(toast).mockClear();
    });

    function startFollowing(): void {
      onTestFinished(followOpeningSends());
    }

    it("closes the unused tab and opens the returned draft in its place once its row arrives", async ({
      signal,
    }) => {
      startFollowing();
      const { refuse, pressed } = await sendWhileCreating(signal, around);
      const tabId = taskCanvas()?.tabId ?? "";
      const epicKey = tabRefKey({ kind: "epic", id: tabId });
      expect(stripKeys()).toEqual([
        epicTabKey("epic-before"),
        epicKey,
        epicTabKey("epic-after"),
      ]);

      await refuseCreate(refuse, pressed);

      // The row is not here yet: the person still sees the task.
      expect(stripKeys()).toContain(epicKey);
      expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeDefined();
      expect(toast).not.toHaveBeenCalled();

      landingMocks.navigate.mockClear();
      deliverReturnedDraft();

      expect(stripKeys()).toEqual([
        epicTabKey("epic-before"),
        draftKey(RETURNED_DRAFT_ID),
        epicTabKey("epic-after"),
      ]);
      expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeUndefined();
      expect(shownItemId()).toBe(
        tabItemId({ kind: "draft", id: RETURNED_DRAFT_ID }),
      );
      expect(landingMocks.navigate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: "/draft/$draftId",
          params: { draftId: RETURNED_DRAFT_ID },
        }),
      );
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        returnedSandboxMessageLine(false),
      );
    });

    it("closes the unused tab and leaves the tab the person moved to, saying the message is in drafts", async ({
      signal,
    }) => {
      startFollowing();
      const { refuse, pressed } = await sendWhileCreating(signal, around);
      const tabId = taskCanvas()?.tabId ?? "";
      act(() => showDraftTab("draft-typing"));

      await refuseCreate(refuse, pressed);
      landingMocks.navigate.mockClear();
      deliverReturnedDraft();

      expect(stripKeys()).not.toContain(tabRefKey({ kind: "epic", id: tabId }));
      expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeUndefined();
      expect(shownItemId()).toBe(
        tabItemId({ kind: "draft", id: "draft-typing" }),
      );
      expect(landingMocks.navigate).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        returnedSandboxMessageLine(true),
      );
    });

    it("keeps the tab the person opened another tile in, and says the message is in drafts", async ({
      signal,
    }) => {
      startFollowing();
      const { refuse, pressed } = await sendWhileCreating(signal, around);
      const tabId = taskCanvas()?.tabId ?? "";
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(tabId, BESIDE);
      });

      await refuseCreate(refuse, pressed);
      landingMocks.navigate.mockClear();
      deliverReturnedDraft();

      expect(stripKeys()).toContain(tabRefKey({ kind: "epic", id: tabId }));
      expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeDefined();
      expect(landingMocks.navigate).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        returnedSandboxMessageLine(true),
      );
    });
  });
});
