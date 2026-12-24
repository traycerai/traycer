/** A window that quit with a chat in front, started again, with its tab claim. */
import "@/lib/epics/epic-parking-open-tabs";
import { use, type ReactNode } from "react";
import type { PerWindowSnapshot } from "../../../../desktop/src/ipc-contracts/window-types";
import { StartupKeysBridge } from "@/components/layout/bridges/startup-keys-bridge";
import {
  SelectedRestoredChatDraftContext,
  useClaimedRestoredChatDraft,
  useRestoredChatDraft,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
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
  /** The draft whose message box may open before the chat's session. */
  readonly boxDraft: () => BoundRestoredChatDraft | null;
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

  let boxDraft: BoundRestoredChatDraft | null = null;
  function BoxDraftProbe() {
    boxDraft = use(SelectedRestoredChatDraftContext);
    return null;
  }
  function ChatShell(props: { readonly app: ReactNode }) {
    const { epicId, viewTabId, tileInstanceId } = saved.tile;
    const draft = useClaimedRestoredChatDraft(
      useRestoredChatDraft(epicId, viewTabId, tileInstanceId),
    );
    return (
      <SelectedRestoredChatDraftContext value={draft}>
        <BoxDraftProbe />
        <SignedInShell>
          <StartupKeysBridge admitted />
          {props.app}
        </SignedInShell>
      </SelectedRestoredChatDraftContext>
    );
  }

  return {
    savedTile: saved.tile,
    start: (answers, app) => {
      restored.startWith(answers, <ChatShell app={app} />);
    },
    firstLoadDone: restored.firstLoadDone,
    holdAccountRecords: restored.holdAccountRecords,
    boxDraft: () => boxDraft,
    close: restored.close,
  };
}
