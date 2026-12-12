/**
 * Text typed before the chat's host answers: discarded when access is refused,
 * not carried into a new window or out of an owned agent chat whose message
 * box closes, and kept mounted while its confirmed pane is hidden. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  answers,
  CHAT,
  ChatLowerDock,
  draftStore,
  EPIC,
  installChatTileStartupHandoffHooks,
  queryClient,
  RESTORED_BINDING,
  RestoredChatComposerOwner,
  restoredPlacementAtPresentation,
  restoredPlacementUi,
  savedDraft,
  surfaceProps,
  Surfaces,
  TILE,
  TileContext,
  TooltipProvider,
  USER,
} from "./chat-tile-startup-handoff-test-support";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

installChatTileStartupHandoffHooks();

describe("text typed before the chat's host answers", () => {
  it("discards window-local input when access is refused", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("unsent after refusal");
    expect(editor.textContent).toContain("unsent after refusal");

    view.rerender(restoredPlacementUi("refused", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedDraft()).toBeUndefined();
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("does not restore unconfirmed text into a new window editor", async () => {
    const user = userEvent.setup();
    const windowBefore = render(restoredPlacementUi("pending", false, null));
    const original = await screen.findByRole("textbox");
    await user.click(original);
    await user.keyboard("old window only");
    expect(original.textContent).toContain("old window only");
    windowBefore.unmount();

    render(restoredPlacementUi("pending", false, null));
    const next = await screen.findByRole("textbox");
    expect(next).not.toBe(original);
    expect(next.textContent).not.toContain("old window only");
    expect(savedDraft()).toBeUndefined();
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
  });

  it("keeps a confirmed editor and lower row mounted while its pane is hidden", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", true, null));
    const editor = await screen.findByRole("textbox");
    await user.click(editor);
    await user.keyboard("confirmed draft");
    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    const row = screen.getByTestId("live-lower-row");

    view.rerender(
      restoredPlacementAtPresentation("writable", true, null, false),
    );
    expect(editor.isConnected).toBe(true);
    expect(row.isConnected).toBe(true);
    expect(editor.closest("[inert]")).not.toBeNull();

    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(screen.getByTestId("live-lower-row")).toBe(row);
    expect(editor.textContent).toContain("confirmed draft");
  });

  it("discards pre-verdict input in an owned agent chat when its message box closes", async () => {
    const { createLegacyChatSessionHarness, emitLegacySnapshot } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const { RestoredChatLiveVerdict } =
      await import("../restored-chat-composer");
    const identity = {
      epicId: EPIC,
      chatId: CHAT,
      hostId: RESTORED_BINDING.hostId,
      snapshotHostId: RESTORED_BINDING.hostId,
      userId: USER,
    };
    const chat = createLegacyChatSessionHarness(identity);
    const handle = { ...chat.handle, servingHostId: RESTORED_BINDING.hostId };
    function agentSurface(snapshotLoaded: boolean): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <RestoredChatComposerOwner
              binding={RESTORED_BINDING}
              showPending
              liveRouteMatches
              livePresented
              maySettle
              liveReadOnly={false}
              composing={false}
            >
              <RestoredChatLiveVerdict
                tile={TILE}
                hostId={RESTORED_BINDING.hostId}
                handle={handle}
                isCopy={false}
                readOnlyReason={null}
                messageInput={false}
              />
              <ChatLowerDock tile={TILE} onElement={() => undefined}>
                <TileContext value={TILE}>
                  <Surfaces
                    {...surfaceProps(snapshotLoaded, { messageInput: false })}
                  />
                </TileContext>
              </ChatLowerDock>
            </RestoredChatComposerOwner>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    try {
      const user = userEvent.setup();
      const view = render(agentSurface(false));
      const editor = await screen.findByRole("textbox");
      await user.click(editor);
      await user.keyboard("unsent agent draft");
      expect(editor.textContent).toContain("unsent agent draft");
      expect(savedDraft()).toBeUndefined();

      act(() =>
        emitLegacySnapshot(chat.callbacks(), identity, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      view.rerender(agentSurface(true));

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(
        screen.getByText(
          "Agents take their work from their bot. Message the bot instead.",
        ),
      ).toBeTruthy();
      expect(savedDraft()).toBeUndefined();
      expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
      expect(answers.authoredEdits).toEqual([]);
    } finally {
      chat.handle.dispose();
    }
  });
});
