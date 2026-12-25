import { useLayoutEffect, use, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ComposerStartupTileContext } from "../composer-startup-text-context";
import { RestoredComposerContext } from "../restored-chat-composer-context";
import {
  ChatComposerInSlot,
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "../restored-chat-composer";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import type { ChatComposerProps } from "../chat-composer";
import type { RestoredComposerOwner } from "../restored-chat-composer-context";

/**
 * A new task's early message box ends for good when the live chat registers
 * its own box, when the chat refuses a person's message, and when the live
 * chat draws its lower rows with no box among them.
 */

vi.mock("../chat-composer", () => ({
  ChatComposer: (props: ChatComposerProps) => (
    <div
      data-chat-composer={
        props.activeTurnStatus === "running" ? "early" : "live"
      }
    />
  ),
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
  restoredDraft: undefined,
  sendDisabled: false,
  sendDisabledHint: null,
  sendDisabledNotice: "toast",
  activeTurnStatus: "running",
  stopDisabled: false,
  onStopTurn: null,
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

const seen: { owner: RestoredComposerOwner | null } = { owner: null };

function OwnerProbe(): ReactNode {
  const owner = use(RestoredComposerContext);
  useLayoutEffect(() => {
    seen.owner = owner;
  });
  return null;
}

function LiveBox(): ReactNode {
  return <ChatComposerInSlot {...LIVE_INPUT} />;
}

function mount(withLiveBox: boolean) {
  return render(
    <TabHostContext value={HOST_ID}>
      <ComposerStartupTileContext value={TILE}>
        <OpeningChatComposerOwner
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
    </TabHostContext>,
  );
}

function ownerNow(): RestoredComposerOwner {
  if (seen.owner === null) throw new Error("the owner was not read");
  return seen.owner;
}

function earlyBoxes(container: HTMLElement): number {
  return container.querySelectorAll('[data-chat-composer="early"]').length;
}

function liveBoxes(container: HTMLElement): number {
  return container.querySelectorAll('[data-chat-composer="live"]').length;
}

afterEach(() => {
  cleanup();
  seen.owner = null;
});

describe("OpeningChatComposerOwner's early box", () => {
  it("is drawn while nothing has ruled it out", () => {
    const { container } = mount(false);

    expect(earlyBoxes(container)).toBe(1);
  });

  it("ends for good on a terminal refusal", () => {
    const { container } = mount(false);

    act(() => {
      ownerNow().settle(false);
    });

    expect(earlyBoxes(container)).toBe(0);
  });

  it("stays through a verdict that leaves the chat writable", () => {
    const { container } = mount(false);

    act(() => {
      ownerNow().settle(true);
    });

    expect(earlyBoxes(container)).toBe(1);
  });

  it("ends for good when the live chat draws its lower rows with no box", () => {
    const { container } = mount(false);

    act(() => {
      ownerNow().lowerRowsDrawn();
    });

    expect(earlyBoxes(container)).toBe(0);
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
