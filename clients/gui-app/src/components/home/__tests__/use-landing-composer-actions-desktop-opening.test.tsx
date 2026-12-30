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
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingSandboxSendChatId } from "@/lib/sandboxes/pending-sandbox-send";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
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

import * as held from "@/lib/epics/held-landing-sends";
import * as drafts from "@/stores/home/landing-draft-store";
import { pendingSendSurfaceKey } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  retireStagedCreatesBeforeSignOut,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  created as accepted,
  PERSONAL_NEW,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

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
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.filter(({ id }) => id !== SOURCE_DRAFT_ID),
        activeDraftId: null,
      }));
      return "consumed" as const;
    },
    consumptionState: () => state,
    postConsumeCurrent: () => true,
    removeSource: () => Promise.resolve(true),
    issueCurrent: (): boolean => true,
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
  useLandingDraftStore.getState().createDraftWithId(draftId, null);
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
    useLandingDraftStore.getState().createDraftWithId(RETURNED_DRAFT_ID, null);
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

/** The strip key of the tab another task was opened in. */
function epicTabKey(epicId: string): string {
  return tabRefKey(epicRef(epicId));
}

/** Another task's tab beside the source draft's. */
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

async function pressSend(
  signal: AbortSignal,
  around: {
    readonly before: ReadonlyArray<string>;
    readonly after: ReadonlyArray<string>;
  },
) {
  const attachment = await createLandingAttachmentFixture({
    userId: "user-landing",
    token: "landing-token",
    hostId: landingMocks.getActiveHostId(),
    teamEnvironments: [],
  });
  onTestFinished(() => attachment.dispose());
  const sandbox = deferred<typeof accepted>();
  const createSandbox = vi
    .spyOn(attachment.auth, "createSandbox")
    .mockReturnValue(sandbox.promise);
  const destroySandbox = vi
    .spyOn(attachment.auth, "destroySandbox")
    .mockResolvedValue({ kind: "ok", settled: true });
  landingMocks.writePressBinding = { auth: attachment.auth };
  await openBoundLandingWindow(signal, {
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
    createAsked,
    createSandbox,
    destroySandbox,
    sandbox,
  };
}

async function sendWhileCreating(
  signal: AbortSignal,
  around: {
    readonly before: ReadonlyArray<string>;
    readonly after: ReadonlyArray<string>;
  },
) {
  const run = await pressSend(signal, around);
  await run.createAsked.promise;
  expect(run.createSandbox).not.toHaveBeenCalled();
  return run;
}

async function blockedPress(signal: AbortSignal, key: string) {
  const flush = deferred<void>();
  const blocked = vi
    .spyOn(drafts, "flushLandingDraftProjection")
    .mockReturnValue(flush.promise);
  onTestFinished(() => blocked.mockRestore());
  const surface = pendingSendSurfaceKey(SEND_ID);
  const stages = useStagedSandboxStore.getState();
  stages.stage(surface, { ...PERSONAL_NEW, name: "new" });
  stages.report(surface, {
    clientRequestId: key,
    sendTaken: true,
    createTaskId: null,
  });
  onTestFinished(() => {
    useStagedSandboxStore.setState({ bySurface: {} });
  });
  const run = await pressSend(signal, { before: [], after: [] });
  await act(async () => {
    await vi.waitFor(() => expect(blocked).toHaveBeenCalled());
  });
  expect(blocked).toHaveBeenCalledTimes(1);
  return { ...run, flush };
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

  for (const order of ["before", "after"] as const)
    it(`issues a taskless Create during flush and destroys a row answered ${order} task refusal`, async ({
      signal,
    }) => {
      const run = await blockedPress(signal, SEND_ID);
      const { flush } = run;
      expect(run.createSandbox).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          clientRequestId: SEND_ID,
          createdByTaskId: null,
          environmentId: null,
        }),
      );
      expect(
        landingMocks.request.mock.calls.map(([name]) => name),
      ).not.toContain("epic.create");
      expect(
        landingMocks.request.mock.calls.map(([name]) => name),
      ).not.toContain("epic.createChat");
      if (order === "before") run.sandbox.resolve(accepted);
      flush.resolve();
      await run.createAsked.promise;
      await refuseCreate(run.refuse, run.pressed);
      if (order === "after")
        await act(async () => {
          run.sandbox.resolve(accepted);
          await run.sandbox.promise;
        });
      expect(run.desktop.recoverUnissued).toHaveBeenCalledTimes(1);
      expect(run.destroySandbox).toHaveBeenCalledExactlyOnceWith(
        accepted.accepted.sandboxId,
        false,
        true,
      );
    });

  for (const failure of ["flush", "remove", "grant", "authority"] as const) {
    it(`releases the row and returns one copy when ${failure} fails before task creation`, async ({
      signal,
    }) => {
      const run = await blockedPress(signal, SEND_ID);
      expect(run.createSandbox).toHaveBeenCalledTimes(1);
      run.sandbox.resolve(accepted);
      if (failure === "remove")
        vi.spyOn(run.desktop, "removeSource").mockResolvedValue(false);
      if (failure === "grant")
        vi.spyOn(run.desktop, "removeSource").mockRejectedValue(
          new Error("grant lost"),
        );
      if (failure === "authority")
        vi.spyOn(run.desktop, "issueCurrent").mockReturnValue(false);
      await act(async () => {
        if (failure === "flush") run.flush.reject(new Error("flush failed"));
        else run.flush.resolve();
        await run.pressed.done;
      });
      expect(
        landingMocks.request.mock.calls.map(([name]) => name),
      ).not.toContain("epic.create");
      expect(run.desktop.recoverUnissued).toHaveBeenCalledTimes(1);
      expect(run.destroySandbox).toHaveBeenCalledExactlyOnceWith(
        accepted.accepted.sandboxId,
        false,
        true,
      );
    });
  }

  it("leaves the earlier Start once key alone through flush and refusal", async ({
    signal,
  }) => {
    const run = await blockedPress(signal, "already-started");
    expect(run.createSandbox).not.toHaveBeenCalled();
    expect(landingMocks.request.mock.calls.map(([name]) => name)).not.toContain(
      "epic.create",
    );
    run.flush.resolve();
    await run.createAsked.promise;
    await refuseCreate(run.refuse, run.pressed);
    expect(run.createSandbox).not.toHaveBeenCalled();
    expect(run.destroySandbox).not.toHaveBeenCalled();
  });

  for (const outcome of [
    "landed",
    "deadline-absent",
    "deadline-given-up",
  ] as const) {
    it(`uses the original host and task on a lost task reply (${outcome})`, async ({
      signal,
    }) => {
      const lookup = vi
        .spyOn(held, "decideAtDeadline")
        .mockResolvedValue(outcome);
      onTestFinished(() => lookup.mockRestore());
      const run = await blockedPress(signal, SEND_ID);
      run.sandbox.resolve(accepted);
      run.flush.resolve();
      await run.createAsked.promise;
      await act(async () => {
        run.refuse.reject(new Error("reply lost"));
        await run.pressed.done;
      });
      expect(lookup).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          epicId: sentEpicId,
          hostId: landingMocks.getActiveHostId(),
          accountId: "user-landing",
        }),
        expect.anything(),
        expect.any(Number),
      );
      expect(run.desktop.confirmAccepted).toHaveBeenCalledTimes(
        outcome === "landed" ? 1 : 0,
      );
      expect(run.desktop.recoverUnissued).toHaveBeenCalledTimes(
        outcome === "deadline-absent" ? 1 : 0,
      );
      expect(run.createSandbox).toHaveBeenCalledTimes(1);
      expect(run.destroySandbox).toHaveBeenCalledTimes(
        outcome === "deadline-absent" ? 1 : 0,
      );
    });
  }

  for (const action of ["sign-out", "clear", "cancel"] as const) {
    it(`destroys the known unused sandbox once on ${action} even if the launch then fails`, async ({
      signal,
    }) => {
      const run = await blockedPress(signal, SEND_ID);
      await act(async () => {
        run.sandbox.resolve(accepted);
        await run.sandbox.promise;
      });
      act(() => {
        if (action === "sign-out") retireStagedCreatesBeforeSignOut();
        else if (action === "clear")
          usePendingSandboxSendStore.setState({ sends: {} });
        else
          usePendingSandboxSendStore.setState(({ sends }) => ({
            sends: {
              [SEND_ID]: {
                ...sends[SEND_ID],
                returnRequested: { saveInDrafts: true, destination: null },
              },
            },
          }));
      });
      expect(run.destroySandbox).toHaveBeenCalledExactlyOnceWith(
        accepted.accepted.sandboxId,
        false,
        true,
      );
      await act(async () => {
        run.flush.reject(new Error("withdrawn"));
        await run.pressed.done;
      });
      expect(run.destroySandbox).toHaveBeenCalledTimes(1);
    });
  }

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

  it("says it couldn't finish when the source row is back by the time the task is created", async ({
    signal,
  }) => {
    const {
      desktop,
      refuse: created,
      pressed,
    } = await sendWhileCreating(signal, { before: [], after: [] });
    act(() => {
      useLandingDraftStore.getState().createDraftWithId(SOURCE_DRAFT_ID, null);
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
