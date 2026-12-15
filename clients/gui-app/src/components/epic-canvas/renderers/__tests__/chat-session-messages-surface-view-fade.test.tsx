import { act, cleanup, render, screen } from "@testing-library/react";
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
import {
  installLegendListTestClock,
  restoreLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

const EPIC_ID = "epic-fade";
const CHAT_ID = "chat-fade";
const OTHER_CHAT_ID = "chat-fade-other";
const HOST_ID = "host-fade";
const TAB_ID = "tab-fade";
const EMPTY_SET: ReadonlySet<string> = new Set();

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

const SAMPLE_MESSAGES = [makeMessageAt(1, "user", Date.UTC(2026, 0, 1, 12, 0))];

function noop(): void {
  return undefined;
}

interface FakeAnimation {
  playState: AnimationPlayState;
  cancelCount: number;
  readonly finished: Promise<FakeAnimation>;
  readonly finish: () => void;
  readonly cancel: () => void;
}

interface RecordedAnimateCall {
  readonly target: Element;
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: number | KeyframeAnimationOptions | undefined;
  readonly animation: FakeAnimation;
}

interface AnimateRecorder {
  readonly calls: RecordedAnimateCall[];
  readonly restore: () => void;
}

function installAnimateRecorder(): AnimateRecorder {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  const calls: RecordedAnimateCall[] = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options: number | KeyframeAnimationOptions | undefined,
    ): FakeAnimation {
      let resolveFinished: (value: FakeAnimation) => void = () => undefined;
      let rejectFinished: (reason: Error) => void = () => undefined;
      let settled = false;
      const finished = new Promise<FakeAnimation>((resolve, reject) => {
        resolveFinished = resolve;
        rejectFinished = reject;
      });
      const animation: FakeAnimation = {
        playState: "running",
        cancelCount: 0,
        finished,
        finish: () => {
          animation.playState = "finished";
          if (!settled) {
            settled = true;
            resolveFinished(animation);
          }
        },
        cancel: () => {
          animation.cancelCount += 1;
          animation.playState = "idle";
          if (!settled) {
            settled = true;
            rejectFinished(
              new DOMException("The animation was cancelled.", "AbortError"),
            );
          }
        },
      };
      calls.push({ target: this, keyframes, options, animation });
      return animation;
    },
  });
  return {
    calls,
    restore: () => {
      if (original === undefined) {
        Reflect.deleteProperty(Element.prototype, "animate");
      } else {
        Object.defineProperty(Element.prototype, "animate", original);
      }
    },
  };
}

function SurfaceHarness(props: {
  readonly queryClient: QueryClient;
  readonly epicHandle: OpenedStoreForTest;
  readonly chatId: string;
  readonly courierSkin: boolean;
  readonly snapshotLoaded: boolean;
  readonly surfaceVisible: boolean;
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
                surfaceVisible={props.surfaceVisible}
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

describe("ChatSessionMessagesSurface view-switch transcript fade", () => {
  let queryClient: QueryClient;
  let epicHandle: OpenedStoreForTest;
  let initialPanelAnimations: boolean;
  let recorder: AnimateRecorder;

  beforeEach(() => {
    installLegendListTestClock();
    initialPanelAnimations = useThemeLibraryStore.getState().panelAnimations;
    useThemeLibraryStore.setState({ panelAnimations: true });
    recorder = installAnimateRecorder();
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
    restoreLegendListTestClock();
    recorder.restore();
    epicHandle.dispose();
    queryClient.clear();
    useThemeLibraryStore.setState({ panelAnimations: initialPanelAnimations });
  });

  it("does not animate on the first render", () => {
    render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );

    expect(screen.getByTestId("chat-transcript-container")).not.toBeNull();
    expect(recorder.calls).toHaveLength(0);
  });

  it("animates the new transcript container once from opacity 0 to 1 over 150 ms on a view switch", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );
    const initialContainer = screen.getByTestId("chat-transcript-container");
    expect(recorder.calls).toHaveLength(0);

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    const detailedContainer = screen.getByTestId("chat-transcript-container");
    expect(detailedContainer).not.toBe(initialContainer);
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]?.target).toBe(detailedContainer);
    expect(recorder.calls[0]?.keyframes).toEqual([
      { opacity: 0 },
      { opacity: 1 },
    ]);
    expect(recorder.calls[0]?.options).toEqual({
      duration: 150,
      easing: "ease-out",
    });
  });

  it("does not animate when motion is disabled via panelAnimations", () => {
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
        surfaceVisible
      />,
    );
    const initialContainer = screen.getByTestId("chat-transcript-container");

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(screen.getByTestId("chat-transcript-container")).not.toBe(
      initialContainer,
    );
    expect(recorder.calls).toHaveLength(0);
  });

  it("does not animate when surfaceVisible is false at the switch", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible={false}
      />,
    );

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible={false}
      />,
    );
    expect(recorder.calls).toHaveLength(0);

    // Revealing the pane afterwards must not replay the skipped switch fade.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(0);
  });

  it("does not animate when snapshotLoaded is false at the switch or when the snapshot later arrives", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded={false}
        surfaceVisible
      />,
    );

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded={false}
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(0);

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(screen.getByTestId("chat-transcript-container")).not.toBeNull();
    expect(recorder.calls).toHaveLength(0);
  });

  it("skips a second fade while the first is still running, then fades once it has finished", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );

    // First switch starts the fade (playState === "running").
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);
    const firstFade = recorder.calls[0].animation;
    expect(firstFade.playState).toBe("running");

    // Second switch while still running: no new animate call.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);

    // Once the first fade finishes, the next switch starts a new fade on the new container.
    firstFade.playState = "finished";
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(2);
    expect(recorder.calls[1]?.target).toBe(
      screen.getByTestId("chat-transcript-container"),
    );
  });

  it("cancels the running fade when surfaceVisible becomes false mid-fade and does not replay on reveal", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);
    const activeFade = recorder.calls[0].animation;
    expect(activeFade.cancelCount).toBe(0);

    // Hide mid-fade: cancels the running animation.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible={false}
      />,
    );
    expect(activeFade.cancelCount).toBe(1);

    // Reveal again: no new animation.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);
  });

  it("cancels the running fade when motion is turned off mid-fade", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);
    const activeFade = recorder.calls[0].animation;
    expect(activeFade.cancelCount).toBe(0);

    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: false });
    });
    expect(activeFade.cancelCount).toBe(1);
  });

  it("does not animate when a different chat takes the surface with a different view", () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );
    const firstContainer = screen.getByTestId("chat-transcript-container");

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={OTHER_CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(screen.getByTestId("chat-transcript-container")).not.toBe(
      firstContainer,
    );
    expect(recorder.calls).toHaveLength(0);
  });

  it("releases the fade reference once finished settles so hiding afterwards does not cancel it", async () => {
    const view = render(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin
        snapshotLoaded
        surfaceVisible
      />,
    );

    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible
      />,
    );
    expect(recorder.calls).toHaveLength(1);
    const fade = recorder.calls[0].animation;

    await act(async () => {
      fade.finish();
      await Promise.resolve();
    });

    // Hiding the pane after the fade has settled must not call cancel() on it:
    // the surface already dropped its reference when `finished` resolved.
    view.rerender(
      <SurfaceHarness
        queryClient={queryClient}
        epicHandle={epicHandle}
        chatId={CHAT_ID}
        courierSkin={false}
        snapshotLoaded
        surfaceVisible={false}
      />,
    );
    expect(fade.cancelCount).toBe(0);
  });
});
