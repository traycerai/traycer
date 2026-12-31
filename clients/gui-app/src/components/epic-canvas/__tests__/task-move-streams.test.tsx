import {
  expectTaskTab,
  openTaskTab,
  publishPersonalHost,
  rejectStatus,
} from "./task-move-support";
import { act, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CHAT_TILE_TAB_ID,
  HOST_ID,
  chatHarness,
  closeComputerStream,
  harness,
  installChatTileSuiteHooks,
  mountChatOnComputer,
  openChatOnComputer,
} from "./chat-tile-test-support";
import {
  advanceLegendListTime,
  setLegendListComposerDockHeight,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { moveComputer } from "./computer-move-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

describe("A task and its chat on a moving computer", () => {
  installChatTileSuiteHooks();
  it("closes the task and leaves its route on a real refusal outside a move", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    openTaskTab();
    expectTaskTab();
    publishPersonalHost();
    act(() => rejectStatus("FORBIDDEN"));
    await advanceLegendListTime(1);
    expect(screen.getByTestId("task-route").dataset.path).toBe("/");
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      CHAT_TILE_TAB_ID,
    );
  });
  it.each(
    (["healthy", "refused", "timed out", "never opened"] as const).flatMap(
      (start) =>
        (["restart", "local", "reversal"] as const).map((route) => ({
          start,
          route,
        })),
    ),
  )("asks once on $route from $start", async ({ start, route }) => {
    setLegendListComposerDockHeight(96);
    const pending = start === "never opened";
    const { content } = pending
      ? mountChatOnComputer(false, "local", true, "owner-1")
      : await openChatOnComputer(false, "local", true, "owner-1");
    // Mount the session before letting its host deliver the first snapshot.
    if (pending) await act(async () => {});
    const serve = vi.spyOn(harness.lanes(), "serve");
    if (pending) {
      serve.mockImplementationOnce(() => undefined);
      await advanceLegendListTime(0);
    } else if (start === "refused") {
      act(() => {
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
        rejectStatus("FORBIDDEN");
      });
      await advanceLegendListTime(0);
    } else if (start === "timed out") {
      serve.mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "personal")();
      await advanceLegendListTime(60000);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    }

    if (route === "reversal") {
      serve.mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "team")();
      await advanceLegendListTime(1);
    }
    const finish = moveComputer(
      HOST_ID,
      "owner-1",
      route === "local" ? "local" : "personal",
    );
    if (route === "restart")
      act(() =>
        harness
          .lanes()
          .statusCallbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
    const before = harness.lanes().statusCallbacks();
    serve.mockClear();
    finish();
    await advanceLegendListTime(1);
    expect(harness.lanes().statusCallbacks()).not.toBe(before);
    expect(serve).toHaveBeenCalledTimes(1);
    if (start === "refused" || pending) await content("Fresh message", true);
    expect(screen.queryByText(/^Moving/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen.getByText(
        start === "refused" || pending ? "Fresh message" : "Computer copy",
      ),
    ).toBeTruthy();
    if (!pending)
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        false,
      );
  });
});
