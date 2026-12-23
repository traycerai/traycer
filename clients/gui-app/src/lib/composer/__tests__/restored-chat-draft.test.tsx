import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { useRestoredChatDraft } from "../restored-chat-draft";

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

function renderRestoredDraft() {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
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
      {children}
    </WindowsBridgeContext.Provider>
  );
  return renderHook(
    () => useRestoredChatDraft(EPIC_ID, viewTabId, TILE_INSTANCE_ID),
    { wrapper },
  );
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
    const otherTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-other", "Other task");
    useTabsStore.getState().ensurePresent({ kind: "epic", id: otherTabId });
    useTabsStore.getState().focusRef({ kind: "epic", id: otherTabId });
    rerender();

    expect(result.current).toBeNull();
  });
});
