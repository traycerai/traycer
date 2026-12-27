/** A window that quit with a chat in front, started again, with its tab claim. */
import "@/lib/epics/epic-parking-open-tabs";
import { useEffect, type ReactNode } from "react";
import type { PerWindowSnapshot } from "../../../../desktop/src/ipc-contracts/window-types";
import { StartupKeysBridge } from "@/components/layout/bridges/startup-keys-bridge";
import {
  useProtectStartupDraft,
  useStartupDraftOwner,
  type StartupDraftOwner,
} from "@/lib/composer/startup-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import {
  createRestoredWindow,
  resetTabStores,
  RESTORED_ACCOUNT,
  RESTORED_WINDOW,
  type MainAnswers,
  type RestoredWindow,
} from "@/providers/__tests__/restored-window-test-support";
import { SignedInShell } from "@/providers/__tests__/signed-in-shell-test-support";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import {
  recordLocalChatDraftOwner,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";

export {
  openTasks,
  signIn,
  signOut,
} from "@/providers/__tests__/restored-window-test-support";

export const RESTORED_HOST = "host-restored";
export const RESTORED_EPIC = "epic-restored";
const CHAT_ID = "chat-restored";
const TILE_INSTANCE_ID = "tile-restored";

export const PROMPT_ANSWERS: MainAnswers = {
  firstRead: Promise.resolve(),
  laterRead: () => Promise.resolve(),
  localHostId: Promise.resolve(RESTORED_HOST),
  keepsTabs: true,
};

export interface RestoredChatWindow extends Pick<
  RestoredWindow,
  "firstLoadDone" | "holdAccountRecords" | "close"
> {
  /** The chat that was in front when the window was saved. */
  readonly savedTile: StartupChatTile;
  /** Renders the window; `app` shows once the account gate opens. */
  readonly start: (answers: MainAnswers, app: ReactNode) => void;
  /** The window has rendered with a task open. */
  readonly taskShown: () => Promise<void>;
  /** The window has rendered with a draft that it can save. */
  readonly draftShown: () => Promise<void>;
  /** The draft this window can save before the chat answers. */
  readonly boxDraft: () => StartupDraftOwner | null;
}

/** A window as the app saves it with a chat in front. */
function savedWithChatInFront(): {
  readonly tile: StartupChatTile;
  readonly window: PerWindowSnapshot;
} {
  const viewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(RESTORED_EPIC, "Restored task");
  useEpicCanvasStore.getState().openTileInTab(viewTabId, {
    type: "chat",
    id: CHAT_ID,
    instanceId: TILE_INSTANCE_ID,
    name: "Restored chat",
    hostId: RESTORED_HOST,
  });
  recordLocalChatDraftOwner({
    tabId: viewTabId,
    epicId: RESTORED_EPIC,
    instanceId: TILE_INSTANCE_ID,
    chatId: CHAT_ID,
    hostId: RESTORED_HOST,
    ownerUserId: RESTORED_ACCOUNT,
  });
  const state = useEpicCanvasStore.getState();
  const window: PerWindowSnapshot = {
    revision: 1,
    epicTabs: projectTabsForDesktop(state) ?? [],
    activeTabId: viewTabId,
    canvasByTabId: projectCanvasByTabIdForDesktop(state) ?? {},
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute: `/epics/${RESTORED_EPIC}/${viewTabId}`,
    tabStripLayout: null,
  };
  resetTabStores();
  return {
    tile: {
      epicId: RESTORED_EPIC,
      chatId: CHAT_ID,
      viewTabId,
      tileInstanceId: TILE_INSTANCE_ID,
    },
    window,
  };
}

export async function createRestoredChatWindow(): Promise<RestoredChatWindow> {
  const saved = savedWithChatInFront();
  const restored = await createRestoredWindow({
    windows: { [RESTORED_WINDOW]: saved.window },
    indexReadable: true,
  });

  let boxDraft: StartupDraftOwner | null = null;
  const taskShown = Promise.withResolvers<void>();
  const draftShown = Promise.withResolvers<void>();
  function ChatShell(props: { readonly app: ReactNode }) {
    const { epicId, viewTabId, tileInstanceId } = saved.tile;
    boxDraft = useProtectStartupDraft(
      useStartupDraftOwner(epicId, viewTabId, tileInstanceId),
    );
    const hasTask = useEpicCanvasStore(
      (state) => state.openTabOrder.length > 0,
    );
    const hasDraft = boxDraft !== null;
    useEffect(() => {
      if (hasTask) taskShown.resolve();
      if (hasDraft) draftShown.resolve();
    }, [hasDraft, hasTask]);
    return (
      <SignedInShell>
        <StartupKeysBridge admitted />
        {props.app}
      </SignedInShell>
    );
  }

  return {
    savedTile: saved.tile,
    start: (answers, app) => {
      restored.startWith(answers, <ChatShell app={app} />);
    },
    firstLoadDone: restored.firstLoadDone,
    holdAccountRecords: restored.holdAccountRecords,
    taskShown: () => taskShown.promise,
    draftShown: () => draftShown.promise,
    boxDraft: () => boxDraft,
    close: restored.close,
  };
}
