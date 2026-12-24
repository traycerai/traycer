import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EMPTY_COMPOSER_DRAFT,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { emptyTabStripLayout } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { createAppRouter, type AppRouter } from "@/router";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { epicPathname } from "@/lib/routes";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  useRestoredChatDraft,
  useShownRestoredChatDraft,
} from "../restored-chat-draft";

const ACCOUNT = "user-owner";
const OTHER_ACCOUNT = "user-other";
const EPIC_ID = "epic-restored";
const CHAT_ID = "chat-restored";
const HOST_ID = "host-restored";
const TILE_INSTANCE_ID = "tile-restored";
let viewTabId = "";

function setSignedIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

function changeTile(
  change: (tile: EpicCanvasTileRef) => EpicCanvasTileRef,
): void {
  useEpicCanvasStore.setState((state) => {
    const canvas = state.canvasByTabId[viewTabId];
    if (canvas === undefined) throw new Error("The restored canvas is missing");
    const tile = canvas.tilesByInstanceId[TILE_INSTANCE_ID];
    if (tile?.type !== "chat") throw new Error("The restored tile is missing");
    return {
      canvasByTabId: {
        ...state.canvasByTabId,
        [viewTabId]: {
          ...canvas,
          tilesByInstanceId: {
            ...canvas.tilesByInstanceId,
            [TILE_INSTANCE_ID]: change(tile),
          },
        },
      },
    };
  });
}

function RestoredWindow(props: { readonly children: ReactNode }): ReactNode {
  return (
    <WindowsBridgeContext.Provider
      value={{
        bridge: null,
        hasHydrated: true,
        restoredChat: {
          tile: {
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            viewTabId,
            tileInstanceId: TILE_INSTANCE_ID,
          },
          localHostId: HOST_ID,
        },
      }}
    >
      {props.children}
    </WindowsBridgeContext.Provider>
  );
}

function renderRestoredDraft() {
  return renderHook(
    () => useRestoredChatDraft(EPIC_ID, viewTabId, TILE_INSTANCE_ID),
    { wrapper: RestoredWindow },
  );
}

function openOtherTask(epicId: string): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, epicId);
  useTabsStore.getState().ensurePresent({ kind: "epic", id: tabId });
  return tabId;
}

/** Moves the page alone; the focused tab stays. */
function showPage(router: AppRouter, pathname: string): void {
  act(() => {
    router.history.push(pathname);
    router.updateLatestLocation();
    router.stores.location.set(router.latestLocation);
  });
}

/** Shows a task the way a press on its tab does: the strip, then the page. */
function showTask(router: AppRouter, epicId: string, tabId: string): void {
  act(() => {
    useTabsStore.getState().focusRef({ kind: "epic", id: tabId });
    showPage(router, epicPathname({ epicId, tabId }));
  });
}

beforeEach(() => {
  cleanup();
  bindAccountPreferences(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);

  viewTabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Restored");
  useTabsStore.getState().ensurePresent({ kind: "epic", id: viewTabId });
  useTabsStore.getState().focusRef({ kind: "epic", id: viewTabId });
  useEpicCanvasStore.getState().openTileInTab(viewTabId, {
    type: "chat",
    id: CHAT_ID,
    instanceId: TILE_INSTANCE_ID,
    name: "Restored chat",
    hostId: HOST_ID,
    ownerUserId: ACCOUNT,
  });
  setSignedIn(ACCOUNT);
  bindAccountPreferences({ accountId: ACCOUNT, legacyEmail: null });
});

afterEach(() => {
  cleanup();
  bindAccountPreferences(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("useRestoredChatDraft", () => {
  it("admits only the restored, focused local chat owned by the installed account", () => {
    const { result } = renderRestoredDraft();

    expect(result.current?.mayEdit()).toBe(true);
  });

  it("refuses a late edit after the restored tile changes hosts", () => {
    const { result } = renderRestoredDraft();
    const proof = result.current;
    expect(proof?.mayEdit()).toBe(true);

    useEpicCanvasStore.getState().openTileInTab(viewTabId, {
      type: "chat",
      id: "chat-other-host",
      instanceId: "tile-other-host",
      name: "Other host chat",
      hostId: "host-other",
      ownerUserId: ACCOUNT,
    });

    expect(proof?.mayEdit()).toBe(false);
  });

  it("refuses a late edit after ownership or tile identity changes", () => {
    const { result } = renderRestoredDraft();
    const proof = result.current;
    expect(proof?.mayEdit()).toBe(true);

    changeTile((tile) => ({ ...tile, ownerUserId: OTHER_ACCOUNT }));

    expect(proof?.mayEdit()).toBe(false);
    expect(proof?.canRetain()).toBe(false);
    expect(proof?.mayConfirm()).toBe(false);
  });

  it("refuses a late edit after the account write generation changes", () => {
    const { result } = renderRestoredDraft();
    const proof = result.current;
    expect(proof?.mayEdit()).toBe(true);

    bindAccountPreferences({ accountId: OTHER_ACCOUNT, legacyEmail: null });
    bindAccountPreferences({ accountId: ACCOUNT, legacyEmail: null });

    expect(proof?.mayEdit()).toBe(false);
    expect(proof?.canRetain()).toBe(false);
  });

  it("keeps the placement while a transient replica blocks confirmation", () => {
    const { result } = renderRestoredDraft();
    const proof = result.current;
    const key = chatDraftKey({ epicId: EPIC_ID, chatId: CHAT_ID });
    const drafts = useComposerDraftStore.getState().drafts;
    act(() => {
      useComposerDraftStore.setState({
        drafts: {
          ...drafts,
          [key]: {
            ...EMPTY_COMPOSER_DRAFT,
            origin: "replica",
            ownerHostId: "another-host",
          },
        },
      });
    });
    expect(proof?.canRetain()).toBe(true);
    expect(proof?.mayConfirm()).toBe(false);
    act(() => {
      void useComposerDraftStore.setState({ drafts });
    });
    expect(proof?.canRetain()).toBe(true);
    expect(proof?.mayConfirm()).toBe(true);
  });

  it("does not admit a tile in a different focused task tab", () => {
    const { result, rerender } = renderRestoredDraft();
    const otherTabId = openOtherTask("epic-other");
    useTabsStore.getState().focusRef({ kind: "epic", id: otherTabId });
    rerender();

    expect(result.current).toBeNull();
  });
});

describe("useShownRestoredChatDraft", () => {
  beforeEach(() => {
    useOnboardingStore.getState().complete();
  });

  afterEach(() => {
    useOnboardingStore.getState().reset();
  });

  function renderShownDraft(router: AppRouter) {
    let draws = 0;
    const view = renderHook(
      () => {
        draws += 1;
        return useShownRestoredChatDraft(router);
      },
      { wrapper: RestoredWindow },
    );
    return { shown: () => view.result.current, draws: () => draws };
  }

  it("draws nothing in a switch between two other tasks", () => {
    const first = openOtherTask("epic-first");
    const second = openOtherTask("epic-second");
    const router = createAppRouter("/", null);
    showTask(router, "epic-first", first);
    const view = renderShownDraft(router);
    const before = view.draws();

    showTask(router, "epic-second", second);

    expect(router.state.location.pathname).toBe(`/epics/epic-second/${second}`);
    expect(view.draws()).toBe(before);
    expect(view.shown()).toBeNull();
  });

  it("follows its page: given up on another task, bound again on return", () => {
    const controller = getEpicSessionController();
    const unclaimed = controller.readTabSnapshot(EPIC_ID, viewTabId);
    const claims = vi
      .spyOn(controller, "readTabSnapshot")
      .mockReturnValue({ ...unclaimed, desktopOwnershipClaimed: true });
    onTestFinished(() => claims.mockRestore());
    const other = openOtherTask("epic-other");
    // Opening it took the focus. The restored tab gets it back, so that in the
    // first steps only the page is another one.
    useTabsStore.getState().focusRef({ kind: "epic", id: viewTabId });
    const router = createAppRouter("/", null);
    const view = renderShownDraft(router);
    expect(view.shown()).toBeNull();
    showPage(router, epicPathname({ epicId: EPIC_ID, tabId: viewTabId }));
    expect(view.shown()?.mayEdit()).toBe(true);
    showPage(router, "/");
    expect(view.shown()).toBeNull();
    showTask(router, EPIC_ID, viewTabId);
    expect(view.shown()?.mayEdit()).toBe(true);

    showTask(router, "epic-other", other);
    expect(view.shown()).toBeNull();

    showTask(router, EPIC_ID, viewTabId);
    expect(view.shown()?.mayEdit()).toBe(true);
  });
});
