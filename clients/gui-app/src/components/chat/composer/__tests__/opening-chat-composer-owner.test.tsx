import { useEffect, useLayoutEffect, use, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { ComposerStartupTileContext } from "../composer-startup-text-context";
import { OpeningComposerContext } from "../opening-chat-composer-context";
import {
  ChatComposerInSlot,
  ChatLowerDock,
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "../opening-chat-composer";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { CHAT_LOAD_DEADLINE_MS } from "@/components/epic-canvas/renderers/chat-pre-content";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import type { ChatComposerProps } from "../chat-composer";
import type { OpeningComposerOwner } from "../opening-chat-composer-context";

/**
 * A new task's early message box ends for good when the live chat registers
 * its own box, when the chat refuses a person's message, and when the live
 * chat draws its lower rows with no box among them.
 */

/** Each time the box's work with the screen started and stopped. */
const boxWork = vi.hoisted((): string[] => []);

vi.mock("../chat-composer", () => ({
  ChatComposer: (props: ChatComposerProps) => {
    const presence = useSurfacePresence(true);
    useEffect(
      () =>
        presence.during(() => {
          boxWork.push("starts");
          return () => boxWork.push("stops");
        }),
      [presence],
    );
    return (
      <div
        data-chat-composer={
          props.activeTurnStatus === "running" ? "early" : "live"
        }
      />
    );
  },
}));

/** What is known of the computer the chat belongs to. */
const computer = vi.hoisted((): { state: ChatPeerState } => ({
  state: "legacy",
}));
vi.mock(import("@/lib/chats/chat-peer-state"), async (original) => ({
  ...(await original()),
  useChatPeer: () => ({ state: computer.state, held: false }),
}));

const HOST_ID = "host-opening-owner";
const TILE = {
  epicId: "epic-opening-owner",
  chatId: "chat-opening-owner",
  viewTabId: "view-opening-owner",
  tileInstanceId: "tile-opening-owner",
};
const PRE_LIVE: OpeningComposerPreLive = {
  isActive: true,
  settingsSeed: null,
  workspaceControls: null,
  onSubmitMessage: null,
  topSpacing: "normal",
  openingDraft: undefined,
  sendDisabled: false,
  sendDisabledHint: null,
  sendDisabledNotice: "toast",
  activeTurnStatus: "running",
  stopDisabled: false,
};
const LIVE_INPUT: ChatComposerProps = {
  taskId: TILE.chatId,
  currentEpicId: TILE.epicId,
  viewTabId: TILE.viewTabId,
  isActive: true,
  sendDisabled: false,
  sendDisabledHint: null,
  sendDisabledNotice: "toast",
  mentionRoots: null,
  runWorkingDirectory: null,
  fallbackToGlobalMentionRoots: true,
  settingsSeed: null,
  fallbackSettingsSeed: null,
  providerFallback: NO_PROVIDER_FALLBACK,
  onSubmitMessage: null,
  onSideChat: null,
  onSettingsChange: null,
  activeTurnStatus: null,
  steerCapable: false,
  steerProtocolSupported: false,
  autoPermissionModeProtocolSupported: null,
  ultracodeProtocolSupported: false,
  supplyFiles: () => null,
  getDraftBlobBridgeSupported: () => false,
  getActiveTurnForSteer: () => null,
  editingQueueItemId: null,
  onCancelQueueEdit: null,
  hasPendingApprovals: false,
  stopDisabled: true,
  onStopTurn: null,
  workspaceControls: null,
  workspaceAvailability: WORKSPACE_COMPOSER_READY,
  topSpacing: "normal",
  topSlot: null,
  restingSandbox: null,
};

const seen: { owner: OpeningComposerOwner | null } = { owner: null };

function OwnerProbe(): ReactNode {
  const owner = use(OpeningComposerContext);
  useLayoutEffect(() => {
    seen.owner = owner;
  });
  return null;
}

function LiveBox(): ReactNode {
  return <ChatComposerInSlot {...LIVE_INPUT} />;
}

function openingChat(withLiveBox: boolean): ReactNode {
  return (
    <TabHostContext value={HOST_ID}>
      <ComposerStartupTileContext value={TILE}>
        <OpeningChatComposerOwner
          returning={false}
          tile={TILE}
          topJoin={null}
          hostId={HOST_ID}
          preLive={PRE_LIVE}
          routeMatches
          presented
          liveReadOnly={false}
          composing={false}
        >
          <OwnerProbe />
          {withLiveBox ? <LiveBox /> : null}
        </OpeningChatComposerOwner>
      </ComposerStartupTileContext>
    </TabHostContext>
  );
}

function mount(withLiveBox: boolean) {
  return render(openingChat(withLiveBox));
}

function ownerNow(): OpeningComposerOwner {
  if (seen.owner === null) throw new Error("the owner was not read");
  return seen.owner;
}

/** A chat that comes from the cloud's copy first, then from its computer. */
function BoxOverCopy(props: { readonly fromComputer: boolean }): ReactNode {
  return (
    <TabHostContext value={HOST_ID}>
      <OpeningChatComposerOwner
        returning
        tile={TILE}
        topJoin={null}
        hostId={HOST_ID}
        preLive={PRE_LIVE}
        routeMatches
        presented
        liveReadOnly={false}
        composing={false}
      >
        <ChatLowerDock
          tile={TILE}
          onElement={() => undefined}
          useOpeningDock={props.fromComputer}
        >
          <div data-lower-rows="">
            {props.fromComputer ? (
              <ComposerStartupTileContext value={TILE}>
                <LiveBox />
              </ComposerStartupTileContext>
            ) : null}
          </div>
        </ChatLowerDock>
      </OpeningChatComposerOwner>
    </TabHostContext>
  );
}

function copyRowsInert(container: HTMLElement): boolean {
  const rows = container.querySelector("[data-lower-rows]");
  expect(rows).not.toBeNull();
  return rows?.closest("[inert]") !== null;
}

function earlyBoxes(container: HTMLElement): number {
  return container.querySelectorAll('[data-chat-composer="early"]').length;
}

function liveBoxes(container: HTMLElement): number {
  return container.querySelectorAll('[data-chat-composer="live"]').length;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  computer.state = "legacy";
  seen.owner = null;
});

describe("OpeningChatComposerOwner's early box", () => {
  it("goes on with its work as the live chat arrives, and stops when its task leaves the screen", () => {
    boxWork.length = 0;
    const task = (visible: boolean, live: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        {openingChat(live)}
      </KeptSurface>
    );
    const view = render(task(true, false));
    view.rerender(task(true, true));
    expect(
      document.querySelector('[data-chat-composer="live"]'),
    ).not.toBeNull();
    expect(boxWork).toEqual(["starts"]);

    view.rerender(task(false, true));
    expect(boxWork).toEqual(["starts", "stops"]);
    view.rerender(task(true, true));
    expect(boxWork).toEqual(["starts", "stops", "starts"]);
  });

  it("is drawn while nothing has ruled it out", () => {
    const { container } = mount(false);

    expect(earlyBoxes(container)).toBe(1);
  });

  it("ends for good when the live chat draws its lower rows with no box", () => {
    const { container } = mount(false);

    act(() => {
      ownerNow().lowerRowsDrawn();
    });

    expect(earlyBoxes(container)).toBe(0);
  });

  it.each(["offline", "dropped"] as const)(
    "stays over a cloud copy's rows while the chat's computer can still come, and ends for good once it is %s",
    (away) => {
      computer.state = "connecting";
      const view = render(<BoxOverCopy fromComputer={false} />);
      expect(earlyBoxes(view.container)).toBe(1);
      expect(copyRowsInert(view.container)).toBe(true);

      computer.state = away;
      view.rerender(<BoxOverCopy fromComputer={false} />);
      expect(earlyBoxes(view.container)).toBe(0);
      expect(copyRowsInert(view.container)).toBe(false);

      computer.state = "connecting";
      view.rerender(<BoxOverCopy fromComputer={false} />);
      expect(earlyBoxes(view.container)).toBe(0);
      expect(copyRowsInert(view.container)).toBe(false);
    },
  );

  it("is the box the computer's own chat takes over after the copy", () => {
    computer.state = "connecting";
    const view = render(<BoxOverCopy fromComputer={false} />);
    const box = view.container.querySelector('[data-chat-composer="early"]');
    expect(box).not.toBeNull();

    computer.state = "ready";
    view.rerender(<BoxOverCopy fromComputer={false} />);
    view.rerender(<BoxOverCopy fromComputer />);

    expect(view.container.querySelector('[data-chat-composer="live"]')).toBe(
      box,
    );
  });

  it("does not wait for the computer past the chat's loading deadline", () => {
    vi.useFakeTimers();
    computer.state = "connecting";
    const { container } = render(<BoxOverCopy fromComputer={false} />);
    act(() => {
      vi.advanceTimersByTime(CHAT_LOAD_DEADLINE_MS);
    });
    expect(earlyBoxes(container)).toBe(0);
    expect(copyRowsInert(container)).toBe(false);
  });

  it("is replaced by the live chat's box once it registers, and that box stays when its lower rows are drawn", () => {
    const { container } = mount(true);

    expect(liveBoxes(container)).toBe(1);
    expect(earlyBoxes(container)).toBe(0);

    act(() => {
      ownerNow().lowerRowsDrawn();
    });

    expect(liveBoxes(container)).toBe(1);
    expect(earlyBoxes(container)).toBe(0);
  });
});
