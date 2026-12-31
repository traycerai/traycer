/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import { ThemeProvider } from "@/providers/theme-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { LazyMotion, domMax } from "motion/react";
import type { ReactElement, ReactNode } from "react";
import { expect } from "vitest";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { openFixtureSessionAtHost } from "@/__tests__/browser/chat-tree-fixture-session";
import { ChatOpencodeLineContext } from "@/hooks/harnesses/chat-opencode-line-context";
import { ChatComposer } from "@/components/chat/composer/chat-composer";
import { ChatComposerBannerPortalProvider } from "@/components/chat/composer/chat-composer-banner-portal";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { chatTileCatalogActivity } from "@/components/epic-canvas/renderers/chat-tile-surface-activity";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { useHeldPaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatAccessWait } from "@/stores/chats/chat-access-wait";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { KEPT_CHATS_HOST_ID, keptChatsHost } from "./kept-chats-host";

/**
 * Chats of several open tasks, each with its real message box, over one
 * computer that answers and counts their reads. As in the app, a chat stays
 * mounted while another task shows. A test file that mounts them stands
 * `keptChatsHost.client` in for `useHostClientForHostId`.
 */

/** One task's chat, which runs in a folder of its own. */
export interface KeptChat {
  readonly line?: 1 | 2;
  readonly epicId: string;
  readonly chatId: string;
  readonly folder: string;
  readonly turnRunning?: boolean;
  readonly send?: React.ComponentProps<typeof ChatComposer>["onSubmitMessage"];
  /** What stands above the message box: a routing card, say. */
  readonly topSlot: ReactNode;
  /** `wait` while the computer still asks whether the chat may be opened. */
  readonly access: StoreApi<{ readonly wait: ChatAccessWait | undefined }>;
}

export function keptChat(name: string): KeptChat {
  return {
    epicId: `task-${name}`,
    chatId: name,
    folder: `/${name}`,
    topSlot: null,
    access: createStore(() => ({ wait: undefined })),
  };
}

/** What the window shows: one task, or the two halves of a split. */
interface Shown {
  readonly visible: ReadonlyArray<KeptChat>;
  readonly focused: KeptChat;
}

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "default",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function taskMeta(epicId: string): EarlyMetaEpic {
  return {
    epicLight: {
      id: epicId,
      title: epicId,
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "kept-chats-owner",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

/** The part of the chat tile that says when the message box works. */
function MessageBoxActivity(props: {
  readonly children: ReactNode;
}): ReactNode {
  const active = chatTileCatalogActivity(useHeldPaneFocused(), true, true);
  return (
    <SurfaceActivityProvider active={active}>
      {props.children}
    </SurfaceActivityProvider>
  );
}

/** The settings each chat was last saved with, by its id. */
type SavedSettings = StoreApi<Readonly<Record<string, ChatRunSettings>>>;

function KeptChatComposer(props: {
  readonly chat: KeptChat;
  readonly viewTabId: string;
  readonly saved: SavedSettings;
}): ReactNode {
  const { chat, viewTabId, saved } = props;
  const settings = useStore(saved, (byChat) => byChat[chat.chatId]);
  const awaitsAccess = useStore(chat.access, (access) => access.wait);
  const composer = (
    <ChatComposer
      taskId={chat.chatId}
      isActive
      sendDisabled={false}
      sendDisabledHint={null}
      sendDisabledNotice="toast"
      mentionRoots={[chat.folder]}
      runWorkingDirectory={chat.folder}
      fallbackToGlobalMentionRoots={false}
      currentEpicId={chat.epicId}
      viewTabId={viewTabId}
      settingsSeed={settings}
      fallbackSettingsSeed={settings}
      providerFallback={NO_PROVIDER_FALLBACK}
      onSubmitMessage={chat.send ?? (() => false)}
      onSideChat={chat.line ? () => true : null}
      onSettingsChange={null}
      activeTurnStatus={chat.turnRunning ? "running" : null}
      steerCapable={chat.turnRunning === true}
      steerProtocolSupported={chat.turnRunning === true}
      autoPermissionModeProtocolSupported={null}
      ultracodeProtocolSupported={false}
      supplyFiles={() => null}
      getDraftBlobBridgeSupported={() => false}
      getActiveTurnForSteer={() => null}
      editingQueueItemId={null}
      onCancelQueueEdit={null}
      hasPendingApprovals={false}
      stopDisabled={false}
      onStopTurn={null}
      workspaceControls={null}
      workspaceAvailability={{
        status: "ready",
        disabledHint: null,
      }}
      topSpacing="normal"
      topSlot={chat.topSlot}
      restingSandbox={null}
      awaitsAccess={awaitsAccess}
    />
  );
  return chat.line ? (
    <ChatOpencodeLineContext value={chat.line}>
      {composer}
    </ChatOpencodeLineContext>
  ) : (
    composer
  );
}

function chatElement(chat: KeptChat, saved: SavedSettings): ReactElement {
  const session = openFixtureSessionAtHost(
    { epicId: chat.epicId, userId: null, context: taskMeta(chat.epicId) },
    KEPT_CHATS_HOST_ID,
  );
  handleHostIds.set(session, KEPT_CHATS_HOST_ID);
  const viewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(chat.epicId, chat.epicId);
  return (
    <EpicSessionContext value={session}>
      <EpicViewTabContext value={viewTabId}>
        <TabHostContext value={KEPT_CHATS_HOST_ID}>
          <MessageBoxActivity>
            <section aria-label={chat.chatId}>
              <ChatComposerBannerPortalProvider hidden={false}>
                <KeptChatComposer
                  chat={chat}
                  viewTabId={viewTabId}
                  saved={saved}
                />
              </ChatComposerBannerPortalProvider>
            </section>
          </MessageBoxActivity>
        </TabHostContext>
      </EpicViewTabContext>
    </EpicSessionContext>
  );
}

/** Every read the chats sent to their computer is answered, and drawn. */
export async function chatsSettled(): Promise<void> {
  await waitFor(() => expect(underWay()).toEqual([]));
}

/** The computer's lists that are not answered yet. */
function underWay(): ReadonlyArray<string> {
  return queryClient
    .getQueryCache()
    .findAll({
      queryKey: queryKeys.hostScope(KEPT_CHATS_HOST_ID),
      fetchStatus: "fetching",
    })
    .map((query) => query.queryHash);
}

export interface KeptChats {
  /** Shows one task's chat alone; no other is drawn anew for it. */
  readonly show: (chat: KeptChat) => void;
  /** Shows two tasks beside each other, the focus in the first. */
  readonly showSplit: (focused: KeptChat, beside: KeptChat) => void;
  /** Another window, or the computer, moves the chat to a provider. */
  readonly saveProvider: (
    chat: KeptChat,
    harnessId: ChatRunSettings["harnessId"],
  ) => void;
}

/** Mounts every chat at once, `front` on screen and the others behind it. */
export function renderKeptChats(
  chats: ReadonlyArray<KeptChat>,
  front: KeptChat,
): KeptChats {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "kept-chats-owner",
      userName: "Owner",
      email: "owner@example.com",
    },
    contextMetadata: { userId: "kept-chats-owner", username: "Owner" },
  });
  const saved: SavedSettings = createStore(() =>
    Object.fromEntries(chats.map(({ chatId }) => [chatId, SETTINGS])),
  );
  const surfaces = chats.map((chat) => ({
    chat,
    element: chatElement(chat, saved),
  }));
  const shown = createStore<Shown>(() => ({
    visible: [front],
    focused: front,
  }));
  function Window(): ReactNode {
    const { visible, focused } = useStore(shown);
    return surfaces.map(({ chat, element }) => (
      <KeptSurface
        key={chat.chatId}
        visible={visible.includes(chat)}
        focused={focused === chat}
      >
        {element}
      </KeptSurface>
    ));
  }
  render(
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>
        <LazyMotion features={domMax}>
          <TooltipProvider>
            <ThemeProvider>
              <Window />
            </ThemeProvider>
          </TooltipProvider>
        </LazyMotion>
      </HostRuntimeTestProvider>
    </QueryClientProvider>,
  );
  const lay = (next: Shown): void => {
    act(() => shown.setState(next, true));
  };
  return {
    show: (chat) => lay({ visible: [chat], focused: chat }),
    showSplit: (focused, beside) =>
      lay({ visible: [focused, beside], focused }),
    saveProvider: (chat, harnessId) => {
      act(() => saved.setState({ [chat.chatId]: { ...SETTINGS, harnessId } }));
    },
  };
}

/** Between two tests: no list, request or account of the last one stays. */
export function resetKeptChats(): void {
  keptChatsHost.reset();
  useAuthStore.getState().setSignedOut();
}
