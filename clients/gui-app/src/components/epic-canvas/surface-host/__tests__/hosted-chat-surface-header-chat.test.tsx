/**
 * A hosted chat in the phone tile whose header names it. A live chat renders
 * in the stable host's own React root, outside the tile; the real slot
 * publishes into the real registry and the real bridge restores from it, in a
 * second root as the host mounts it. The view eye floating over the chat's
 * conversation is drawn for the header's chat as for every other chat: the
 * task panel drawer holds the same switch as well, but the eye no longer
 * yields to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";
import {
  getTileSurfaceEnvironment,
  hasLiveTileEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

const EPIC_ID = "epic-hosted-header-chat";
const VIEW_TAB_ID = "view-tab-hosted-header-chat";
const PANE_ID = "pane-hosted-header-chat";
const INSTANCE_ID = "chat-hosted-header-chat";

const CHAT_NODE = {
  id: INSTANCE_ID,
  instanceId: INSTANCE_ID,
  type: "chat" as const,
  name: "Hosted chat",
  hostId: TEST_HOST_ID,
};

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
}));

vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));

vi.mock("@/components/epic-canvas/renderers/tile-render", () => ({
  renderTile: (): ReactNode => (
    <>
      <span data-chat={INSTANCE_ID}>
        <CourierViewEyeScope chatId={INSTANCE_ID} loaded hasMessages>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      </span>
      <span data-chat="another-chat">
        <CourierViewEyeScope chatId="another-chat" loaded hasMessages>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      </span>
    </>
  ),
}));

/** The task's session, holding the hosted chat and another, both bots. */
function warmTask(): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(INSTANCE_ID, {
      hostId: TEST_HOST_ID,
      chatKind: "bot",
      oldHistory: { version: 1, state: "new" },
    }),
    chatProjection("another-chat", {
      hostId: TEST_HOST_ID,
      chatKind: "bot",
      oldHistory: { version: 1, state: "new" },
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, TEST_HOST_ID);
  return handle;
}

function seed(): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Epic" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane(PANE_ID, [INSTANCE_ID]),
        activePaneId: PANE_ID,
        tilesByInstanceId: { [INSTANCE_ID]: CHAT_NODE },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
  const ref: TabRef = { kind: "epic", id: VIEW_TAB_ID };
  useTabsStore.setState((state) => ({
    ...state,
    items: [{ kind: "tab" as const, id: `tab:${ref.kind}:${ref.id}`, ref }],
    activeItemId: `tab:${ref.kind}:${ref.id}`,
    stripOrder: [ref],
  }));
}

function reset(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
}

/** The tile's slot, in the phone tile whose header is for `headerChat`. */
function renderSlot(headerChat: string | null): RenderResult {
  return render(
    <EpicSessionContext.Provider value={warmTask()}>
      <MobileHeaderChatContext value={headerChat}>
        <TileSurfaceSlot
          node={CHAT_NODE}
          epicId={EPIC_ID}
          paneId={PANE_ID}
          viewTabId={VIEW_TAB_ID}
          tabSelected
          canvasPaneActive
        />
      </MobileHeaderChatContext>
    </EpicSessionContext.Provider>,
  );
}

/** The hosted body, mounted from what the slot published, in a root of its own. */
async function renderHostedBody(): Promise<void> {
  await waitFor(() => {
    expect(hasLiveTileEnvironment(getTileSurfaceEnvironment(INSTANCE_ID))).toBe(
      true,
    );
  });
  const environment = getTileSurfaceEnvironment(INSTANCE_ID);
  if (!hasLiveTileEnvironment(environment))
    throw new Error("expected a live published environment");
  render(<HostedChatSurfaceContextBridge environment={environment} />);
}

/** The eye of `chatId` in the hosted body, or `null` while it is not drawn. */
function eyeFor(chatId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-chat="${chatId}"] [data-testid="courier-detailed-view-toggle"]`,
  );
}

describe("a hosted chat in the phone tile whose header names it", () => {
  beforeEach(() => {
    reset();
    seed();
  });
  afterEach(() => {
    cleanup();
    coolAllEpics();
    reset();
  });

  it("draws the eye for the header's chat, as for another chat", async () => {
    renderSlot(INSTANCE_ID);

    await renderHostedBody();

    expect(eyeFor(INSTANCE_ID)).not.toBeNull();
    expect(eyeFor("another-chat")).not.toBeNull();
  });

  it("draws the eye for the chat when the tile's own bar carries the controls (the pane form)", async () => {
    renderSlot(null);

    await renderHostedBody();

    expect(eyeFor(INSTANCE_ID)).not.toBeNull();
    expect(eyeFor("another-chat")).not.toBeNull();
  });
});
