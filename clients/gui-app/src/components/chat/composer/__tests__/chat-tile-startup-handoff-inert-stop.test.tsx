/**
 * Check the lower surfaces with a live handler and with a deliberately missing
 * one. The reserved new-task button has its own tests in opening-chat-record-box.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
});
