import { createContext, use, useLayoutEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatReadOnlyReason } from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { RestoredComposerContext } from "../restored-chat-composer-context";
import {
  RestoredChatLiveVerdict,
  type RestoredChatVerdict,
} from "../restored-chat-composer";
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
  type RestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  createLegacyChatSessionHarness,
  emitLegacySnapshot,
  type LegacyChatSessionHarness,
} from "@/stores/chats/__tests__/chat-session-test-support";
import { useTabsStore } from "@/stores/tabs/store";

const TILE = {
  epicId: "restored-task",
  chatId: "restored-chat",
  viewTabId: "restored-view",
  tileInstanceId: "restored-tile",
};
const IDENTITY = {
  epicId: TILE.epicId,
  chatId: TILE.chatId,
  hostId: TEST_HOST_ID,
  snapshotHostId: TEST_HOST_ID,
  userId: "restored-owner",
};
const NODE = {
  id: TILE.chatId,
  instanceId: TILE.tileInstanceId,
  type: "chat" as const,
  name: "Restored chat",
  hostId: TEST_HOST_ID,
};
const HostChat = createContext<{
  handle: ChatSessionStoreHandle;
  draftHostId: string | undefined;
  droppedChatBox: RestoredChatVerdict | null;
  isCopy: boolean;
  readOnlyReason: ChatReadOnlyReason | null;
  messageInput: boolean;
} | null>(null);

const confirmDraft = vi.fn();

vi.mock("../chat-composer", () => ({
  ChatComposer: (props: { readonly restoredDraft?: RestoredChatDraft }) => {
    useLayoutEffect(
      () => props.restoredDraft?.onConfirmation?.(confirmDraft),
      [props.restoredDraft],
    );
    return <textarea aria-label="Pending editor" />;
  },
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostProvider: ({
    children,
  }: {
    readonly children: ReactNode;
  }) => children,
  BrowserOpenSessionsProvider: ({
    children,
  }: {
    readonly children: ReactNode;
  }) => children,
}));
vi.mock("@/components/epic-canvas/renderers/tile-render", () => ({
  renderTile: () => <HostedVerdict />,
}));

function HostedVerdict() {
  const chat = use(HostChat);
  const owner = use(RestoredComposerContext);
  if (chat === null)
    throw new Error("The hosted verdict requires a chat store");
  return (
    <div
      data-testid="hosted-verdict"
      data-refused={String(owner?.refused ?? null)}
    >
      <RestoredChatLiveVerdict tile={TILE} hostId={TEST_HOST_ID} {...chat} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  confirmDraft.mockClear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
});

const TEMPORARY_SNAPSHOT_ACCESS: Record<
  "pool" | "updating" | "unchecked" | "access-unconfirmed",
  {
    readonly accessVerdict: ChatAccessVerdict;
    readonly reason: ChatReadOnlyReason | null;
  }
> = {
  pool: {
    accessVerdict: { kind: "refused", code: "read-only-pool" },
    reason: null,
  },
  updating: {
    accessVerdict: { kind: "refused", code: "updating" },
    reason: "updating",
  },
  unchecked: {
    accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
    reason: "unchecked",
  },
  "access-unconfirmed": {
    accessVerdict: { kind: "unavailable", reason: "task-role-unconfirmed" },
    reason: "access-unconfirmed",
  },
};

function createHostedVerdictTree(isCopy: boolean) {
  const { epicId, viewTabId, tileInstanceId } = TILE;
  useEpicCanvasStore.setState({
    tabsById: {
      [viewTabId]: { tabId: viewTabId, epicId, name: "Restored task" },
    },
    canvasByTabId: {
      [viewTabId]: {
        root: pane("restored-pane", [tileInstanceId]),
        activePaneId: "restored-pane",
        tilesByInstanceId: { [tileInstanceId]: NODE },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [viewTabId],
    activeTabId: viewTabId,
  });
  const ref = { kind: "epic" as const, id: viewTabId };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
  const binding: BoundRestoredChatDraft = {
    tile: TILE,
    hostId: TEST_HOST_ID,
    canRetain: () => true,
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  publishTileSurfaceEnvironment(
    buildSyntheticTileSurfaceEnvironment(tileInstanceId, {
      identity: {
        instanceId: tileInstanceId,
        tileKind: "chat",
        contentId: TILE.chatId,
        epicId,
        hostId: TEST_HOST_ID,
      },
      placement: {
        epicId,
        viewTabId,
        paneId: "restored-pane",
        hostId: TEST_HOST_ID,
      },
    }),
  );
  return (
    handle: ChatSessionStoreHandle,
    reason: ChatReadOnlyReason | null,
    dropped: {
      readonly box: RestoredChatVerdict;
      readonly draftHostId: string;
      readonly inputClosed: boolean;
    } | null,
  ) => (
    <SelectedRestoredChatDraftContext value={binding}>
      <HostChat
        value={{
          handle,
          draftHostId:
            dropped === null ? handle.servingHostId : dropped.draftHostId,
          droppedChatBox: dropped === null ? null : dropped.box,
          isCopy,
          readOnlyReason: reason,
          messageInput: reason === null && dropped?.inputClosed !== true,
        }}
      >
        <StableTileSurfaceHost
          renderRecordBody={(environment) => (
            <HostedChatSurfaceContextBridge environment={environment} />
          )}
        />
      </HostChat>
    </SelectedRestoredChatDraftContext>
  );
}

function emitAllowedSnapshotAndReconnect(
  harness: LegacyChatSessionHarness,
): void {
  const callbacks = harness.callbacks();
  act(() => {
    emitLegacySnapshot(callbacks, IDENTITY, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
  });
}

it.each([
  "writable",
  "published copy",
  "serving host mismatch",
  "pool",
  "updating",
  "unchecked",
  "access-unconfirmed",
] as const)(
  "settles only a definitive snapshot from the owned host (%s)",
  async (firstSnapshot) => {
    const isCopy = firstSnapshot === "published copy";
    const tree = createHostedVerdictTree(isCopy);
    const chat = createLegacyChatSessionHarness(IDENTITY);
    const temporarySpec =
      firstSnapshot === "pool" ||
      firstSnapshot === "updating" ||
      firstSnapshot === "unchecked" ||
      firstSnapshot === "access-unconfirmed"
        ? TEMPORARY_SNAPSHOT_ACCESS[firstSnapshot]
        : null;
    const temporaryChat =
      temporarySpec === null ? null : createLegacyChatSessionHarness(IDENTITY);
    if (temporaryChat !== null && temporarySpec !== null) {
      act(() =>
        emitLegacySnapshot(temporaryChat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
          accessVerdict: temporarySpec.accessVerdict,
        }),
      );
    }
    const temporaryReason = temporarySpec?.reason ?? null;
    const local = { ...chat.handle, servingHostId: TEST_HOST_ID };
    const firstHandle =
      temporaryChat !== null
        ? { ...temporaryChat.handle, servingHostId: TEST_HOST_ID }
        : {
            ...local,
            servingHostId:
              firstSnapshot === "serving host mismatch"
                ? "provisional-cloud"
                : TEST_HOST_ID,
          };
    try {
      const view = render(tree(firstHandle, temporaryReason, null));
      const verdict = await screen.findByTestId("hosted-verdict");
      const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
      fireEvent.input(editor, { target: { value: "before the snapshot" } });
      expect(confirmDraft).not.toHaveBeenCalled();
      expect(verdict.dataset.refused).toBe("false");

      act(() =>
        emitLegacySnapshot(chat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      if (!isCopy && firstSnapshot !== "writable") {
        expect(confirmDraft).not.toHaveBeenCalled();
        expect(screen.getByRole("textbox")).toBe(editor);
        expect(editor.value).toBe("before the snapshot");
        view.rerender(tree(local, null, null));
      }
      expect(confirmDraft).toHaveBeenCalledTimes(isCopy ? 0 : 1);
      expect(screen.getByTestId("hosted-verdict").dataset.refused).toBe(
        String(isCopy),
      );
    } finally {
      temporaryChat?.handle.dispose();
      chat.handle.dispose();
    }
  },
);

async function mountReconnectedAllowedSession(
  chat: LegacyChatSessionHarness,
): Promise<HTMLTextAreaElement> {
  const local: ChatSessionStoreHandle = {
    ...chat.handle,
    servingHostId: TEST_HOST_ID,
  };
  const tree = createHostedVerdictTree(false);
  emitAllowedSnapshotAndReconnect(chat);
  expect(chat.handle.store.getState().transcriptBaselineEpoch).toBeLessThan(
    chat.handle.store.getState().connectionEpoch,
  );
  render(tree(local, null, null));
  const verdict = await screen.findByTestId("hosted-verdict");
  const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.input(editor, { target: { value: "before epoch 2 verdict" } });
  expect(confirmDraft).not.toHaveBeenCalled();
  expect(verdict.dataset.refused).toBe("false");
  return editor;
}

it("keeps a retained allowed snapshot pending during reconnect while settling a pre-snapshot terminal refusal immediately", async () => {
  const chat = createLegacyChatSessionHarness(IDENTITY);
  try {
    await mountReconnectedAllowedSession(chat);

    act(() => {
      chat.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: TILE.epicId,
        chatId: TILE.chatId,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
    });

    expect(chat.handle.store.getState().transcriptBaselineEpoch).toBeLessThan(
      chat.handle.store.getState().connectionEpoch,
    );
    expect(confirmDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("hosted-verdict").dataset.refused).toBe("true");
  } finally {
    chat.handle.dispose();
  }
});

it("keeps a pre-snapshot temporary refusal pending during reconnect until the new epoch snapshot arrives", async () => {
  const chat = createLegacyChatSessionHarness(IDENTITY);
  try {
    const editor = await mountReconnectedAllowedSession(chat);

    act(() => {
      chat.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: TILE.epicId,
        chatId: TILE.chatId,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "updating" },
        publication: { kind: "published" },
      });
    });

    expect(confirmDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("hosted-verdict").dataset.refused).toBe("false");
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.value).toBe("before epoch 2 verdict");

    act(() => {
      emitLegacySnapshot(chat.callbacks(), IDENTITY, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
    });

    expect(confirmDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("hosted-verdict").dataset.refused).toBe("false");
  } finally {
    chat.handle.dispose();
  }
});

it.each([
  {
    does: "takes",
    box: "writable",
    draftHostId: TEST_HOST_ID,
    confirmed: 1,
    refused: false,
  },
  {
    does: "refuses",
    box: "refused",
    draftHostId: TEST_HOST_ID,
    confirmed: 0,
    refused: true,
  },
  {
    does: "does not settle",
    box: "pending",
    draftHostId: TEST_HOST_ID,
    confirmed: 0,
    refused: false,
  },
  {
    does: "does not settle, for another host's chat,",
    box: "writable",
    draftHostId: "another-host",
    confirmed: 0,
    refused: false,
  },
] as const)(
  "$does the draft of a chat its host dropped, on the cloud's current copy, with a box that is $box",
  async ({ box, draftHostId, confirmed, refused }) => {
    const chat = createLegacyChatSessionHarness(IDENTITY);
    const copy = { ...chat.handle, servingHostId: "provisional-cloud" };
    const tree = createHostedVerdictTree(false);
    try {
      render(tree(copy, null, { box, draftHostId, inputClosed: false }));
      const verdict = await screen.findByTestId("hosted-verdict");
      expect(confirmDraft).not.toHaveBeenCalled();
      expect(verdict.dataset.refused).toBe("false");

      act(() =>
        emitLegacySnapshot(chat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
          accessVerdict: { kind: "refused", code: "read-only-pool" },
        }),
      );

      expect(confirmDraft).toHaveBeenCalledTimes(confirmed);
      expect(verdict.dataset.refused).toBe(String(refused));
    } finally {
      chat.handle.dispose();
    }
  },
);

it.each([
  { ...TEMPORARY_SNAPSHOT_ACCESS.updating, says: "updating", refused: false },
  {
    ...TEMPORARY_SNAPSHOT_ACCESS["access-unconfirmed"],
    says: "task-role-unconfirmed",
    refused: false,
  },
  {
    accessVerdict: { kind: "refused", code: "agent" },
    reason: null,
    says: "agent",
    refused: true,
  },
] as const)(
  "never takes the draft of a dropped chat whose box is closed with $says, refused: $refused",
  async ({ accessVerdict, reason, refused }) => {
    const chat = createLegacyChatSessionHarness(IDENTITY);
    const copy = { ...chat.handle, servingHostId: "provisional-cloud" };
    const tree = createHostedVerdictTree(false);
    try {
      render(
        tree(copy, reason, {
          box: "writable",
          draftHostId: TEST_HOST_ID,
          inputClosed: true,
        }),
      );
      const verdict = await screen.findByTestId("hosted-verdict");

      act(() =>
        emitLegacySnapshot(chat.callbacks(), IDENTITY, {
          pendingFallback: undefined,
          pendingReturn: undefined,
          accessVerdict,
        }),
      );

      expect(confirmDraft).not.toHaveBeenCalled();
      expect(verdict.dataset.refused).toBe(String(refused));
    } finally {
      chat.handle.dispose();
    }
  },
);
