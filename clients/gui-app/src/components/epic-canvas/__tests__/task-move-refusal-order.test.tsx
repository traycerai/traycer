import {
  expectRefusal,
  expectTaskTab,
  openTaskTab,
  publishPersonalHost,
  rejectStatus,
  useCoordinatorEpoch,
  waitForStatusRequest,
} from "./task-move-support";
import { act, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  HOST_ID,
  chatHarness,
  closeComputerStream,
  harness,
  installChatTileSuiteHooks,
  openChatOnComputer,
} from "./chat-tile-test-support";
import {
  advanceLegendListTime,
  setLegendListComposerDockHeight,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { moveComputer } from "./computer-move-fixture";

describe("A task and its chat refused in either order during a move", () => {
  installChatTileSuiteHooks();
  it.each(
    ["chat", "status"].flatMap((first) =>
      ["before", "between", "after"].map((done) => ({ first, done })),
    ),
  )(
    "answers once with $first first and Done $done the refusals",
    async ({ first, done }) => {
      setLegendListComposerDockHeight(96);
      const { content } = await openChatOnComputer(
        false,
        "local",
        true,
        "owner-1",
      );
      openTaskTab();
      expectTaskTab();
      const close = chatHarness.callbacks();
      const finish = moveComputer(HOST_ID, "owner-1", "team");
      act(() => close.onConnectionStatus("reconnecting", null, null, null));
      if (done === "before") await waitForStatusRequest(finish);
      expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
      expect(screen.getByText("Computer copy")).toBeTruthy();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      const chat = () => closeComputerStream(close, "EPIC_ACCESS_DENIED");
      const status = () => rejectStatus("FORBIDDEN");
      act(first === "chat" ? chat : status);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      const before = harness.lanes().statusCallbacks();
      if (done === "between") finish();
      await advanceLegendListTime(124);
      act(first === "chat" ? status : chat);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      if (done === "after") finish();
      await advanceLegendListTime(done === "between" ? 0 : 15000);
      expect(harness.lanes().statusCallbacks()).toBe(before);
      expectTaskTab();
      expectRefusal();

      const originalStatus = harness.lanes().statusCallbacks();
      const originalChatCount = chatHarness.streamCreations();
      const serve = vi.spyOn(harness.lanes(), "serve");
      const back = moveComputer(HOST_ID, "owner-1", "personal");
      await advanceLegendListTime(0);
      const editor = screen.getByTestId("composer-editor");
      const loading = () => {
        expectTaskTab();
        expect(screen.getByTestId("side").textContent).toBe("Files");
        expect(screen.getByText("Loading conversation…")).toBeTruthy();
        expect(screen.queryByText("Computer copy")).toBeNull();
        expect(screen.getByText("Moving to Personal…")).toBeTruthy();
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
          "disabled",
          true,
        );
        expect(document.body.textContent).not.toMatch(
          /Start the conversation|access to this task|Retry|private-id|Loading panel|Loading pane/,
        );
      };
      loading();
      await advanceLegendListTime(5090);
      // The host restart reinstalls the observer on the still-refused handle.
      publishPersonalHost();
      act(() =>
        useCoordinatorEpoch.setState(({ epoch }) => ({ epoch: epoch + 1 })),
      );
      await advanceLegendListTime(1);
      loading();
      await advanceLegendListTime(10000);
      loading();
      expect(harness.lanes().statusCallbacks()).toBe(originalStatus);
      expect(chatHarness.streamCreations()).toBe(originalChatCount);
      back();
      loading();
      await advanceLegendListTime(1);
      expect(harness.lanes().statusCallbacks()).not.toBe(originalStatus);
      expect(serve).toHaveBeenCalledTimes(1);
      loading();
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      await advanceLegendListTime(649);
      loading();
      await advanceLegendListTime(1);

      await content("Returned message", true);
      expectTaskTab();
      expect(serve).toHaveBeenCalledTimes(1);
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      expect(screen.getByText("Returned message")).toBeTruthy();
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.queryByText("Moving to Personal…")).toBeNull();
    },
  );
});
