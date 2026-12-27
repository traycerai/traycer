/**
 * The lower surfaces hand the composer a Stop only when the turn has a way to
 * stop: with none (a new task's first message, drawn as a running turn before
 * the chat can act), Stop is drawn as a live one and a press does nothing.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { OpeningChat } from "@/components/epic-canvas/renderers/chat-tile-opening";
import {
  answers,
  harnessRow,
  installChatTileStartupHandoffHooks,
  queryClient,
  surfaceProps,
  Surfaces,
  TILE,
  TileContext,
  TooltipProvider,
} from "./chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

function runningTurn(onStopTurn: (() => string | null) | null) {
  answers.showToolbar = true;
  answers.harnesses = [harnessRow("claude", {})];
  const props = surfaceProps(true, undefined);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <TileContext value={TILE}>
          <Surfaces
            {...props}
            turn={{
              ...props.turn,
              activeTurnStatus: "running",
              stopDisabled: false,
              onStopTurn,
            }}
          />
        </TileContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function openingSurface(openingSend: OpeningChat | undefined) {
  const props = surfaceProps(true, undefined);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <TileContext value={TILE}>
          <Surfaces
            {...props}
            runtime={{ ...props.runtime, opening: true, openingSend }}
          />
        </TileContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

describe("the composer's Stop from the lower surfaces", () => {
  it("is live, and stops the turn through the handler, when the turn has one", async () => {
    const onStopTurn = vi.fn((): string | null => null);
    render(runningTurn(onStopTurn));

    const stop = await screen.findByTestId("chat-stop-button");
    expect(stop.closest("[inert]")).toBeNull();
    fireEvent.click(stop);

    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("is drawn live and inert when the turn has no way to stop", async () => {
    render(runningTurn(null));

    const stop = await screen.findByTestId("chat-stop-button");

    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(stop.closest("[inert]")).not.toBeNull();
  });

  it("keeps an opening draft through Enter while the handoff is missing, then sends it once the live composer takes over", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    const opening: OpeningChat = {
      userId: "user-1",
      hostId: "host-1",
      epicId: "epic-1",
      chatId: "chat-1",
    };
    const user = userEvent.setup({ delay: null });
    const view = render(openingSurface(opening));
    const editor = await screen.findByRole("textbox");
    await user.type(editor, "keep this opening draft");

    expect(await screen.findByTestId("composer-attachment-pending")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(editor.textContent).toContain("keep this opening draft");

    view.rerender(openingSurface(undefined));
    expect(screen.queryByTestId("composer-attachment-pending")).toBeNull();
    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.hasAttribute("disabled")).toBe(false);
    await user.click(send);
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });

  it("keeps a typed New task follow-up while its model is unresolved, then sends once the model is ready", async () => {
    const handoffs = await import("@/stores/epics/initial-chat-handoff-store");
    handoffs.useInitialChatHandoffStore.getState().resetForTests();
    handoffs.registerInitialChatHandoff({
      hostId: "host-1",
      userId: "user-1",
      epicId: "epic-1",
      chatId: "chat-1",
      content: { type: "doc", content: [] },
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "first-message",
      clientActionId: "first-action",
      createdAt: 1,
    });

    answers.showToolbar = true;
    answers.harnesses = [harnessRow("codex", {})];
    answers.tabHostAnswersModels = false;
    const opening: OpeningChat = {
      userId: "user-1",
      hostId: "host-1",
      epicId: "epic-1",
      chatId: "chat-1",
    };
    const user = userEvent.setup({ delay: null });
    const view = render(openingSurface(opening));
    answers.submit?.toolbarStore.setState({
      selection: { harnessId: "codex", modelSlug: "", profileId: null },
    });
    const editor = await screen.findByRole("textbox");
    await user.type(editor, "keep this New task follow-up");

    expect(await screen.findByTestId("composer-attachment-pending")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(answers.submitDraft).not.toHaveBeenCalled();
    expect(editor.textContent).toContain("keep this New task follow-up");

    answers.tabHostAnswersModels = true;
    answers.submit?.toolbarStore.setState({
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-6.1-sol",
        profileId: null,
      },
    });
    view.rerender(openingSurface(opening));
    expect(screen.queryByTestId("composer-attachment-pending")).toBeNull();
    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.hasAttribute("disabled")).toBe(false);
    await user.click(send);
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
  });
});
