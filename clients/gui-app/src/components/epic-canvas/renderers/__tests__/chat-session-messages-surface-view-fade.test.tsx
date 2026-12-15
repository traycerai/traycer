import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

// Provider boundaries: ChatMarkdownLinkProvider asks for the tab's host client
// and CourierThreadProvider asks for PR references from the host runtime;
// these tests exercise the real ChatSessionMessagesSurface + ChatMessages fade.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));
import { ChatSessionMessagesSurface } from "@/components/epic-canvas/renderers/chat-tile";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import type { ThinkingTokensSource } from "@/components/chat/thinking-tokens-source";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

const EPIC_ID = "epic-fade";
const CHAT_ID = "chat-fade";
const OTHER_CHAT_ID = "chat-fade-other";
const HOST_ID = "host-fade";
const TAB_ID = "tab-fade";
const EMPTY_SET: ReadonlySet<string> = new Set();

const FADE_CLASS = "transcript-enter-fade";

const IDLE_THINKING_SOURCE: ThinkingTokensSource = {
  getState: () => ({ activeTurn: null, thinkingTokens: null }),
  subscribe: () => () => undefined,
};

const EMPTY_RESTORE: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: HOST_ID,
  activeTurnStatus: null,
  localSnapshotsClearedAt: null,
  restore: null,
  restoreActionPending: false,
  restoreCheckpoint: () => null,
  accumulatedFileChanges: [],
  undeliveredChangeCount: 0,
  accumulatedSetComplete: true,
  revertFileChanges: () => null,
};

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const SAMPLE_MESSAGES = [
  makeMessageAt("msg-1", "user", "Check the diff", Date.UTC(2026, 0, 1, 12, 0)),
];

function noop(): void {
  return undefined;
}

function SurfaceHarness(props: {
  readonly queryClient: QueryClient;
  readonly epicHandle: OpenedStoreForTest;
  readonly chatId: string;
  readonly courierSkin: boolean;
  readonly snapshotLoaded: boolean;
}): ReactElement {
  const subagentDrillIn = useSubagentDrillIn(props.snapshotLoaded);
  return (
    <QueryClientProvider client={props.queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={props.epicHandle}>
          <TabHostContext.Provider value={HOST_ID}>
            <CourierSkinContext value={props.courierSkin}>
              <ChatSessionMessagesSurface
                oldHistory={null}
                snapshotLoaded={props.snapshotLoaded}
                messageInput
                layoutHandleRef={null}
                thinkingTokensSource={IDLE_THINKING_SOURCE}
                connectionStatus="open"
                fatalClose={null}
                preSnapshotRetries={null}
                onRetry={noop}
                preContent={null}
                restoreContext={EMPTY_RESTORE}
                node={{
                  id: props.chatId,
                  instanceId: "instance-fade",
                  name: "Release helper",
                }}
                taskTitle="Release helper"
                epicId={EPIC_ID}
                viewTabId={TAB_ID}
                tabHostId={HOST_ID}
                workspaceRoots={[]}
                messages={SAMPLE_MESSAGES}
                activeTurnId={null}
                transcriptWindow={null}
                onVisibleOrdinalRangeChange={noop}
                onFindReadOrdinalChange={noop}
                baselineEpoch={1}
                hydrationSequence={0}
                coldRewrittenMessageIds={EMPTY_SET}
                backgroundItems={undefined}
                scrollRequest={null}
                onScrollRequestSettled={noop}
                surfaceVisible
                systemOverlayActive={false}
                getMessageActions={() => null}
                nextStepActions={{ canSend: false, onSend: () => false }}
                planActions={{
                  epicId: EPIC_ID,
                  chatId: props.chatId,
                  canSend: false,
                  pending: false,
                  onImplement: () => false,
                }}
                composerOverlayHeight={0}
                subagentDrillIn={subagentDrillIn}
              />
            </CourierSkinContext>
          </TabHostContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function expectFadeClass(container: HTMLElement, present: boolean): void {
  expect(container.classList.contains(FADE_CLASS)).toBe(present);
}

// jsdom lacks `AnimationEvent`, so React's vendor-prefix probe binds
// `onAnimationEnd` to `webkitAnimationEnd` rather than `animationend`.
function fireAnimationEnd(element: Element): void {
  fireEvent(
    element,
    new Event("webkitAnimationEnd", { bubbles: true, cancelable: true }),
  );
}

describe("ChatSessionMessagesSurface view-switch transcript fade", () => {
  let queryClient: QueryClient;
  let epicHandle: OpenedStoreForTest;
  let initialPanelAnimations: boolean;

  beforeEach(() => {
    initialPanelAnimations = useThemeLibraryStore.getState().panelAnimations;
    useThemeLibraryStore.setState({ panelAnimations: true });
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    epicHandle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    handleHostIds.set(epicHandle, HOST_ID);
    const bot = chatProjection(CHAT_ID, {
      title: "Release helper",
      chatKind: "bot",
      hostId: HOST_ID,
    });
    const other = chatProjection(OTHER_CHAT_ID, {
      title: "Other chat",
      chatKind: "agent",
      hostId: HOST_ID,
    });
    epicHandle.store.setState({
      chats: {
        allIds: [bot.id, other.id],
        byId: { [bot.id]: bot, [other.id]: other },
      },
    });
  });

  afterEach(() => {
    cleanup();
    epicHandle.dispose();
    queryClient.clear();
    useThemeLibraryStore.setState({ panelAnimations: initialPanelAnimations });
  });

  it("does not fade on the first render", () => {
    render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );

    const container = screen.getByTestId("chat-transcript-container");
    expectFadeClass(container, false);
  });

  it("fades the remounted transcript in on Focus <-> Detailed switches and clears only on its own animationend", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );

    const initialContainer = screen.getByTestId("chat-transcript-container");
    expectFadeClass(initialContainer, false);

    // Focus -> Detailed
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
      />,
    );
    const detailedContainer = screen.getByTestId("chat-transcript-container");
    expect(detailedContainer).not.toBe(initialContainer);
    expectFadeClass(detailedContainer, true);

    // A bubbling animationend from a descendant must not cancel the fade.
    const child = detailedContainer.firstElementChild;
    expect(child).not.toBeNull();
    if (child !== null) {
      fireAnimationEnd(child);
    }
    expectFadeClass(detailedContainer, true);

    // The container's own animationend ends the fade.
    fireAnimationEnd(detailedContainer);
    expectFadeClass(detailedContainer, false);

    // Detailed -> Focus
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );
    const focusContainer = screen.getByTestId("chat-transcript-container");
    expect(focusContainer).not.toBe(detailedContainer);
    expectFadeClass(focusContainer, true);

    fireAnimationEnd(focusContainer);
    expectFadeClass(focusContainer, false);
  });

  it("does not fade when motion is disabled via panelAnimations", () => {
    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: false });
    });

    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );
    const initialContainer = screen.getByTestId("chat-transcript-container");
    expectFadeClass(initialContainer, false);

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
      />,
    );
    const switchedContainer = screen.getByTestId("chat-transcript-container");
    expect(switchedContainer).not.toBe(initialContainer);
    expectFadeClass(switchedContainer, false);
  });

  it("does not fade on a non-switch remount such as snapshot reload", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );
    const beforeReload = screen.getByTestId("chat-transcript-container");
    expectFadeClass(beforeReload, false);

    // Drop snapshotLoaded to unmount ChatMessages, then restore it with the same skin.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded={false}
      />,
    );
    expect(screen.queryByTestId("chat-transcript-container")).toBeNull();

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );
    const afterReload = screen.getByTestId("chat-transcript-container");
    expect(afterReload).not.toBe(beforeReload);
    expectFadeClass(afterReload, false);

    // After a completed view switch fade, a later snapshot reload must not replay it.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
      />,
    );
    const afterSwitch = screen.getByTestId("chat-transcript-container");
    expectFadeClass(afterSwitch, true);
    fireAnimationEnd(afterSwitch);
    expectFadeClass(afterSwitch, false);

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded={false}
      />,
    );
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
      />,
    );
    const afterSecondReload = screen.getByTestId("chat-transcript-container");
    expect(afterSecondReload).not.toBe(afterSwitch);
    expectFadeClass(afterSecondReload, false);
  });

  it("does not fade when a different chat takes the surface with a different view", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
      />,
    );
    const firstContainer = screen.getByTestId("chat-transcript-container");
    expectFadeClass(firstContainer, false);

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={OTHER_CHAT_ID}
        courierSkin={false}
        snapshotLoaded
      />,
    );
    const otherContainer = screen.getByTestId("chat-transcript-container");
    expect(otherContainer).not.toBe(firstContainer);
    expectFadeClass(otherContainer, false);
  });
});
