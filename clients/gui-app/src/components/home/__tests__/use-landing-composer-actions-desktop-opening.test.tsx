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
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const SOURCE_DRAFT_ID = "draft-source";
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
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      return "consumed" as const;
    },
    consumptionState: () => state,
    postConsumeCurrent: () => true,
    removeSource: () => Promise.resolve(true),
    issueCurrent: () => true,
    unwindBeforeConsume: () => true,
    recoverUnissued: vi.fn(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
      return Promise.resolve("draft-returned");
    }),
    markCreateIssued: () => undefined,
    confirmAccepted: vi.fn(() => Promise.resolve(true)),
    finishConfirmation: vi.fn(),
  } satisfies DesktopLandingHandoff;
}

function showDraftTab(draftId: string): void {
  useLandingDraftStore.getState().createDraftWithId(draftId, null);
  const ref = { kind: "draft" as const, id: draftId };
  useTabsStore.setState((state) => ({
    items: [...state.items, { kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [...state.stripOrder, ref],
  }));
}

/** The tiles of the tab Send opened, with the roles of its panes. */
function taskCanvas() {
  const { tabsById, canvasByTabId } = useEpicCanvasStore.getState();
  const tabId = Object.keys(tabsById).at(0);
  if (tabId === undefined) return null;
  const canvas = canvasByTabId[tabId];
  if (canvas === undefined) return null;
  return {
    tabId,
    panes: collectPanes(canvas.root),
    tiles: Object.values(canvas.tilesByInstanceId),
  };
}

async function sendWhileCreating(signal: AbortSignal) {
  const attachment = await createLandingAttachmentFixture({
    userId: "user-landing",
    token: "landing-token",
    hostId: landingMocks.getActiveHostId(),
    teamEnvironments: [],
  });
  onTestFinished(() => attachment.dispose());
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
  showDraftTab(SOURCE_DRAFT_ID);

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
        sandboxTeamId: null,
        text: SUBMITTED_PROMPT,
        hand: (epicId) => {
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
  await createAsked.promise;
  return { desktop, refuse: created, pressed };
}

describe("a desktop Send opens the new task on its first message", () => {
  setupLandingComposerActions();
  beforeEach(() => {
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
    const { desktop, refuse, pressed } = await sendWhileCreating(signal);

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

    await act(async () => {
      refuse.resolve({
        roomInfo: null,
        refusal: {
          kind: "local-store-unavailable",
          message: "Traycer can't open this device's local store.",
          remedy: "Quit the other Traycer on this machine, then rebind.",
        },
      });
      await pressed.done;
    });

    expect(desktop.recoverUnissued).toHaveBeenCalledTimes(1);
    expect(readOpeningSend(CHAT_ID)).toBeNull();
    expect(taskCanvas()?.tiles).toEqual([]);
  });
});
