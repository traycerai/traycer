import { use, useLayoutEffect } from "react";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import {
  buildSyntheticTileSurfaceEnvironment,
  createSyntheticTileSurfaceBodyRenderer,
} from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

// The restored editor's body: this suite asks whether the hosted body
// survives, not what the composer draws.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => null,
}));

const CHAT_ID = "chat-1";
const VIEW_TAB_ID = "tab-1";

beforeEach(() => {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane("p1", [CHAT_ID]),
        activePaneId: "p1",
        tilesByInstanceId: {
          [CHAT_ID]: {
            id: CHAT_ID,
            instanceId: CHAT_ID,
            type: "chat",
            name: "Chat",
            hostId: TEST_HOST_ID,
          },
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
  const ref = { kind: "epic" as const, id: VIEW_TAB_ID };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
});

afterEach(() => {
  cleanup();
  reportChatTileComposing(CHAT_ID, false);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
});

it("keeps one hosted body DOM node while a latched restore stops and resumes retaining", () => {
  let retain = true;
  const binding: BoundRestoredChatDraft = {
    tile: {
      epicId: "tab-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    },
    hostId: TEST_HOST_ID,
    canRetain: () => retain,
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  // A fresh record each time, as the slot republishes: that publication is
  // what makes the record re-read `canRetain`.
  const republish = () =>
    act(() =>
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {}),
      ),
    );
  republish();
  const renderer = createSyntheticTileSurfaceBodyRenderer();
  render(
    <SelectedRestoredChatDraftContext value={binding}>
      <StableTileSurfaceHost renderRecordBody={renderer.renderRecordBody} />
    </SelectedRestoredChatDraftContext>,
  );
  const body = screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`);
  const dock = () => document.querySelector("[data-restored-chat-composer]");
  expect(dock()).not.toBeNull();

  retain = false;
  republish();
  expect(dock()).toBeNull();
  expect(screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`)).toBe(
    body,
  );

  retain = true;
  republish();
  expect(dock()).not.toBeNull();
  expect(screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`)).toBe(
    body,
  );
  expect(renderer.mountCount(CHAT_ID)).toBe(1);
  expect(renderer.unmountCount(CHAT_ID)).toBe(0);
});

function ConfirmedBody() {
  const owner = use(RestoredComposerContext);
  useLayoutEffect(() => {
    owner?.settle(true);
  }, [owner]);
  return <div data-testid="confirmed-hosted-body" />;
}

it("lets a composing restored record and its dock finish before applying inert", () => {
  const binding: BoundRestoredChatDraft = {
    tile: {
      epicId: "tab-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    },
    hostId: TEST_HOST_ID,
    canRetain: () => true,
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  function publish(readOnly: boolean): void {
    act(() => {
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
          presentation: {
            topLevelVisible: true,
            topLevelFocused: false,
            readOnly,
          },
        }),
      );
    });
  }
  publish(false);
  render(
    <SelectedRestoredChatDraftContext value={binding}>
      <StableTileSurfaceHost renderRecordBody={() => <ConfirmedBody />} />
    </SelectedRestoredChatDraftContext>,
  );
  const body = screen.getByTestId("confirmed-hosted-body");
  const dock = document.querySelector("[data-restored-chat-composer]");
  if (dock === null) throw new Error("the restored dock is missing");
  const rows = dock.firstElementChild;
  if (rows === null) throw new Error("the restored rows outlet is missing");

  act(() => reportChatTileComposing(CHAT_ID, true));
  publish(true);
  expect(dock.closest("[inert]")).toBeNull();
  expect(rows.closest("[inert]")).toBeNull();
  expect(body.closest("[inert]")).toBeNull();

  act(() => reportChatTileComposing(CHAT_ID, false));
  expect(dock.closest("[inert]")).not.toBeNull();
  expect(rows.closest("[inert]")).not.toBeNull();
  expect(body.closest("[inert]")).not.toBeNull();
  expect(screen.getByTestId("confirmed-hosted-body")).toBe(body);
});
