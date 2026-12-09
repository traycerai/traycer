/**
 * Pending tile selection lifecycle for `AgentReferenceChip`: tile text parity,
 * closing and reopening the same instance id, replacing the task session handle,
 * and pending tiles sitting in a retained header.
 */
import {
  CHAT,
  HOST,
  INSTANCE,
  MISMATCH,
  OTHER_OWNER,
  OWNER,
  SOURCE,
  TARGET,
  TASK,
  TITLE,
  baselineArrives,
  chatTiles,
  clickToPendingTile,
  listAs,
  mountHiddenTile,
  selectedTargetInstance,
  showSpec,
  snapshotMeta,
  tile,
} from "./agent-reference-chip-loading-tile-harness";
import * as Y from "yjs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { AGENT_ID } from "@/components/chat/__tests__/agent-reference-chip-support";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { readMountedChatTileBinding } from "@/lib/chats/chat-tile-surface-owner";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

describe("what a chip's selection of a pending tile leaves to the tile", () => {
  function targetText(): string {
    const surface = document.querySelector(
      `[data-testid="top-level-surface-epic-${TARGET}"]`,
    );
    if (surface === null) throw new Error("the header is not mounted");
    return surface.textContent;
  }

  it("shows a reconnecting tile's body and titles as selecting its pane tab does", async () => {
    const { chip } = await mountHiddenTile({
      state: "reconnecting",
      behind: "pane",
    });
    act(tile);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    const selectedByHand = targetText();
    expect(selectedByHand).toContain(TITLE);
    showSpec();

    await clickToPendingTile(chip);

    expect(targetText()).toBe(selectedByHand);
  });

  it("says nothing when the selected tile was closed and its instance id opened again before a mismatching baseline", async () => {
    const { chip, chatStreams } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TARGET];
    if (canvas?.root?.kind !== "pane") throw new Error("target pane missing");
    const paneId = canvas.root.id;

    act(() => {
      useEpicCanvasStore.getState().closeCanvasTab(TARGET, paneId, INSTANCE);
    });
    expect(chatTiles()).toEqual([]);
    act(tile);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    const stream = chatStreams.at(-1);
    if (stream === undefined) throw new Error("the new tile has no stream");
    await baselineArrives(stream, OTHER_OWNER);

    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});

describe("a chip's check after the task's session handle is replaced", () => {
  /** A loaded session of the task that lists the chat as the outgoing one does. */
  function successorSession(): OpenEpicStoreHandle {
    const successor = openStoreForTest({
      epicId: TASK,
      userId: OWNER,
      factories: {
        streamClientFactory: (epicId, callbacks) => {
          queueMicrotask(() => {
            callbacks.onConnectionStatus("open", null, true, null);
            callbacks.onSnapshot(
              snapshotMeta(epicId),
              Y.encodeStateAsUpdate(new Y.Doc()),
            );
          });
          return {
            applyUpdate() {},
            awareness() {},
            applyArtifactRoomUpdate() {},
            artifactRoomAwareness() {},
            retryMigration() {},
            close() {},
          };
        },
        laneSelection: null,
      },
      writeCommand: null,
    });
    handleHostIds.set(successor, HOST);
    return successor;
  }

  it("says nothing when a mismatching baseline arrives after the task's handle was replaced under the same tile", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    await clickToPendingTile(chip);
    const binding = readMountedChatTileBinding(INSTANCE);
    expect(binding).not.toBeNull();
    const successor = successorSession();
    await waitFor(() =>
      expect(successor.store.getState().snapshotLoaded).toBe(true),
    );
    act(() => {
      successor.store.setState({ chats: handle.store.getState().chats });
    });
    listAs(successor, AGENT_ID);

    act(() => {
      expect(
        __getOpenEpicRegistryForTests().replaceMounted(
          TASK,
          handle,
          successor,
          {
            hostStamp: null,
            ownerIdentityKey: null,
            editsTransferredToReplacement: false,
          },
        ),
      ).toBe(true);
    });
    expect(__getOpenEpicRegistryForTests().peek(TASK)).toBe(successor);
    expect(readMountedChatTileBinding(INSTANCE)).toBe(binding);
    await baselineArrives(stream, OTHER_OWNER);

    expect(readMountedChatTileBinding(INSTANCE)).toBe(binding);
    expect(selectedTargetInstance()).toBe(INSTANCE);
    expect(screen.queryByText(MISMATCH)).toBeNull();
  });
});

describe("a chip for an agent whose tile with no current baseline sits in a retained header", () => {
  it.each(["loading", "reconnecting"] as const)(
    "opens a copy in the current tab that joins the %s session and reports a later mismatch on the copy",
    async (state) => {
      const toastError = vi.spyOn(toast, "error");
      const { chip, stream, chatStreams } = await mountHiddenTile({
        state,
        behind: "header",
      });
      const session = getChatSessionRegistry().peek(TASK, CHAT, HOST);
      expect(session).not.toBeNull();

      fireEvent.click(chip);

      await waitFor(() => expect(chatTiles()).toHaveLength(2));
      expect(chatTiles()).toContainEqual([TARGET, INSTANCE]);
      const copy = chatTiles().find(([header]) => header === SOURCE)?.[1];
      if (copy === undefined) throw new Error("no copy in the current tab");
      await waitFor(() =>
        expect(readMountedChatTileBinding(copy)?.handle).toBe(session),
      );
      expect(chatStreams).toHaveLength(1);
      expect(useEpicCanvasStore.getState().activeTabId).toBe(SOURCE);
      expect(screen.queryByText(MISMATCH)).toBeNull();

      await baselineArrives(stream, OTHER_OWNER);

      const notice = await screen.findByText(MISMATCH);
      expect(resolveHostedTileOwnership(notice)?.instanceId).toBe(copy);
      expect(chatTiles()).toHaveLength(2);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});
